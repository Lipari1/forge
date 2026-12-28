import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { openFunnel } from '../app/funnel.mjs';

const TIMES = { state: 20, first: 5, retry: 5, check: 5, wait: 20 };
const URL_LINES = 'echo "Available on the internet:"; echo; echo "https://pc.tail1234.ts.net/"; echo "|-- proxy http://127.0.0.1:1"';

/** Stands in for tailscale: status answers with the lines of states in turn, and funnel runs the given script. */
async function run(states, funnel, probe, ms = 700) {
  const dir = mkdtempSync(path.join(tmpdir(), 'funnel-'));
  const program = path.join(dir, 'tailscale');
  writeFileSync(path.join(dir, 'states'), `${states.join('\n')}\n`);
  writeFileSync(program, `#!/bin/bash
if [ "$1" = status ]; then s=$(head -1 ${dir}/states); [ $(wc -l < ${dir}/states) -gt 1 ] && sed -i 1d ${dir}/states; echo "{\\"BackendState\\":\\"$s\\"}"; exit; fi
echo "args $*" >&2
${funnel}
`);
  chmodSync(program, 0o755);
  const seen = { told: [], said: [], asked: [], lines: [] };
  const stop = openFunnel(program, 8421, u => seen.told.push(u), { say: t => seen.said.push(t), ask: p => seen.asked.push(p), line: t => seen.lines.push(t) }, probe, TIMES);
  await new Promise(r => { setTimeout(r, ms); });
  stop();
  return seen;
}

test('it waits for the host to sign in, then gives the fixed address', async () => {
  const { told, said, lines } = await run(['NeedsLogin', 'Running'], `${URL_LINES}; exec sleep 30`, async () => 'up');
  assert.deepEqual(told, ['https://pc.tail1234.ts.net']);
  assert.match(said[0], /Sign in/);
  assert.ok(lines.some(l => l.includes('args funnel 8421')));
});

test('the page that allows Funnel is offered, and only one of Tailscale', async () => {
  const { told, asked } = await run(['Running'],
    `echo "Funnel is not enabled on your tailnet."; echo "To enable, visit:"; echo "   https://login.tailscale.com/f/funnel?node=abc"; sleep 0.2; echo "Success."; ${URL_LINES}; exec sleep 30`, async () => 'up');
  assert.deepEqual(asked, ['https://login.tailscale.com/f/funnel?node=abc', null]);
  assert.equal(told.length, 1);
});

test('an address that is still being set up is announced once it works', async () => {
  let n = 0;
  const { told, said } = await run(['Running'], `${URL_LINES}; exec sleep 30`, async () => (++n > 10 ? 'up' : 'down'));
  assert.equal(told.length, 1);
  assert.ok(said.some(t => t.includes('ten minutes')));
});

test('a refusal is told, and tried again', async () => {
  const { told, said } = await run(['Running'], 'echo "error: foreground listener already exists for port 443" >&2; exit 1', async () => 'up');
  assert.ok(said.filter(t => t.includes('already uses')).length > 1);
  assert.ok(told.every(t => t === null));
});

test('when the program does not wait for the permission, the page stays on offer', async () => {
  const { asked, said } = await run(['Running'], 'echo "To enable, visit: https://login.tailscale.com/f/funnel"; exit 0', async () => 'up');
  assert.ok(asked.length > 1 && asked.every(p => p));
  assert.ok(said.slice(1).every(t => t.includes('allow Funnel')));
});
