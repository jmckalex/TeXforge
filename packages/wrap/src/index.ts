// @texforge/wrap: hard wrap and indentation for TeX source, as pure functions on text
// (docs/09-editor.md). Nothing here uses Node; reading settings files is in `./node`.

export type { Change } from './changes.ts';
export { applyChanges, minimalChange } from './changes.ts';
export type { WrapSettings, WrapMode, ItemIndent, TomlResult, EditorconfigResult } from './settings.ts';
export {
  DEFAULT_SETTINGS, KEPT_BREAK, resolveSettings, parseWrapToml, settingsFromWrapTable, parseEditorconfig, settingsFromEditorconfig,
} from './settings.ts';
export { formatText, formatChanges, formatRange, formatParagraph, indentationFor, Wrapper, unwrap, unwrapText, unwrapSettings, NO_COLUMN } from './format.ts';
export type { UnwrapResult, UnwrapRange } from './format.ts';
export type { EditInfo } from './incremental.ts';
export { rewrapAfterEdit } from './incremental.ts';
export type { TextEdit } from './window.ts';
export { WrapIndex } from './window.ts';
export * as tables from './tables.ts';
export type { Scan, LineInfo, LineKind, Block } from './scan.ts';
export { scan, environmentPredicates, harvestEnvironments, predicatesFor, HARVEST_KEY_RE } from './scan.ts';
export type { Harvest } from './scan.ts';
export type { OracleOptions, Difference } from './oracle.ts';
export { texTokens, firstDifference } from './oracle.ts';
export { tokenDifference, oracleOptionsFor } from './check.ts';
export { displayWidth, codePointWidth } from './width.ts';
