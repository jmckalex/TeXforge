/**
 * Prints the keyboard shortcut table that the command registry makes (docs/11 §5a keeps a copy
 * between its `shortcuts:begin` and `shortcuts:end` markers; a test compares the two).
 * `npm run shortcuts -w @texforge/app` prints the macOS table; `-- --other` the Windows and Linux one.
 */

import { shortcutTable } from '../src/shared/commands/index.ts';

process.stdout.write(`${shortcutTable(process.argv.includes('--other') ? 'other' : 'mac')}\n`);
