// @texforge/editor: the CodeMirror 6 editor for TeX sources (docs/09-editor.md §6–7): LaTeX
// language support, hard wrap as you type, the change adapter to the session's byte edits,
// completion, pairs, diagnostics, keymaps, and the shell's editor pane.

export { createEditorPane, TexEditorPane } from './pane.ts';
export type { BufferState, EditorCommand, EditorHost, EditorProbe, FileRead, FileStamp, PaneApi, ProjectLike, UserWrap, WrapOverride } from './pane.ts';
export { editorExtensions, keymapExtension, type EditorOptions, type KeymapName } from './setup.ts';
export {
  editKind, hardWrap, insertNewlineTeX, newlineSpec, primeWrapIndex, repairSelection, rewrapFile, rewrapParagraph, rewrapSelection, wrapChangesFor,
  wrapIndexOf, wrapRuler, wrapSettings, wrapStatus, type WrapStatus,
} from './wrap.ts';
export { latex, latexLanguage, texFoldRange, envTagAt, matchingEnvTag, type EnvTag } from './latex.ts';
export { texCompletion, type CompletionData, type Label, type Citation } from './completion.ts';
export { pairs, environmentRename } from './pairs.ts';
export { DiagnosticStore, lintSpec, rangeOf } from './diagnostics.ts';
export { FileBuffer } from './buffer.ts';
export { LineBytes, VersionLog, byteEdits, applyByteEdits, type ByteEdit } from './adapter.ts';
export { encodeText, encodable, describeFormat, type TextFormat, type Encoding, type Eol } from './bytes.ts';
export {
  closeEnvironment, closeEnvironmentSpec, constructSpec, environmentsUsed, insertConstruct, insertSupport, openEnvironmentsAt, packagesLoaded, usepackageChange,
  INSERT_EVENT, type InsertSpec,
} from './insert.ts';
export { EDITOR_COMMANDS, type EditorCommandFn } from './commands.ts';
export { normalKey, withoutKeys } from './released-keys.ts';
export { assistExtensions, EditorAssist, recenter, tidyTableCommand, tidyTableSpec, type AssistApi, type AssistProbe } from './assist/index.ts';
export * as projectTools from './project-tools/index.ts';
