// In combat, each creature that dealt damage lunges at what it hit and springs back

import type { GameEvent } from '../protocol';
import { reducedMotion } from '../dom';

const LUNGE_MS = 420;
/** Attackers go one after another, this far apart, but a wide attack does not take longer than STAGGER_MAX in all. */
const STAGGER_MS = 70;
const STAGGER_MAX = 420;
/** How much of the way to its target a creature goes. It stops short, so the target and the number on it stay in view. */
const REACH = 0.72;

const onBoard = (key: number): HTMLElement | null => document.querySelector<HTMLElement>(`.battlefield .card[data-key="${key}"]`);

/** Runs after the board is drawn. A creature that died in the same step has left the board, and does not lunge. */
export function strike(events: readonly GameEvent[]): void {
  if (reducedMotion()) return;
  const hits = new Map<HTMLElement, HTMLElement>();
  for (const e of events) {
    if ((e.kind !== 'playerDamaged' || !e.combat) && e.kind !== 'cardDamaged') continue;
    const from = e.source && onBoard(e.source.ref);
    // Damage to a card does not say whether it is combat damage, so only an attacker or a blocker lunges for it
    if (!from || !from.matches('.attacking, .blocking')) continue;
    const to = e.kind === 'playerDamaged' ? document.querySelector<HTMLElement>(`.seat[data-player="${e.player.ref}"] .avatar`) : onBoard(e.card.ref);
    // A creature that tramples or was blocked twice goes for the first thing it hit
    if (to && !hits.has(from)) hits.set(from, to);
  }
  const gap = Math.min(STAGGER_MS, STAGGER_MAX / Math.max(1, hits.size));
  let n = 0;
  for (const [from, to] of hits) {
    const a = from.getBoundingClientRect();
    const b = to.getBoundingClientRect();
    if (!a.width || !b.width) continue;
    const x = (b.left + b.width / 2 - a.left - a.width / 2) * REACH;
    const y = (b.top + b.height / 2 - a.top - a.height / 2) * REACH;
    const slot = from.closest<HTMLElement>('.slot');
    const seat = from.closest<HTMLElement>('.seat');
    slot?.classList.add('striking');
    seat?.classList.add('striking');
    const run = from.animate([
      { translate: '0px 0px', easing: 'cubic-bezier(.6,-.3,.9,.6)' },
      { translate: `${x}px ${y}px`, offset: 0.4, easing: 'cubic-bezier(.2,.7,.3,1)' },
      { translate: '0px 0px' },
    ], { duration: LUNGE_MS, delay: gap * n++ });
    const done = () => {
      slot?.classList.remove('striking');
      if (!seat?.querySelector('.slot.striking')) seat?.classList.remove('striking');
    };
    run.finished.then(done, done);
  }
}
