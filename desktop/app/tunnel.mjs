// The public address: a free Cloudflare quick tunnel to the portal. Cloudflare gives it a new random name each time it starts.

import { spawn } from 'node:child_process';
import { reach } from './reach.mjs';

const TIMES = { first: 5000, retry: 5000, check: 30_000, wait: 3000, register: 45_000, refused: 120_000 };
/** An address is given up after this many checks in a row find it dead. A new one takes some time to work everywhere. */
const DEAD = { fresh: 24, used: 3 };
/** Without an answer either way for this many checks, a new address is given to the host as it is. */
const UNSURE = 4;

/** Why there is no address, in words for the host, from what cloudflared last wrote. */
export function reasonOf(text) {
  if (/429|Too Many Requests|\b1015\b/i.test(text)) return 'Cloudflare refuses new links from your connection for now. Leave the app open: it tries again every two minutes.';
  if (/no such host|dial tcp|i\/o timeout|failed to request quick tunnel/i.test(text) && !/trycloudflare\.com/.test(text.replaceAll('api.trycloudflare.com', ''))) {
    return 'Cloudflare cannot be reached. Check your internet connection, VPN, firewall and antivirus.';
  }
  if (/7844|failed to dial|Unable to establish connection|failed to serve/i.test(text)) return 'A firewall, VPN or router blocks the connection to Cloudflare. Trying another way…';
  return 'The link could not be opened. Trying again…';
}

/**
 * Keeps a tunnel open to port. report is told the address once guests can use it, and null when it is lost.
 * log.say is told what is going on while there is no address, and log.line gets everything cloudflared writes. Returns a function that stops it.
 */
export function openTunnel(program, port, report, log = {}, probe = reach, times = TIMES) {
  const say = text => { log.line?.(text); log.say?.(text); };
  let child = null;
  let timer = null;
  let checks = null;
  let stopped = false;
  let failures = 0;
  let attempts = 0;

  const start = () => {
    let url = null;
    let registered = false;
    let online = false;
    let over = false;
    let text = '';
    let dead = 0;
    let unsure = 0;
    // By default cloudflared uses UDP, which some networks block or lose. Every other attempt uses TCP
    const protocol = attempts++ % 2 ? ['--protocol', 'http2'] : [];
    const mine = child = spawn(program, ['tunnel', '--no-autoupdate', ...protocol, '--url', `http://127.0.0.1:${port}`], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });

    const ended = why => {
      if (over || stopped) return;
      over = true;
      clearTimeout(checks);
      mine.kill();
      report(null);
      say(typeof why === 'string' ? why : reasonOf(text));
      // It waits longer after each failure, because Cloudflare refuses a computer that asks too often
      const refused = /429|Too Many Requests|\b1015\b/i.test(text);
      timer = setTimeout(start, refused ? times.refused : Math.min(60_000, times.wait * 2 ** failures++));
    };

    // cloudflared keeps running when its address has died, for example after the computer slept, so the address itself is checked
    const check = async () => {
      const state = await probe(url);
      if (over || stopped) return;
      dead = state === 'down' ? dead + 1 : 0;
      unsure = state === 'unknown' ? unsure + 1 : 0;
      if (dead >= (online ? DEAD.used : DEAD.fresh)) {
        ended(online ? 'The link stopped working. Getting a new one…' : 'Cloudflare gave a link that does not work. Getting another…');
        return;
      }
      log.line?.(`${url} is ${state}`);
      if (!online && state === 'down' && dead === 4) log.say?.('Waiting for Cloudflare to publish your link. This can take two minutes…');
      if (!online && (state === 'up' || unsure >= UNSURE)) {
        online = true;
        failures = 0;
        report(url);
      }
      checks = setTimeout(check, online && !dead ? times.check : times.retry);
    };

    checks = setTimeout(() => ended(), times.register);
    child.stderr.on('data', chunk => {
      log.line?.(String(chunk).trimEnd());
      if (registered) return;
      text = (text + chunk).slice(-8192);
      url ??= text.match(/https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/)?.[0] ?? null;
      if (url && text.includes('Registered tunnel connection')) {
        registered = true;
        clearTimeout(checks);
        // Not at once: a name that is looked up before it exists is remembered as missing
        checks = setTimeout(check, times.first);
      }
    });
    child.once('error', e => ended(`Windows could not start the link program (${e.code}). Your antivirus may have removed it.`));
    // 'close' and not 'exit', which can come before the last words that say why
    child.once('close', () => ended());
  };
  start();

  return () => {
    stopped = true;
    clearTimeout(timer);
    clearTimeout(checks);
    child?.kill();
  };
}
