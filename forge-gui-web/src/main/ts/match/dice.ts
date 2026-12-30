// Dice shown to the whole table: who rolled, for which card, and what each die came to

import type { GameEvent, PlayerView, CardView } from '../protocol';
import { stateOf, type Model } from '../model';
import { make } from '../dom';
import { t } from '../text';

const SHOWN_MS = 5500;
const DICE_SHOWN = 12;
/** Rolls in view at once. An older one makes room. */
const ROLLS_SHOWN = 3;

export function showDice(model: Model, events: readonly GameEvent[]): void {
  for (const e of events) {
    if (e.kind !== 'diceRolled') continue;
    let layer = document.getElementById('dice-rolls');
    if (!layer) {
      layer = make('div', '');
      layer.id = 'dice-rolls';
      layer.setAttribute('role', 'status');
      document.body.append(layer);
    }
    const roll = make('div', 'dice-roll');
    const who = make('p', '');
    const source = e.source && model.objects.get(e.source.ref) as CardView | undefined;
    const name = (model.objects.get(e.player.ref) as PlayerView | undefined)?.Name ?? '';
    const card = source && stateOf(model, source).Name;
    who.textContent = card ? t('lblWebDiceRolledFor', name, card) : t('lblWebDiceRolled', name);
    const dice = make('div', 'roll-row');
    const die = (value: number, cls: string) => {
      const el = make('span', cls);
      el.textContent = String(value);
      el.dataset.sides = `d${e.sides}`;
      return el;
    };
    dice.append(...e.results.slice(0, DICE_SHOWN).map(n => die(n, n === e.sides ? 'rolled best' : 'rolled')), ...e.ignored.slice(0, 4).map(n => die(n, 'rolled ignored')));
    if (e.results.length > DICE_SHOWN) dice.append(t('lblWebDiceMore', e.results.length - DICE_SHOWN));
    if (e.results.length > 1) {
      const sum = make('b', 'dice-sum');
      sum.textContent = `= ${e.results.reduce((a, b) => a + b, 0)}`;
      dice.append(sum);
    }
    roll.append(who, dice);
    layer.append(roll);
    while (layer.childElementCount > ROLLS_SHOWN) layer.firstElementChild?.remove();
    setTimeout(() => roll.remove(), SHOWN_MS);
  }
}

export function clearDice(): void {
  document.getElementById('dice-rolls')?.remove();
}
