/**
 * What each entry of settings.json means, for the help's settings reference (tables.ts) and for
 * the Settings window (main/settings-form.ts), which is made from these entries: a new setting
 * documented here appears there, with a control for its `check`. The defaults are not written
 * here: the table takes them from `defaultUserSettings()`. A test (test/help.test.ts) checks that
 * every setting has an entry here and every entry a setting, and that the values written here are
 * the ones main/settings.ts accepts (`check`), so that a new or changed setting cannot reach a
 * release with the help or the window saying otherwise.
 *
 * `values` and `what` are the help's Markdown (src/help/markdown.ts), inline only.
 */

export type SettingCheck =
  | { range: readonly [number, number]; integer?: true }
  | { oneOf: readonly string[] }
  | { boolean: true }
  /** Text, at most `maxLength` characters, none of `refuses`. */
  | { text: true; maxLength: number; refuses: string };

export interface SettingDoc {
  path: string;
  /** The Settings window's label for it (default: made from the path). */
  label?: string;
  /** With `oneOf`: the Settings window's words for each value (default: the value). */
  choices?: Readonly<Record<string, string>>;
  values: string;
  what: string;
  check?: SettingCheck;
  /** Kept by TeXforge itself; listed apart, not meant to be edited. */
  internal?: true;
  /** May be absent from the defaults (written only once used). */
  optional?: true;
}

