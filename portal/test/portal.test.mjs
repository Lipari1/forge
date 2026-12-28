import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import net from 'node:net';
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
const post = (b, address, body, headers) => b.ask(address, { method: 'POST', body: JSON.stringify(body), headers });
const PASSWORD = 'correct horse';
let count = 0;
/** A browser with an account. The first one made is the owner's. */
const visitor = async (name = `Player ${++count}`) => {
  const b = browser();
  b.name = name;
  const res = await post(b, '/api/register', { name, password: PASSWORD, code: portal.accounts.invite });
  assert.equal(res.status, 201, await res.text());
  return b;
};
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
  const [, a, b] = [await visitor(), await visitor(), await visitor()];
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
  assert.match(await res.text(), /Commander Tables/);
  assert.equal(a.jar.salon, undefined);
});

/** Sends a raw request, for what fetch would not send, and resolves to the status line. */
const raw = text => new Promise((resolve, reject) => {
  const socket = net.connect(portal.server.address().port, '127.0.0.1', () => socket.write(text));
  socket.on('data', data => { resolve(String(data).split('\r\n')[0]); socket.destroy(); });
  socket.on('error', reject);
});

test('an address that cannot be read is refused and does not end the portal', async () => {
  assert.match(await raw('GET // HTTP/1.1\r\nHost: x\r\n\r\n'), / 400 /);
  assert.match(await raw('GET // HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n'), / 403 /);
});

test('without an account, nothing but the sign-in page answers', async () => {
  const [host, stranger] = [await visitor(), browser()];
  const { table } = await (await host.open()).json();
  await ready(table.id);
  assert.equal((await stranger.ask('/api/tables')).status, 401);
  assert.equal((await stranger.open()).status, 401);
  assert.equal((await stranger.ask('/api/me/save')).status, 401);
  assert.equal((await stranger.ask('/api/accounts')).status, 401);
  assert.equal((await stranger.ask(`/t/${table.id}`)).status, 200);
  stranger.jar.salon = table.id;
  assert.equal((await stranger.socket()).status, 403);
  assert.equal((await stranger.ask('/js/app.js')).status, 404);
  stranger.jar.session = 'made-up';
  assert.equal((await stranger.socket()).status, 403);
});

test('an account needs the code, a free name and a long enough password', async () => {
  await visitor('Alice');
  const b = browser();
  const code = portal.accounts.invite;
  const made = body => post(b, '/api/register', { name: 'Bob', password: PASSWORD, code, ...body }).then(r => r.status);
  assert.equal(await made({ code: 'AAAA-AAAA-AAAA' }), 403);
  assert.equal(await made({ code: undefined }), 403);
  assert.equal(await made({ name: 'ALICE' }), 409);
  assert.equal(await made({ name: 'Al\u202eice' }), 400);
  assert.equal(await made({ password: 'short' }), 400);
  assert.equal(await made({ code: code.toLowerCase().replaceAll('-', ' ') }), 201);
  assert.equal(await made({ name: 7 }), 400);
});

test('signing in, guessing, and signing out', async () => {
  await visitor('Alice');
  const b = browser();
  const enter = (password, name = 'alice') => post(b, '/api/sign-in', { name, password }).then(r => r.status);
  assert.equal(await enter('wrong password'), 403);
  assert.equal(await enter(PASSWORD, 'nobody'), 403);
  assert.equal(await enter(PASSWORD), 200);
  const { account } = await (await b.ask('/api/me')).json();
  assert.equal(account.name, 'Alice');
  const { session } = b.jar;
  assert.equal((await post(b, '/api/sign-out', {})).status, 200);
  b.jar.session = session;
  assert.equal((await b.ask('/api/tables')).status, 401, 'an old cookie still worked');
  const tries = await Promise.all(Array.from({ length: 12 }, () => enter('wrong password')));
  assert.ok(tries.includes(429));
  assert.equal(await enter(PASSWORD), 429);
});

test('the file holds no password, code guess or session that opens an account', async () => {
  const a = await visitor('Alice');
  const text = readFileSync(path.join(dataDir, 'accounts.json'), 'utf8');
  assert.ok(!text.includes(PASSWORD));
  assert.ok(!text.includes(a.jar.session));
});

