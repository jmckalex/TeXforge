# 10 — TeX trees, formats, packages and tools

The engines need a TeX tree of some 200,000 files, formats built for them,
and a few helper programs. This is the `texdist` package, on the core's main
thread.

## 1. Which tree

In order, the first that exists:

1. **A tree named in settings** (`TEXFORGE_TEXMF`, or the preference).
2. **The machine's TeX Live or MacTeX.** Found by asking `kpsewhich
   -var-value=TEXMFROOT` if it is on the path, else by looking in the usual
   places (`/Library/TeX/texbin`, `/usr/local/texlive/*`, `~/texlive/*`,
   `C:\texlive\*`, `/opt/texlive/*`, and distribution packages: programs in
   `/usr/bin`, `texmf.cnf` in `/etc/texmf/web2c` or
   `/usr/share/texlive/texmf-dist/web2c`, trees under `/usr/share`). The
   installation's own `texmf.cnf` files are read as kpathsea reads them, and
   its trees are taken in `TEXMF` order, except the user's `TEXMFVAR` and
   `TEXMFCONFIG` (native caches and formats, unusable by the wasm engines);
   `TEXMFHOME` is kept. MiKTeX's layout is different enough (and installs on
   demand itself) to be a later addition.
3. **The built-in tree.** A base set shipped with the app (the contents of
   mp-tikz-wasm's bundles: LaTeX, TikZ, pgfplots, the common fonts, the
   LuaLaTeX stack), extended on demand (§4) into a per-user directory.

On top of any of these: the **project** (the working directory, searched
first, as TeX does) and a **per-user tree** for installed packages and local
additions.

The engines see the trees as `/t/0`, `/t/1`, … `/t/0` is a small generated
tree holding only `web2c/texmf.cnf` (the engines' `TEXMFCNF` is
`/t/0/web2c`); `/t/1` is the per-user tree; then the TeX Live trees or the
built-in tree. The generated `texmf.cnf` names the trees, sets the memory
parameters the formats were built with, sets `max_print_line` high **for the
engines only** (`max_print_line.pdflatex = 10000` and so on: BibTeX wraps its
`.bbl` at `max_print_line`, so a global value would make its output differ
from TeX Live's), sets `openout_any = p` and the shell-escape level, turns off
`mktex*` and everything else that would write into a tree, and then includes
the base configuration unchanged (TeX Live's own files, or a bundled copy of
TeX Live 2025's for the built-in tree): kpathsea takes the first definition of
a name, so TeXforge's settings win and every search path comes from TeX
Live.

## 2. Finding files

kpathsea runs unmodified inside the engine and reads each tree's `ls-R`
through the VFS. This happens once, before the `boot` checkpoint, and the
resulting hash tables are part of that checkpoint. No later run pays for it.

A tree is identified by a **fingerprint**: for a TeX Live tree, the hash of
its `ls-R` and of `tlpkg/texlive.tlpdb`'s modification time and size; for the
built-in tree (read-only), the hash of its `ls-R`; for the per-user tree, an
identifier made when it is created and a counter bumped by the installer (so
a re-created tree never repeats an old fingerprint); for `/t/0`, the hash of
the generated `texmf.cnf`. Everything
cached against a tree (formats, `boot` checkpoints, file hashes) is keyed by
it. Files inside a tree are assumed not to change while its fingerprint
stands; *Clear cache* is the remedy when someone edits a tree in place.

Per-user and built-in trees keep their own `ls-R` current. The project
directory is never in an `ls-R`: it is probed, and the probes are journalled
(`05-vfs-and-journal.md` §4).

**As built (session beta): opening with TeX Live.** The first page on open
was 520 ms with TeX Live against 136 ms with the built-in tree. Three causes,
three remedies, none of which trusts a tree past its fingerprint:

- kpathsea reads both `ls-r` and `ls-R` and tells them apart by inode; on a
  case-insensitive file system both names found the same file and every
  index was read twice. The memoised tree disks (core's `MemoDisk`) now match
  names exactly, component by component against the parent's listing, on
  every platform.
- TeX Live's `texmf-dist/ls-R` is 5.5 MB. The engine is given a copy without
  the directories pdfTeX, BibTeX and makeindex never search (`doc`,
  `source`, `tex4ht`, `fonts/afm`, `fonts/source`: 29% of the lines), made
  once per tree fingerprint and kept in `texmf-var/ls-R/<fingerprint>.ls-R`.
  The LuaTeX profile will have to keep `fonts/afm`.
- Finding TeX Live asks `kpsewhich` several times (60 ms). The answers are
  kept in `texmf-var/discovery.json`, keyed by the program's real path, size
  and modification time, its arguments and the environment variables that
  steer it; any change asks again.

The remaining floor is TeX Live's `pdftex.map` (5.5 MB), parsed at the first
shipout (about 50 ms of page 1), which only an engine change could defer.

## 3. Formats

A format is a memory dump specific to an engine build, so TeX Live's own
`.fmt` files are not usable. Formats are built by the wasm engines in
`-ini` mode from the tree's sources (`latex.ini`, `lualatex.ini`, `pdftex.ini`,
`luatex.ini`, `pdfetex.ini`), with the tree's `language.dat` and
`language.def`, so hyphenation patterns match the installation.

- Built on first use, in a one-off worker, 2 to 15 s. The status shows it.
- Cached by engine build hash and tree fingerprint.
- The built-in tree ships with its formats prebuilt.
- LuaLaTeX's format is built in PDF mode directly.

As built (integration; `packages/core/src/host/format.ts`):

- pdfTeX's formats are built by the session itself, in slices of the session's
  own engine (`Engine.boot` then `run`, one slice per step, so the session
  stays responsive), not in a worker: `-ini -etex -translate-file=cp227.tcx
  -jobname=pdflatex -progname=pdflatex -interaction=nonstopmode pdflatex.ini`
  (`pdfetex.ini` for plain), with the date fixed (2025-01-01) so that the
  bytes depend only on the engine and the tree. A sliced build and a stock
  `runWhole` build are byte-identical. The status says `building pdflatex.fmt
  (<tree>)` and then `built pdflatex.fmt in 5.6 s`.
- Times on this machine: 5.3 s on the built-in tree (2.2 MB format), 6.0 s on
  TeX Live 2025 (3.6 MB).
- The cache is `texmf-var/formats/<key>/` with `info.json`, written atomically
  (a temporary directory renamed); the key is a hash of the recipe version, the
  engine build (SHA-256 of `tfpdftex.wasm`), the tree fingerprint and the
  arguments. The tree fingerprint includes `/t/0` (the generated
  `texmf.cnf`), so changing the shell-escape setting builds another format.
- The built format is mounted as one more tree and named by path
  (`-fmt=/t/<n>/pdflatex.fmt -progname=pdflatex`).
- The built-in tree lacks `pdfetex.ini` and `pdftexmagfix.tex`; the plain
  recipe supplies the five lines of `pdfetex.ini` when the tree has none.
- The built-in tree's prebuilt formats (mp-tikz-wasm's `latex.fmt`) are not
  used by the session: `pdflatex.fmt` built from the same tree gives
  byte-identical PDF, `.aux` and `.toc` on `corpus/article` (the log differs
  only in the format's name, memory statistics, and where the font map is
  read: next item).
- `pdflatex.fmt` is built from TeX Live's `pdflatex.ini` with one addition
  (`PDFLATEX_INI` in `format.ts`; recipe version 2): a `begindocument/end`
  hook that runs `\pdfmapline{+}` in PDF mode. That reads pdfTeX's default
  font map (`pdftex.map`, 46,000 lines, 5.5 MB in TeX Live 2025) at the end of
  `\begin{document}` instead of at the first shipout; an empty `+` item adds
  nothing, and a map file named in the preamble without a prefix still
  replaces the default one. The reason is the keystroke on page 1: every
  rollback there restores a checkpoint after `\begin{document}` but before the
  first page, so the map was parsed again at each keystroke, 40 of 59 ms on
  `corpus/article` (page 1 now 9 ms, as pages 2 to 4). Two differences from a
  stock format: the map's name appears in the log before `[1`, and an
  unprefixed `\pdfmapfile{x.map}` given after `\begin{document}` and before
  the first page adds to the default map instead of replacing it.
- Booting from TeX Live's tree costs about 300 ms more than from the built-in
  tree: kpathsea reads TeX Live's 5.5 MB `ls-R` at every boot. A boot happens
  at open and after an engine death; rollbacks restore checkpoints and do not
  boot.

`\documentclass` and the packages are not in the format. They are in the
`preamble` checkpoint, which is the per-project equivalent of a custom format
and needs no action from anyone (`06-checkpoints.md` §5).

## 4. Packages on demand

Only for the built-in tree. With a TeX Live installed, a missing package is
the user's to install with `tlmgr`, and the diagnostic says so.

1. The engine cannot find `foo.sty` and calls `tf_missing`
   (`04-engine-abi.md` §8).
2. `texdist` looks the file name up in an index from file name to TeX Live
   package, built from the `texlive.tlpdb` of a **pinned** repository (the
   frozen `tlnet-final` of the TeX Live year the engines come from, so that
   packages match the kernel in the format; for TeX Live 2025,
   `…/historic/systems/texlive/2025/tlnet-final`). The database is downloaded
   once, after consent (`tlpkg/texlive.tlpdb.xz`, checked against
   `tlpkg/texlive.tlpdb.sha512`), and the index is kept under `index/`. A
   local TeX Live's `texlive.tlpdb` is not a substitute: the repository
   rebuilds archives, so its sizes and checksums differ from an installation's
   copy (seen in the M10 smoke test). Among several packages providing a
   name, the one whose file lies earliest in the format's search path wins.
3. With the user's consent (asked once: "TeXforge may download TeX packages
   from CTAN"), it downloads the package's archive and its hard dependencies,
   verifies the checksums the database gives, unpacks into the per-user tree,
   updates `ls-R`, and bumps the fingerprint.
4. The session restarts from scratch: the `boot` checkpoint's kpathsea tables
   are stale. The status shows `installing` with the package name.

Nothing about the document is sent: the requests are for the repository's
database and for `archive/<package>.tar.xz`, so not even the missing file's
name leaves the machine, only the name of the package that provides it. No
document content, no project name.

The archives are `.tar.xz`; Node has no xz decoder, so a small wasm one is a
dependency (`xz-decompress`). Archive entries are accepted only as regular
files at relative paths below `texmf-dist/`; links are skipped, `..` or
absolute names reject the archive. Installation is all-or-nothing: archives
are verified and unpacked in memory, staged inside the per-user tree, moved
into place, and the tree is put back as it was on any failure.

Fonts need a map update: after installing a package with map files,
regenerate `fonts/map/pdftex/updmap/pdftex.map` in the per-user tree. The
database only names the map files (`execute addMap lm.map`,
`addMixedMap …`); their lines are in the files the archive installs. The
per-user `pdftex.map` is the base tree's `pdftex.map` followed by those
files, and, coming first in `TEXMF`, it replaces the base one. No `updmap`
program is needed.

A file that no package provides is simply missing, and reported as TeX would.

## 5. Fonts for LuaLaTeX

`fontspec` loads fonts by name through luaotfload's database of names.

- Fonts in the TeX trees are indexed when the cache tree `/v` is first made.
- **System fonts** are visible to the engine as read-only mounts of the
  system's font directories (`/Library/Fonts`, `/System/Library/Fonts`,
  `~/Library/Fonts`; `C:\Windows\Fonts` and the per-user font folder;
  the directories `fontconfig` lists), set through `OSFONTDIR`. Indexing
  several hundred system fonts takes the wasm engine tens of seconds the
  first time; it runs in the background, and until it finishes a document
  that asks for a system font by name waits with a status message.
- The cache persists per tree fingerprint and engine build.

pdfTeX needs none of this: its fonts are found by kpathsea.

## 6. External programs and shell escape

The engines cannot start a process. Every request goes to the core
(`tf_system`), which decides by the project's policy:

| Policy | Allows |
| --- | --- |
| `off` | nothing |
| `restricted` (default) | the commands on TeX Live's own restricted list, `shell_escape_commands` read from the tree's `texmf.cnf` (TeX Live 2025: `bibtex`, `bibtex8`, `extractbb`, `gregorio`, `kpsewhich`, `l3sys-query`, `latexminted`, `makeindex`, `memoize-extract.pl`/`.py`, `repstopdf`, `r-mpost`, `texosquery-jre8`; not `biber`, `mpost` or `epstopdf`, whose restricted forms are `r-mpost` and `repstopdf`), with arguments checked as TeX Live checks them |
| `full` | any command; asked once per project, with the command shown, and remembered in the user's settings, **not** in `.texforge.toml` |

The policy is never read from the project file alone for `full`: a cloned
repository must not be able to grant itself the right to run programs. A
grant is keyed by the project folder's canonical path and stored in the
user's configuration directory (`shell-escape-grants.json`); a settings
directory inside the project is never trusted. Until granted, `full` behaves
as `restricted`, and a command outside the list is refused with a request for
the grant.

TeX Live's check (`texmfmp.c`): the first word must equal a list entry
exactly; a `'` anywhere is a quotation error; `"` groups an argument, must be
closed and followed by a space; a `|` refuses the command; each argument is
then passed as it is, never through a shell. TeX Live relies on the listed
programs honouring `openout_any = p`; TeXforge also checks that rule on every
argument (no absolute path, no `..`, no dot file, no `~`) and refuses the
options that leave a program's own restricted mode (`repstopdf --gscmd`,
`--nosafer`, `--gsopt`, `--device`; `r-mpost -ini`, `-tex=`,
`-shell-escape`; `kpsewhich -mktex`).

How a permitted command runs:

- **In wasm, when TeXforge has it:** `bibtex`, `makeindex` (from
  mp-tikz-wasm), `kpsewhich` (answered by the tree service, never run).
  `tf_system` is synchronous, so the wasm programs run on instances made
  ahead of time; a request that finds none ready is refused as retryable and
  the pass is repeated. `mpost` in wasm is a later addition.
- **Natively, when a TeX Live is installed:** everything else on the list,
  and anything under `full`.
- **Otherwise** the request fails with a diagnostic that names what is
  needed.

A native command runs in a scratch directory populated from the VFS with the
files the request names, with a time limit; files it creates are taken into
the overlay. The request, its inputs' fingerprints and its outputs are a
journal entry, so a re-run after rollback replays the outputs without running
the program again, and a changed input runs it again.

`minted`, `pythontex`, `gnuplot`-backed plots and externalised TikZ work this
way under `full` with the needed programs installed.

**File access** from inside the engine is limited the same way TeX Live's
`openin_any = a`/`openout_any = p` are, and more strictly on output: reads
anywhere under the project and the trees; writes only into the overlay.
Nothing the engine does can write to the user's disk outside the cache.

**As built (session beta): native programs only with the grant.** A native
program steered by the project's files (biber reads the `.bcf` the document
wrote and opens the data sources it names, wherever they are) must be assumed
able to do anything the user can. Every native start goes through texdist's
`runNative`/`runNativeSync`, which throw `NativeProgramsRefused` unless given
a `NativeGrant`; only `nativeProgramsGrant(settings)` makes one, and only
when `BuildSettings.nativePrograms` is true (`03-session-protocol.md`,
"Programs outside the sandbox"). Without it biber is not registered (also
with `bibliography: 'biber'`, and when `auto` sees a `.bcf`); the document
settles without its bibliography and carries one warning with `needs:
'native-programs'`. The shell-escape runner turns `full` into `restricted`
and refuses a native command on the restricted list with the same kind of
message. A granted biber runs in a new scratch directory under the temporary
directory holding `<job>.bcf`, the data sources the `.bcf` names that are in
the project (by their project-relative names), those it names by bare name
that kpathsea finds in a tree, and the project's `biber.conf`; with the
arguments `[...settings, job]`; with the environment `PATH` (TeX Live's bin
directory, then the system's), `HOME`, `TMPDIR`, `LANG`, `openout_any=p`,
`shell_escape=f` and nothing else; for at most 120 s. New or changed plain
files in the scratch directory are taken back as outputs; links and special
files are refused. The scratch directory confines what TeXforge hands over,
not what biber opens: a `.bcf` naming an absolute path is reported as
outside the project and not copied, but biber itself would still try to read
it. That is why there is no half-way grant.

## 7. Export

*Export PDF* is a separate, clean, complete build:

- **Engine:** the same wasm engine in its ordinary mode (no preview mode, no
  slicing), or the native TeX Live binary when one is installed and the user
  prefers it. The preview's line and page breaks are those of the wasm
  engine; a native engine of a different version can in principle differ, and
  the export dialog says which engine it used.
- **Passes:** latexmk's rule, run until the generated files stop changing, at
  most five, with the bibliography and index tools between.
- **Seeded** with the session's settled generation, so an export of a settled
  document usually needs one pass.
- **Output:** the PDF, written to the chosen place, and optionally a
  `.synctex.gz` beside it. Nothing else.
- **Metadata:** real creation dates and document IDs, unless the project
  asks for reproducible output (`SOURCE_DATE_EPOCH`).

Because the wasm engines without TeXforge's hooks are byte-identical to
TeX Live's, an export is what the same TeX Live would have produced.

**As built (session beta).** `engine: 'wasm'` only. The export is a second
engine host in the core process (core's `ExportJob`): ordinary mode, the
compression the document sets, the session's tree, tools and clock (so
`date` applies as in the preview), seeded with the session's generation and
given the buffers as they are, unsaved changes included. It runs the whole
rerun loop (at most five passes) with the tools, restoring a checkpoint taken
after its own boot between passes. The live session keeps priority: the
session's step runs one export step (a boot, a slice, or the end of a pass)
only when no change is pending and no keystroke's page is still to come, so
keystrokes are answered as without an export. Status messages in the live
epoch say `export: pass N`. The PDF is written to a temporary file beside the
target and renamed over it; a relative `to` is refused. `engine: 'native'`
is refused: without the grant with `needs: 'native-programs'` (latexmk runs
the project's `latexmkrc`, which is Perl, so native export can only ever be
behind the same grant), and with it as not available in this version.

## 8. Layout on disk

Per user, under the platform's application-data directory:

```
texmf-local/           per-user tree: installed packages, the user's own additions
  texforge-tree.json   its identity, counter and installed packages (fingerprint)
texmf-var/<tree>/<engine>/   formats, luaotfload cache
                       (as built: texmf-var/formats/<key>/, §3)
cache/<project-hash>/  persisted checkpoints, the settled generation, page thumbnails
index/                 file-name index for on-demand packages (packages-<repo-hash>.json.gz)
texmf-var/discovery.json  kpsewhich's answers when finding TeX Live (§2)
texmf-var/ls-R/<fp>.ls-R  the engine's filtered copy of a large ls-R (§2)
```

macOS: `~/Library/Application Support/TeXforge`; Windows: `%LOCALAPPDATA%\TeXforge`
(settings in `%APPDATA%\TeXforge`); Linux: `$XDG_DATA_HOME/texforge` (settings in
`$XDG_CONFIG_HOME/texforge`). `TEXFORGE_DATA_DIR` and `TEXFORGE_CONFIG_DIR` override
them.

Everything under `texmf-var` and `cache` can be deleted at any time.
