// Going back in the turn, if everyone agrees: the list of what can be taken back, the question to the others, and who is waited for

import { useEffect, useState } from 'preact/hooks';
import type { Actions } from '../actions';
import { deref, me, players, type Model } from '../model';
import type { PlayerView, Ref } from '../protocol';
import { t } from '../text';
import { changeUi, ui } from '../ui';
import { Backdrop } from '../dialog';

/** The log names a card with its id, as in "Shock (51)", which means nothing here. */
const clean = (line: string): string => line.replace(/ \(\d+\)/g, '');

const nameOf = (model: Model, ref: Ref | null | undefined): string => (deref(model, ref) as PlayerView | undefined)?.Name ?? '';

/** This turn's actions, newest first. Picking one picks everything after it too. */
export function TakeBackDialog({ model, actions }: { model: Model; actions: Actions }) {
  const [picked, setPicked] = useState<number | null>(null);
  useEffect(() => {
    model.takeBackSteps = null;
    actions.takeBack('LIST');
  }, []);
  const close = () => changeUi(u => { u.takeBack = false; });
  const steps = model.takeBackSteps;
  const last = steps?.findIndex(s => s.id === picked) ?? -1;
  const asksSomeone = players(model).some(p => p.$key !== me(model)?.$key && !p.IsAI && !p.HasLost);
  return (
    <Backdrop dismiss={close} escape>
      <div class="dialog take-back" role="dialog" aria-label={t('lblWebBackTitle')}>
        <h3>{t('lblWebBackTitle')}</h3>
        {steps && !steps.length ? <p class="hint">{t('lblWebBackEmpty')}</p> : <>
          <p class="hint">{asksSomeone ? t('lblWebBackHint', 30) : t('lblWebBackHintAlone')}</p>
          <ol class="back-steps" role="listbox">
            {steps?.map((s, i) => (
              <li key={s.id} role="option" aria-selected={s.id === picked}>
                <button type="button" class={i <= last ? 'back-step undone' : 'back-step'} onClick={() => setPicked(s.id)}>
                  {s.actions.map(a => <span>{clean(a)}</span>)}
                  {s.revealed && <small>{t('lblWebBackRevealed')}</small>}
                </button>
              </li>
            ))}
          </ol>
        </>}
        <div class="actions">
          <button onClick={close}>{t('lblCancel')}</button>
          <button class="primary" disabled={last < 0 || !!model.takeBack} onClick={() => {
            if (picked !== null) actions.takeBack('REQUEST', picked);
            close();
          }}>{t('lblWebBackAsk')}</button>
        </div>
      </div>
    </Backdrop>
  );
}

/** Another player's request, which this player has to answer, or a line that says who still has to. */
export function TakeBackVote({ model, actions }: { model: Model; actions: Actions }) {
  const ask = model.takeBack;
  if (!ask) return null;
  if (!ask.waitingOnMe) {
    return <div class="back-waiting" role="status">{t(ask.claim ? 'lblWebComboWaiting' : 'lblWebBackWaiting', ask.waitingFor.map(r => nameOf(model, r)).join(', '))}</div>;
  }
  if (ask.claim) {
    const who = nameOf(model, ask.asker);
    return (
      <Backdrop>
        <div class="dialog take-back" role="alertdialog" aria-label={t('lblWebComboAsks', who)}>
          <h3>{t('lblWebComboAsks', who)}</h3>
          <p class="hint">{t('lblWebComboAsksText', who)}</p>
          <div class="back-time" style={{ '--time': `${ask.seconds}s` }} />
          <div class="actions">
            <button onClick={() => actions.takeBack('DECLINE')}>{t('lblWebComboPlayOn')}</button>
            <button class="primary" onClick={() => actions.takeBack('ACCEPT')}>{t('lblConcede')}</button>
          </div>
        </div>
      </Backdrop>
    );
  }
  return (
    <Backdrop>
      <div class="dialog take-back" role="alertdialog" aria-label={t('lblWebBackAsks', nameOf(model, ask.asker))}>
        <h3>{t('lblWebBackAsks', nameOf(model, ask.asker))}</h3>
        <p class="hint">{t('lblWebBackUndoes')}</p>
        <ol class="back-steps">{ask.undone.map(a => <li class="back-step undone">{clean(a)}</li>)}</ol>
        {ask.revealed && <p class="back-warn">{t('lblWebBackWarn')}</p>}
        <p class="hint">{t('lblWebBackAllMust')}</p>
        <div class="back-time" style={{ '--time': `${ask.seconds}s` }} />
        <div class="actions">
          <button onClick={() => actions.takeBack('DECLINE')}>{t('lblDecline')}</button>
          <button class="primary" onClick={() => actions.takeBack('ACCEPT')}>{t('lblWebBackAgree')}</button>
        </div>
      </div>
    </Backdrop>
  );
}

/** Confirms before the table is asked to concede to an infinite combo. Against computer players only, it wins at once. */
export function ComboQuestion({ model, actions }: { model: Model; actions: Actions }) {
  const close = () => changeUi(u => { u.comboAsk = false; });
  const asksSomeone = players(model).some(p => p.$key !== me(model)?.$key && !p.IsAI && !p.HasLost);
  return (
    <Backdrop dismiss={close} escape>
      <div class="dialog take-back" role="dialog" aria-label={t('lblWebComboTitle')}>
        <h3>{t('lblWebComboTitle')}</h3>
        <p class="hint">{asksSomeone ? t('lblWebComboText', 30) : t('lblWebComboTextAlone')}</p>
        <div class="actions">
          <button onClick={close}>{t('lblCancel')}</button>
          <button class="primary" onClick={() => { close(); actions.takeBack('CLAIM_WIN'); }}>{t(asksSomeone ? 'lblWebComboAsk' : 'lblWebComboWin')}</button>
        </div>
      </div>
    </Backdrop>
  );
}

export const openTakeBack = (): void => { if (!ui.takeBack) changeUi(u => { u.takeBack = true; }); };
