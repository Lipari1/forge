import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { openTunnel } from '../app/tunnel.mjs';

// Stands in for cloudflared: it gives a new address each time, and keeps running
const program = path.join(mkdtempSync(path.join(tmpdir(), 'tunnel-')), 'fake');
writeFileSync(program, '#!/bin/sh\necho "https://name-$$.trycloudflare.com" >&2\necho "Registered tunnel connection" >&2\nexec sleep 30\n');
chmodSync(program, 0o755);
const TIMES = { first: 5, retry: 5, check: 5, wait: 5 };

/** Runs a tunnel whose checks answer as state says, and collects what is reported. */
async function run(state, ms) {
  const told = [];
  const seen = [];
  const stop = openTunnel(program, 1, url => told.push(url), async url => {
    if (!seen.includes(url)) seen.push(url);
    return state(seen.indexOf(url), told);
  }, TIMES);
  await new Promise(r => setTimeout(r, ms));
  stop();
  return { told, seen };
}

test('an address is announced only once it works', async () => {
  let asked = 0;
  const { told } = await run((n, soFar) => { if (++asked <= 5) assert.equal(soFar.length, 0); return asked > 5 ? 'up' : 'down'; }, 400);
  assert.equal(told.length, 1);
});

test('an address that dies is withdrawn and replaced', async () => {
  let asked = 0;
  const { told, seen } = await run(n => (n === 0 && ++asked > 3 ? 'down' : 'up'), 800);
  assert.deepEqual(told, [seen[0], null, seen[1]]);
});

test('a lost internet connection does not throw the address away', async () => {
  let asked = 0;
  const { told } = await run(() => (++asked > 3 ? 'unknown' : 'up'), 400);
  assert.equal(told.length, 1);
});

test('when the check itself is blocked, the address is still announced', async () => {
  assert.equal((await run(() => 'unknown', 400)).told.length, 1);
});
