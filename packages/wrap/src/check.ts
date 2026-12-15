// The oracle applied to a pair of texts, with the protected environments of the project.

import { firstDifference, texTokens, type Difference, type OracleOptions } from './oracle.ts';
import { environmentPredicates } from './scan.ts';
import { resolveSettings, type WrapSettings } from './settings.ts';

/** Oracle options for a text: the environments it protects, from the built-in lists and the file. */
export function oracleOptionsFor(text: string, settings?: Partial<WrapSettings>): OracleOptions {
  return environmentPredicates(text, resolveSettings(settings));
}

/**
 * The first token difference between `before` and `after`, or null when they are
 * equivalent. The protected environments are taken from `before`.
 */
export function tokenDifference(before: string, after: string, settings?: Partial<WrapSettings>): Difference | null {
  const opts = oracleOptionsFor(before, settings);
  return firstDifference(texTokens(before, opts), texTokens(after, opts));
}
