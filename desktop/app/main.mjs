// The desktop app. It runs the portal on this computer, opens a public address for it, and shows the game in a window.
// The host plays through localhost, whose cookies and saved settings last. The public address, which changes, is only for guests.
// Tailscale can give them one that does not change (funnel.mjs).

import { app, BaseWindow, clipboard, dialog, ipcMain, Menu, powerSaveBlocker, shell, WebContentsView } from 'electron';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openFunnel } from './funnel.mjs';
import { friendLink } from './join.mjs';
import { foundHere } from './reach.mjs';
import { openTunnel } from './tunnel.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RESOURCES = app.isPackaged ? process.resourcesPath : path.join(HERE, '..', 'build');
const EXE = process.platform === 'win32' ? '.exe' : '';
const BAR = 44;
const PORTS = [8421, 8422, 8423, 8424];
/** How long a table that opens waits for the public address. Without it, the table still opens, for the host alone at first. */
const ADDRESS_MS = 45_000;
/** Opens a table without a window or a public address, and quits. The build uses it to check the finished app. */
const CHECK = process.argv.includes('--check');

let portal = null;
let stopTunnel = null;
let port = 0;
let address = null;
/** Whether this network hides the address, which the host would otherwise take for a broken link. */
let hidden = false;
/** What the bar says while there is no address, and what cloudflared wrote lately, for a report. */
let trouble = null;
const lines = [];
/** The page on which the host must allow Tailscale's public links, while there is one. */
let allowPage = null;
const TAILSCALE = process.platform === 'win32' ? path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Tailscale', 'tailscale.exe')
  : process.env.TAILSCALE ?? '/usr/bin/tailscale';
let window = null;
let bar = null;
/** The address of the friend whose table this window shows, or null while it shows this computer's own tables. */
let friend = null;
let copied = null;
let copiedTimer = null;
let quitting = false;
/** Signs this window in as the host. It is new each time, and only this window's cookie holds it. */
const ownerSecret = randomBytes(32).toString('base64url');
const waiting = new Set();

const local = () => `http://localhost:${port}`;
const openTables = () => [...(portal?.tables.values() ?? [])].filter(t => t.state !== 'closing');

/** What guests are sent: the open table's link, or the list of tables. */
function inviteLink() {
  const [table] = openTables();
  return address && (table ? `${address}/t/${table.id}` : address);
}

function onAddress(url) {
  address = url;
  portal.config.publicUrl = url;
  hidden = false;
  if (url) trouble = null;
  if (url) foundHere(url).then(found => { if (address === url) { hidden = !found; showStatus(); } });
  if (url) for (const go of waiting) go();
  showStatus();
}

const addressReady = () => address ? null : new Promise(resolve => {
  const go = () => { clearTimeout(timer); waiting.delete(go); resolve(); };
  const timer = setTimeout(go, ADDRESS_MS);
  waiting.add(go);
});

async function startPortal() {
  const { createPortal, settings } = await import(pathToFileURL(path.join(app.isPackaged ? RESOURCES : path.join(HERE, '..', '..'), 'portal', 'server.mjs')));
  const config = {
    ...settings(), host: '127.0.0.1', publicUrl: null, trustProxy: true, maxTables: 2, beforeOpen: CHECK ? null : addressReady, ownerSecret,
    dataDir: path.join(app.getPath('userData'), CHECK ? 'check' : 'data'),
    jar: path.join(RESOURCES, 'forge', 'forge.jar'), java: path.join(RESOURCES, 'jre', 'bin', `java${EXE}`),
  };
  portal = { ...createPortal(config), config };
  // The same port each time, because the browser keeps the player's settings by address
  for (const candidate of PORTS) {
    const taken = await new Promise(resolve => {
      const failed = () => resolve(true);
      portal.server.once('error', failed);
      portal.server.listen(candidate, '127.0.0.1', () => { portal.server.off('error', failed); resolve(false); });
    });
    if (!taken) { port = candidate; return; }
  }
  throw new Error(`Ports ${PORTS[0]} to ${PORTS.at(-1)} are all in use by other programs.`);
}

const choiceFile = () => path.join(app.getPath('userData'), 'link.json');
/** Whether the host chose the fixed link. It is a choice, because someone can have Tailscale for something else. */
function wantsFixed() {
  try { return JSON.parse(readFileSync(choiceFile(), 'utf8')).fixed === true; } catch { return false; }
}

/** Opens the public address the host chose, in place of the one before. */
function openLink() {
  stopTunnel?.();
  stopTunnel = null;
  onAddress(null);
  trouble = null;
  allowPage = null;
  const log = {
    say: text => { trouble = text; showStatus(); },
    line: text => { lines.push(`${new Date().toISOString().slice(11, 19)} ${text}`); lines.splice(0, lines.length - 80); },
    ask: page => { allowPage = page; showStatus(); },
  };
  const cloudflared = path.join(RESOURCES, `cloudflared${EXE}`);
  if (wantsFixed()) {
    if (existsSync(TAILSCALE)) stopTunnel = openFunnel(TAILSCALE, port, onAddress, log);
    else log.say('Tailscale is not installed any more. Click "Link settings".');
  } else if (existsSync(cloudflared)) stopTunnel = openTunnel(cloudflared, port, onAddress, log);
  showStatus();
}

