# 18. Snippets and scripts

How users extend TeXforge's editor with their own snippets, macros and
commands: a snippet language, a scripting language, the files they live in,
how they expand, what scripts may touch, and what is shipped. Status: design
for the branch `agent/scripting` (2026-12-18), built in the stages of §12.

## 1. What is wanted

- **Snippets done well.** Tab stops, nested placeholders, mirrors,
  transformations of a field (regular expression, case, code), choices, a
  final cursor position, wrapping the selection. All of it with the fields
  TeXforge already has (the olive pills of `editor/src/insert.ts`), not a
  second system.
- **What LaTeX users rely on in UltiSnips setups.** Snippets that expand as
  soon as the trigger is typed, with no Tab; regular-expression triggers with
  captures (`(\w)hat` → `\hat{\1}`, `x2` → `x_2`); triggers that work only in
  a context (in mathematics, in text, inside an environment, at the start of a
  line, inside `\begin{…}`). The context comes from what the editor knows of
  the document (its tokeniser's state and tokens), not from a guess on the
  line.
- **Real logic in a real language.** A table of n×m cells, a `\label` made
  from the section's title, the next free label, matrix and `align` builders,
  cycling `\left( … \right)` sizes, turning the selection into a command.
  Scripts read the document through a defined interface: labels,
  bibliography keys, the current environment, the selection, the cursor, the
  preamble, the project's files, and they can run TeXforge's commands.
- **Macros and commands.** A user's commands appear in the command palette,
  in a menu of their own and on keys; they act on the selection or on the
  whole document, and undo as one step.
- **Files.** The user's own snippet files and a project's own, both reloaded
  when saved; errors with file and line; a way to see and edit them in the
  app.
- **Imports.** VS Code / TextMate snippet JSON and UltiSnips `.snippets`
  files, as far as they map, with a report of what did not.
- **A starting set** of LaTeX snippets, which users can switch off or
  override. Its Greek letters take Emacs AUCTeX's keys (LaTeX-math-mode): a
  backtick and a letter, `` `a `` for `\alpha`, `` `j `` for `\theta`, `` `q ``
  for `\chi`, `` `vf `` for `\varphi`, `` `i `` for `\in`, `` `I `` for
  `\infty`. In mathematics a typed backtick is not paired with a quote (docs/09
  §7).

## 2. The language: snippet files, with JavaScript for code

### 2.1 The choice

A snippet file is text in **UltiSnips' block format** (`snippet trigger
"description" options` … `endsnippet`), with a body syntax close to
TextMate's and VS Code's (`$1`, `${1:default}`, `${1|a,b|}`,
`${1/regex/format/}`), adjusted so that TeX can be written as it is (§3.3).
Where a snippet or a command needs logic, it is written in **JavaScript**,
run by **QuickJS compiled to WebAssembly**, in a worker of its own (§7).

The alternatives, against the criteria (ease for TeX users, power, safety,
speed, what has to be built and kept):

| | Ease | Power | Safety | Speed | To build and keep |
| --- | --- | --- | --- | --- | --- |
| A new small language | must be learnt by everyone; no existing snippets | what we build | by construction | good | parser, evaluator, library, error messages, documentation: large and permanent |
| Lua (WebAssembly) | familiar to LuaTeX users; LuaSnip uses it | full | interpreter with no host access | good | a Lua build, a binding layer |
| JavaScript in a sandboxed Worker | widely known | full | only by removing what a worker has (`fetch`, `importScripts`, storage …): a deny list | best (V8) | small |
| **Snippet syntax + JavaScript in QuickJS** | snippet files need no code at all; the format is UltiSnips', which most LaTeX snippet collections use; JavaScript is the most widely known scripting language and is what HyperSnips and Obsidian's LaTeX Suite already use for LaTeX snippets | full | interpreter with no host objects at all: an allow list (`tf` only), plus time and memory limits | 0.1 ms a call, warm | a dependency (MIT, 0.5 MB of WebAssembly), the API |

Reasons for the choice:

- **Most snippets need no code.** Triggers, contexts, fields, mirrors,
  transformations and captures are declarative. A user writing snippets
  learns the snippet format, not a programming language.
- **The format is the one LaTeX snippet collections are written in.**
  UltiSnips files (the format of the best-known LaTeX setups) load almost
  unchanged; HyperSnips files (the same format with JavaScript) load as they
  are, apart from the context line.
- **JavaScript's regular expressions are the ones the body syntax uses**
  (VS Code's transformations are JavaScript expressions), so a
  transformation and a script agree on what a pattern means.
- **QuickJS gives an allow list, not a deny list.** The interpreter has no
  `fetch`, no `require`, no DOM, no timers, no files: nothing exists in it
  that TeXforge did not put there. A script that loops forever is stopped by
  an interrupt after its time limit; one that allocates without end, by a
  memory limit. A Worker running JavaScript directly would be safe only as
  long as every capability of a worker is known and removed.
- **Lua stays possible.** The API (§6) is described as data and functions,
  not JavaScript idioms; a Lua interpreter could be given the same `tf`
  later. Lua's patterns are not regular expressions, which is one reason it
  is not the first language.

### 2.2 Where the code runs

QuickJS runs in a dedicated Worker of the project window, never in main and
never by `eval`. The window's page keeps its Content-Security-Policy without
`'wasm-unsafe-eval'`; the worker's script is served with a policy of its own
that allows WebAssembly and nothing else (as the preview's raster workers
are, `app-protocol.ts`). Inside the worker, user code runs in a QuickJS
context whose only global beyond the language is `tf` (and helpers written in
JavaScript on top of it).

Everything declarative (finding a trigger, testing a context, expanding a
body without code, transformations by regular expression and case) runs in
the editor itself, synchronously, in the transaction of the keystroke. Only
code goes to the worker (§9).

## 3. Snippet files

### 3.1 Where they are, and their order

| Source | Where | Priority |
| --- | --- | --- |
| TeXforge's own | shipped with the app (`latex.snippets`) | lowest |
| The user's | `snippets/*.snippets` in TeXforge's settings folder | middle |
| The project's | `.texforge/snippets/*.snippets` in the project folder | highest |

When several snippets match at the cursor, the one chosen has the highest
`priority`, then comes from the higher source, then has the longest
trigger match, then is defined later. A file may remove snippets of lower
sources with `clearsnippets` (all of them) or `clearsnippets mk dm` (those
triggers). The setting `snippets.builtin` switches TeXforge's own off
altogether, `snippets.project` a project's; `snippets.enabled` switches
all snippets off, and `snippets.autoExpand` the ones that expand without
Tab. `snippets.enabled` is off until the user turns it on (Settings →
Snippets and Scripts → Expand snippets), since text that changes as it is
typed confuses someone who does not know snippets; while it is off, Tab and
typing do what they did before, Snippets Here… lists nothing and says where
to turn them on, and snippet files' commands and keyboard macros still work.

Every source is read again when one of its files is saved (by TeXforge or
another program), and the window's snippets change at once.

### 3.2 Blocks and directives

```
# A comment line.
priority 10                       # applies to the snippets that follow

context math                      # applies to the next snippet only
snippet // "fraction" iA
\frac{$1}{$2}$0
endsnippet

snippet "(\w)hat" "hat accent" rA
\hat{\1}
endsnippet

key Mod-Alt-t                     # also a command, on a key …
menu Environments                 # … and in the Scripts menu
snippet thm "Theorem" b
\begin{theorem}
	${VISUAL}$0
\end{theorem}
endsnippet

global js                         # helpers for this file's code
function labelFrom(title) { return title.toLowerCase().replace(/\W+/g, '-'); }
endglobal

command number-equations "Number All Equations"
key Mod-Alt-n
tf.doc.replaceAll(/\\begin\{equation\*\}/g, '\\begin{equation}');
tf.doc.replaceAll(/\\end\{equation\*\}/g, '\\end{equation}');
endcommand
```

- **`snippet TRIGGER ["DESCRIPTION" [OPTIONS]]`** … **`endsnippet`**. A
  trigger with spaces is written between two equal characters that it does
  not contain (`"two words"`, `!a b!`), as in UltiSnips; a regular-expression
  trigger (`r`) is written the same way.
- **Options** (UltiSnips' letters, plus `v`):

  | Letter | Meaning |
  | --- | --- |
  | (none) | expands when the trigger follows a space or starts the line |
  | `w` | expands when the trigger starts at a word boundary |
  | `i` | expands anywhere, even inside a word |
  | `b` | expands only when the trigger is the first thing on its line |
  | `r` | the trigger is a regular expression, matched at the end of the text before the cursor; its groups are `\1`…`\9` in the body |
  | `A` | expands as soon as the trigger is typed, without Tab |
  | `v` | expands when the trigger is typed over a selection, which becomes `${VISUAL}` |
  | `t` | a tab in the body is a tab, not one indentation unit |
  | `m` | trailing spaces of the body's lines are removed |
  | `e`, `s` | accepted, for UltiSnips files; `e` is what `context` says |

  A word boundary (no option, or `w`) is never just after a backslash: `\cdot`
  does not end in a snippet `dot`, `\sqcup` not in `cup`. A command's name is
  one word to TeX, so it is one to snippets.

- **Directives** before a `snippet` apply to it only: `context`, `key`,
  `menu`. `priority N` applies to every block after it in the file.
- **`global js`** … **`endglobal`**: JavaScript run once in the file's
  scope; its functions are visible to the file's code.
- **`command ID "TITLE"`** … **`endcommand`**: a command whose body is
  JavaScript. With `key` and `menu` before it, as for a snippet.
- **`clearsnippets [TRIGGER …]`**: see §3.1.
- **`extends`, `post_jump`, `pre_expand`, `post_expand`** (UltiSnips) are
  reported as not supported, with the line.

### 3.3 The body

| Syntax | Meaning |
| --- | --- |
| `$1`, `${1}` | tab stop 1; Tab goes from 1 to 2 and on; `$0` is where the cursor ends (the end of the body when absent) |
| `${1:default}` | a stop with text, selected when reached; defaults may contain other stops: `${1:\frac{${2:a}}{${3:b}}}` |
| `$1` again | a mirror: the same text, edited together |
| `${1/regex/format/flags}` | a transformed mirror, recomputed as stop 1 changes |
| `${1\|a,b,c\|}` | a choice: the list opens when the stop is reached |
| `${VISUAL}`, `${VISUAL:default}`, `${VISUAL/re/fmt/}` | the selection the snippet wraps (UltiSnips' name); `$TM_SELECTED_TEXT` too |
| `$FILENAME`, `$FILENAME_BASE`, `$LINE_NUMBER`, `$CURRENT_YEAR`, `$CURRENT_DATE` … | variables, as VS Code's (`TM_` names accepted) |
| `\1` … `\9`, `\0` | in a regular-expression snippet, the trigger's groups (`\0` the whole match); `\\1` is a backslash and group 1 (`\\2{\1}` makes `\hat{x}` of `xhat`) |
| `` `!js EXPRESSION` `` | the value of JavaScript code, computed when the snippet expands; may contain fields |
| `` `!js … return …;` `` | several statements, the value given by `return` |
| a tab | one indentation unit of the project's settings |
| a line break | a new line at the indentation of the line the snippet starts on |

TeX is written as it is: a backslash is a backslash, `\\` is two of them,
`$x$`, `$\alpha$`, `${n \choose k}$` and `$$` are text. A `$` starts a field
only before a digit, before `{` and a digit, or before a variable's name. A
field after a backslash is a field: `\${1:name}` is a backslash and a field,
`\\$1` is TeX's `\\` and a field. The one escape is `\$` before a digit,
which is a `$`; TeX's `\$` before a digit is written `\${}5`. Code starts
only at `` `!js ``, so TeX's quotes (`` ``…'' ``) and accents (`` \`e ``) are
text.

Code comes in two forms. Inline, `` `!js EXPRESSION` `` ends at the first
backtick outside the code's strings, brackets and comments (a template
literal at the top level goes in parentheses: `` `!js (tex`\frac`)` ``).
As a block, `` `!js `` followed by a line break runs until a line holding only
a backtick, and may use template literals freely.

**Formats** (the `format` of a transformation, as TextMate's and VS Code's):
`$1`, `${1}` the group; `${1:/upcase}`, `/downcase`, `/capitalize`,
`/camelcase`, `/pascalcase`; `${1:+if}`, `${1:-else}`, `${1:?if:else}`;
`\u`, `\l`, `\U…\E`, `\L…\E`; `(?1:if:else)` (UltiSnips). Flags `g`, `i`,
`m`, `s`, `u`.

**Code in a body.** An interpolation that does not read `t` (the fields) is
computed once, when the snippet expands, and its text may contain fields. One
that reads `t` (`` `!js t[1].length` ``) is a live mirror: it is computed
again as the fields change, and inserts plain text.

### 3.4 Contexts

`context` takes a condition of the document at the cursor:

| Name | True when the cursor is |
| --- | --- |
| `math` | in mathematics (inline or display) |
| `inline`, `display` | in inline (`$…$`, `\(…\)`) or display mathematics (`\[…\]`, `$$`, an `equation`, `align` … environment) |
| `text` | not in mathematics, a comment or verbatim text |
| `comment`, `verbatim` | in a comment; in verbatim text or code |
| `preamble`, `body` | before `\begin{document}`; after it |
| `env NAME …` | inside one of the named environments (innermost first: `env itemize enumerate`); `env* NAME` inside any of them at any depth |
| `begin` | inside the braces of `\begin{…}` |
| `arg NAME …` | inside the braces of `\NAME{…}` (`arg ref eqref`) |
| `start` | at the start of a line (only spaces before the trigger), as option `b` |

with `not`, `and`, `or` and parentheses: `context math and not env tikzpicture`.
`context js: EXPRESSION` is code (§7, §8). UltiSnips' common forms are
understood when importing: `context "math()"` → `math`, `"not math()"` →
`text`, `"env('itemize')"` → `env itemize`.

Mathematics, comments and verbatim come from the editor's LaTeX tokeniser
(`editor/src/latex.ts`): its state at the cursor, the same that colours
mathematics, except that the cursor's own line is never a blank line for
being of spaces only (the indented empty line of `dm`'s field is mathematics;
docs/09 §7). Environments come from its `\begin`/`\end` tokens, so comments
and verbatim are skipped as the colouring skips them. Before
`\begin{document}` is the same token. Packages come from the session's
document facts.

## 4. Fields

The existing fields (`insert.ts`) gain what snippets need, and Insert's
constructs keep working as before:

- **Stops** keep their ranges per cursor; Tab and ⇧Tab move every cursor to
  its next stop together.
- **Mirrors** are further ranges of the same stop: reaching the stop selects
  all of them, so typing edits them together (each is a pill).
- **Transformed mirrors** are ranges recomputed in the same transaction as
  the change to their stop (one undo step), with no pill.
- **Nested stops** disappear when a change replaces the whole of them (typing
  over `${1:\frac{${2:a}}{${3:b}}}` drops 2 and 3; editing inside keeps
  them).
- **Choices** open a completion list of their values when reached; typing
  narrows it, Return takes one.
- **A snippet inside a field** (an auto-expanding `//` while in the
  numerator) starts fields of its own; when they end, the outer ones go on
  from where they were.
- **Leaving.** Esc, or moving the cursor out of the current field, ends the
  fields; reaching `$0` ends them.
- **Unfinished.** While a field is unfilled (empty, or still its default
  text) the window does not show the errors the session finds in the
  snippet's lines and the rest of their paragraph; they show if the fields
  end with it unfilled (docs/09 §7, Diagnostics).

## 5. Expanding

- **Tab**, when the text before the cursor ends with a snippet's trigger and
  its context holds; otherwise Tab does what it did (next field, indent).
- **As you type**, for `A` snippets: after each typed character, never after
  a paste, undo, or another snippet's expansion. Undo after an automatic
  expansion gives back the typed trigger.
- **Over a selection**, for `v` snippets: typing the trigger character wraps
  the selection instead of replacing it.
- **Scripts → Snippets Here…** (⌥⌘J): a searchable list of the snippets that
  can expand at the cursor (their context holds; one overridden by another
  of the same trigger is not shown), each with its body as a preview and
  where it comes from. Choosing one inserts it, wrapping the selection.
- **A key or a menu item**, for snippets with `key` or `menu`.

Each expansion is one undo step, with the user event `insert.construct`, so
hard wrap and the environment-rename pairing leave it as inserted. A snippet
with code is one step too: the typed trigger stays until the worker answers;
the answer applies if nothing was typed inside the trigger meanwhile (text
typed after it is kept), and is dropped otherwise.

**Scripts → Why Didn't It Expand?** lists every snippet whose trigger ends at
the cursor, in the order they are tried, each with its verdict (expands as
typed, with Tab, or not) and its reasons: the context that does not hold
(with the facts at the cursor: "here: text, in itemize"), the boundary
("just after a backslash", "inside a word"), automatic expansion switched
off, the one of higher priority that comes first. Choosing a row opens its
file at its line.

## 6. The scripting interface: `tf`

Synchronous values are a snapshot taken when the script starts; effects are
collected and applied together when it ends, as one transaction (one undo
step). What has to cross to main (files, questions) is asynchronous.

**Reading**

| Member | Value |
| --- | --- |
| `tf.selection.text`, `tf.selections` | the main selection's text; every selection `{from, to, text}` |
| `tf.cursor` | `{offset, line, column}` (lines from 1, columns from 0) |
| `tf.line` | the cursor's line: `{text, before, after, number}` |
| `tf.doc.text`, `tf.doc.length`, `tf.doc.slice(from, to)`, `tf.doc.lineAt(n)` | the document |
| `tf.doc.file`, `tf.doc.name`, `tf.doc.main` (also `tf.project.main`) | its path in the project, its name, the document it belongs to |
| `tf.context` | `{math, inline, display, comment, verbatim, preamble, env, envs, section}`: the same facts as §3.4; `section` is `{level, title, label}` of the heading the cursor is under |
| `tf.labels`, `tf.citations`, `tf.packages` | the project's labels, its bibliography keys, the packages the document loads |
| `tf.preamble` | the main document's preamble text |
| `tf.match`, `tf.trigger` | for a regular-expression snippet, the match (`tf.match[1]`; also `match`); the text that triggered |
| `tf.visual` | the selection a snippet wraps |
| `tf.hasPackage(name)` | whether the document loads a package |
| `tf.doc.lineOf(offset)` | the line at an offset: `{number, from, to, text}` |
| `t` | in a live interpolation, the fields' texts (`t[1]`) |

The document model follows the script's own changes: after
`tf.doc.replace(…)`, `tf.doc.text` and the selections are as changed.

**Changing** (applied when the script ends)

| Member | Effect |
| --- | --- |
| `tf.insert(text)` | text at every cursor, replacing the selections |
| `tf.snippet(body)` | a snippet body at every cursor, with live fields; `${VISUAL}` is the selection |
| `tf.selection.replace(text)` / `tf.selection.wrap(before, after)` | the selections |
| `tf.doc.replace(from, to, text)`, `tf.doc.insert(at, text)`, `tf.doc.replaceAll(pattern, replacement)`, `tf.doc.setText(text)` | the document |
| `tf.select(from, to)` | the selection afterwards |
| `tf.ensurePackage(name, options?)` | `\usepackage` in the main document's preamble if missing |
| `tf.message(text)` | a notice in the window |

**Asynchronous** (a script may `await` them)

| Member | Result |
| --- | --- |
| `await tf.ask(question, default?)` | text the user types, or `null` |
| `await tf.choose(items, title?)` | one of `items` (strings or `{label, detail, value}`), or `null` |
| `await tf.project.read(path)` | a project file's text, by path from the project folder |
| `await tf.project.files(pattern?)` | the project's files (`*.bib`, `chapters/*.tex`) |
| `await tf.run(commandId)` | runs a TeXforge command after the edits so far are applied; only the commands of §8's allow list |
| `await tf.type(text)` | types text as the keyboard would: closing brackets, automatic snippets and all |
| `await tf.keys(name, …)` | presses keys by CodeMirror's names (`"Enter"`, `"Mod-Alt-."`, `"Tab"`), each as the editor's keymap takes it |
| `await tf.snippet(body)` | as above, and waits for it |

`tf.run`, `tf.type`, `tf.keys`, `tf.snippet` and `tf.ensurePackage` apply the
edits so far first and give the script the document as it is after them.

Helpers: `tex` is `String.raw` (`` tex`\frac{${a}}{${b}}` `` keeps
backslashes), `tf.escapeRegExp(s)`, `tf.slug(text)`.

**Limits.** Code in a snippet has 250 ms, a command 10 s (time spent
waiting for the user does not count), and 64 MB. A script stopped by a limit,
or one that throws, changes nothing and reports its file, line and message.

## 7. Commands

- A `command` block, or a snippet with `key` or `menu`, is a command. Its id
  is `script.user.ID` (user files), `script.project.ID` (the project's) or
  `script.builtin.ID` (TeXforge's own); `ID` is the command's name, or the
  snippet's trigger when it has a plain one. The `script.` namespace keeps
  them apart from the registry's ids (`project.settings` is not a script's).
- It is listed in the command palette (with its file), in the **Scripts**
  menu (in the submenu its `menu` names), and on its key. Keys follow the
  registry's rules: a key that is taken or reserved is refused with a
  reason, and the user's `"keys"` in settings.json can rebind or remove it.
- A command acts on the selection or the whole document through `tf`; all
  its edits are one undo step.

The Scripts menu: Snippets Here…, Why Didn't It Expand?, the macro items
(§7.1), Edit Snippets…, New Snippet from Selection…, Import Snippets…, Open
Snippets Folder; then the snippet files' commands (in the submenus their
`menu` names); then **Snippet Files in Use**, each file with its count of
snippets, how many have code and its problems, and a line when the setting
has switched a project's files off.

TeXforge's own set has three commands: **Grow Delimiters** (⌥⌘.) and
**Shrink Delimiters** (⌥⌘,) step the `\left( … \right)` pair around the
cursor through `\bigl`, `\Bigl`, `\biggl`, `\Biggl`; **Wrap Selection in a
Command…** (⌥⌘K) asks for a command's name.

### 7.1 Keyboard macros

- **Start Recording Macro** (⌥⌘R) records what is typed and the keys pressed
  in the editor (and commands chosen from the menus or the palette) until the
  same item, now **Stop Recording Macro**, or the notice's Stop.
- **Replay Macro** (⌥⌘Y) plays it back as keystrokes go through the editor:
  closing brackets, automatic snippets and fields behave as they did.
  **Replay Macro Several Times…** asks how many; **Replay Macro on Each
  Selected Line** plays it once at the start of each line of the selection.
  Each replay is one undo step.
- **Save Macro as Command…** writes the macro as a `command` block (with
  `await tf.type(…)`, `await tf.keys(…)`, `await tf.run(…)`) at the end of the
  user's snippet file in the Snippets page, to be named, given a key and
  saved.

The mouse is not recorded: a click has no meaning when replayed elsewhere. A recorded command is replayed only if scripts may run it (§8); the others are left out, as they would be from the saved script.

### 7.2 The Snippets page

Scripts → Edit Snippets… opens a page over the window:

- **Files**: TeXforge's own file (to read and copy from), the user's and the
  project's (to edit, and New File…). The editor colours the format and
  marks problems as they are typed, with their line in a list below; Save
  (⌘S) writes the file through main, which refuses if it changed on disk
  since it was opened. The window then reads the files again.
- **Try It**: type a trigger as if in a document, chosen from text, inline
  or displayed mathematics, an environment by name, or the preamble; the
  result is shown, using the file as it is in the editor, saved or not, and
  when nothing expands, why not (§5).
- **All Snippets**: every snippet in force, grouped by context, searchable,
  each with its trigger, description, how it expands and where it comes from
  (a click opens it at its line).

**Scripts → New Snippet from Selection…** puts a `snippet` block made from
the selected text at the end of the user's file in the page: words that
recur in it (an environment's name in `\begin` and `\end`, a variable)
become a field and its mirrors.

## 8. Safety

- **The sandbox.** Code runs in QuickJS in a Worker with its own policy
  (WebAssembly, nothing to connect to beyond the app's own files). The
  interpreter has no host objects: no Node, no DOM, no network, no timers,
  no files. Its only door is `tf`, whose requests the window checks (§6).
  Nothing is run by `eval` in main or in the window's page.
- **Files.** `tf.project.read` and `tf.project.files` reach only the project
  folder: a path that is absolute, starts with `~` or `\`, or goes up with
  `..` is refused in the window before main is asked, and main resolves the
  rest inside the project as the file list does. Scripts write no files:
  they change the editor's buffers, which the user saves. Programs are
  never run. Only the Snippets page writes, and only snippet files in the
  user's snippets folder and the project's `.texforge/snippets/` (not
  through a link that leads out of the project).
- **A project's files.** A project folder may come from an arXiv archive or a
  co-author. Decided (2026-12-18): a project's snippets and its code run
  without asking, as the user's own do, in the same sandbox and under the
  same limits. In place of a question, two measures that block nothing:
  - the first time a project's own snippet files load in a window, a notice
    says so (`This project has its own scripts: 4 snippets, 2 with code`),
    and the Scripts menu lists the files in force;
  - the setting `snippets.project` (on by default) turns every project's
    snippets and scripts off.

  A project's regular expressions (triggers and transformations) are
  refused when they could backtrack without end (nested repetition such as
  `(a+)+`), with the line, so that a project cannot make typing hang. The
  rule is one constant (`PROJECT_RULE` in `editor/src/snippets/library.ts`):
  changing a kind to `'ask'` makes it inert until allowed.
- **Commands a script may run.** `tf.run(id)` reaches only an allow list
  (`SCRIPT_COMMANDS` in the app's `shared/commands/script-allowed.ts`) of
  commands that act on the editor, the view, or the typesetting of the open
  project: Insert's templates and dialogs, tidying and commenting, rewrapping,
  going to a line or the next problem, zooming and fitting, tabs, panes,
  forward search, typesetting from scratch, word count. Items of the native
  menu are named `menu:ID` (`menu:rewrap-paragraph`). Never a command that
  grants or removes a permission (the programs grant, shell escape, a
  project's grants including the scripts setting, trusting a project), that
  saves, exports or saves as, to anywhere, that publishes, opens a URL or a
  window, or that runs a program. The list is an allow list: a command added
  to the app is not on it until someone adds it with this rule in mind. A
  command not on it is refused, before the window is asked, and the script's
  error says so. Tests hold the list to the rule: every command that runs in
  main, and every one whose id names granting, trusting, saving, exporting,
  publishing, opening or settings, is refused; each one on the list exists
  and runs in the window. A snippet file's commands (`script.…`) may be run
  by a script, at most four deep.
- **The user's own files** are the user's: their code runs without asking,
  under the same sandbox, limits and allow list.

## 9. Speed

- Declarative expansion runs in the keystroke's own path: the typed
  character's transaction is followed at once by the expansion, before the
  next frame. Triggers are indexed by their last character, so a keystroke
  tests only the snippets that could end with it, plus the
  regular-expression ones (matched against at most the last 200 characters
  of the line). Contexts are computed only for a snippet whose trigger
  matched.
- Code goes to the worker and back (measured in §11's test). Until the answer
  comes, the trigger stays as typed; when it comes, the expansion applies if
  the trigger is still there, mapped through anything typed since, and is
  dropped otherwise.
- Measured (`editor/test/snippets/speed.test.ts`): a 10,000-line paper,
  500 snippets (the shipped set and 400 more of every kind: plain, as typed,
  regular expressions, in mathematics, in an environment, at the start of a
  line), 315 keystrokes typed in text, in inline mathematics and in an
  `align` at the end of the document (27 of them expanding). Each keystroke
  is the editor's transaction, the LaTeX parser's incremental work
  included, the search for a snippet with the contexts it needs, and the
  expansion when there is one; drawing is not included (it is CodeMirror's,
  the same with snippets or without). On an Apple-silicon Mac: 99th
  percentile 1.4 ms with snippets (0.04 ms without), the slowest 1.7 ms,
  against a frame's 16 ms. The test fails above 16 ms.

## 10. Imports

Scripts → Import Snippets… takes a file and writes a TeXforge snippet file
into the user's snippets folder, with a report at its top (as comments) and in
a notice of what did not map:

- **VS Code / TextMate JSON** (`.json`, `.code-snippets`): `prefix` (each of
  several), `body`, `description`, `scope` (kept when it includes `latex` or
  `tex`, or has none; others are left out and said). The body's escapes are
  converted: VS Code's `\\` is one backslash, which is what a backslash is
  in a TeXforge body; `\$` stays escaped only where it would start a field.
  Variables TeXforge does not know are said. Each snippet gets option `w`:
  VS Code expands the word before the cursor, so `$vec` expands too.
- **UltiSnips** (`.snippets`): blocks, options, `priority`, `clearsnippets`,
  `context "…"` (the forms that name mathematics, text, a comment or an
  environment are converted; others are said, and the snippet left out). In
  bodies, `` `!p snip.rv = match.group(N)` `` becomes `\N`; a snippet with
  other Python, Vim script (`` `!v` ``) or shell interpolation is left out
  and said, as are `global !p`, option `e`, `extends` and the
  `pre_expand`/`post_jump` actions.
- **HyperSnips** (`.hsnips`): the same format with JavaScript, so its code
  stays: `` ``rv = …`` `` becomes `` `!js …` ``, a longer block becomes a
  function returning `rv`, `m[N]` is `match[N]`; a trigger between backticks
  is a regular expression (`r`); `context math(context)` is `context math`.

The result is checked by the same parser before it is saved; a block it
refuses is said with its line.

## 11. Tests

- Unit (vitest, no DOM), in `editor/test/snippets/`: `language` (the body
  parser, formats, the file parser and its errors, contexts on
  `EditorState`s, the library's order), `expand` (stops, mirrors, nesting,
  choices, transformations), `shipped` (the shipped set does what it
  promises, only where it belongs), `tools` (Snippets Here, the trace, one
  undo step, macros), `import` (each importer and what it says), `speed`.
- In the app's `test/`: `scripts-sandbox` (QuickJS under Node: isolation,
  limits, errors with file and line, the API), `scripts-host` (a command run
  by the window's host with the sandbox in-process: one undo step, `tf.run`
  refused for permission, save and export commands, `tf.project.read` kept
  in the project), `scripts-main` (reading the files, the menu's state from
  a window, saving and its refusals, the allow list against the rule).
- End to end (`e2e/scripts.spec.ts`, Electron, hidden windows, scratch
  data folder): Tab expansion, automatic expansion in mathematics only, a
  regular-expression trigger, a user command on a key, a file changed on
  disk and reloaded, an import, a script's `tf.run` refused.

## 12. Stages

1. The snippet language: body, formats, file parser, contexts, library, and
   expansion on Tab and as you type, with the fields extended (§3–5). Done.
2. The shipped set and the app's side: files and folders, reloading, errors,
   settings, the Scripts menu, Snippets Here…. Done.
3. Scripts: the QuickJS worker, `tf`, code in bodies, commands on keys and in
   the palette; the allow list; the project notice and setting. Done.
4. Macros, the Snippets page, the trace, imports. Done.
5. Help, pictures, end-to-end tests, speed measured.

## 13. Not done (later)

- Lua as a second language with the same `tf`.
- Writing files from scripts (only buffers change).
- Snippets for other file types (`.bib`): the format allows a scope later.
- The help shows expansions as step-by-step pictures, not animations.
- Recording the mouse in macros.
