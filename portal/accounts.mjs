// The players' accounts. They are kept in one file of the data folder, with the invite code that lets a new player create one.
//
// Passwords are kept only as scrypt hashes, and session cookies only as SHA-256 hashes, so the file opens no account by itself.

import { createHash, randomBytes, randomInt, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const SESSION_MS = 90 * 24 * 3_600_000;
const COST = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 2 ** 20 };
/** Each hash takes 32 MB, so only a few run at once, and a flood of attempts is refused instead of queued. */
const MOST_AT_ONCE = 2;
const MOST_WAITING = 20;
/** Without the letters and digits that are mistaken for each other. */
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const WINDOW_MS = 15 * 60_000;

export const MAX_NAME = 20;
export const MIN_PASSWORD = 8;
const MAX_PASSWORD = 200;

/** A refusal the player is shown, with its HTTP status. */
export class Refused extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const digest = text => createHash('sha256').update(text).digest('hex');
const same = (a, b) => timingSafeEqual(Buffer.from(digest(a)), Buffer.from(digest(b)));
const letters = n => Array.from({ length: n }, () => LETTERS[randomInt(LETTERS.length)]).join('');
const newCode = () => `${letters(4)}-${letters(4)}-${letters(4)}`;
const bare = code => String(code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const keyOf = name => name.normalize('NFKC').toLowerCase();

let running = 0;
const queue = [];

async function hashOf(password, salt) {
  if (running >= MOST_AT_ONCE) {
    if (queue.length >= MOST_WAITING) throw new Refused(503, 'Too many people are signing in. Try again in a moment.');
    await new Promise(go => { queue.push(go); });
  } else {
    running++;
  }
  try {
    return await new Promise((resolve, reject) => {
      scrypt(password.normalize('NFKC'), Buffer.from(salt, 'hex'), 32, COST, (e, key) => (e ? reject(e) : resolve(key)));
    });
  } finally {
    // The place passes straight to the next one waiting
    const next = queue.shift();
    if (next) next(); else running--;
  }
}

/** Counts failed attempts by key, over a quarter of an hour. */
function failures(most) {
  const seen = new Map();
  const recent = key => (seen.get(key) ?? []).filter(t => t > Date.now() - WINDOW_MS);
  return {
    check(key) {
      if (recent(key).length >= most) throw new Refused(429, 'Too many attempts. Wait a quarter of an hour and try again.');
    },
    add(key) {
      for (const [k, times] of seen) if (times.at(-1) <= Date.now() - WINDOW_MS) seen.delete(k);
      seen.set(key, [...recent(key), Date.now()]);
    },
  };
}

function cleanName(name) {
  const clean = typeof name === 'string' ? name.normalize('NFC').replace(/\s+/g, ' ').trim() : '';
  if (!clean) throw new Refused(400, 'Choose a name.');
  if (clean.length > MAX_NAME) throw new Refused(400, `A name can have ${MAX_NAME} characters at most.`);
  // Invisible and direction-changing characters would let one player pass for another
  if (!/^[\p{L}\p{M}\p{N} ._'-]+$/u.test(clean)) throw new Refused(400, 'A name can have only letters, digits, spaces and . _ \' -');
  return clean;
}

function checkPassword(password) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD) throw new Refused(400, `A password needs ${MIN_PASSWORD} characters at least.`);
  if (password.length > MAX_PASSWORD) throw new Refused(400, 'That password is too long.');
}

