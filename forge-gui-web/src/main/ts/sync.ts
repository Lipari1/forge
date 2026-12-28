// Behind the table portal, a player's decks and settings are kept with their account. This browser holds a working copy,
// because the desktop app's public address changes each time and a browser keeps its storage by address

import { ACCOUNT_KEY, currentBackup, readBackup, UNSAVED_KEY, type Backup } from './backup';
import { deleteDeviceDeck, listDeviceDecks, putDeviceDeck, type DeviceDeck } from './deck/devicedecks';
import { onStored, store, stored } from './storage';

const ADDRESS = '/api/me/save';
const DELAY_MS = 800;

/** What this browser should hold when a page opens: the account's copy, plus the decks here that never reached it. */
export function merged(account: Backup | null, here: Backup, mine: boolean, unsaved: boolean): Backup {
  // Another player's decks stay out of this account
  if (!mine) return account ?? { ...here, storage: {}, decks: [] };
  if (!account) return here;
  if (!unsaved) return account;
  const decks = new Map<string, DeviceDeck>(account.decks.map(d => [d.id, d]));
  for (const deck of here.decks) decks.set(deck.id, deck);
  return { ...here, storage: { ...account.storage, ...here.storage }, decks: [...decks.values()] };
}

async function putInPlace(wanted: Backup, here: Backup): Promise<void> {
  for (const key of Object.keys(here.storage)) if (!(key in wanted.storage)) store(key, null);
  for (const [key, value] of Object.entries(wanted.storage)) store(key, value);
  const kept = new Map(wanted.decks.map(d => [d.id, d]));
  for (const { id } of await listDeviceDecks()) if (!kept.has(id)) await deleteDeviceDeck(id);
  for (const deck of kept.values()) await putDeviceDeck(deck);
}

/** Loads the account's decks and settings into this browser, then saves each change back. It does nothing without a portal. */
export async function loadAccount(): Promise<void> {
  // The portal marks the browsers at its tables with this cookie
  if (!/(^|; )salon=./.test(document.cookie)) return;
  try {
    const reply = await fetch(ADDRESS, { cache: 'no-store' });
    // Without the account's copy, saving this browser's could overwrite it
    if (!reply.ok) return;
    const { account, save } = await reply.json() as { account: string; save: unknown };
    const here = await currentBackup();
    const last = stored(ACCOUNT_KEY);
    const mine = last === null || last === account;
    const unsaved = last === null || stored(UNSAVED_KEY) !== null;
    await putInPlace(merged(readBackup(JSON.stringify(save)), here, mine, unsaved), here);
    store(ACCOUNT_KEY, account);
    startSaving(!save || (mine && unsaved));
  } catch {
    // The game still works. The decks then stay in this browser alone
  }
}

function startSaving(atOnce: boolean): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let saving = false;
  let again = false;
  let marking = false;
  // The mark is stored too, and must not count as a change
  const mark = (value: string | null): void => {
    marking = true;
    store(UNSAVED_KEY, value);
    marking = false;
  };
  const save = async (): Promise<void> => {
    clearTimeout(timer);
    if (saving) {
      again = true;
      return;
    }
    saving = true;
    again = false;
    try {
      const reply = await fetch(ADDRESS, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(await currentBackup()) });
      if (!reply.ok) throw new Error(String(reply.status));
      if (!again) mark(null);
    } catch {
      timer = setTimeout(() => void save(), 15_000);
    }
    saving = false;
    if (again) void save();
  };
  const changed = (): void => {
    if (marking) return;
    mark('1');
    if (saving) again = true;
    clearTimeout(timer);
    timer = setTimeout(() => void save(), DELAY_MS);
  };
  onStored(changed);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && stored(UNSAVED_KEY) !== null) void save();
  });
  if (atOnce) void save();
}
