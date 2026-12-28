// The public address: a free Cloudflare quick tunnel to the portal. Cloudflare gives it a new random name each time it starts.

import { spawn } from 'node:child_process';
import { reach } from './reach.mjs';

const TIMES = { first: 5000, retry: 5000, check: 30_000, wait: 3000 };
/** An address is given up after this many checks in a row find it dead. A new one takes some time to work everywhere. */
const DEAD = { fresh: 15, used: 3 };
/** Without an answer either way for this many checks, a new address is given to the host as it is. */
const UNSURE = 4;

/**
 * Keeps a tunnel open to port. report is told the address once guests can use it, and null when it is lost.
 * Returns a function that stops it.
 */
export function openTunnel(program, port, report, probe = reach, times = TIMES) {
  let child = null;
  let timer = null;
  let checks = null;
  let stopped = false;
  let failures = 0;

  const start = () => {
    let url = null;
    let registered = false;
    let online = false;
    let over = false;
    let text = '';
    let dead = 0;
    let unsure = 0;
    const mine = child = spawn(program, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });

    const ended = () => {
      if (over || stopped) return;
      over = true;
      clearTimeout(checks);
      mine.kill();
      report(null);
      // It waits longer after each failure, up to a minute, because Cloudflare refuses a computer that asks too often
      timer = setTimeout(start, Math.min(60_000, times.wait * 2 ** failures++));
    };

    // cloudflared keeps running when its address has died, for example after the computer slept, so the address itself is checked
    const check = async () => {
      const state = await probe(url);
      if (over || stopped) return;
      dead = state === 'down' ? dead + 1 : 0;
      unsure = state === 'unknown' ? unsure + 1 : 0;
      if (dead >= (online ? DEAD.used : DEAD.fresh)) {
        console.log(`The address ${url} no longer works. Asking for another.`);
        ended();
        return;
      }
      if (!online && (state === 'up' || unsure >= UNSURE)) {
        online = true;
        failures = 0;
        report(url);
      }
      checks = setTimeout(check, online && !dead ? times.check : times.retry);
    };

    child.stderr.on('data', chunk => {
      if (registered) return;
      text = (text + chunk).slice(-8192);
      url ??= text.match(/https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/)?.[0] ?? null;
      if (url && text.includes('Registered tunnel connection')) {
        registered = true;
        // Not at once: a name that is looked up before it exists is remembered as missing
        checks = setTimeout(check, times.first);
      }
    });
    child.once('error', ended);
    child.once('exit', ended);
  };
  start();

  return () => {
    stopped = true;
    clearTimeout(timer);
    clearTimeout(checks);
    child?.kill();
  };
}