export const SETTINGS_DOC: readonly SettingDoc[] = [
  {
    path: 'editor.fontSize',
    label: 'Font size',
    values: 'a number from 6 to 72',
    what: 'The size of the source text, in points. [[View → Bigger Source Text]] and [[View → Smaller Source Text]] change it by one, between 8 and 32.',
    check: { range: [6, 72] },
  },
  {
    path: 'editor.fontFamily',
    label: 'Font',
    values: 'a CSS font list, such as `"Menlo", monospace`',
    what: 'The font of the source text. Empty: the system’s monospaced font.',
    check: { text: true, maxLength: 200, refuses: ';{}<>\\' },
  },
  {
    path: 'editor.keymap',
    label: 'Key bindings',
    choices: { default: 'Standard', emacs: 'Emacs', vim: 'Vim' },
    values: '`"default"`, `"emacs"`, `"vim"`',
    what: 'The editor’s key bindings: the platform’s usual ones, Emacs’s, or Vim’s.',
    check: { oneOf: ['default', 'emacs', 'vim'] },
  },
  {
    path: 'editor.autosave',
    label: 'Save automatically',
    choices: { off: 'Never', delay: 'After a pause in typing', focus: 'When the window loses focus' },
    values: '`"off"`, `"delay"`, `"focus"`',
    what: 'When changed files are saved without being asked: never, after a pause in typing, or when the window loses focus. [[File → Save Automatically]] sets it.',
    check: { oneOf: ['off', 'delay', 'focus'] },
  },
  {
    path: 'editor.autosaveDelayMs',
    label: 'Pause before saving',
    values: 'milliseconds, from 100 to 600000',
    what: 'With `"delay"`: how long after the last change the files are saved.',
    check: { range: [100, 600_000] },
  },
  {
    path: 'editor.referencePreviews',
    label: 'Reference previews',
    values: '`true`, `false`',
    what: 'Rest the pointer on a `\\ref`, `\\eqref`, `\\cref` or a `\\cite` to see what it points to, cut from the preview’s page: the equation, the figure or table, the heading and its first lines, the bibliography entry ([Reference previews](#reference-previews)). On a command, its definition ([Definitions of commands](#command-definitions)).',
    check: { boolean: true },
  },
  {
    path: 'editor.pasteTables',
    label: 'Paste spreadsheet cells as tables',
    values: '`true`, `false`',
    what: 'Cells copied in a spreadsheet, or tab-separated text, pasted into a LaTeX source become a booktabs table, or the rows of the tabular the cursor is in ([Tables from a spreadsheet](#tables-from-a-spreadsheet)). Off: a paste is text; [[Edit → Paste as Table]] still makes a table. [[Edit → Paste and Match Style]] always pastes text.',
    check: { boolean: true },
  },
  {
    path: 'editor.tabReindents',
    label: 'Tab re-indents the line (as AUCTeX)',
    values: '`true`, `false`',
    what: 'Tab puts the cursor’s line, or every line of the selection, at the indentation hard wrap gives it, as Tab does in Emacs’s AUCTeX; a cursor in the indentation moves to the text ([Tab re-indents](#tab-reindents)). Off: Tab indents by one step, as in most editors.',
    check: { boolean: true },
  },
  {
    path: 'editor.wrap.mode',
    label: 'Wrapping',
    choices: { fill: 'Hard wrap: fill to the column', sentence: 'Hard wrap: one sentence per line', soft: 'Soft wrap' },
    values: '`"fill"`, `"sentence"`, `"soft"`',
    what: 'Hard wrap puts line breaks into the file as you type, filling each line to the fill column or ending one at each sentence; soft wrap puts none in and shows a long line on several rows ([Wrapping: hard or soft](#wrap-modes)). For a project whose `.texforge.toml` does not choose: the project’s `[wrap]` table wins, key by key. `"off"`, the name soft wrap had before 0.7.2, is read as `"soft"`.',
    check: { oneOf: ['fill', 'sentence', 'soft'] },
  },
  {
    path: 'editor.wrap.column',
    label: 'Fill column',
    values: 'a whole number from 10 to 1000',
    what: 'The fill column, in characters, for a project that does not set its own: where hard wrap breaks lines, and where soft wrap starts a new row on screen (or the pane’s edge, if that comes first).',
    check: { range: [10, 1000], integer: true },
  },
  {
    path: 'editor.wrap.keepBreaks',
    label: 'Keep typed line breaks',
    values: '`true`, `false`',
    what: 'With hard wrap, keep the line breaks you type inside a paragraph, marked ↵, when the paragraph is rewrapped ([Kept line breaks](#kept-line-breaks)). [[Project → Wrap → Keep Typed Line Breaks]] sets it.',
    check: { boolean: true },
  },
  {
    path: 'editor.wrap.braceIndent',
    label: 'Indent inside braces',
    values: '`true`, `false`',
    what: 'Indent a line that begins inside braces, such as the second line of a footnote, one step for each brace still open, as AUCTeX does ([Lists and indentation](#lists-and-indentation)). For a project that does not set `brace-indent`.',
    check: { boolean: true },
  },
  {
    path: 'editor.wrap.itemIndent',
    label: 'Items',
    choices: { hanging: '\\item at its list’s level (as AUCTeX)', nested: '\\item one step inside its list' },
    values: '`"hanging"`, `"nested"`',
    what: 'Where an `\\item` line goes: at the list’s own level, its text one step inside, as AUCTeX does; or one step inside its list, its text a step deeper ([Lists and indentation](#lists-and-indentation)). For a project that does not set `item-indent`.',
    check: { oneOf: ['hanging', 'nested'] },
  },
  {
    path: 'editor.spellcheck',
    label: 'Check spelling while typing',
    values: '`true`, `false`',
    what: 'Mark misspelt words as you type. [[Edit → Spelling → Check Spelling While Typing]] sets it. Off a Mac, turning it on downloads the dictionaries.',
    check: { boolean: true },
  },
  {
    path: 'editor.typewriter',
    label: 'Typewriter mode',
    values: '`true`, `false`',
    what: 'Keep the cursor’s line in the middle of the pane as you type. [[View → Typewriter Mode]] sets it.',
    check: { boolean: true },
  },
  {
    path: 'ui.sidebar',
    label: 'Show the side bar',
    values: '`true`, `false`',
    what: 'Whether the side bar is shown. [[View → Toggle Side Bar]] sets it.',
    check: { boolean: true },
  },
  {
    path: 'ui.sidebarTab',
    label: 'Side bar tab',
    choices: { files: 'Files', outline: 'Outline', problems: 'Problems', search: 'Search' },
    values: '`"files"`, `"outline"`, `"problems"`, `"search"`',
    what: 'The side bar’s tab.',
    check: { oneOf: ['files', 'outline', 'problems', 'search'] },
  },
  {
    path: 'ui.split',
    label: 'Editor’s share of the width',
    values: 'a fraction from 0.15 to 0.85',
    what: 'How much of the width beside the side bar the editor has; dragging the divider sets it.',
    check: { range: [0.15, 0.85] },
  },
  {
    path: 'ui.sidebarWidth',
    label: 'Side bar width',
    values: 'pixels, from 150 to 600',
    what: 'The side bar’s width; dragging its right edge sets it. It never takes more than half the window.',
    check: { range: [150, 600] },
  },
  {
    path: 'ui.swapped',
    label: 'Preview on the left',
    values: '`true`, `false`',
    what: 'The preview on the left and the editor on the right. [[View → Swap Editor and Preview]] sets it.',
    check: { boolean: true },
  },
  {
    path: 'ui.previewTheme',
    label: 'Preview',
    choices: { paper: 'Paper', night: 'Night' },
    values: '`"paper"`, `"night"`',
    what: 'The pages as printed, or with their colours inverted for a dark room. [[View → Night Preview]] sets it.',
    check: { oneOf: ['paper', 'night'] },
  },
  {
    path: 'ui.theme',
    label: 'Appearance',
    choices: { system: 'Follow the system', light: 'Light', dark: 'Dark' },
    values: '`"system"`, `"light"`, `"dark"`',
    what: 'The colours of the windows: the system’s choice, or always light or dark. [[View → Appearance]] sets it.',
    check: { oneOf: ['system', 'light', 'dark'] },
  },
  {
    path: 'ui.toolbar',
    label: 'Show the toolbar',
    values: '`true`, `false`',
    what: 'Whether the editor’s toolbar is shown. [[View → Hide Toolbar]] sets it.',
    check: { boolean: true },
  },
  {
    path: 'snippets.enabled',
    label: 'Expand snippets',
    values: '`true`, `false`',
    what: 'Whether snippets expand at all: with Tab, as typed, or from [[Scripts → Snippets Here…]]. Off until you turn it on. Commands from snippet files stay in the menus either way.',
    check: { boolean: true },
  },
  {
    path: 'snippets.autoExpand',
    label: 'Expand as typed',
    values: '`true`, `false`',
    what: 'Whether snippets marked to expand as typed (`A`) do so. Off: they wait for Tab like the others.',
    check: { boolean: true },
  },
  {
    path: 'snippets.builtin',
    label: 'TeXforge’s own snippets',
    values: '`true`, `false`',
    what: 'The LaTeX snippets that come with TeXforge (fractions, subscripts, Greek letters, environments). Yours come before them either way.',
    check: { boolean: true },
  },
  {
    path: 'snippets.project',
    label: 'A project’s own snippets and scripts',
    values: '`true`, `false`',
    what: 'Whether the snippets and scripts a project keeps in `.texforge/snippets/` are used. The Scripts menu lists the files in use.',
    check: { boolean: true },
  },
  {
    path: 'ui.gitMarks',
    label: 'Show changes from Git',
    values: '`true`, `false`',
    what: 'Marks in the editor’s gutter for lines changed since the last commit. [[View → Show Changes from Git]] sets it.',
    check: { boolean: true },
  },
  {
    path: 'keys',
    values: 'command id → key, or `null`',
    what: 'Your own keys for commands ([Changing a key](#changing-a-key)). The Keyboard Shortcuts page writes them.',
  },
  {
    path: 'outsideFiles',
    label: 'Files outside a project',
    choices: { allow: 'Any file your account can read', ask: 'Only those you allow' },
    values: '`"allow"`, `"ask"`',
    what: 'Whether a project may read files outside its folder: any your account can read, or only those you allow one by one ([Files outside the project](#files-outside-the-project)). Only you can set it: a project cannot.',
    check: { oneOf: ['allow', 'ask'] },
  },
  {
    path: 'tikzFigures',
    label: 'Save TikZ figures in the project folder',
    values: '`true`, `false`',
    what: 'With `\\tikzexternalize`, TeXforge makes each picture’s figure itself and, with this on, saves it beside the document as pdflatex would, never over a file it did not make ([TikZ figures](#tikz-figures)). Off: the figures stay in TeXforge’s memory. Only you can set it: a project cannot.',
    check: { boolean: true },
  },
  {
    path: 'savedTypesetting.enabled',
    label: 'Save typesetting between sessions',
    values: '`true`, `false`',
    what: 'Keep each document’s typesetting when TeXforge is idle and when the document closes, and read it back when it opens again: its pages are live at once, and what changed while it was closed is typeset again ([Saved typesetting](#saved-typesetting)). It is kept in TeXforge’s data folder, never in the project. Off: every document is typeset from the beginning when it opens.',
    check: { boolean: true },
  },
  {
    path: 'savedTypesetting.sizeLimitMB',
    label: 'Room for saved typesetting',
    values: 'a whole number of megabytes from 256 to 102400',
    what: 'How much disk space all documents’ saved typesetting may take together, in megabytes (2048, 2 GB, at first). The documents opened longest ago go first; one document takes a quarter of it at most.',
    check: { range: [256, 102400], integer: true },
  },
  {
    path: 'checkForUpdates',
    label: 'Check for updates',
    values: '`true`, `false`',
    what: 'Ask GitHub, a little after TeXforge starts and then at most once a day, whether a newer version is out, and say so in a notice if it is ([Updates](#updates)). [[TeXforge → Check for Updates…]] asks whatever this says.',
    check: { boolean: true },
  },
  {
    path: 'tree.choice',
    label: 'TeX installation',
    values: '`"auto"`, `"texlive"`, `"builtin"`',
    what: 'Kept for a later version; it changes nothing yet. TeXforge always uses your TeX Live.',
    check: { oneOf: ['auto', 'texlive', 'builtin'] },
  },
  { path: 'version', values: '', what: 'The version of the file’s layout.', internal: true },
  { path: 'window', values: '', what: 'The size and place of the last window, for the next one.', internal: true },
  { path: 'recentProjects', values: '', what: 'The folders of [[File → Open Recent]], most recent first.', internal: true },
  { path: 'trust', values: '', what: 'Left from earlier versions; permissions are now kept in files of their own beside settings.json.', internal: true },
  { path: 'projectMain', values: '', what: 'The main file you chose, for each project in which TeXforge had to ask.', internal: true },
  { path: 'palette', values: '', what: 'The symbol palette’s place and size, its tab, and the symbols used last.', internal: true, optional: true },
  { path: 'bibPanel', values: '', what: 'The bibliography panel’s place and size, and the citation command chosen last.', internal: true, optional: true },
  {
    path: 'editor.wrapChoice',
    values: '`"hard"`, `"soft"`, `"set"`',
    what: 'Your answer when TeXforge asked, the first time hard wrap broke a line you were typing, whether to keep hard wrap or switch to soft wrap (`"set"`: you had chosen a mode yourself, so it never asked). Present, the question is not asked again ([Wrapping: hard or soft](#wrap-modes)).',
    check: { oneOf: ['hard', 'soft', 'set'] },
    internal: true,
    optional: true,
  },
];
