// What a combat comes to: the damage each player is about to take, and which creature blocks which

import { combatShown, game, isLocal, me, stateOf, type Model } from '../model';
import { make, playOnce, q } from '../dom';
import { t } from '../text';
import type { CardView, PlayerView } from '../protocol';

/** The poison counters that lose the game. */
const POISON_LETHAL = 10;

interface Incoming { damage: number; poison: number; lethal: boolean; }

function incomingFor(player: PlayerView): Incoming {
  const damage = player.IncomingDamage ?? 0;
  const poison = player.IncomingPoison ?? 0;
  const counters = Object.entries(player.Counters ?? {}).find(([name]) => /poison/i.test(name))?.[1] ?? 0;
  return { damage, poison, lethal: (damage > 0 && damage >= (player.Life ?? 0)) || (poison > 0 && counters + poison >= POISON_LETHAL) };
}

/** The badge on a portrait: the combat damage on its way to that player. Everyone at the table sees it. */
export function showIncoming(avatar: HTMLElement, model: Model, player: PlayerView): void {
  const { damage, poison, lethal } = combatShown(model) ? incomingFor(player) : { damage: 0, poison: 0, lethal: false };
  let badge = avatar.querySelector<HTMLElement>(':scope > .incoming');
  if (!damage && !poison) {
    badge?.remove();
    return;
  }
  if (!badge) avatar.append(badge = make('span', 'incoming'));
  const text = [damage ? `−${damage}` : '', poison ? `☠${poison}` : ''].filter(s => s).join(' ');
  if (badge.textContent && badge.textContent !== text) playOnce(badge, 'changed');
  badge.textContent = text;
  badge.classList.toggle('lethal', lethal);
  badge.title = t('lblWebCombatIncoming');
}

/** Attackers that look alike, counted together. */
export interface AttackGroup { name: string; stats: string; count: number; blocked: number; }

/** Who attacks this player, or a planeswalker or battle of theirs, the largest groups first. */
export function attackersOn(model: Model, player: number): AttackGroup[] {
  const groups = new Map<string, AttackGroup>();
  for (const band of game(model)?.CombatView ?? []) {
    const target = band.defender && model.objects.get(band.defender.ref) as CardView | undefined;
    if (band.defender?.ref !== player && target?.Controller?.ref !== player) continue;
    const blocked = [...band.blockers ?? [], ...band.plannedBlockers ?? []].some(r => r);
    for (const ref of band.attackers ?? []) {
      const card = ref && model.objects.get(ref.ref) as CardView | undefined;
      if (!card) continue;
      const state = stateOf(model, card);
      const stats = `${state.Power ?? 0}/${(state.Toughness ?? 0) - (card.Damage ?? 0)}`;
      const key = `${state.Name}|${stats}`;
      const group = groups.get(key) ?? { name: state.Name ?? '?', stats, count: 0, blocked: 0 };
      group.count++;
      if (blocked) group.blocked++;
      groups.set(key, group);
    }
  }
  return [...groups.values()].sort((a, b) => b.count - a.count);
}

const LISTED = 5;

/** The prompt's summary of the attack on you: the damage that still gets through, the life it leaves, and what attacks. It follows each block as it is declared. */
export function renderAttackOnMe(box: HTMLElement, model: Model): void {
  const mine = me(model);
  const attackers = mine && !model.spectating && isLocal(model, mine) && combatShown(model) && /ATTACKERS|BLOCKERS|FIRST_STRIKE/.test(game(model)?.Phase ?? '')
    ? attackersOn(model, mine.$key) : [];
  box.hidden = !attackers.length;
  if (!mine || !attackers.length) {
    box.dataset.shown = '';
    return;
  }
  const { damage, poison, lethal } = incomingFor(mine);
  const life = mine.Life ?? 0;
  const shown = JSON.stringify([damage, poison, life, attackers]);
  if (box.dataset.shown === shown) return;
  const changed = !!box.dataset.shown;
  box.dataset.shown = shown;
  box.classList.toggle('lethal', lethal);
  box.classList.toggle('none', !damage && !poison);
  const total = make('div', 'incoming-total');
  const number = make('b', '');
  number.textContent = String(damage);
  const words = make('span', '');
  words.textContent = lethal ? t('lblWebCombatLethal') : t('lblWebCombatIncoming');
  const left = make('small', '');
  left.textContent = t('lblWebCombatLife', life, life - damage) + (poison ? ` · ${t('lblWebCombatPoison', poison)}` : '');
  words.append(left);
  total.append(number, words);
  const list = make('ul', '');
  for (const g of attackers.slice(0, LISTED)) {
    const row = make('li', g.blocked === g.count ? 'blocked' : '');
    const count = make('b', '');
    count.textContent = `${g.count}×`;
    const what = make('span', '');
    what.textContent = `${g.name} ${g.stats}`;
    row.append(count, what);
    if (g.blocked) {
      const note = make('small', '');
      note.textContent = t('lblWebCombatBlocked', g.blocked, g.count);
      row.append(note);
    }
    list.append(row);
  }
  if (attackers.length > LISTED) {
    const more = make('li', 'more');
    more.textContent = t('lblWebCombatMore', attackers.slice(LISTED).reduce((n, g) => n + g.count, 0));
    list.append(more);
  }
  box.replaceChildren(total, list);
  if (changed) playOnce(q(box, '.incoming-total b'), 'changed');
}

/** The number of each blocked attacker. It is kept until the attacker is no longer blocked, so numbers do not move while blocks are declared. */
const numbers = new Map<number, number>();

/** The numbers to show on each creature in a block. An attacker and the creatures that block it have the same one. */
export function blockNumbers(model: Model): Map<number, number[]> {
  const out = new Map<number, number[]>();
  const bands = (game(model)?.CombatView ?? []).map(b => ({
    attackers: (b.attackers ?? []).flatMap(r => (r ? [r.ref] : [])),
    blockers: [...new Set([...b.blockers ?? [], ...b.plannedBlockers ?? []].flatMap(r => (r ? [r.ref] : [])))],
  })).filter(b => b.attackers.length && b.blockers.length);
  const live = new Set(bands.map(b => b.attackers[0]));
  for (const key of numbers.keys()) if (!live.has(key)) numbers.delete(key);
  for (const { attackers, blockers } of bands) {
    let n = numbers.get(attackers[0]);
    if (!n) {
      const used = new Set(numbers.values());
      for (n = 1; used.has(n); n++);
      numbers.set(attackers[0], n);
    }
    for (const key of [...attackers, ...blockers]) out.set(key, [...out.get(key) ?? [], n]);
  }
  return out;
}

const HUES = [205, 30, 135, 290, 55, 340, 175, 250];

/** Draws a creature's block numbers on it, one chip each. */
export function showBlockNumbers(el: HTMLElement, all: number[]): void {
  const key = all.join(',');
  let box = el.querySelector<HTMLElement>(':scope > .block-nos');
  if ((box?.dataset.key ?? '') === key) return;
  if (!key) {
    box?.remove();
    return;
  }
  if (!box) el.append(box = make('span', 'block-nos'));
  box.dataset.key = key;
  box.replaceChildren(...all.map(n => {
    const chip = make('b', '');
    chip.textContent = String(n);
    chip.style.setProperty('--hue', String(HUES[(n - 1) % HUES.length]));
    return chip;
  }));
}
