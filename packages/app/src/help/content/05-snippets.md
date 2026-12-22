# Snippets and scripts

A snippet is a piece of LaTeX you get by typing a short trigger: `beg` and Tab gives an environment, `//` in mathematics gives a fraction. Its fields are the olive pills of [The Insert menu](#the-insert-menu), filled in with Tab. TeXforge comes with a set of snippets for LaTeX; you can change them, add your own in snippet files, put JavaScript in them where plain text is not enough, and make commands for the menus and keys. Keyboard macros record what you type and play it back.

Everything here is in the **Scripts** menu.

Snippets are off until you turn them on: **Settings → Snippets and Scripts → Expand snippets** ([[TeXforge → Settings…]]). Until then nothing you type changes by itself, and Tab does what it always did. Commands from snippet files and keyboard macros work either way.

## Using snippets {#using-snippets}

A snippet expands in one of three ways:

- **With Tab**, when the text before the cursor ends with its trigger. If no snippet's trigger is there, Tab does what it did before: moves to the next field, or indents.
- **As you type**, for snippets marked to: `//` in mathematics becomes `\frac{}{}` the moment the second slash is typed. Undo gives back what you typed.
- **Over a selection**, for snippets marked to wrap: select some text and type the trigger.

Then:

- Tab and ⇧Tab move between the fields; the last Tab leaves the snippet where its body ends. Return does what Tab does, and ⇧Return makes a new line inside a field. Esc, or moving the cursor out, leaves the fields.
- While a field is still empty, or still holds the text the snippet put in it, the errors TeX finds in the unfinished snippet are not marked: to TeX, `dm`’s empty line is a paragraph inside a display, and `beg` begins an environment called `environment`. Fill the fields and they go; leave the fields with one still unfilled and they show.
- A field can hold another snippet: expanding inside a field nests the new fields in the old.
- A field that appears twice is typed once: `\begin{align}` and `\end{align}` change together.
- Each expansion is one step of Undo.

### A step at a time {#snippet-steps}

An environment: type `beg` at the start of a line,

![`beg` typed on a line of its own.](snippet-env-1)

press Tab, and the environment is there, its name a field in both places,

![After Tab: `\begin{environment}` and `\end{environment}`, the name selected in the current pill and its copy.](snippet-env-2)

type its name once, and the `\end` follows; Tab again goes into its body.

![`align*` typed: the `\end` changed with it.](snippet-env-3)

In mathematics, as you type: `x1` becomes `x_1` when the `1` is typed,

![In the `align*`, `x1 &= ` typed: it reads `x_1 &= `.](snippet-maths-1)

and `a/` becomes a fraction with `a` above, the cursor in the empty field below.

![`a/` typed: `\frac{a}{}`, the denominator the current field.](snippet-maths-2)

`bmat2x3` makes a matrix of two rows and three columns, each cell a field; Tab goes from cell to cell.

![`bmat2x3` typed: a `bmatrix` whose six cells are pills, the first the current one.](snippet-matrix)

[[Scripts → Snippets Here…]] lists every snippet that can expand at the cursor, with its body below the list. Type to narrow it; Return inserts the one chosen, around the selection if there is one.

![Snippets Here in a matrix, narrowed by typing “frac”: the three fraction snippets, and the body of the first below.](snippets-here)

Snippets know where they are. Those for mathematics expand only in mathematics (between `$…$`, `\[…\]`, in `equation`, `align` and the rest, but not inside `\text{…}`); those for text only in text; some only at the start of a line or inside a given environment. None expands inside a comment or verbatim text, and none inside a command's name: `\cdot` does not end in a snippet `dot`.

### Why didn’t it expand? {#why-not}

[[Scripts → Why Didn’t It Expand?]] lists every snippet whose trigger ends at the cursor, in the order they are tried, each with its verdict and the reasons: the context it needs ("needs mathematics; here: text, in itemize"), a boundary ("just after a backslash", "inside a word"), the setting that turns expansion as typed off, or the snippet that comes first. Choose one to open its file at its line.

![Why Didn’t It Expand? after `dm` in a matrix: `dm` is for text, and the cursor is in displayed mathematics.](snippets-why)

## The snippets that come with TeXforge {#shipped-snippets}

TeXforge's own set follows the style many LaTeX writers use in other editors: short triggers, most of them expanding as you type, each only where it makes sense. Those marked *Tab* wait for Tab.

In text:

| Type | Get |
| --- | --- |
| `mk`, `dm` | inline mathematics `$…$`, displayed mathematics `\[…\]` |
| `beg` *Tab* | an environment; its name is typed once, in `\begin` and `\end` together |
| `eq`, `ali` *Tab* | `equation`, `align*`; `ali3` gives three lines |
| `enum`, `item` *Tab* | `enumerate`, `itemize` with a first item; `-` at the start of a line in a list gives `\item` |
| `tab2x3` | a `tabular` of two rows and three columns |
| `fig` *Tab* | a figure with its caption and label |
| `sec`, `ssec`, `sssec` *Tab* | a heading with its label made from the title as you type it |
| `lbl` *Tab* | a `\label` with the next free name for where you are: `eq:3` in an equation, `fig:2` in a figure |

In mathematics:

| Type | Get |
| --- | --- |
| `//` | `\frac{}{}` |
| `a/`, `x_1/`, `\pi/`, `(a+b)/` | a fraction of what is before the slash: `\frac{a}{}`, `\frac{a+b}{}` |
| `x1`, `x_12` | `x_1`, `x_{12}` |
| `__`, `^^`, `sr`, `cb`, `invs`, `compl` | `_{}`, `^{}`, `^2`, `^3`, `^{-1}`, `^{c}` |
| `xhat`, `xbar`, `xvec`, `xdot`, `xtilde` | `\hat{x}`, `\bar{x}` and the rest, after a single letter |
| `\alpha.hat`, `AB.bar` | the same after anything: `\hat{\alpha}`, `\bar{AB}`; also `.widehat`, `.overline` |
| `` `a ``, `` `b ``, `` `G ``, `` `ve `` | `\alpha`, `\beta`, `\Gamma`, `\varepsilon`: the Greek letters by their keys in Emacs’s AUCTeX, a backtick and a letter (`` `j `` is `\theta`, `` `q `` is `\chi`, `` `vf `` is `\varphi`); `` `i `` is `\in` and `` `I `` is `\infty` |
| `bmat2x3`, `pmat3x3` | a matrix with its cells as fields; `pmat`, `bmat` *Tab* without a size |
| `case` *Tab* | `cases` |
| `lr(`, `lr[`, `lr{`, `lr\|`, `lra` | `\left( … \right)` and the other pairs |
| `sum`, `prod`, `int`, `lim` *Tab* | with their limits as fields |
| `sq`, `tt`, `set`, `norm`, `abs` | `\sqrt{}`, `\text{}`, `\{ \}`, `\lVert \rVert`, `\lvert \rvert` |
| `<=`, `>=`, `!=`, `->`, `=>`, `!>`, `xx`, `**`, `...`, `ooo` | `\le`, `\ge`, `\neq`, `\to`, `\implies`, `\mapsto`, `\times`, `\cdot`, `\dots`, `\infty` |
| `inn`, `notin`, `EE`, `AA` | `\in`, `\notin`, `\exists`, `\forall` |
| `RR`, `NN`, `ZZ`, `QQ`, `CC`, `mcF` | `\mathbb{R}` and the others, `\mathcal{F}` |

And three commands:

- **Grow Delimiters** (⌥⌘.) and **Shrink Delimiters** (⌥⌘,): the `\left( … \right)` around the cursor becomes `\bigl( … \bigr)`, then `\Bigl`, `\biggl`, `\Biggl`, and back.
- **Wrap Selection in a Command…** (⌥⌘K): asks for a name, and `word` becomes `\name{word}`.

They are in the Scripts menu under Mathematics and Selection. Turn the whole set off with **TeXforge’s own snippets** in [Settings](#settings); or override one snippet by giving one of yours the same trigger; or remove some with `clearsnippets` in your file (below).

## Writing your own {#writing-snippets}

[[Scripts → Edit Snippets…]] opens the Snippets page: TeXforge's own file to read and copy from, your files, and the project's. Your files are kept in a `snippets` folder beside your settings ([[Scripts → Open Snippets Folder]]), a project's in its `.texforge/snippets/` folder. Each is a text file whose name ends in `.snippets`. The page colours what you type and marks a mistake with its line as you make it; Save (⌘S) and the snippets are in use at once. A file changed by another editor is read again by itself.

![The Snippets page: a file of your own, coloured, and Try It showing what `nrm` gives in inline mathematics.](snippets-page)

A snippet is a block:

```
snippet thm "theorem" b
\begin{theorem}[${1:Title}]
	$0
\end{theorem}
endsnippet
```

The first line gives the trigger, a description in quotes, and options. The body is LaTeX as you would type it: a backslash is a backslash. Inside it:

| Write | For |
| --- | --- |
| `$1`, `$2`, … | fields, visited in order; `$0` is where the cursor ends |
| `${1:default}` | a field with text in it already; fields can nest: `${1:\label{${2:name}}}` |
| `$1` again | the same field's text, kept in step as you type |
| `${1\|left,right,center\|}` | a field with a list to choose from |
| `${1/regex/format/flags}` | the field's text transformed: `${1/\W+/-/g}` turns a title into a label |
| `\1`, `\2` | in a snippet whose trigger is a regular expression, its groups |
| `${VISUAL}` | the text that was selected |
| `\$` | a dollar sign where one would start a field |

A tab at the start of a line indents by one level of the project's indentation.

The options are letters, as in UltiSnips:

| Option | Meaning |
| --- | --- |
| (none) | the trigger must follow a space or start the line |
| `w` | the trigger must start a word |
| `i` | the trigger can be inside a word |
| `b` | the trigger must be the first thing on its line |
| `A` | expand as soon as the trigger is typed |
| `r` | the trigger is a regular expression, matched against the end of the line before the cursor |
| `v` | expand when the trigger is typed over a selection |

Lines before a snippet apply to it:

- `context math`: where it may expand. The conditions are `math`, `inline`, `display`, `text`, `comment`, `verbatim`, `preamble`, `body` (after `\begin{document}`), `start` (at the start of a line), `env align` (inside one of the environments named; `env* proof` at any depth), `begin` (inside the braces of `\begin{…}`) and `arg ref eqref` (inside the braces of those commands), with `not`, `and`, `or` and parentheses: `context math and not env tikzpicture`.
- `priority 10`: snippets of a higher priority are tried first (this applies to every block after it).
- `key Mod-Alt-t` and `menu Environments`: the snippet is also a command, on that key and in that submenu of the Scripts menu.
- `clearsnippets sum int` (or `clearsnippets` alone): TeXforge's own snippets with those triggers (or all of them) are not used.

A file's order counts only within a priority; between files, the project's come first, then yours, then TeXforge's own.

### Code in snippets {#snippet-code}

Where the text depends on something, write JavaScript between backticks, after `!js`:

```
context math
snippet "([pbBvV]?)mat(\d)x(\d)" "matrix of any size" rA
\begin{\1matrix}
`!js grid(Number(match[2]), Number(match[3]))`
\end{\1matrix}
endsnippet

global js
function grid(rows, cols) {
  let n = 0;
  const row = () => Array.from({ length: cols }, () => `$${++n}`).join(' & ');
  return Array.from({ length: rows }, row).join(' \\\\\n');
}
endglobal
```

The code runs once, when the snippet expands, and its value is put in; it can return `$1` and other fields. Code that reads the fields, through `t` (`t[1]` is field 1's text), runs again as you type in them and puts in plain text: `` `!js t[1].toUpperCase()` ``. A `global js` block holds functions for the file's code. `tex` is a template tag that keeps backslashes: `` tex`\frac{${a}}{${b}}` ``.

A context can be code too: `context js: tf.context.envs.includes("proof")`.

### Commands {#snippet-commands}

A `command` block is JavaScript that acts on the document:

```
key Mod-Alt-n
command number-equations "Number All Equations"
const n = tf.doc.replaceAll(/\\begin\{equation\*\}/g, '\\begin{equation}');
tf.doc.replaceAll(/\\end\{equation\*\}/g, '\\end{equation}');
tf.message(`${n} equations numbered`);
endcommand
```

It appears in the Scripts menu (in its `menu` if it has one), in the command palette with its file, and on its key. Its edits are one step of Undo. If it throws, nothing changes, and a notice gives the file, the line and the error. A key that is taken is refused with a notice; you can give a command another key in your settings' `"keys"`, by its id: `script.user.number-equations`.

### What code can use: `tf` {#tf}

Reading:

| `tf.…` | Value |
| --- | --- |
| `selection.text`, `selection.from`, `selection.to`, `selections` | the selection, and all of them |
| `cursor`, `line` | `{offset, line, column}`; the cursor's line `{text, before, after, number}` |
| `doc.text`, `doc.length`, `doc.slice(from, to)`, `doc.lineAt(n)`, `doc.lineOf(offset)` | the document, as changed so far by the script |
| `doc.file`, `doc.name`, `doc.main` | the file's path in the project, its name, its main document |
| `context` | `{math, inline, display, comment, verbatim, preamble, env, envs, section}` at the cursor |
| `labels`, `citations`, `packages`, `preamble` | the project's labels and bibliography keys, the packages loaded, the main document's preamble |
| `match`, `trigger`, `visual` | a regular-expression trigger's groups, the trigger, the selected text |
| `hasPackage(name)` | whether the document loads it |

Changing:

| `tf.…` | Does |
| --- | --- |
| `insert(text)` | replaces each selection with the text |
| `selection.replace(text)`, `selection.wrap(before, after)` | changes the selections |
| `doc.replace(from, to, text)`, `doc.insert(at, text)`, `doc.replaceAll(pattern, replacement)`, `doc.setText(text)` | changes the document |
| `select(from, to)` | sets the selection |
| `message(text)` | shows a notice |
| `escapeRegExp(text)`, `slug(text)` | helpers: a pattern that matches the text; a label from a title |

Waiting (with `await`):

| `await tf.…` | Gives |
| --- | --- |
| `ask(question, default)` | text you type, or `null` |
| `choose(items, title)` | one of the items (text, or `{label, detail, value}`), or `null` |
| `project.read(path)`, `project.files(pattern)` | a project file's text; the project's files, such as `*.bib` |
| `snippet(body)` | inserts a snippet body, with its fields |
| `type(text)`, `keys(name, …)` | types text, presses keys (`"Enter"`, `"Tab"`, `"Mod-Alt-."`) as the keyboard would |
| `ensurePackage(name, options)` | adds `\usepackage` to the main document if it is not there |
| `run(id)` | runs one of TeXforge's commands: see [What scripts cannot do](#script-safety) |

Code in a snippet has a quarter of a second, a command ten seconds (not counting time waiting for you), and 64 MB.

## Keyboard macros {#macros}

[[Scripts → Start Recording Macro]] records what you type and the keys you press in the editor, and the commands you choose, until you choose it again (it reads **Stop Recording Macro** meanwhile). Then:

- [[Scripts → Replay Macro]] plays it back as if typed again, with brackets closing and snippets expanding as they did.
- [[Scripts → Replay Macro Several Times…]] asks how many times.
- [[Scripts → Replay Macro on Each Selected Line]] plays it once at the start of each line of the selection.
- [[Scripts → Save Macro as Command…]] writes it as a command at the end of your snippet file, to name, give a key and save.

Each replay is one step of Undo. The mouse is not recorded, and a command that scripts may not run (see [below](#script-safety)), such as Save, is not replayed.

## New snippets, and other editors’ {#new-snippets}

[[Scripts → New Snippet from Selection…]] turns the selected LaTeX into a snippet at the end of your file, ready to name: words that recur in it, such as an environment's name, become a field and its copies.

[[Scripts → Import Snippets…]] reads snippets made for other editors and saves them as a file of yours: VS Code's (`.json`, `.code-snippets`), UltiSnips' (`.snippets`) and HyperSnips' (`.hsnips`). What cannot be carried over, such as Python code or another language's snippets, is left out, and a notice lists it.

On the Snippets page, **Try It** shows what typing a trigger gives, in text, in mathematics, in an environment or in the preamble, from the file as it is in the editor, saved or not; when nothing expands, it says why. **All Snippets** lists every snippet in use by where it expands, with where it comes from.

## A project’s scripts, and what scripts cannot do {#script-safety}

A project can carry snippets and scripts of its own in `.texforge/snippets/`, to share them with everyone who works on it. They are used as yours are, without asking. The first time a window opens such a project, a notice says what it has: "This project has its own scripts: 4 snippets, 2 with code". The Scripts menu lists every snippet file in use. To use no project's snippets at all, turn off **A project’s own snippets and scripts** in [Settings](#settings).

Scripts, yours and a project's, run apart from the rest of TeXforge, in a small JavaScript interpreter with nothing in it but `tf`:

- They change only the text in the editor, which you save. They write no files and run no programs, and they cannot reach the network.
- They read only the project's own files, through `tf.project.read`.
- `tf.run` reaches only commands that act on the editor, the view or the typesetting of the open project: Insert's constructs, rewrapping, commenting, zooming, panes, going to the next problem, typesetting. It cannot reach a command that changes a permission (running programs, shell escape, a project's grants, this setting), saves or exports anything, publishes, or opens a link, a window or a program. A command not on that list is refused, and the script stops with an error saying so.
- A project's regular expressions that could take forever on some text are refused, with their line, so a project cannot make typing hang.
- Time and memory are limited, as above.

## Settings for snippets {#snippet-settings}

In [Settings](#settings), under Snippets and Scripts: **Expand snippets** (all of them, on or off), **Expand as typed** (off: those snippets wait for Tab), **TeXforge’s own snippets**, and **A project’s own snippets and scripts**.