export function openAccounts(dataDir) {
  const file = path.join(dataDir, 'accounts.json');
  const byAddress = failures(10);
  const byName = failures(30);
  mkdirSync(dataDir, { recursive: true });
  // A damaged file stops the portal. Starting over would let the next visitor take the owner's place
  const data = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { invite: newCode(), accounts: [], sessions: [] };

  function save() {
    data.sessions = data.sessions.filter(s => s.expires > Date.now());
    const next = `${file}.new`;
    writeFileSync(next, JSON.stringify(data, null, 1), { mode: 0o600 });
    renameSync(next, file);
  }
  save();

  const byId = id => data.accounts.find(a => a.id === id) ?? null;
  const named = name => data.accounts.find(a => keyOf(a.name) === keyOf(name)) ?? null;
  const freeName = (name, own) => {
    const clean = cleanName(name);
    const other = named(clean);
    if (other && other !== own) throw new Refused(409, 'That name is taken.');
    return clean;
  };

  async function setPassword(account, password) {
    checkPassword(password);
    const salt = randomBytes(16).toString('hex');
    const hash = (await hashOf(password, salt)).toString('hex');
    Object.assign(account, { salt, hash });
  }

  async function matches(account, password) {
    // An unknown name takes as long as a wrong password, so the time does not tell which names exist
    const hash = await hashOf(String(password ?? '').slice(0, MAX_PASSWORD), account?.salt ?? '00'.repeat(16));
    return !!account?.hash && timingSafeEqual(hash, Buffer.from(account.hash, 'hex'));
  }

  return {
    get invite() { return data.invite; },
    get empty() { return data.accounts.length === 0; },
    owner: () => data.accounts.find(a => a.owner) ?? null,
    list: () => data.accounts.map(({ id, name, owner }) => ({ id, name, owner })),
    byId,

    /** Creates an account. The first one manages the others. profile is the folder of the decks this browser had before accounts existed. */
    async register({ name, password, code }, address, profile) {
      byAddress.check(address);
      if (!same(bare(code), bare(data.invite))) {
        byAddress.add(address);
        throw new Refused(403, 'That invite code is not right. Ask your host for it.');
      }
      freeName(name);
      const account = { id: profile && !byId(profile) ? profile : randomUUID(), name: '', owner: false, created: new Date().toISOString() };
      await setPassword(account, password);
      // Checked again, because someone else could have taken the name while the password was hashed
      account.name = freeName(name);
      account.owner = !data.accounts.some(a => a.owner);
      data.accounts.push(account);
      save();
      return account;
    },

    /** Creates the owner's account for the person at this computer, who needs neither a code nor a password. */
    registerOwner(name, profile) {
      if (this.owner()) throw new Refused(409, 'The host already has an account.');
      const account = { id: profile && !byId(profile) ? profile : randomUUID(), name: freeName(name), owner: true, created: new Date().toISOString() };
      data.accounts.push(account);
      save();
      return account;
    },

    async signIn({ name, password }, address) {
      const key = keyOf(String(name ?? '').trim().slice(0, 100));
      byAddress.check(address);
      byName.check(key);
      const account = named(key);
      // Counted before the hash, so that many attempts sent at once do not all pass the check
      byAddress.add(address);
      byName.add(key);
      if (!await matches(account, password) || !byId(account.id)) throw new Refused(403, 'The name or the password is wrong.');
      return account;
    },

    /** Changes the name, the password, or both. A password is changed only with the current one. */
    async change(account, { name, password, current }, address) {
      const clean = name === undefined ? account.name : freeName(name, account);
      if (password !== undefined) {
        if (account.hash) {
          byAddress.check(address);
          if (!await matches(account, current)) {
            byAddress.add(address);
            throw new Refused(403, 'The current password is wrong.');
          }
        }
        await setPassword(account, password);
        data.sessions = data.sessions.filter(s => s.account !== account.id);
      }
      account.name = name === undefined ? clean : freeName(clean, account);
      save();
    },

    /** Gives an account a new password, for a player who forgot theirs. */
    async reset(account) {
      const password = newCode();
      await setPassword(account, password);
      data.sessions = data.sessions.filter(s => s.account !== account.id);
      save();
      return password;
    },

    remove(account) {
      data.accounts = data.accounts.filter(a => a !== account);
      data.sessions = data.sessions.filter(s => s.account !== account.id);
      save();
    },

    renewInvite() {
      data.invite = newCode();
      save();
    },

    /** Starts a session and returns its secret, which only the player's cookie holds. */
    startSession(account) {
      const secret = randomBytes(32).toString('base64url');
      data.sessions.push({ hash: digest(secret), account: account.id, expires: Date.now() + SESSION_MS });
      save();
      return { secret, seconds: SESSION_MS / 1000 };
    },

    /** The account a session cookie belongs to, or null. */
    bySession(secret) {
      if (!secret) return null;
      const hash = digest(secret);
      const session = data.sessions.find(s => s.hash === hash && s.expires > Date.now());
      return session ? byId(session.account) : null;
    },

    endSession(secret) {
      data.sessions = data.sessions.filter(s => s.hash !== digest(secret));
      save();
    },
  };
}
