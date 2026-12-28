// The kinds of mana a player can have, in the order they are shown

import { COLOUR_BITS } from './gamerules';
import type { TextKey } from '../text';

/**
 * Each kind's key in the player's Mana and AvailableMana, which is Forge's mana bit (ManaAtom), and its symbol. The five colours use
 * MagicColor's bits, and colourless has its own bit.
 */
export const MANA: [number, string][] = [...COLOUR_BITS, [32, 'C']];

export const MANA_NAMES: Record<string, TextKey> = {
  W: 'lblWhite', U: 'lblBlue', B: 'lblBlack', R: 'lblRed',
  G: 'lblGreen', C: 'lblColorless',
};