/** Asks which kind of link the host wants. */
async function chooseLink() {
  const fixed = wantsFixed();
  const installed = existsSync(TAILSCALE);
  const action = fixed ? 'Use temporary links' : installed ? 'Use my fixed link' : 'Download Tailscale';
  const warning = openTables().length ? '\n\nA table is open: guests who came by the link you have now will have to use the new one.' : '';
  const { response } = await dialog.showMessageBox(window, {
    type: 'info', buttons: [action, 'Cancel'], cancelId: 1, title: app.name,
    message: fixed ? 'You use a fixed link, by Tailscale' : 'Get a link that never changes',
    detail: fixed ? `Temporary links, by Cloudflare, need no account but change each time and can be slow to work.${warning}`
      : installed ? `Your friends can keep it as a bookmark. It holds this computer's name in Tailscale, which becomes public. You can rename the computer on login.tailscale.com first.${warning}`
        : 'It needs Tailscale, a free program, on this computer only. Your friends install nothing.\n\n1. Download and install Tailscale.\n2. Sign in to it.\n3. Come back here and click the same button.',
  });
  if (response !== 0) return;
  if (!fixed && !installed) return void shell.openExternal('https://tailscale.com/download/windows');
  writeFileSync(choiceFile(), JSON.stringify({ fixed: !fixed }));
  openLink();
}

const joinedFile = () => path.join(app.getPath('userData'), 'joined.json');
/** The link the player last joined by. A friend with a fixed link has the same one each time. */
function lastJoined() {
  try { return friendLink(JSON.parse(readFileSync(joinedFile(), 'utf8')).link); } catch { return null; }
}

const gameView = () => window?.contentView.children[0].webContents;

function showOwnTables() {
  friend = null;
  gameView()?.loadURL(`${local()}/salons`).catch(() => {});
  showStatus();
}

/** Shows a friend's table in this window. The page there gets nothing from the app but the window. */
function join(text) {
  const link = friendLink(text);
  if (!link) {
    dialog.showMessageBox(window, { type: 'info', title: app.name, message: 'This is not an invite link',
      detail: 'Paste the whole link your friend sent you. It ends in .trycloudflare.com or .ts.net, or has /t/ and a few letters after that.' });
    return;
  }
  friend = link;
  // A failure is told by did-fail-load
  gameView().loadURL(link).then(() => writeFileSync(joinedFile(), JSON.stringify({ link }))).catch(() => {});
  showStatus();
}

function showStatus() {
  if (!bar || bar.webContents.isDestroyed()) return;
  bar.webContents.send('status', { online: !!address, hidden, trouble, allow: !!allowPage, fixed: wantsFixed(), friend: friend && new URL(friend).hostname, last: lastJoined(), table: openTables()[0]?.name ?? null, copied, invite: portal.accounts.invite });
}