test('the table is told who is asking, whatever the browser claims', async () => {
  const [host, guest] = [await visitor('Zoé -1'), await visitor('Guest')];
  const { table } = await (await host.open()).json();
  await ready(table.id);
  await host.ask(`/t/${table.id}`);
  const { socket } = await host.socket();
  await until(() => portal.tables.get(table.id).hosted, 'host seated');
  await guest.ask(`/t/${table.id}`);
  const lies = { 'x-portal-host': '1', 'X-Portal-Id': 'someone', 'x-portal-name': 'Host', 'x-portal-more': '1' };
  const { headers } = await (await guest.ask('/x', { headers: lies })).json();
  assert.equal(headers['x-portal-host'], '0');
  assert.equal(headers['x-portal-name'], 'Guest');
  assert.notEqual(headers['x-portal-id'], 'someone');
  assert.equal(headers['x-portal-more'], undefined);
  const mine = (await (await host.ask('/x')).json()).headers;
  assert.equal(mine['x-portal-host'], '1');
  assert.equal(decodeURIComponent(mine['x-portal-name']), 'Zoé -1');
  socket.destroy();
});

test('decks follow the account to another browser, and stay its own', async () => {
  const [a, b] = [await visitor('Alice'), await visitor('Bob')];
  const save = { app: 'forge-web', version: 1, storage: {}, decks: [{ id: '1', text: 'Sol Ring', format: 'Commander' }] };
  const put = (who, body, headers) => who.ask('/api/me/save', { method: 'PUT', body, headers });
  assert.equal((await put(a, JSON.stringify(save))).status, 200);
  assert.equal((await put(a, '{}', { origin: 'https://evil.example' })).status, 403);
  assert.equal((await put(a, JSON.stringify('x'.repeat(3 * 2 ** 20)))).status, 413);
  const other = browser();
  await post(other, '/api/sign-in', { name: 'Alice', password: PASSWORD });
  assert.deepEqual((await (await other.ask('/api/me/save')).json()).save, save);
  assert.equal((await (await b.ask('/api/me/save')).json()).save, null);
});

test('only the owner manages the accounts', async () => {
  const [owner, guest] = [await visitor('Owner'), await visitor('Guest')];
  assert.equal((await guest.ask('/api/accounts')).status, 404);
  assert.equal((await post(guest, '/api/invite', {})).status, 404);
  const { invite, accounts } = await (await owner.ask('/api/accounts')).json();
  const [me, other] = accounts;
  assert.equal((await owner.ask(`/api/accounts/${me.id}`, { method: 'DELETE' })).status, 404);
  assert.equal((await post(owner, '/api/invite', {})).status, 200);
  assert.notEqual(portal.accounts.invite, invite);

  const { password } = await (await post(owner, `/api/accounts/${other.id}/reset`, {})).json();
  assert.equal((await guest.ask('/api/tables')).status, 401);
  assert.equal((await post(guest, '/api/sign-in', { name: 'Guest', password: PASSWORD })).status, 403);
  assert.equal((await post(guest, '/api/sign-in', { name: 'Guest', password })).status, 200);
  assert.equal((await post(guest, '/api/me', { password: 'another one', current: 'not it' })).status, 403);
  assert.equal((await post(guest, '/api/me', { password: 'another one', current: password, name: 'Gus' })).status, 200);
  assert.equal((await (await guest.ask('/api/me')).json()).account.name, 'Gus');

  assert.equal((await owner.ask(`/api/accounts/${other.id}`, { method: 'DELETE' })).status, 200);
  assert.equal((await guest.ask('/api/tables')).status, 401);
});

test("the host's own window needs no password, and takes over the decks from before accounts", async () => {
  portal.stop();
  rmSync(dataDir, { recursive: true, force: true });
  await start({ ownerSecret: 'the-secret' });
  const old = '00000000-0000-4000-8000-000000000001';
  mkdirSync(path.join(dataDir, 'profiles', old), { recursive: true });
  const here = browser();
  Object.assign(here.jar, { owner: 'the-secret', profile: old });
  assert.equal((await (await here.ask('/api/me')).json()).setup, true);
  assert.equal((await post(here, '/api/register', { name: 'Host' })).status, 201);
  const { account } = await (await here.ask('/api/me')).json();
  assert.deepEqual([account.id, account.owner], [old, true]);
  assert.equal((await here.open()).status, 201);
  // From elsewhere, an account without a password cannot be signed in to
  assert.equal((await post(browser(), '/api/sign-in', { name: 'Host', password: '' })).status, 403);
  const guest = await visitor('Guest');
  assert.equal((await (await guest.ask('/api/me')).json()).account.owner, false);
});
