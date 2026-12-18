# 17. Program code: listings, minted and highlighting

How TeXforge typesets program code with `listings` and `minted`, and
highlights code in the editor. Status: built on the branch `code-listings`
(2026-12-16); this document describes what was built.

## 1. What is wanted

- `listings` (`lstlisting`, `\lstinline`, `\lstinputlisting`) works as in TeX
  Live. It is pure TeX: the engines already typeset it. What it lacks is in
  the editor.
- `minted` (v3, TeX Live 2025: minted 3.7.0, latexminted 0.6.0) works without
  any setting, without Python and without a TeX Live installed.
- The editor colours the code inside a listing in the listing's language, and
  the same highlighter colours minted's output, so the two agree.
- The Insert menu offers the constructs; the help says how they work.

## 2. minted: latexminted answered in-process

minted 3 never runs Pygments itself. It writes what it needs into a data file
(`_<md5>.data.minted`, a Python literal written by the `latex2pydata`
package), runs `latexminted <command> --timestamp <T> [--debug] <md5>` through
`\ShellEscape` (`\write18`; in LuaTeX `os.execute`), and inputs the files the
program writes:

| Command | Reads | Writes |
| --- | --- | --- |
| `config` | the data file (`jobname`, `timestamp`, `cachedir`) | `_<md5>.config.minted`: `\minted@executable@version`, the two timestamps, `\minted@config@cachepath` |
| `styledef` | `style`, `commandprefix`, `cachepath`, `styledeffilename` | the style's macros (`\PYG@tok@…`), Pygments' `LatexFormatter.get_style_defs` |
| `highlight` | `code` or `inputfilepath` with its MD5, `pyopt.*` | `<cachepath>/<hash>.highlight.minted`: a `MintedVerbatim` of `\PYG{…}{…}` |
| `batch` | a list of the above and `clean` | all of their outputs |
| `clean` | `cachefiles` | `_<md5>.index.minted`; unused `*.minted` in the cache directory removed |
| `cleanconfig`, `cleantemp` | nothing | the temporary `_<md5>.*.minted` removed |

Errors and warnings go back as `_<md5>.message.minted` (`\minted@exec@error`,
`\minted@exec@warning`), which minted inputs after each call.

`latexminted` is on TeX Live's own restricted list (`shell_escape_commands`),
which is TeXforge's default policy (`10-tex-distribution.md` §6). Until now a
permitted command ran in wasm (bibtex, makeindex), by the tree service
(kpsewhich) or natively with the project's grant. `latexminted` becomes a
fourth kind, **built in**: the shell-escape runner answers it in-process,
synchronously, reading and writing through the same view of the overlay as
the other tools, and records its reads and outputs as a `tool` entry, so a
re-run after a rollback replays it and a changed input runs it again. No
program starts; the native-programs grant is not involved, and the confinement
rules are unchanged. With shell escape `off` minted reports, as in TeX Live,
that it cannot run.

The engines reach the runner by `tf_system` (`04-engine-abi.md` §8): pdfTeX
through `runsystem()` (`\write18`), LuaTeX through `os.execute`. pdfTeX had
mp-tikz-wasm's `system()` that refused without asking; both engines now link
`engines/src/tf_system.c`. The session makes the runner for the project's
level (`10-tex-distribution.md` §6), so with the application's default,
`restricted`, minted works without a setting.

minted's default `highlightmode=fastfirst` defers the first run's
highlighting to one `batch` at `\end{document}`; the conductor's next pass
inputs the results. A typical first run is three passes: `config`, `batch`,
then a pass that reads the cache and `clean`s it. An edit inside a listing is
highlighted again (the integration test checks the page); after a rollback,
a `latexminted` entry whose inputs are unchanged is replayed from the journal
rather than run (texdist's test checks the replay). minted's files (`_minted/`, `_<md5>.*.minted`) are in the
overlay; nothing is written to the project folder.

The highlighter is not Pygments. Its output has Pygments' form exactly
(the `LatexFormatter`'s escapes, `\PYG{n+nf}{…}` names, the `Verbatim`
options for `escapeinside`, `mathescape`, `texcl`), and the style definitions
are Pygments' own, generated from Pygments 2.19.1's styles into a table
(`codehl/src/pygments-data.ts`, BSD-2-Clause, in NOTICES). The tokens come
from CodeMirror's stream modes (`@codemirror/legacy-modes`, MIT, about a
hundred languages), mapped to Pygments' token types. Colours therefore follow
the chosen Pygments style; what is a keyword and what a name can differ from
Pygments in detail. A lexer TeXforge does not have is highlighted as plain
text, with a warning naming the lexer; a custom lexer file (`lexer=file.py`)
is refused, as it would be Python to run.

