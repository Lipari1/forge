// The public address: a free Cloudflare quick tunnel to the portal. Cloudflare gives it a new random name each time it starts.

import { spawn } from 'node:child_process';

/** Keeps a tunnel open to port. report is told the address once guests can use it, and null when it is lost. Returns a function that stops it. */
export function openTunnel(program, port, report) {
  let child = null;
  let timer = null;
  let stopped = false;
  let failures = 0;

  const start = () => {
    let url = null;
    let online = false;
    let text = '';
    child = spawn(program, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    child.stderr.on('data', chunk => {
      if (online) return;
      text = (text + chunk).slice(-8192);
      url ??= text.match(/https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/)?.[0] ?? null;
      if (url && text.includes('Registered tunnel connection')) {
        online = true;
        failures = 0;
        report(url);
      }
    });
    let over = false;
    const ended = () => {
      if (over || stopped) return;
      over = true;
      report(null);
      // It waits longer after each failure, up to a minute, because Cloudflare refuses a computer that asks too often
      timer = setTimeout(start, Math.min(60_000, 3000 * 2 ** failures++));
    };
    child.once('error', ended);
    child.once('exit', ended);
  };
  start();

  return () => {
    stopped = true;
    clearTimeout(timer);
    child?.kill();
  };
}
