// The portal: a page that lists the open tables, and a reverse proxy in front of them.
//
// Forge keeps its netplay server, its lobby and its preferences in one instance per process, so one process holds one table.
// The portal therefore starts one Forge web process per table. A cookie says which table a browser sits at, and every
// request that is not the portal's own is passed to that table.

import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

const PROFILE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function createPortal(config) {
  const tables = new Map();
  const opens = new Map();
  const page = readFileSync(path.join(HERE, 'public', 'index.html'));
  const jar = config.command ? null : config.jar ?? findJar();

  // Behind a proxy the request decides, because the desktop app's host comes in directly over http and its guests over https
  const secure = req => (config.trustProxy ? req.headers['x-forwarded-proto'] === 'https' : !!config.publicUrl?.startsWith('https:'));
  const setCookie = (req, name, value, age, httpOnly) =>
    `${name}=${value}; Path=/; Max-Age=${age}; SameSite=Lax${httpOnly ? '; HttpOnly' : ''}${secure(req) ? '; Secure' : ''}`;

  /** The browser's own id. It is a secret: it opens the player's decks and proves who opened a table. */
  const profileOf = req => {
    const id = cookies(req).profile;
    return id && PROFILE.test(id) ? id : null;
  };

  const addressOf = req => (config.trustProxy && req.headers['x-forwarded-for']?.split(',').at(-1).trim()) || req.socket.remoteAddress;

  const sameOrigin = req => {
    try {
      return new URL(req.headers.origin).host === req.headers.host;
    } catch {
      return false;
    }
  };

  const view = (table, profile) => ({
    id: table.id, name: table.name, public: table.public, state: table.state, players: table.sockets.size,
    mine: table.profile === profile, open: table.state === 'ready' && table.hosted,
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

  async function open(profile, name, isPublic, base) {
    const id = randomBytes(6).toString('base64url');
    const table = { id, name, public: isPublic, profile, state: 'starting', hosted: false, sockets: new Set(), port: 0, token: null, process: null, timer: null };
    // Entered before anything is awaited, so two requests at once cannot both pass the limits
    tables.set(id, table);
    try {
      table.port = await freePort();
      const home = homeOf(profile);
      const [program, ...args] = config.command?.(table) ?? [config.java, `-Xmx${config.tableMemory}`, `-Duser.home=${home}`, '-Djava.awt.headless=true',
        '-Dforge.web.noConsole=true', '-Dforge.web.noBrowser=true', '-Dforge.web.keepOpen=true',
        '-Dforge.web.bind=127.0.0.1', `-Dforge.web.port=${table.port}`, `-Dforge.web.publicUrl=${base}/t/${id}`, '-jar', jar];
      table.process = spawn(program, args, { cwd: jar ? path.dirname(jar) : HERE, windowsHide: true,
        // On Windows, Forge finds its folders by these variables and not by user.home
        env: WINDOWS ? { ...process.env, APPDATA: home, LOCALAPPDATA: home } : process.env, stdio: ['ignore', 'pipe', 'ignore'] });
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
    for (const socket of table.sockets) socket.destroy();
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

  /** The request's headers for the table: its join token, which the browser never sees, and the mark that says it came through a proxy. */
  function onward(req, table) {
    const headers = { ...req.headers, cookie: `forge_token=${table.token}` };
    headers['x-forwarded-for'] = addressOf(req);
    return headers;
  }

  function forward(req, res, table) {
    const up = http.request({ host: '127.0.0.1', port: table.port, method: req.method, path: req.url, headers: onward(req, table) }, answer => {
      const headers = { ...answer.headers };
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
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
    res.end(JSON.stringify(body));
  }

  function portalPage(req, res, message) {
    const set = [setCookie(req, 'salon', '', 0, false)];
    if (!profileOf(req)) set.push(setCookie(req, 'profile', randomUUID(), 400 * 24 * 3600, true));
    if (message) set.push(setCookie(req, 'message', message, 30, false));
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'set-cookie': set,
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
    });
    res.end(page);
  }

  function tooManyOpens(address) {
    const now = Date.now();
    for (const [who, times] of opens) if (times.at(-1) < now - 3_600_000) opens.delete(who);
    const recent = (opens.get(address) ?? []).filter(t => t > now - 3_600_000);
    if (recent.length >= config.opensPerHour) return true;
    opens.set(address, [...recent, now]);
    return false;
  }

  const body = req => new Promise((resolve, reject) => {
    let text = '';
    req.setEncoding('utf8');
    req.on('data', chunk => { text += chunk; if (text.length > 4096) { reject(new Error('too long')); req.destroy(); } });
    req.on('end', () => { try { resolve(JSON.parse(text)); } catch (e) { reject(e); } });
    req.on('error', reject);
  });

  async function openRequest(req, res) {
    const profile = profileOf(req);
    if (!sameOrigin(req) || !profile) return send(res, 403, { error: 'Reload the page and try again.' });
    let asked;
    try {
      asked = await body(req);
    } catch {
      return send(res, 400, { error: 'The request could not be read.' });
    }
    const name = typeof asked?.name === 'string' ? asked.name.replace(/\s+/g, ' ').trim().slice(0, 40) : '';
    if (!name) return send(res, 400, { error: 'Give your table a name.' });
    // Before the limits are checked, so that two requests at once cannot both pass them
    await config.beforeOpen?.();
    // A second Forge on the same folder would overwrite the first one's decks and preferences
    const mine = [...tables.values()].find(t => t.profile === profile);
    if (mine) return send(res, 409, { error: 'You already have a table open.', table: view(mine, profile) });
    if (tables.size >= config.maxTables) return send(res, 503, { error: 'Every table is taken. Try again in a while.' });
    if (tooManyOpens(addressOf(req))) return send(res, 429, { error: 'Too many tables opened in a short time. Try again later.' });
    const base = config.publicUrl ?? `${secure(req) ? 'https' : 'http'}://${req.headers.host}`;
    try {
      send(res, 201, { table: view(await open(profile, name, asked.public !== false, base), profile) });
    } catch (e) {
      console.error(e);
      send(res, 500, { error: "The table could not start." });
    }
  }

  const server = http.createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://portal');
    if (pathname === '/api/tables' && req.method === 'GET') {
      const profile = profileOf(req);
      const listed = [...tables.values()].filter(t => t.state !== 'closing' && (t.public || t.profile === profile));
      return send(res, 200, { tables: listed.map(t => view(t, profile)), max: config.maxTables, used: tables.size });
    }
    if (pathname === '/api/tables' && req.method === 'POST') return void openRequest(req, res);
    if (pathname.startsWith('/api/tables/') && req.method === 'DELETE') {
      const table = tables.get(pathname.slice('/api/tables/'.length));
      if (!sameOrigin(req) || !table || table.profile !== profileOf(req)) return send(res, 403, { error: "That table is not yours." });
      close(table);
      return send(res, 200, {});
    }
    if (pathname.startsWith('/t/')) {
      const table = tables.get(pathname.slice(3));
      if (!table || table.state === 'closing') return portalPage(req, res, 'gone');
      // The opener comes in first, because the first browser at a table may take the host's seat
      if (table.state !== 'ready' || (!table.hosted && table.profile !== profileOf(req))) return portalPage(req, res, 'soon');
      res.writeHead(302, { location: '/', 'cache-control': 'no-store', 'set-cookie': setCookie(req, 'salon', table.id, 24 * 3600, false) });
      return res.end();
    }
    if (pathname === '/salons') return portalPage(req, res);
    const table = tableOf(req);
    if (table) return forward(req, res, table);
    if (pathname === '/') return portalPage(req, res, cookies(req).salon ? 'gone' : null);
    send(res, 404, { error: 'Not found.' });
  });

  server.on('upgrade', (req, socket, head) => {
    const table = tableOf(req);
    socket.on('error', () => socket.destroy());
    if (!table || !sameOrigin(req) || new URL(req.url, 'http://portal').pathname !== '/ws') {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    const up = net.connect(table.port, '127.0.0.1', () => {
      const lines = Object.entries(onward(req, table)).flatMap(([name, value]) => [value].flat().map(v => `${name}: ${v}`));
      up.write(`GET ${req.url} HTTP/1.1\r\n${lines.join('\r\n')}\r\n\r\n`);
      up.write(head);
      up.pipe(socket).pipe(up);
    });
    table.sockets.add(socket);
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

  return { server, tables, stop: () => { for (const table of tables.values()) close(table); server.close(); server.closeAllConnections(); } };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const config = settings();
  const portal = createPortal(config);
  portal.server.listen(config.port, config.host, () => console.log(`Portal on http://localhost:${config.port}`));
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { portal.stop(); });
}
