// @texforge/editor: the CodeMirror 6 editor for TeX sources (docs/09-editor.md §6–7): LaTeX
// language support, hard wrap as you type, the change adapter to the session's byte edits,
// completion, pairs, diagnostics, keymaps, and the shell's editor pane.

export { createEditorPane, TexEditorPane } from './pane.ts';
export { fileOfPageText, findInSource, type Found, type PageText, type PageTextPlace } from './from-page.ts';
export type { BufferState, EditorCommand, EditorHost, EditorProbe, FileRead, FileStamp, PaneApi, PictureAtCursor, ProjectLike, TableAtCursor, ReferencePreviewAnswer, ReferencePreviewRequest, UserWrap, WrapChoice, WrapOverride } from './pane.ts';
export { labelBlock, labelOffset, referenceAt, referencePreviews, REFERENCE_HOVER_MS, type LabelBlock, type ReferenceAt, type ReferencePreview } from './ref-preview.ts';
export { editorExtensions, keymapExtension, languageOfFile, type EditorLanguage, type EditorOptions, type KeymapName } from './setup.ts';
export { metapost, metapostLanguage, metapostParser, mpFoldRange } from './metapost/index.ts';
export { metafont, metafontLanguage, metafontParser, mfFoldRange } from './metafont/index.ts';
export { postscript, postscriptLanguage, psFoldRange } from './postscript/index.ts';
export { offsetOf, placeOf, topLine, type TabPlace, type TextPlace } from './places.ts';
export { followAppearance, pageIsDark } from './appearance.ts';
export {
  editKind, hardWrap, insertNewlineTeX, isOptionQ, newlineSpec, primeWrapIndex, repairSelection, rewrapFile, rewrapParagraph, rewrapSelection, toggleKeptBreak, wrapChangesFor,
  wrapIndexOf, wrapRuler, wrapSettings, wrapStatus, type WrapStatus, unwrapParagraphs, unwrapDocument, hardWrapBroke, wrapMarkField,
} from './wrap.ts';
export { latex, latexLanguage, texFoldRange, envTagAt, matchingEnvTag, type EnvTag } from './latex.ts';
export { codeHighlighting, codeRegions, type CodeRegion } from './code.ts';
export { texCompletion, type CompletionData, type Label, type Citation } from './completion.ts';
export { pairs, environmentRename } from './pairs.ts';
export { DiagnosticStore, lintSpec, rangeOf, type DiagnosticAction } from './diagnostics.ts';
export { fixAt, lintMessage, offsetOfColumn, parseWarningList, rangeOfWarning, type LintFix, type LintReply, type LintRequest, type LintWarning } from './lint/chktex.ts';
export { LINTED_FILE, LintWatch } from './lint/watch.ts';
export { FileBuffer } from './buffer.ts';
export { LineBytes, VersionLog, byteEdits, applyByteEdits, type ByteEdit } from './adapter.ts';
export { encodeText, encodable, describeFormat, type TextFormat, type Encoding, type Eol } from './bytes.ts';
export {
  closeEnvironment, closeEnvironmentSpec, constructSpec, environmentsUsed, insertConstruct, insertSupport, openEnvironmentsAt, packagesLoaded, usepackageChange,
  INSERT_EVENT, type InsertSpec,
} from './insert.ts';
export { EDITOR_COMMANDS, type EditorCommandFn } from './commands.ts';
export { makeKeyPlan, type MakeKeyPlan } from './bib/write.ts';
export { normalKey, withoutKeys } from './released-keys.ts';
export { assistExtensions, EditorAssist, recenter, tidyTableCommand, tidyTableSpec, type AssistApi, type AssistProbe, type PackageAdded } from './assist/index.ts';
export { setTableEditing, TABLE_COMMAND_TITLES, type GalleryChoice, type TableCommand } from './assist/index.ts';
export * as projectTools from './project-tools/index.ts';
export {
  expandSnippet, findMatches, insertSnippet, scriptsSettled, snippetConfig, snippetSpec,
  type ScriptHost, type SnippetCodeRequest, type SnippetCodeResult, type SnippetConfig,
} from './snippets/editor.ts';
export { describeCondition, describeFacts, explainAt, previewOf, snippetsHere, type Trace, type TraceRow } from './snippets/explain.ts';
export { asOneStep, beginOneStep, endOneStep, oneStepSupport } from './snippets/one-step.ts';
export {
  currentRecording, keyEvent, keyName, macroScript, MacroRecorder, replay, replayOnLines, startRecording, stopRecording, typeText,
  type MacroStep, type ReplayOptions,
} from './snippets/macro.ts';
export { contextFactsAt, environmentsAt, argumentAt } from './snippets/tex-context.ts';
export { snippetDiagnostics, snippetFileEditing } from './snippets/file-editor.ts';
export { packageAt, packageAtPos, type PackageAt } from './package-docs.ts';
export { contextPictureAt, contextTargetAt, editorContextMenu, type ContextTarget } from './context-menu.ts';
export { clearFlash, flashOutside, outsideEditSpec, outsideSuggestion, suggestOutside, type OutsideChange, type OutsideEditOutcome, type Suggestion } from './outside-edit.ts';
export { ASSISTANT_EDIT_EVENT, cursorInsert, resolveReplacements, selectionReplace, type AssistantReplacement, type BufferNow, type Resolved } from './assistant-edit.ts';
export { addTableLink, mapTableLink, removeTableLink, setTablePending, TABLE_APPLY_EVENT, TABLE_WINDOW_ENVS, tableApplySpec, tableInText, tableLinkAt, tableLinkOf, tableLinks, tableMarksOf, tablePending, tableToLink, type TableApplyOutcome, type TableLinkRange, type TableToLink } from './table-link.ts';
export { addPictureLink, mapPictureLink, newPictureBlock, PICTURE_APPLY_EVENT, pictureApplySpec, pictureLabel, pictureLinkAt, pictureLinkOf, pictureLinks, pictureMarksOf, picturePending, picturesOnLine, pictureToLink, removePictureLink, setPictureEditing, setPicturePending, type PictureApplyOutcome, type PictureLinkRange, type PictureOnLine, type PictureWrap } from './picture-link.ts';
