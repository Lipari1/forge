// The line beside the phase pill: whose step it is, and what is happening in it

import { byId, make, playOnce, q } from '../dom';
import { deref, game, me, players, takesTurn, type Model } from '../model';
import type { CardView, GameView, PhaseType, PlayerView } from '../protocol';
import { t, type TextKey } from '../text';
import { stepName } from './phasebar';

const ABOUT: Partial<Record<PhaseType, TextKey>> = {
  UNTAP: 'lblWebStepUntap', UPKEEP: 'lblWebStepUpkeep', DRAW: 'lblWebStepDraw', MAIN1: 'lblWebStepMain', COMBAT_BEGIN: 'lblWebStepBeginCombat',
  COMBAT_DECLARE_ATTACKERS: 'lblWebStepAttackers', COMBAT_DECLARE_BLOCKERS: 'lblWebStepBlockers', COMBAT_FIRST_STRIKE_DAMAGE: 'lblWebStepFirstStrike',
  COMBAT_DAMAGE: 'lblWebStepDamage', COMBAT_END: 'lblWebStepEndCombat', MAIN2: 'lblWebStepMain', END_OF_TURN: 'lblWebStepEnd', CLEANUP: 'lblWebStepCleanup',
};

/** In combat, the numbers say more than what the step is for. */
function combatDetail(model: Model, g: GameView): string {
  const attacked = new Map<string, number>();
  let all = 0;
  let blocked = 0;
  for (const band of g.CombatView ?? []) {
    const n = (band.attackers ?? []).filter(r => r).length;
    const target = deref(model, band.defender) as CardView | PlayerView | undefined;
    const owner = target && (players(model).find(p => p.$key === target.$key) ?? deref(model, (target as CardView).Controller) as PlayerView | undefined);
    const name = !owner ? '?' : owner.$key === me(model)?.$key ? t('lblWebStepYou') : owner.Name ?? '?';
    attacked.set(name, (attacked.get(name) ?? 0) + n);
    all += n;
    if ([...band.blockers ?? [], ...band.plannedBlockers ?? []].some(r => r)) blocked += n;
  }
  if (!all) return '';
  if (g.Phase === 'COMBAT_DECLARE_ATTACKERS') return [...attacked].map(([name, n]) => t('lblWebStepAttacks', n, name)).join(' · ');
  if (g.Phase === 'COMBAT_DECLARE_BLOCKERS') return t('lblWebStepBlocked', blocked, all);
  return '';
}

export function renderStepNote(model: Model, g: GameView): void {
  const strip = byId('phase-strip');
  let note = strip.querySelector<HTMLElement>('.step-note');
  if (!note) {
    note = make('div', 'step-note');
    note.setAttribute('role', 'status');
    note.innerHTML = '<b></b><span></span>';
    strip.append(note);
  }
  const active = deref(model, g.PlayerTurn);
  note.hidden = !g.Turn || !active || !g.Phase;
  if (note.hidden || !g.Phase) return;
  const who = takesTurn(me(model), g.PlayerTurn) ? t('lblWebPhaseYourTurn') : active?.Name ?? '';
  q(note, 'b').textContent = t('lblWebStepTitle', who, stepName(g.Phase));
  const about = ABOUT[g.Phase];
  q(note, 'span').textContent = combatDetail(model, g) || (about ? t(about) : '');
  const step = `${g.Turn}/${g.Phase}`;
  if (note.dataset.step !== step) {
    note.dataset.step = step;
    playOnce(note, 'new');
  }
}
