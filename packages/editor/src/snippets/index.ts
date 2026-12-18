/**
 * Snippets' pure part (docs/18), for main and the tests: the body and file syntax, contexts'
 * conditions, the library, expansion into text and fields, and the importers. Nothing here
 * needs the editor or the DOM (the editor's side is snippets/editor.ts).
 */

export { codeEnd, hasCode, parseBody, readsFields, VARIABLES, walk, type BodyNode, type BodyProblem, type Transform } from './body.ts';
export { applyTransform, formatMatch } from './format.ts';
export { conditionHasCode, parseCondition, testCondition, ConditionError, type Condition, type ContextFacts } from './condition.ts';
export { parseSnippetFile, riskyRegex, splitHeader, type CommandDef, type FileProblem, type SnippetDef, type SnippetFile, type SourceKind } from './file.ts';
export { mayRun, PROJECT_RULE, SnippetLibrary, type Command, type GlobalCode, type LibraryFile, type LibraryOptions, type Match, type Snippet } from './library.ts';
export { expandBody, standardVariable, usesSelection, type ExpandEnv, type Expansion } from './expand.ts';
export { formatOf, importSnippets, type ImportFormat, type ImportReport, type ImportResult } from './import.ts';
export { SCRIPT_COMMAND_ID } from './library.ts';