The options handled: the code options (`autogobble`, `gobble`, the `range…`
options, `literatecomment`), `escapeinside`, `mathescape`, `texcl`/
`texcomments`, `commandprefix`, `literalenvname`, the `extrakeywords…`
options, `keywordcase`, `codetagify` (not: `funcnamehighlighting`,
`python3`, `startinline`, `stripall`, `stripnl`, `tokenmerge`, which are
Pygments lexer details).

## 3. The package `@texforge/codehl`

Pure functions, no DOM, used by texdist's runner and by the editor:

- `languages.ts`: the registry. A language has CodeMirror's stream mode,
  Pygments' lexer names and aliases, listings' names (with dialects:
  `[Sharp]C`, `[LaTeX]TeX`, …), and file extensions.
- `tokenize.ts`: a stream mode run over text, line by line, into tokens with
  Pygments token types.
- `latex.ts`: Pygments' `LatexFormatter` and `get_style_defs`, ported.
- `pydata.ts`: the reader of latex2pydata's files.
- `minted.ts`: the latexminted commands over a small file interface.

## 4. The editor

A view plugin (`editor/src/code.ts`) finds the listings in the visible part of
a file, looking back up to 60,000 characters for one that began above, and
colours their contents with the same tokenizer:

- `\begin{minted}[…]{lang}`, `\mint{lang}|…|`, `\mintinline{lang}{…}`, the
  environments `\newminted` makes (`<lang>code`);
- `\begin{lstlisting}[language=…]`, `\lstinline[language=…]|…|`, and the
  language of the last `\lstset{language=…}` before it in the file.

The colours are Pygments' `default` style in light and `github-dark` in dark,
so a minted listing looks in the editor as it does in the PDF. Each token is a
mark with the class `cm-tf-c` (the style's text colour) and
`cm-tf-c-<Pygments short name>`; the rules use CSS `light-dark()`, which
follows the color-scheme the editor inherits from the window (independent of
the editor's own dark theme, `editor/src/appearance.ts`). The plugin is `Prec.highest`: the tree
highlighter is `Prec.high`, and a mark of higher precedence is the inner
element, so the token's colour overrides the verbatim grey and keeps its
background. Tokens are cached by language and text (64 listings), so
scrolling does not tokenize again.

## 5. Insert menu and help

Insert → Code: a minted listing, `\mintinline`, `\inputminted…`, a listings
`lstlisting`, `\lstinline`, `\lstinputlisting…`, each offering its package.
The file forms pick a file (purpose `code`) and fill in its language from its
name (`languageForFile`). The help has a section, Code listings, with a
picture (`help-screenshots.ts` step `code`), and Shell escape says what runs.

## 6. Tests

- codehl: the formatter against Pygments' own output for the same tokens
  (fixtures generated from TeX Live's Pygments); the style definitions of
  every style; the latex2pydata reader; each latexminted command.
- texdist (`shell.test.ts`): the runner answers `latexminted` without a
  grant, refuses it with shell escape off, replays it; the safe command in
  `sh`'s single quotes is read as the engine hands it.
- core (`test/integration/listings.test.ts`): with pdfLaTeX and with LuaLaTeX,
  a minted document under restricted shell escape settles with no error, its
  words drawn in Pygments' colours (read from the page with MuPDF), nothing
  written to the project folder, and an edit inside the listing highlighted
  again; minted with shell escape off says why; listings typesets with its
  own colours.
- editor (`test/code.test.ts`): the listings and their languages in each
  syntax, `\newminted`'s environments, a listing that began above the range,
  comments and unknown languages left out; the token classes.
- The app: the help's `code` picture, taken from the built app, in light and
  dark.

## 7. Not done

- Colouring a file of code opened in the editor (`code.py`): every file gets
  the LaTeX extensions.
- `\newmint` and `\newmintinline` commands, `\lstnewenvironment`, listings'
  `style=` with a language.