async function openWindow() {
  window = new BaseWindow({ width: 1500, height: 900, minWidth: 900, minHeight: 600, backgroundColor: '#161b25', title: app.name, show: false });
  bar = new WebContentsView({ webPreferences: { preload: path.join(HERE, 'preload.cjs') } });
  const game = new WebContentsView();
  window.contentView.addChildView(game);
  window.contentView.addChildView(bar);
  const layout = () => {
    const { width, height } = window.getContentBounds();
    const top = window.isFullScreen() ? 0 : BAR;
    bar.setBounds({ x: 0, y: 0, width, height: top });
    game.setBounds({ x: 0, y: top, width, height: height - top });
  };
  for (const event of ['resize', 'enter-full-screen', 'leave-full-screen']) window.on(event, layout);
  layout();

  bar.webContents.loadFile(path.join(HERE, 'bar.html'));
  bar.webContents.on('did-finish-load', showStatus);
  const { session } = game.webContents;
  await session.cookies.set({ url: local(), name: 'owner', value: ownerSecret, httpOnly: true, sameSite: 'lax' });
  // The game needs none of the camera, the microphone, the location and the like
  const allowed = new Set(['clipboard-sanitized-write', 'fullscreen']);
  session.setPermissionRequestHandler((contents, permission, reply) => reply(allowed.has(permission)));
  session.setPermissionCheckHandler((contents, permission) => allowed.has(permission));
  game.webContents.loadURL(local());
  game.webContents.once('did-finish-load', () => { window.show(); game.webContents.focus(); });
  // Pages from elsewhere open in the player's own browser, never in this window
  const outside = url => { if (/^https?:\/\//.test(url)) shell.openExternal(url); };
  game.webContents.setWindowOpenHandler(({ url }) => { outside(url); return { action: 'deny' }; });
  const home = () => friend ? new URL(friend).origin : local();
  game.webContents.on('will-navigate', (event, url) => {
    if (URL.canParse(url) && new URL(url).origin === home()) return;
    event.preventDefault();
    outside(url);
  });
  game.webContents.on('will-redirect', (event, url, inPlace, mainFrame) => {
    if (mainFrame && new URL(url).origin !== home()) event.preventDefault();
  });
  game.webContents.on('did-fail-load', (event, code, why, url, mainFrame) => {
    // -3 is a load that another one replaced
    if (!mainFrame || code === -3 || !friend || !window) return;
    dialog.showMessageBox(window, { type: 'warning', title: app.name, message: "Your friend's table cannot be reached",
      detail: `Check that your friend's app is open, with a green dot, and ask for the link again: it can have changed.\n\n${why}` });
    showOwnTables();
  });
  // The page may ask to keep a player from leaving a game. The app asks for itself, in one place
  game.webContents.on('will-prevent-unload', event => event.preventDefault());
  for (const { webContents } of [game, bar]) {
    webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      if (input.key === 'F11') window.setFullScreen(!window.isFullScreen());
      else if (input.key === 'F12' && input.control) game.webContents.openDevTools();
      else return;
      event.preventDefault();
    });
  }
  window.on('close', event => {
    if (quitting || !openTables().length) return;
    const answer = dialog.showMessageBoxSync(window, {
      type: 'question', buttons: ['Quit', 'Keep playing'], defaultId: 1, cancelId: 1, title: app.name,
      message: 'A table is open. Quit anyway?', detail: 'The game ends for everyone at the table.',
    });
    if (answer !== 0) event.preventDefault();
  });
  window.on('closed', () => { window = null; bar = null; });
}

ipcMain.on('copy', (event, what) => {
  // The report leaves out the name of the player's Windows account, which is in the paths
  const report = () => [`Commander Tables ${app.getVersion()}`, trouble ?? 'no problem noted', ...lines].join('\n').replaceAll(app.getPath('home'), '~');
  const text = what === 'code' ? portal.accounts.invite : what === 'report' ? report() : inviteLink();
  if (!text) return;
  clipboard.writeText(text);
  copied = what === 'code' || what === 'report' ? what : 'link';
  clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => { copied = null; showStatus(); }, 2000);
  showStatus();
});
ipcMain.on('link', () => { if (window) chooseLink(); });
ipcMain.on('allow', () => { if (allowPage) shell.openExternal(allowPage); });
ipcMain.on('tables', () => { if (window) showOwnTables(); });
ipcMain.on('join', (event, text) => { if (window) join(text); });

async function check() {
  const post = address => fetch(`${local()}${address}`, {
    method: 'POST', body: JSON.stringify({ name: 'Check' }),
    headers: { 'content-type': 'application/json', origin: local(), cookie: `owner=${ownerSecret}` },
  });
  if (!portal.accounts.owner()) await post('/api/register');
  const reply = await post('/api/tables');
  if (!reply.ok) throw new Error(`The table was refused: ${await reply.text()}`);
  for (let i = 0; i < 120; i++) {
    const [table] = openTables();
    if (!table) throw new Error('The table ended while it was starting.');
    if (table.state === 'ready') return;
    await new Promise(resolve => { setTimeout(resolve, 1000); });
  }
  throw new Error('The table did not start in two minutes.');
}

function stop() {
  stopTunnel?.();
  // The portal's own stop waits on a signal, which this process does not live to see through
  for (const table of portal?.tables.values() ?? []) table.process?.kill();
}

app.on('will-quit', stop);
app.on('before-quit', () => { quitting = !window; });
app.on('window-all-closed', () => app.quit());
app.on('second-instance', () => { if (window?.isMinimized()) window.restore(); window?.focus(); });

if (!CHECK && !app.requestSingleInstanceLock()) app.quit();
else app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  try {
    await startPortal();
    if (!CHECK) openLink();
    if (CHECK) {
      await check();
      console.log('Check passed.');
      stop();
      return app.exit(0);
    }
  } catch (e) {
    console.error(e);
    if (CHECK) { stop(); return app.exit(1); }
    dialog.showErrorBox(app.name, `The game could not start.\n\n${e.message}`);
    return app.quit();
  }
  await openWindow();
  let awake = null;
  setInterval(() => {
    showStatus();
    // A sleeping computer would drop every guest
    const busy = openTables().length > 0;
    if (busy && awake === null) awake = powerSaveBlocker.start('prevent-app-suspension');
    else if (!busy && awake !== null) { powerSaveBlocker.stop(awake); awake = null; }
  }, 1500);
});
