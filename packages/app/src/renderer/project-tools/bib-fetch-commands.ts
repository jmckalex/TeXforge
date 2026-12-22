/**
 * The window function of Insert → References → Add Entry from DOI or arXiv…
 * (shared/commands/bib-lookup.ts), spread into `WINDOW_COMMANDS` (renderer/commands/handlers.ts).
 */

import type { WindowCommandFn } from '../commands/handlers.ts';
import { currentProjectTools } from './controller.ts';

export const BIB_FETCH_WINDOW_COMMANDS: Record<string, WindowCommandFn> = {
  'bib.add-from-id': (c) => currentProjectTools()?.bibFetch.start((text) => c.ui.notice(text)),
};
