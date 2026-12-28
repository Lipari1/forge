import { expect, test } from 'vitest';
import type { Backup } from '../../main/ts/backup';
import { merged } from '../../main/ts/sync';

const holding = (sound: string, ...ids: string[]): Backup => ({
  app: 'forge-web', version: 1, storage: { 'forge.sound': sound }, decks: ids.map(id => ({ id, text: `${id} from ${sound}`, format: 'Commander' })),
});

test('the account’s copy replaces what a browser holds', () => {
  expect(merged(holding('account', 'a'), holding('here', 'a', 'b'), true, false)).toEqual(holding('account', 'a'));
});

test('changes that never reached the account are kept with its decks', () => {
  const both = merged(holding('account', 'a', 'c'), holding('here', 'a', 'b'), true, true);
  expect(both.storage['forge.sound']).toBe('here');
  expect(both.decks.map(d => d.text)).toEqual(['a from here', 'c from account', 'b from here']);
});

test('a new account takes the decks this browser already has, but never another player’s', () => {
  expect(merged(null, holding('here', 'a'), true, true)).toEqual(holding('here', 'a'));
  expect(merged(null, holding('here', 'a'), false, true)).toMatchObject({ storage: {}, decks: [] });
  expect(merged(holding('account', 'z'), holding('here', 'a'), false, true)).toEqual(holding('account', 'z'));
});
