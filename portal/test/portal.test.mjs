import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createPortal, settings } from '../server.mjs';

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-table.mjs');
let portal, origin, dataDir;

async function start(extra = {}) {
  dataDir = mkdtempSync(path.join(tmpdir(), 'portal-'));
  portal = createPortal({ ...settings(), dataDir, maxTables: 2, emptyMs: 60_000, command: t => [process.execPath, FAKE, String(t.port), t.id], ...extra });
  await new Promise(r => portal.server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${portal.server.address().port}`;
}

beforeEach(() => start());
afterEach(() => { portal.stop(); rmSync(dataDir, { recursive: true, force: true }); });

/** A browser: it keeps its cookies and does not follow redirects. */
function browser() {
  const jar = {};
  const cookie = () => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
  return {
    jar, cookie,
    async ask(url, options = {}) {
      const res = await fetch(origin + url, { redirect: 'manual', ...options, headers: { cookie: cookie(), origin, ...options.headers } });
      for (const c of res.headers.getSetCookie()) {
        const [, name, value] = c.match(/^([^=]+)=([^;]*)/);
        if (c.includes('Max-Age=0;')) delete jar[name]; else jar[name] = value;
      }
      return res;
    },
    open(name = 'Test', isPublic = true) {
      return this.ask('/api/tables', { method: 'POST', body: JSON.stringify({ name, public: isPublic }) });
    },
    /** Opens the game's socket and resolves to the status and the socket. */
    socket(from = origin) {
      return new Promise((resolve, reject) => {
        const req = http.get(`${origin}/ws`, { headers: { cookie: cookie(), origin: from, connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-key': 'eA==', 'sec-websocket-version': '13' } });
        req.on('upgrade', (res, socket) => { socket.on('error', () => {}); resolve({ status: 101, socket }); });
        req.on('response', res => { res.resume(); resolve({ status: res.statusCode }); });
        req.on('error', reject);
      });
    },
  };
}

async function until(check, what) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await new Promise(r => setTimeout(r, 30));
  }
  assert.fail(`timeout: ${what}`);
}
const visitor = async () => { const b = browser(); await b.ask('/'); return b; };
const ready = id => until(() => portal.tables.get(id)?.state === 'ready', 'table ready');

test('the opener enters first, and a guest once the host is seated', async () => {
  const [alice, bruno] = [await visitor(), await visitor()];
  const { table } = await (await alice.open()).json();
  await ready(table.id);
  assert.equal((await bruno.ask(`/t/${table.id}`)).status, 200);
  assert.equal(bruno.jar.salon, undefined);

  assert.equal((await alice.ask(`/t/${table.id}`)).status, 302);
  const { status, socket } = await alice.socket();
  assert.equal(status, 101);
  await until(() => portal.tables.get(table.id).hosted, 'host seated');
  assert.equal((await bruno.ask(`/t/${table.id}`)).status, 302);
  socket.destroy();
});

test('each browser reaches its own table, without the token or the profile leaking', async () => {
  const [alice, carla] = [await visitor(), await visitor()];
  for (const b of [alice, carla]) {
    const { table } = await (await b.open()).json();
    await ready(table.id);
    await b.ask(`/t/${table.id}`);
    const res = await b.ask('/js/app.js?x=1');
    const seen = await res.json();
    assert.equal(seen.table, table.id);
    assert.equal(seen.url, '/js/app.js?x=1');
    assert.equal(seen.headers.cookie, 'forge_token=abc123');
    assert.ok(seen.headers['x-forwarded-for']);
    assert.deepEqual(res.headers.getSetCookie(), []);
  }
});

test('limits: one table per player, and no more than the maximum', async () => {
  const [a, b, c] = [await visitor(), await visitor(), await visitor()];
  const both = await Promise.all([a.open(), a.open()]);
  assert.deepEqual(both.map(r => r.status).sort(), [201, 409]);
  assert.equal((await b.open()).status, 201);
  assert.equal((await c.open()).status, 503);
});

test('a private table is listed only for its opener', async () => {
  const [a, b] = [await visitor(), await visitor()];
  await a.open('Secret', false);
  assert.equal((await (await a.ask('/api/tables')).json()).tables.length, 1);
  assert.equal((await (await b.ask('/api/tables')).json()).tables.length, 0);
});

test('other sites and other players cannot open, close or connect', async () => {
  const [a, b] = [await visitor(), await visitor()];
  assert.equal((await a.ask('/api/tables', { method: 'POST', body: '{"name":"x"}', headers: { origin: 'https://evil.example' } })).status, 403);
  const { table } = await (await a.open()).json();
  await ready(table.id);
  assert.equal((await b.ask(`/api/tables/${table.id}`, { method: 'DELETE' })).status, 403);
  await a.ask(`/t/${table.id}`);
  assert.equal((await a.socket('https://evil.example')).status, 403);
  assert.equal((await a.ask(`/api/tables/${table.id}`, { method: 'DELETE' })).status, 200);
  await until(() => !portal.tables.has(table.id), 'table closed');
});

test('an empty table closes, and its players are sent back to the list', async () => {
  portal.stop();
  rmSync(dataDir, { recursive: true, force: true });
  await start({ emptyMs: 300 });
  const a = await visitor();
  const { table } = await (await a.open()).json();
  await ready(table.id);
  await a.ask(`/t/${table.id}`);
  const { socket } = await a.socket();
  await new Promise(r => setTimeout(r, 600));
  assert.ok(portal.tables.has(table.id), 'closed while someone was connected');
  socket.destroy();
  await until(() => !portal.tables.has(table.id), 'table closed');
  const res = await a.ask('/');
  assert.match(await res.text(), /Salons Commander/);
  assert.equal(a.jar.salon, undefined);
});
