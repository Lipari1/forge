// The page's text is fetched from the server first. The modules that draw the page load only after it arrives

import { loadAccount } from './sync';
import { loadText } from './text';

// The modules read the settings as they load, so the account's copy is put in place before them
await Promise.all([loadText(), loadAccount()]);
await import('./main');
