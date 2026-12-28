// The portal: a page that lists the open tables, and a reverse proxy in front of them.
//
// Forge keeps its netplay server, its lobby and its preferences in one instance per process, so one process holds one table.
// The portal therefore starts one Forge web process per table. A cookie says which table a browser sits at, and every
// request that is not the portal's own is passed to that table. Only a signed-in player gets that far (accounts.mjs).

import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync } from 'node:fs';
import { readFile, rename, writeFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openAccounts, Refused } from './accounts.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TARGET = path.join(HERE, '..', 'forge-gui-web', 'target');
const WINDOWS = process.platform === 'win32';
const number = (name, fallback) => (process.env[name] ? Number(process.env[name]) : fallback);

/** Every setting, read from the environment. */
export function settings() {
  return {
    port: number('PORT', 8080),
    host: process.env.HOST ?? '0.0.0.0',
    /** The address players use, such as https://example.com. Without it, the address of the request that opens a table is used. */
    publicUrl: process.env.PUBLIC_URL?.replace(/\/+$/, '') || null,
    /** Whether a reverse proxy (Caddy, nginx) sits in front, whose X-Forwarded-For can be believed. */
    trustProxy: process.env.TRUST_PROXY === '1',
    dataDir: path.resolve(process.env.DATA_DIR ?? path.join(HERE, 'data')),
    maxTables: number('MAX_TABLES', 5),
    tableMemory: process.env.TABLE_MEMORY ?? '1g',
    /** How long a table with nobody connected is kept, so that a lost connection does not lose the game. */
    emptyMs: number('EMPTY_MINUTES', 5) * 60_000,
    startMs: number('START_SECONDS', 120) * 1000,
    opensPerHour: number('OPENS_PER_HOUR', 20),
    jar: process.env.FORGE_JAR ?? null,
    java: process.env.FORGE_JAVA ?? 'java',
    /** Waited for before a table opens. The desktop app waits here for its public address, which goes in the invite links. */
    beforeOpen: null,
    /** A secret whose cookie signs in the owner. The desktop app gives it to its own window, so the host needs no password there. */
    ownerSecret: null,
    /** Tests replace the Java process by their own command. */
    command: null,
  };
}

function findJar() {
  const jar = existsSync(TARGET) && readdirSync(TARGET).find(f => f.endsWith('-jar-with-dependencies.jar'));
  if (!jar) throw new Error('Forge is not built. Run: mvn -Pweb -pl forge-gui-web -am install -DskipTests');
  return path.join(TARGET, jar);
}

