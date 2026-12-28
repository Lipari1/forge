import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { openTunnel, reasonOf } from '../app/tunnel.mjs';

// Stands in for cloudflared: it gives a new address each time, and keeps running
const program = path.join(mkdtempSync(path.join(tmpdir(), 'tunnel-')), 'fake');
writeFileSync(program, '#!/bin/sh\necho "https://name-$$.trycloudflare.com" >&2\necho "Registered tunnel connection" >&2\nexec sleep 30\n');
chmodSync(program, 0o755);
const TIMES = { first: 5, retry: 5, check: 5, wait: 5, register: 150, refused: 60_000 };

/** Runs a tunnel whose checks answer as state says, and collects what is reported. */
async function run(state, ms) {
  const told = [];
  const seen = [];
  const stop = openTunnel(program, 1, url => told.push(url), {}, async url => {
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

const fake = lines => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'tunnel-')), 'fake');
  writeFileSync(file, `#!/bin/sh\n${lines}\n`);
  chmodSync(file, 0o755);
  return file;
};

test('a tunnel that never connects is tried again over TCP, and the reason is told', async () => {
  const said = [];
  const written = [];
  const program2 = fake('echo "args $*" >&2\necho "failed to dial to edge with quic: port 7844" >&2\nexec sleep 30');
  const stop = openTunnel(program2, 1, () => {}, { say: t => said.push(t), line: t => written.push(t) }, async () => 'up', TIMES);
  await new Promise(r => setTimeout(r, 500));
  stop();
  assert.match(said[0], /firewall/);
  assert.ok(written.some(l => l.includes('--protocol http2')));
});

test('when Cloudflare refuses, it is not asked again at once', async () => {
  const said = [];
  const stop = openTunnel(fake('echo "failed to unmarshal quick Tunnel: error code: 1015" >&2\nexit 1'), 1, () => {}, { say: t => said.push(t) }, async () => 'up', TIMES);
  await new Promise(r => setTimeout(r, 400));
  stop();
  assert.equal(said.length, 1);
  assert.match(said[0], /refuses/);
});

test('reasons', () => {
  assert.match(reasonOf('failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel": dial tcp: lookup api.trycloudflare.com: no such host'), /internet/);
  assert.match(reasonOf(''), /Trying again/);
});
