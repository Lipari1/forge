// A public address that never changes: Tailscale Funnel, run by the Tailscale program that the host installed and signed in to.
// The traffic is encrypted up to this computer, so Tailscale does not see it. The address closes when this process ends.

import { execFile, spawn } from 'node:child_process';
import { reach } from './reach.mjs';

const TIMES = { state: 5000, first: 3000, retry: 10_000, check: 30_000, wait: 5000 };
/** The first time, the name can take ten minutes to exist everywhere. It never changes, so it is then shown even if a check still misses it. */
const PATIENCE = 90;
const UNSURE = 4;
const LOST = 6;

const PAGE = /https:\/\/login\.tailscale\.com\/\S+/;

/** What the host has to do before Tailscale can open an address, by the state that Tailscale is in. */
const TODO = {
  NeedsLogin: 'Sign in to Tailscale: click its icon near the clock, then "Log in".',
  NeedsMachineAuth: 'Tailscale waits for you to approve this computer, on login.tailscale.com.',
  Stopped: 'Tailscale is off. Click its icon near the clock, then "Connect".',
};

/** Reads what the funnel command says about a refusal. */
export function refusalOf(text) {
  if (/already/i.test(text) && /port|listener|serve|foreground/i.test(text)) return 'Tailscale already uses its public port for something else on this computer.';
  if (/not (available|allowed)|no permission|denied/i.test(text)) return 'Tailscale does not allow Funnel for this account.';
  return 'Tailscale could not open the link. Trying again…';
}

const stateOf = program => new Promise(done => {
  execFile(program, ['status', '--json', '--peers=false'], { windowsHide: true, timeout: 10_000 }, (e, out) => {
    try { done(JSON.parse(out).BackendState); } catch { done(null); }
  });
});

/**
 * Keeps the address open for port. report is told the address once guests can use it, and null when it is lost. log.say and log.line are as for
 * openTunnel, and log.ask is told a page of Tailscale's on which the host must allow Funnel, once, or null when that is done.
 * Returns a function that stops it.
 */
export function openFunnel(program, port, report, log = {}, probe = url => reach(url, false), times = TIMES) {
  let child = null;
  let timer = null;
  let stopped = false;
  let allowing = false;
  const say = text => { log.line?.(text); log.say?.(text); };

  const start = async () => {
    const state = await stateOf(program);
    if (stopped) return;
    if (state !== 'Running') {
      log.line?.(`Tailscale is ${state}`);
      log.say?.(TODO[state] ?? 'Waiting for Tailscale to start. Open it from the Start menu if this lasts.');
      timer = setTimeout(start, times.state);
      return;
    }
    if (!allowing) log.say?.('Opening your fixed link…');
    let url = null;
    let online = false;
    let over = false;
    let text = '';
    let down = 0;
    let unsure = 0;
    let last = null;
    const mine = child = spawn(program, ['funnel', String(port)], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });

    const ended = why => {
      if (over || stopped) return;
      over = true;
      clearTimeout(timer);
      mine.kill();
      report(null);
      // Without the host's permission the program can end at once. The page stays on offer until a later try succeeds
      if (!url && PAGE.test(text)) log.line?.('Waiting for the host to allow Funnel.');
      else {
        log.ask?.(null);
        say(typeof why === 'string' ? why : refusalOf(text));
      }
      timer = setTimeout(start, times.wait);
    };

    const check = async () => {
      const seen = await probe(url);
      if (over || stopped) return;
      if (seen !== last) log.line?.(`${url} is ${seen}`);
      last = seen;
      down = seen === 'down' ? down + 1 : 0;
      unsure = seen === 'unknown' ? unsure + 1 : 0;
      if (online && down >= LOST) return ended('The link stopped working. Opening it again…');
      if (!online && down === 1) log.say?.('Setting up your fixed link. The first time can take ten minutes…');
      if (!online && (seen === 'up' || unsure >= UNSURE || down >= PATIENCE)) {
        online = true;
        down = 0;
        report(url);
      }
      timer = setTimeout(check, online && !down ? times.check : times.retry);
    };

    const heard = chunk => {
      text = (text + chunk).slice(-8192);
      log.line?.(String(chunk).trimEnd());
      if (url) return;
      const page = text.match(PAGE)?.[0];
      url = text.match(/Available on the internet:\s+(https:\/\/[a-z0-9.-]+\.ts\.net)/)?.[1] ?? null;
      if (url) {
        allowing = false;
        log.ask?.(null);
        log.say?.('Checking your fixed link…');
        timer = setTimeout(check, times.first);
      } else if (page) {
        allowing = true;
        log.ask?.(page);
        log.say?.('One last step: allow Funnel on Tailscale\'s page.');
      }
    };
    child.stdout.on('data', heard);
    child.stderr.on('data', heard);
    child.once('error', ended);
    child.once('close', () => ended());
  };
  start();

  return () => {
    stopped = true;
    clearTimeout(timer);
    child?.kill();
  };
}
