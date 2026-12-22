/**
 * Settings → Bibliography Files, the patterns of new citation keys (`bib.keyPattern`,
 * `bib.keyPatternTwoAuthors`, `bib.keyPatternManyAuthors`; `@texforge/editor/bibfile` `makeKey`):
 * the window's line of examples, made from the patterns as they stand, so that it changes as they
 * are typed, and the reason a pattern is refused. Pure.
 */

import { keyPatternProblem, makeKey, type KeyFields, type KeyPatterns } from '@texforge/editor/bibfile';

import type { FormSection } from '../shared/settings-window-api.ts';

/** Made-up entries: one author, two, three. */
const EXAMPLES: readonly KeyFields[] = [
  { author: 'Quill, Ada', year: '2019', title: 'The Theory of Tides' },
  { author: 'Ortiz, Ben and Lind, Cara', year: '2021', title: 'A Grammar of Signals' },
  { author: 'van Dijk, Dora and Sato, Eli and Moss, Finn', year: '2023', title: 'On Shared Ground' },
];

/** What the patterns make of the made-up entries: `quill2019theory, ortiz2021grammar, vandijk2023shared`. */
export function keyPatternExamples(patterns: KeyPatterns | undefined): string {
  return EXAMPLES.map((f) => makeKey(f, undefined, patterns)).join(', ');
}

/** The section's line of examples, below its patterns. */
export function keyPatternNote(patterns: KeyPatterns | undefined): NonNullable<FormSection['notes']>[number] {
  return {
    id: 'bib-key-examples',
    label: 'Examples',
    text: keyPatternExamples(patterns),
    help: [
      {
        t: 'text',
        text: 'The keys these patterns make for three made-up entries: Ada Quill, “The Theory of Tides” (2019); Ben Ortiz and Cara Lind, “A Grammar of Signals” (2021); Dora van Dijk, Eli Sato and Finn Moss, “On Shared Ground” (2023).',
      },
    ],
  };
}

/** Why a key pattern is refused, for the window; null for another setting. */
export function keyPatternMessage(id: string, value: unknown): string | null {
  if (!/^bib\.keyPattern/.test(id)) return null;
  if (typeof value !== 'string') return 'Enter a pattern, such as %A:%y.';
  return keyPatternProblem(value.trim());
}
