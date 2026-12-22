/**
 * The bibliography for a submission (docs/11 §5f; renderer/bib-tools.ts): a `.bib` of only the
 * entries the document cites, and the `.bbl` put into the document in place of `\bibliography`
 * and taken out again. In the Project menu, a section of their own before Project Settings…;
 * no keys of their own (Keyboard Shortcuts… gives them one).
 */

import type { Command } from './types.ts';

export const BIBLIOGRAPHY_COMMANDS: Command[] = [
  {
    id: 'bib.extract-cited',
    title: 'Extract Cited References…',
    run: 'window',
    menu: { menu: 'Project', group: 'bibliography' },
    detail: 'A new .bib of only the entries the document cites, copied as written, with their crossref entries and @string definitions',
  },
  {
    id: 'bib.inline',
    title: 'Inline Bibliography from .bbl',
    run: 'window',
    menu: { menu: 'Project', group: 'bibliography' },
    detail: 'Comment out \\bibliography{…} and put the up-to-date .bbl after it, between marker comments (BibTeX only)',
  },
  {
    id: 'bib.remove-inlined',
    title: 'Remove Inlined Bibliography',
    run: 'window',
    menu: { menu: 'Project', group: 'bibliography' },
    detail: 'Take the inlined .bbl out again and give \\bibliography{…} back as it was',
  },
];
