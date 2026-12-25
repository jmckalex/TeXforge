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
  /**
   * Text, at most `maxLength` characters, none of `refuses`. `sample`: for text of a form of its
   * own (a list of ChkTeX's warnings), a valid value that stays valid repeated (the help's test
   * checks the limits with it rather than with letters).
   */
  | { text: true; maxLength: number; refuses: string; sample?: string };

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
    path: 'editor.pasteRichText',
    label: 'Paste formatted text as LaTeX',
    values: '`true`, `false`',
    what: 'Text copied in Word, Google Docs, Pages, TextEdit or a web page, pasted into a LaTeX source, becomes LaTeX: emphasis, footnotes, lists, links, headings, quotes and dashes, special characters escaped ([Text from Word or a web page](#formatted-text)). Off: a paste is text; [[Edit → Paste as LaTeX]] still converts. [[Edit → Paste and Match Style]] always pastes text.',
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
    what: 'The fill column, in characters, for a project that does not set its own: where hard wrap breaks lines, and where soft wrap starts a new row on screen (or the pane’s edge, if that comes first). With a proportional font the ruler stands where a line of that many characters of ordinary English ends, with a little room to spare.',
    check: { range: [10, 1000], integer: true },
  },
  {
    path: 'editor.wrapToWindow',
    label: 'Wrap to window width',
    values: '`true`, `false`',
    what: 'With soft wrap, break the rows at the editor’s edge, however wide the window is, instead of at the fill column, and draw no ruler. With hard wrap nothing changes, since its line breaks are in the file. [[View → Wrap to Window Width]] (Option-Z) switches it.',
    check: { boolean: true },
  },
  {
    path: 'editor.scaleText',
    label: 'Scale text to the editor’s width',
    values: '`true`, `false`',
    what: 'Make the text as large as it can be with the fill column still at the editor’s right edge, and follow the editor as it gets wider or narrower, between 8 and 32 px. The font size is kept and is back when this is off. [[View → Scale Text to Editor Width]] switches it.',
    check: { boolean: true },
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
    label: 'Show the left side bar',
    values: '`true`, `false`',
    what: 'Whether the left side bar is shown, while it has a panel. [[View → Toggle Left Side Bar]] sets it.',
    check: { boolean: true },
  },
  {
    path: 'ui.sidebarTab',
    label: 'Left side bar tab',
    choices: { files: 'Files', outline: 'Outline', problems: 'Problems', search: 'Search', notes: 'Notes' },
    values: '`"files"`, `"outline"`, `"problems"`, `"search"`, `"notes"`',
    what: 'The panel in front in the left side bar’s top place: its tab, while the five are together there.',
    check: { oneOf: ['files', 'outline', 'problems', 'search', 'notes'] },
  },
  {
    path: 'ui.split',
    label: 'Editor’s share of the width',
    values: 'a fraction from 0.15 to 0.85',
    what: 'How much of the width between the side bars the editor has; dragging the divider sets it.',
    check: { range: [0.15, 0.85] },
  },
  {
    path: 'ui.sidebarWidth',
    label: 'Left side bar width',
    values: 'pixels, from 150 to 600',
    what: 'The left side bar’s width; dragging its right edge sets it. It never takes more than half the window, and with the AI panel in it, it is shown at least 240 pixels wide.',
    check: { range: [150, 600] },
  },
  {
    path: 'ui.aiBar',
    label: 'Show the AI side bar',
    values: '`true`, `false`',
    what: 'Whether the AI panel is switched on, on the right of the window unless you moved it ([The AI side bar](#ai-side-bar)). [[View → AI Side Bar]] sets it.',
    check: { boolean: true },
  },
  {
    path: 'ui.aiBarWidth',
    label: 'Right side bar width',
    values: 'pixels, from 240 to 700',
    what: 'The right side bar’s width, whatever is in it; dragging its left edge sets it. It never takes more than half the window.',
    check: { range: [240, 700] },
  },
  {
    path: 'ui.rightSidebar',
    label: 'Show the right side bar',
    values: '`true`, `false`',
    what: 'Whether the right side bar is shown, while it has a panel. [[View → Toggle Right Side Bar]] sets it.',
    check: { boolean: true },
  },
  {
    path: 'ui.panelPlaces',
    label: 'Where the panels are',
    values: 'for each of `files`, `outline`, `problems`, `search`, `notes` and `ai`: `"left-top"`, `"left-bottom"`, `"right-top"` or `"right-bottom"`',
    what: 'The side bar of each panel, and its place there, top or bottom ([Moving panels](#moving-panels)). [[View → Move Panel]], the menu of a panel’s tab and dragging the tab set it.',
  },
  {
    path: 'ui.frontPanels',
    values: 'place → panel, for `"left-bottom"`, `"right-top"` and `"right-bottom"`',
    what: 'The panel in front in each of those places (the left side bar’s top one is `ui.sidebarTab`).',
    internal: true,
  },
  {
    path: 'ui.aiInFront',
    values: '`true`, `false`',
    what: 'Whether the AI panel is in front of the other panels of its place.',
    check: { boolean: true },
    internal: true,
  },
  {
    path: 'ui.sidebarSplit',
    label: 'Left side bar: the top’s share of the height',
    values: 'a fraction from 0.05 to 0.95',
    what: 'While both places of the left side bar have panels, how much of its height the top one has; dragging the divider between them sets it.',
    check: { range: [0.05, 0.95] },
  },
  {
    path: 'ui.rightSidebarSplit',
    label: 'Right side bar: the top’s share of the height',
    values: 'a fraction from 0.05 to 0.95',
    what: 'The same for the right side bar.',
    check: { range: [0.05, 0.95] },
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
    what: 'The colours of the windows: the system’s choice, or always light or dark. [[View → Appearance]] sets it. A colour theme in use decides light or dark itself (`ui.colorTheme`).',
    check: { oneOf: ['system', 'light', 'dark'] },
  },
  {
    path: 'ui.colorTheme',
    label: 'Colour theme',
    values: 'the ID of an installed theme, such as `"dracula-theme.theme-dracula/dracula-theme"`, or `""`; at most 200 characters of a–z, 0–9, `.`, `_`, `-` and `/`',
    what: 'The VS Code colour theme in use ([Colour themes](#colour-themes)). While it is in use its own light or dark counts, not `ui.theme`. Empty, or the ID of a theme that is not installed: TeXforge’s own colours. [[View → Appearance]] and the Themes part of the Settings window set it.',
    check: { text: true, maxLength: 200, refuses: 'A ;{}<>"\\', sample: 'dracula-theme.theme-dracula/dracula-theme' },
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
    path: 'notes.tags',
    label: 'Comment tags',
    values: 'words separated by commas, such as `"TODO, FIXME"`; at most 500 characters, no `{`, `}` or `%`',
    what: 'A comment whose text begins with one of these words is a note in the Notes panel ([Notes](#notes)): followed by a colon in any case (`% TODO: …`, `% Todo: …`), or in capitals and followed by a space (`% XXX check`). Empty: no comment is a note. A project’s `[notes] tags` adds to them.',
    check: { text: true, maxLength: 500, refuses: '{}%' },
  },
  {
    path: 'notes.commands',
    label: 'Note commands',
    values: 'command names separated by commas, the backslash optional, such as `"todo, missingfigure, fix"`; at most 500 characters, no `{`, `}` or `%`',
    what: 'Each use of these commands is a note in the Notes panel, also inside a comment (`% \\fix{…}`), with the first line of its first argument as its text ([Notes](#notes)). Add the commands your documents define for notes. A project’s `[notes] commands` adds to them.',
    check: { text: true, maxLength: 500, refuses: '{}%' },
  },
  {
    path: 'bib.checks',
    label: 'Check .bib files as you type',
    values: '`true`, `false`',
    what: 'Mistakes in a `.bib` file are underlined as you type and listed in Problems: syntax errors, a key used twice, a field the entry type needs, a field given twice, an `@string` nothing defines, names separated by commas, two entries for the same work ([Mistakes caught as you type](#bib-checks)). Off: none are.',
    check: { boolean: true },
  },
  {
    path: 'bib.hints',
    label: 'Hints in .bib files',
    values: '`true`, `false`',
    what: 'With the checks on, faint underlines for a capitalised word in a title that a style may print in lower case (a name, an acronym), and for a page range written with one hyphen. Hints are not listed in Problems.',
    check: { boolean: true },
  },
  {
    path: 'bib.fieldOrder',
    label: 'Field order',
    values: 'field names separated by commas, such as `"author, title, journal, year"`; at most 400 characters; empty: the file’s own order',
    what: 'The order of fields in entries that TeXforge writes in a `.bib` file: [[Edit → BibTeX → Tidy Entry]], [[Edit → BibTeX → Tidy File]], new entries from a template and pasted entries. The fields named come first, in this order; the others follow in the order the file’s entries of that type usually have. Empty: the file’s own order ([Writing entries](#writing-entries)).',
    check: { text: true, maxLength: 400, refuses: '{}%"=#' },
  },
  {
    path: 'bib.layOutPastes',
    label: 'Lay out pasted entries',
    values: '`true`, `false`',
    what: 'Entries pasted into a `.bib` file (from Google Scholar, a publisher’s page, another file) are written in the file’s layout, with a key made where the pasted one is taken; the notice offers Paste as Is. Off: they go in as copied ([Writing entries](#writing-entries)).',
    check: { boolean: true },
  },
  {
    path: 'bib.keyPattern',
    label: 'Citation keys',
    values: 'a pattern of at most 100 characters, such as `"%A:%y"`; no blank space and none of `, { } ( ) " # \' = \\ ~`',
    what: 'The form of the keys TeXforge makes for new entries in a `.bib` file, for one author, and for more when the next two are empty ([Citation keys](#bib-keys)). `%a`, `%A`: the first author’s surname, in lower case or capitalised (`vanfraassen`, `VanFraassen`); `%b` `%B`, `%c` `%C`: the second and third authors’; `%n`, `%N`: all the authors’, with what is between square brackets after it between them (`%N[/]`: `Lewis/Skyrms/Nash`); `%y`: the year; `%t`, `%T`: the title’s first word that is not a short word such as “the”. Editors stand in when there are no authors. Anything else is kept as it is. Empty: `%a%y%t`, as Google Scholar makes keys (`nash1950equilibrium`).',
    check: { text: true, maxLength: 100, refuses: ' ,{}()"#\'=\\~' },
  },
  {
    path: 'bib.keyPatternTwoAuthors',
    label: 'Keys for two authors',
    values: 'a pattern, as for `bib.keyPattern`, such as `"%A/%B:%y"`',
    what: 'The form of a new key when the entry has two authors (`Lewis/Skyrms:1996` from `%A/%B:%y`). Empty: as for one author.',
    check: { text: true, maxLength: 100, refuses: ' ,{}()"#\'=\\~' },
  },
  {
    path: 'bib.keyPatternManyAuthors',
    label: 'Keys for three or more authors',
    values: 'a pattern, as for `bib.keyPattern`, such as `"%A/etal:%y"`',
    what: 'The form of a new key when the entry has three or more authors, or ends its list with “and others” (`Nash/etal:1950` from `%A/etal:%y`). Empty: as for one author.',
    check: { text: true, maxLength: 100, refuses: ' ,{}()"#\'=\\~' },
  },
  {
    path: 'bib.treatLinkedAsProject',
    label: 'Treat linked bibliographies as part of the project',
    values: '`true`, `false`',
    what: 'A `.bib` file in the project that is a symbolic link to a `.bib` file outside the project counts as one of the project’s own: [[Edit → Rename Label or Citation Key…]] changes it with the others, ticked and without asking first, Find in Project searches it, and [[Insert → References → Add Entry from DOI or arXiv…]] adds entries to it rather than putting them on the clipboard. These write to the file outside the project that the link points to; the link stays as it is. Off (the default): those tools treat it as a file outside the project. Opening and saving it in the editor work either way ([A linked bibliography](#bib-linked)). It does nothing when `outsideFiles` is `"ask"`. Only you can set it: a project cannot.',
    check: { boolean: true },
  },
  {
    path: 'lint.chktex',
    label: 'Check TeX files with ChkTeX',
    values: '`true`, `false`',
    what: 'ChkTeX checks the TeX file shown when you pause typing, and marks what it finds with a faint dotted line: a space before `\\cite` or `\\ref` that should be `~`, `-` where a range wants `--`, `...` for `\\ldots`, spacing after an abbreviation, quotes the wrong way round. They are listed in Problems under ChkTeX, apart from TeX’s own errors, some with a fix ([Lint](#lint)). A project’s `.chktexrc` and `% chktex N` in a file are honoured. Off: nothing is checked.',
    check: { boolean: true },
  },
  {
    path: 'lint.warnings',
    label: 'Warnings changed',
    values: 'ChkTeX’s warning numbers, each with `-` (left out) or `+` (turned on), separated by blanks or commas, such as `"-24 -36 +46"`; at most 300 characters',
    what: 'Which of ChkTeX’s warnings you see, after its own choice and the project’s `.chktexrc`: `-24` leaves out warning 24, `+46` turns on warning 46, which ChkTeX leaves off. Each mark’s message ends with its number. To hide one place only, put `% chktex 24` at the end of its line ([Lint](#lint)).',
    check: { text: true, maxLength: 300, refuses: '{}%"', sample: '-1 ' },
  },
  {
    path: 'ui.gitMarks',
    label: 'Show changes from Git',
    values: '`true`, `false`',
    what: 'Marks in the editor’s gutter for lines changed since the last commit. [[View → Show Changes from Git]] sets it.',
    check: { boolean: true },
  },
  {
    path: 'ai.backend',
    label: 'Who answers',
    choices: { openai: 'A model server', 'claude-code': 'Claude Code on this computer' },
    values: '`"openai"`, `"claude-code"`',
    what: 'Who answers in the AI side bar: a model server that speaks OpenAI’s API (`"openai"`), or the Claude Code program installed on this computer (`"claude-code"`) ([The AI side bar](#ai-side-bar)). The side bar’s model menu and the Settings window set it.',
    check: { oneOf: ['openai', 'claude-code'] },
  },
  {
    path: 'ai.omlx',
    label: 'Use oMLX on This Mac',
    values: '`true`, `false`',
    what: 'The model server is oMLX on this Mac: TeXforge reads its address and key from oMLX’s own settings file each time it needs them, and keeps no copy ([oMLX on this Mac](#ai-bar-omlx)). Only you can set it: a project cannot.',
    check: { boolean: true },
  },
  {
    path: 'ai.address',
    label: 'Address',
    values: 'a server’s address, such as `"http://127.0.0.1:8002/v1"`, or `""`; at most 500 characters',
    what: 'The model server’s address, while `ai.omlx` is off. `https://` goes anywhere; plain `http://` only to this Mac, private networks and Tailscale. Its key is not a setting: TeXforge keeps it encrypted in a file of its own. Only you can set it: a project cannot.',
    check: { text: true, maxLength: 500, refuses: '?#', sample: 'https://127.0.0.1:8002/v1' },
  },
  {
    path: 'ai.model',
    label: 'Model',
    values: 'a model’s name, at most 200 characters, or `""`',
    what: 'The model the server is asked for. The side bar’s model menu and the Settings window set it.',
    check: { text: true, maxLength: 200, refuses: '\n\t' },
  },
  {
    path: 'ai.claudeModel',
    label: 'Model',
    values: 'a model’s name as Claude Code takes it, such as `"opus"` or `"claude-fable-5-2"`, or `""`; at most 200 characters',
    what: 'The model Claude Code is asked for; empty: Claude Code’s own choice. The side bar’s model menu and the Settings window set it, by its full name, which stays at its version. A short name such as `"opus"` means what your Claude Code takes it for, so it can move to a newer version with the program.',
    check: { text: true, maxLength: 200, refuses: '\n\t' },
  },
  {
    path: 'ai.claudeEffort',
    label: 'Effort',
    choices: { '': 'Default', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra High', max: 'Max' },
    values: '`""`, `"low"`, `"medium"`, `"high"`, `"xhigh"`, `"max"`',
    what: 'How much Claude Code has the model think before it answers; empty: the model’s own level. A model that does not take the level set works at the next one below that it takes. The side bar’s effort menu and the Settings window set it.',
    check: { oneOf: ['', 'low', 'medium', 'high', 'xhigh', 'max'] },
  },
  {
    path: 'ai.claudePath',
    label: 'Program’s path',
    values: 'a full path, such as `"/opt/homebrew/bin/claude"`, or `""`; at most 1024 characters',
    what: 'Where the `claude` program is, if TeXforge does not find it by itself (empty: TeXforge looks in your `PATH` and the usual places). Only you can set it: a project cannot, as the program runs with your permissions.',
    check: { text: true, maxLength: 1024, refuses: '\n\t', sample: '/usr/local/bin/claude' },
  },
  {
    path: 'ai.tools',
    label: 'Tools',
    choices: { own: 'The side bar’s own', mcp: 'TeXforge’s MCP server' },
    values: '`"own"`, `"mcp"`',
    what: 'Whose rules the AI in the side bar works by. Its tools are the same: those of TeXforge’s MCP server. `"own"`: with the side bar’s own rules on top (no linked or hidden files, no commands that run programs, and its care for the cursor and the spaces around an edit); `"mcp"`: just as another assistant that connects to TeXforge gets them. Only you can set it: a project cannot.',
    check: { oneOf: ['own', 'mcp'] },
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
    path: 'assistant.mcp',
    label: 'Let AI assistants use TeXforge’s MCP server',
    values: '`true`, `false`',
    what: 'Let an AI assistant (Claude Code, Claude Desktop) use TeXforge’s MCP server to typeset a project, read its files and look at its pages ([Turning it off](#ai-assistant-off)). Off, the server offers the assistant no tools and opens no project, a server already running refuses every tool from then on, and no assistant can connect to a window, whatever the next setting says. The AI side bar works through the same server: off, its AI has no tools either, and answers without seeing your project. After turning it on again, restart the server in the assistant (or the assistant itself).',
    check: { boolean: true },
  },
  {
    path: 'assistant.connect',
    label: 'Let an AI assistant connect to the window',
    values: '`true`, `false`',
    what: 'Let an AI assistant that uses TeXforge’s MCP server (Claude Code, Claude Desktop) connect to the window of the project it works on: read the open files, unsaved changes included, edit them in the editor (each edit one step of Undo), and typeset with the window ([An assistant in the window](#ai-assistant-window)). Each project asks you once, and an assistant connected is shown in the window with Disconnect, which also forgets the project’s answer. It never saves, closes or deletes files. Off (the default): the assistant works only on the files on disk. The AI side bar needs it too, to see and edit a project: off, its AI answers from your words alone, and one answer for a project counts for both. On Windows, TeXforge’s settings and data folders must be inside your user profile, as they are unless moved. Only you can set it: a project cannot.',
    check: { boolean: true },
  },
  {
    path: 'assistant.reviewEdits',
    label: 'Review an assistant’s edits first',
    values: '`true`, `false`',
    what: 'Show each edit a connected assistant makes as a suggestion in the editor, to accept or reject, rather than making it at once; the AI side bar’s edits too. In a project allowed to run programs, edits are always shown this way.',
    check: { boolean: true },
  },
  {
    path: 'tree.choice',
    label: 'TeX installation',
    values: '`"auto"`, `"texlive"`, `"builtin"`',
    what: 'Kept for a later version; it changes nothing yet. TeXforge always uses your TeX Live.',
    check: { oneOf: ['auto', 'texlive', 'builtin'] },
  },
  { path: 'ai.favorites', values: '', what: 'The favorite models of the AI side bar, in the order they were added; the stars in its model menu add and remove them ([Favorites](#ai-bar-favorites)).', internal: true },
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
