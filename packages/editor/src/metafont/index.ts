// Metafont in the editor (docs/21): MetaPost's machinery (metapost/language.ts) with Metafont's
// words and blocks: colours, folding of beginchar … endchar, indentation, completion.
import { StreamLanguage } from '@codemirror/language';
import type { Extension } from '@codemirror/state';
import { mpCompletionOf, mpExtensions, mpFoldRangeOf, mpParserOf, type MpDialect } from '../metapost/language.ts';
import { MF_BLOCKS, MF_WORDS } from './words.ts';

export { MF_BLOCKS, MF_WORDS } from './words.ts';

export const MF_WRAP_REASON = 'a Metafont file keeps its lines as they are';

export const METAFONT_DIALECT: MpDialect = { name: 'metafont', label: 'Metafont', words: MF_WORDS, blocks: MF_BLOCKS, btex: false, wrapReason: MF_WRAP_REASON };

export const metafontParser = mpParserOf(METAFONT_DIALECT);
export const metafontLanguage = StreamLanguage.define(metafontParser);
export const metafontCompletion = mpCompletionOf(METAFONT_DIALECT);
export const mfFoldRange = mpFoldRangeOf(METAFONT_DIALECT);

/** A Metafont buffer's extensions (setup.ts, for a `.mf` file). */
export function metafont(): Extension {
  return mpExtensions(METAFONT_DIALECT, metafontLanguage, metafontCompletion);
}
