/**
 * Insert → References → Add Entry from DOI or arXiv… (docs/09 §7, "Bibliography files"): an
 * entry fetched by its DOI or arXiv ID, shown first, then added to the `.bib` file on screen, or
 * from a `.tex` file to the document's bibliography with a citation at the cursor. Its function is
 * in renderer/project-tools/bib-fetch.ts; the request is main's (main/bib-fetch.ts). Beside Cite
 * from Bibliography…; no key of its own (Keyboard Shortcuts… gives it one).
 */

import type { Command } from './types.ts';

export const BIB_LOOKUP_COMMANDS: Command[] = [
  {
    id: 'bib.add-from-id',
    title: 'Add Entry from DOI or arXiv…',
    run: 'window',
    menu: { menu: 'Insert', submenu: 'References', group: 'panel' },
    detail: 'Fetch a bibliography entry by its DOI or arXiv ID (only the ID is sent, to doi.org or arxiv.org), show it, then add it to the .bib file and cite it',
  },
];