const freePort = () => new Promise((resolve, reject) => {
  const probe = net.createServer().once('error', reject);
  probe.listen(0, '127.0.0.1', () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});

const cookies = req => Object.fromEntries((req.headers.cookie ?? '').split(';').map(c => c.trim().split('='))
  .filter(c => c.length === 2));

/** The request's path, or null when it is not an address. A few odd requests, such as "GET //", cannot be read as one. */
function pathOf(req) {
  try {
    return new URL(req.url, 'http://portal').pathname;
  } catch {
    return null;
  }
}

/** For the game's page: only its own scripts run, and no other site can show it in a frame. */
const GAME_HEADERS = {
  'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; "
    + "font-src 'self' data:; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin',
};
/** A player's decks and settings are a few hundred kilobytes at most. */
const MAX_SAVE = 2 * 2 ** 20;
const MAX_SOCKETS = 6;

const PROFILE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function createPortal(config) {
  const tables = new Map();
  const opens = new Map();
  const accounts = openAccounts(config.dataDir);
  const saves = path.join(config.dataDir, 'saves');
  mkdirSync(saves, { recursive: true });
  const page = readFileSync(path.join(HERE, 'public', 'index.html'));
  const jar = config.command ? null : config.jar ?? findJar();

  // Behind a proxy the request decides, because the desktop app's host comes in directly over http and its guests over https
  const secure = req => (config.trustProxy ? req.headers['x-forwarded-proto'] === 'https' : !!config.publicUrl?.startsWith('https:'));
  const setCookie = (req, name, value, age, httpOnly) =>
    `${name}=${value}; Path=/; Max-Age=${age}; SameSite=Lax${httpOnly ? '; HttpOnly' : ''}${secure(req) ? '; Secure' : ''}`;

  /** The folder of the decks this browser had before accounts existed. The first account it makes takes it over. */
  const oldProfile = req => {
    const id = cookies(req).profile;
    return id && PROFILE.test(id) && existsSync(path.join(config.dataDir, 'profiles', id)) ? id : null;
  };

  const isOwnerHere = req => {
    const given = Buffer.from(cookies(req).owner ?? '');
    const secret = Buffer.from(config.ownerSecret ?? '');
    return secret.length > 0 && given.length === secret.length && timingSafeEqual(given, secret);
  };

  /** The player this browser is signed in as, or null. */
  const accountOf = req => (isOwnerHere(req) ? accounts.owner() : accounts.bySession(cookies(req).session));

  const addressOf = req => (config.trustProxy && req.headers['x-forwarded-for']?.split(',').at(-1).trim()) || req.socket.remoteAddress;

  const sameOrigin = req => {
    try {
      return new URL(req.headers.origin).host === req.headers.host;
    } catch {
      return false;
    }
  };

  const view = (table, account) => ({
    id: table.id, name: table.name, public: table.public, state: table.state, players: new Set(table.sockets.values()).size,
    mine: table.account === account.id, open: table.state === 'ready' && table.hosted,
  });

  /** The player's folder, which Forge takes for its home. The card pictures are shared by every table, so each is fetched once. */
  function homeOf(profile) {
    const home = path.join(config.dataDir, 'profiles', profile);
    const pics = path.join(config.dataDir, 'pics');
    mkdirSync(pics, { recursive: true });
    const cache = WINDOWS ? path.join(home, 'Forge', 'Cache') : path.join(home, '.cache', 'forge');
    mkdirSync(cache, { recursive: true });
    const link = path.join(cache, 'pics');
    // A junction, unlike a symbolic link, needs no special rights on Windows. Elsewhere the type is ignored
    if (!existsSync(link)) symlinkSync(pics, link, 'junction');
    return home;
  }

  async function open(account, name, isPublic, base) {
    const id = randomBytes(6).toString('base64url');
    const table = { id, name, public: isPublic, account, state: 'starting', hosted: false, sockets: new Map(), port: 0, token: null, process: null, timer: null };
    // Entered before anything is awaited, so two requests at once cannot both pass the limits
    tables.set(id, table);
    try {
      table.port = await freePort();
      const home = homeOf(account);
      const [program, ...args] = config.command?.(table) ?? [config.java, `-Xmx${config.tableMemory}`, `-Duser.home=${home}`, '-Djava.awt.headless=true',
        '-Dforge.web.noConsole=true', '-Dforge.web.noBrowser=true', '-Dforge.web.keepOpen=true', '-Dforge.web.portal=true',
        '-Dforge.web.bind=127.0.0.1', `-Dforge.web.port=${table.port}`, `-Dforge.web.publicUrl=${base}/t/${id}`, '-jar', jar];
      table.process = spawn(program, args, { cwd: jar ? path.dirname(jar) : HERE, windowsHide: true,
        // On Windows, Forge finds its folders by these variables and not by user.home
        env: WINDOWS ? { ...process.env, APPDATA: home, LOCALAPPDATA: home } : process.env, // The table ends when its input closes, so it does not outlive a portal that was killed
        stdio: ['pipe', 'pipe', 'ignore'] });
      table.process.stdin.on('error', () => {});
    } catch (e) {
      tables.delete(id);
      throw e;
    }
    table.process.once('error', e => { console.error(`Table ${id}: ${e.message}`); ended(table); });
    table.process.once('exit', code => { console.log(`Table ${id} ended (${code}).`); ended(table); });
    let tail = '';
    table.process.stdout.on('data', chunk => {
      if (table.hosted) return;
      tail = (tail + chunk).slice(-4096);
      // Only the opener is let in until now. Otherwise a quick guest would be offered the host's seat
      if (table.state === 'ready' && tail.includes("A browser has taken the host's seat.")) table.hosted = true;
      if (table.state !== 'starting') return;
      const token = tail.match(/Forge web UI: \S+\?token=([0-9a-f]+)/);
      if (token) {
        table.token = token[1];
        table.state = 'ready';
        console.log(`Table ${id} is ready on port ${table.port}.`);
        closeWhenEmpty(table);
      }
    });
    table.timer = setTimeout(() => close(table), config.startMs);
    return table;
  }

  function ended(table) {
    clearTimeout(table.timer);
    tables.delete(table.id);
    for (const socket of table.sockets.keys()) socket.destroy();
  }

  function close(table) {
    clearTimeout(table.timer);
    table.state = 'closing';
    table.process?.kill('SIGTERM');
    setTimeout(() => table.process?.kill('SIGKILL'), 10_000).unref();
  }

  function closeWhenEmpty(table) {
    clearTimeout(table.timer);
    if (table.sockets.size === 0 && table.state === 'ready') table.timer = setTimeout(() => close(table), config.emptyMs);
  }

  /** The table this browser sits at, or null. */
  const tableOf = req => {
    const table = tables.get(cookies(req).salon);
    return table?.state === 'ready' ? table : null;
  };

  /** The request's headers for the table: its join token, which the browser never sees, the mark that says it came through a proxy, and who is asking. */
  function onward(req, table, account) {
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([name]) => !name.startsWith('x-portal-')));
    return { ...headers, cookie: `forge_token=${table.token}`, 'x-forwarded-for': addressOf(req),
      'x-portal-id': account.id, 'x-portal-name': encodeURIComponent(account.name), 'x-portal-host': table.account === account.id ? '1' : '0' };
  }

  /** Ends the player's connections. They are asked to sign in again. */
  function disconnect(account) {
    for (const table of tables.values()) for (const [socket, id] of table.sockets) if (id === account.id) socket.destroy();
  }

  function forward(req, res, table, account) {
    const up = http.request({ host: '127.0.0.1', port: table.port, method: req.method, path: req.url, headers: onward(req, table, account) }, answer => {
      const headers = { ...answer.headers, ...GAME_HEADERS };
      delete headers['set-cookie'];
      res.writeHead(answer.statusCode, headers);
      answer.pipe(res);
      answer.on('error', () => res.destroy());
    });
    up.on('error', () => { if (res.headersSent) res.destroy(); else send(res, 502, { error: 'The table is not responding.' }); });
    res.on('close', () => up.destroy());
    req.pipe(up);
  }

  function send(res, status, body, headers = {}) {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers });
    res.end(JSON.stringify(body));
  }

  function portalPage(req, res, message) {
    const set = [setCookie(req, 'salon', '', 0, false)];
    if (message) set.push(setCookie(req, 'message', message, 30, false));
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'set-cookie': set,
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
      'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin',
    });
    res.end(page);
  }

  function tooManyOpens(account) {
    const now = Date.now();
    for (const [who, times] of opens) if (times.at(-1) < now - 3_600_000) opens.delete(who);
    const recent = (opens.get(account.id) ?? []).filter(t => t > now - 3_600_000);
    if (recent.length >= config.opensPerHour) return true;
    opens.set(account.id, [...recent, now]);
    return false;
  }

  /** The request's JSON object. */
  const body = (req, most = 4096) => new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    const unreadable = () => reject(new Refused(400, 'The request could not be read.'));
    req.on('data', chunk => {
      size += chunk.length;
      if (size <= most) chunks.push(chunk);
      else { chunks.length = 0; reject(new Refused(413, 'That is too large.')); }
    });
    req.on('end', () => {
      try {
        const read = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (read && typeof read === 'object') resolve(read); else unreadable();
      } catch {
        unreadable();
      }
    });
    req.on('error', unreadable);
  });

  async function openRequest(req, res, account) {
    const asked = await body(req);
    const name = typeof asked.name === 'string' ? asked.name.replace(/\s+/g, ' ').trim().slice(0, 40) : '';
    if (!name) throw new Refused(400, 'Give your table a name.');
    // Before the limits are checked, so that two requests at once cannot both pass them
    await config.beforeOpen?.();
    // The account may have been removed while this waited
    if (!accounts.byId(account.id)) throw new Refused(401, 'Sign in first.');
    // A second Forge on the same folder would overwrite the first one's decks and preferences
    const mine = [...tables.values()].find(t => t.account === account.id);
    if (mine) return send(res, 409, { error: 'You already have a table open.', table: view(mine, account) });
    if (tables.size >= config.maxTables) throw new Refused(503, 'Every table is taken. Try again in a while.');
    if (tooManyOpens(account)) throw new Refused(429, 'Too many tables opened in a short time. Try again later.');
    const base = config.publicUrl ?? `${secure(req) ? 'https' : 'http'}://${req.headers.host}`;
    try {
      send(res, 201, { table: view(await open(account.id, name, asked.public !== false, base), account) });
    } catch (e) {
      console.error(e);
      throw new Refused(500, 'The table could not start.');
    }
  }

  const sessionCookies = (req, account) => {
    const { secret, seconds } = accounts.startSession(account);
    return { 'set-cookie': [setCookie(req, 'session', secret, seconds, true), setCookie(req, 'profile', '', 0, true)] };
  };

  /** The portal's own requests. Every one that changes something must come from the portal's or the game's page. */
  async function api(req, res, pathname) {
    const route = `${req.method} ${pathname}`;
    if (req.method !== 'GET' && !sameOrigin(req)) throw new Refused(403, 'Reload the page and try again.');
    const account = accountOf(req);

    if (route === 'GET /api/me') {
      return send(res, 200, { account: account && { id: account.id, name: account.name, owner: account.owner, password: !!account.hash },
        // At the host's own computer, the first visit asks only for a name
        setup: !account && isOwnerHere(req), here: isOwnerHere(req) });
    }
    if (route === 'POST /api/register') {
      const asked = await body(req);
      if (isOwnerHere(req)) {
        accounts.registerOwner(asked.name, oldProfile(req));
        return send(res, 201, {});
      }
      const made = await accounts.register(asked, addressOf(req), oldProfile(req));
      console.log(`New account: ${made.name}.`);
      return send(res, 201, {}, sessionCookies(req, made));
    }
    if (route === 'POST /api/sign-in') return send(res, 200, {}, sessionCookies(req, await accounts.signIn(await body(req), addressOf(req))));

    if (!account) throw new Refused(401, 'Sign in first.');
    if (route === 'POST /api/sign-out') {
      if (cookies(req).session) accounts.endSession(cookies(req).session);
      disconnect(account);
      return send(res, 200, {}, { 'set-cookie': [setCookie(req, 'session', '', 0, true), setCookie(req, 'salon', '', 0, false)] });
    }
    if (route === 'POST /api/me') {
      const asked = await body(req);
      await accounts.change(account, asked, addressOf(req));
      if (asked.password === undefined || isOwnerHere(req)) return send(res, 200, {});
      return send(res, 200, {}, sessionCookies(req, account));
    }
    if (pathname === '/api/me/save') return saved(req, res, account);

    if (route === 'GET /api/tables') {
      const listed = [...tables.values()].filter(t => t.state !== 'closing' && (t.public || t.account === account.id));
      return send(res, 200, { tables: listed.map(t => view(t, account)), max: config.maxTables, used: tables.size });
    }
    if (route === 'POST /api/tables') return openRequest(req, res, account);
    if (pathname.startsWith('/api/tables/') && req.method === 'DELETE') {
      const table = tables.get(pathname.slice('/api/tables/'.length));
      if (!table || (table.account !== account.id && !account.owner)) throw new Refused(403, 'That table is not yours.');
      close(table);
      return send(res, 200, {});
    }

    if (!account.owner) throw new Refused(404, 'Not found.');
    if (route === 'GET /api/accounts') return send(res, 200, { invite: accounts.invite, accounts: accounts.list() });
    if (route === 'POST /api/invite') {
      accounts.renewInvite();
      return send(res, 200, {});
    }
    const [, id, act] = pathname.match(/^\/api\/accounts\/([0-9a-f-]+)(\/reset)?$/) ?? [];
    const other = id && accounts.byId(id);
    if (!other || other.owner) throw new Refused(404, 'Not found.');
    if (act && req.method === 'POST') {
      const password = await accounts.reset(other);
      disconnect(other);
      return send(res, 200, { password });
    }
    if (!act && req.method === 'DELETE') {
      accounts.remove(other);
      disconnect(other);
      for (const table of tables.values()) if (table.account === other.id) close(table);
      return send(res, 200, {});
    }
    throw new Refused(404, 'Not found.');
  }

  /** The decks and settings that the game's page keeps for a player. They follow the account, whatever the site's address. */
  async function saved(req, res, account) {
    const file = path.join(saves, `${account.id}.json`);
    if (req.method === 'GET') {
      const text = await readFile(file, 'utf8').catch(e => { if (e.code === 'ENOENT') return 'null'; throw e; });
      return send(res, 200, { account: account.id, save: JSON.parse(text) });
    }
    if (req.method !== 'PUT') throw new Refused(405, 'Not allowed.');
    const text = JSON.stringify(await body(req, MAX_SAVE));
    const next = `${file}.${randomBytes(4).toString('hex')}.new`;
    await writeFile(next, text, { mode: 0o600 });
    await rename(next, file);
    send(res, 200, {});
  }

  function answer(req, res) {
    const pathname = pathOf(req);
    if (pathname === null) return send(res, 400, { error: 'The address could not be read.' });
    if (pathname.startsWith('/api/')) {
      return void api(req, res, pathname).catch(e => {
        if (!(e instanceof Refused)) console.error(e);
        if (res.headersSent) return res.destroy();
        const status = e instanceof Refused ? e.status : 500;
        // The rest of a request that is too large is not waited for
        send(res, status, { error: e instanceof Refused ? e.message : 'Something went wrong.' }, status === 413 ? { connection: 'close' } : {});
      });
    }
    const account = accountOf(req);
    if (pathname.startsWith('/t/')) {
      // The page asks the player to sign in, and then opens this same address again
      if (!account) return portalPage(req, res);
      const table = tables.get(pathname.slice(3));
      if (!table || table.state === 'closing') return portalPage(req, res, 'gone');
      // The opener comes in first, because the others have no seat to take until the table's host is there
      if (table.state !== 'ready' || (!table.hosted && table.account !== account.id)) return portalPage(req, res, 'soon');
      res.writeHead(302, { location: '/', 'cache-control': 'no-store', 'set-cookie': setCookie(req, 'salon', table.id, 24 * 3600, false) });
      return res.end();
    }
    if (pathname === '/salons') return portalPage(req, res);
    const table = account && tableOf(req);
    if (table) return forward(req, res, table, account);
    if (pathname === '/') return portalPage(req, res, account && cookies(req).salon ? 'gone' : null);
    send(res, 404, { error: 'Not found.' });
  }

  const server = http.createServer((req, res) => {
    // One request that goes wrong must not end everyone's games
    try {
      answer(req, res);
    } catch (e) {
      console.error(e);
      if (res.headersSent) res.destroy(); else send(res, 500, { error: 'Something went wrong.' });
    }
  });

  server.on('upgrade', (req, socket, head) => {
    const account = accountOf(req);
    const table = account && tableOf(req);
    socket.on('error', () => socket.destroy());
    const open = table ? [...table.sockets.values()].filter(id => id === account.id).length : 0;
    if (!table || !sameOrigin(req) || pathOf(req) !== '/ws' || open >= MAX_SOCKETS) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    const up = net.connect(table.port, '127.0.0.1', () => {
      const lines = Object.entries(onward(req, table, account)).flatMap(([name, value]) => [value].flat().map(v => `${name}: ${v}`));
      up.write(`GET ${req.url} HTTP/1.1\r\n${lines.join('\r\n')}\r\n\r\n`);
      up.write(head);
      up.pipe(socket).pipe(up);
    });
    table.sockets.set(socket, account.id);
    clearTimeout(table.timer);
    // Node leaves the other half of an upgraded connection open, and the player would count as present
    for (const end of [up, socket]) end.on('end', () => end.destroy());
    up.on('error', () => socket.destroy());
    up.on('close', () => socket.destroy());
    socket.on('close', () => {
      up.destroy();
      table.sockets.delete(socket);
      closeWhenEmpty(table);
    });
  });

  return { server, tables, accounts, stop: () => { for (const table of tables.values()) close(table); server.close(); server.closeAllConnections(); } };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const config = settings();
  const portal = createPortal(config);
  portal.server.listen(config.port, config.host, () => {
    console.log(`Portal on http://localhost:${config.port}`);
    if (portal.accounts.empty) console.log(`Create your account first: it manages the others. Invite code: ${portal.accounts.invite}`);
  });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { portal.stop(); });
}
