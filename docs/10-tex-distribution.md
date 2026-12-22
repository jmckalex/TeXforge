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
   `TEXMFCONFIG` (native caches and formats, unusable by the wasm engines;
   the fonts made from Metafont there are found as §1a says);
   `TEXMFHOME` is kept.

   As built, per platform (texdist `discover.ts`, tested with made-up
   layouts only off macOS): macOS `/Library/TeX/texbin`, then
   `/usr/local/texlive/<year>` and `~/texlive/<year>`, newest first;
   Windows `%SystemDrive%\texlive\<year>` and `%USERPROFILE%\texlive\<year>`,
   and `kpsewhich.exe` on the `PATH` (`PATHEXT` honoured, paths compared
   without case); Linux `/usr/local/texlive/<year>`, `~/texlive/<year>`,
   `/opt/texlive/<year>`, and a distribution's packages when `/usr/bin` has
   kpsewhich and `/usr/share/texlive` or `/usr/share/texmf` exists.
   MiKTeX's own `kpsewhich` on the `PATH` is not taken for TeX Live's (it
   would run a MiKTeX program).
3. **MiKTeX**, when no TeX Live is found (§1b). `TEXFORGE_MIKTEX=first`
   prefers it to a TeX Live on the same computer; `=off` never looks.
4. **The built-in tree.** A base set shipped with the app (the contents of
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

## 1a. Fonts made from Metafont

A few fonts exist in TeX Live only as Metafont sources: `bbm`, `eiad`, some
Computer Modern extras (`cmbcsc10`), the LH Cyrillic fonts (`larm1440`, the
T2A fonts at every size), and others. Native TeX Live makes their bitmaps
(`mktexpk`) and, for some, their metrics (`mktextfm`) when a document first
needs them, into its variable font cache (`VARTEXFONTS`, as a rule
`TEXMFVAR/fonts`, and `TEXMFSYSVAR`). TeXforge finds what a native run has
made, where native TeX looks, and makes what is missing itself, with
Metafont and GFtoPK in WebAssembly (mp-tikz-wasm's `mf.wasm` and
`gftopk.wasm`), into a cache of its own:

- **Where.** At discovery, `kpsewhich -show-path=pk` and `-show-path=tfm`,
  run with the variables that move the answer (`TEXMFVAR`, `VARTEXFONTS`,
  `PKFONTS`, `TFMFONTS`, `HOME`, …) taken from the environment, and cached
  in `discovery.json` with them. Of the directories named, those inside a
  mounted tree are searched there already; the others are the caches
  (texdist `font-caches.ts`). After them comes TeXforge's own,
  `<data>/texmf-var/fonts`, laid out as TeX Live's `varfonts`:
  `pk/<mode>/<supplier>/<typeface>/<name>.<dpi>pk` and
  `tfm/<supplier>/<typeface>/<name>.tfm`. Nothing is ever written into TeX
  Live's folders or the project.
- **How the engines see them.** Through the environment, not the generated
  `texmf.cnf`: `PKFONTS` and `TFMFONTS` each begin with a separator, which
  kpathsea fills with `texmf.cnf`'s own value, and then name the caches by
  host path (a PK cache by mode, `{$MAKETEX_MODE,modeless}`, as TeX Live's
  own `PKFONTS`), TeXforge's last. The trees' fingerprints, and every cached
  format, stay as they were. dvips gets the same environment.
- **What was asked.** `PKFONTS` ends in a name that never exists,
  `<own>/pk/.request-$MAKETEX_BASE_DPI-$MAKETEX_MODE`, in a folder that does:
  a search for a missing bitmap looks at it, so the engine's journal (or the
  paths dvips looked at) holds the base resolution and mode the program set,
  which kpathsea would have handed to `mktexpk` (pdfTeX's
  `\pdfpkresolution` and `\pdfpkmode`, dvips's `D` and `M`; kpathsea's `//`
  searches skip names beginning with a dot).
- **Freshness.** The caches have no `ls-R` and change while TeXforge runs,
  so they are not trees: a host path reaches them as a file outside the
  project (`05-vfs-and-journal.md`), journalled and watched, and read in
  either outside mode. After a run that missed such a font, the next change
  looks again at what the run looked at there, so a font a native run made
  meanwhile is found even before the watcher sees it. On the `latex` route
  a page whose conversion looked there is made again.
- **Making one.** The engine's or dvips's message (`Font bbm10 at 657 not
  found`, `… not loadable: Metric (TFM) file not found` and XeTeX's and
  LuaTeX's words for it, xdvipdfmx's `Cannot proceed without .vf or
  "physical" font`, dvips's `… not found; scaling 600 instead`) names a font
  that has a Metafont source (judged as `mktexmf` judges it, from the trees'
  `ls-R`). The run stops there, or ends; the conductor has the font made
  (core `conductor/font-work.ts`, `host/font-maker.ts`), with the status
  "Making the font bbm10 (Metafont)" and the run's message held back; then
  what the run (or a page's conversion) looked at in the own cache is looked
  at again, and the run goes on from the checkpoint before the font was
  looked for, as after a change to any file it read. Each font is tried once
  per session; an export does the same and starts again. What is run is
  what `mktexpk` and `mktextfm` run: the mode the program set if Metafont
  gives it the base resolution, else `mktexpk`'s guess from that resolution
  (`ljfour` for 600; none for a resolution it has no mode for, where
  `mktexpk` stops too); kpathsea's magnification (`1+57/600` for 657 dpi at
  600); `mf \mode:=ljfour; mag:=1+57/600; nonstopmode; input bbm10`, then
  `gftopk`. Metrics are made in `ljfour` at 600 dpi, magnification 1, and
  the bitmap made with them is kept too. A font with no `.mf` of its own
  gets the driver `mktexmf` writes (`design_size := 10; input eiadcr;`,
  `input fikparm;` for the LH fonts, …). Metafont reads the trees whole
  (the engines' `ls-R` leave `fonts/source` out) through an `ls-R` with
  only `metafont/` and `fonts/source/`, loads the prebuilt plain base with
  `modes.mf` (`tools/metafont/mf.base`), and writes only in memory; a made
  file is written beside its place and renamed into it, never over one
  there. Metafont's date is pinned (2025-01-01), so the bytes are those of
  TeX Live's `mktexpk` with `SOURCE_DATE_EPOCH` set to it, name and place
  included (the integration test compares them).
- **When it cannot be made.** If Metafont fails, the diagnostic names the
  font, says Metafont's reason and shows the end of its transcript; without
  Metafont (a build whose tools lack `mf.wasm`, `gftopk.wasm` or the base,
  or `TEXFORGE_METAFONT=0` in the environment) it says that this build
  cannot make the font. Either way, typesetting
  once with TeX Live (the command for the project's engine) makes it, after
  which TeXforge finds it. Other missing fonts keep the engine's message.
- **The files.** `mf.{mjs,wasm}`, `gftopk.{mjs,wasm}` and `metafont/` (the
  base and what it was dumped from) are in the tool directory, from
  mp-tikz-wasm's branch `metafont`, pinned by sha256 in
  `engines/SOURCES.lock` (`tool` lines, which the engine builds skip and the
  packaging stage checks).

## 1b. MiKTeX

Found by reading files only (texdist `miktex.ts`): no MiKTeX program is run,
nothing is written into its folders, and nothing in a project's grant changes.

- **Its roots.** MiKTeX keeps its files in several TDS trees: per user a
  configuration, a data and an installation root, and any roots the user
  registered; in a shared setup the same three for everyone, searched after
  the user's. Where they are comes from, in MiKTeX's own order (its
  `Session/StartupConfig.cpp`): the `MIKTEX_USERCONFIG`-style environment
  variables, its startup files (`miktexstartup.ini`, `[Paths]`), on Windows
  the registry (`HKCU`/`HKLM` `Software\MiKTeX.org\MiKTeX\2.9\Core`, read
  only through a reader the caller passes: none by default), and the
  platform's defaults: Linux `~/.miktex/texmfs/{config,data,install}` and
  `/var/lib/miktex-texmf`, `/var/cache/miktex-texmf`,
  `/usr/local/share/miktex-texmf`; macOS
  `~/Library/Application Support/MiKTeX/texmfs/…` and
  `/Library/Application Support/MiKTeX/texmfs/…`; Windows `%APPDATA%\MiKTeX`,
  `%LOCALAPPDATA%\MiKTeX`, `%LOCALAPPDATA%\Programs\MiKTeX` (or wherever
  `initexmf.exe` is on the `PATH`), shared `%ProgramFiles%\MiKTeX` and
  `%ProgramData%\MiKTeX`. A portable MiKTeX is named in settings by its
  `texmfs` folder. Without a LaTeX kernel in any root it is not used.
- **Search paths.** TeX Live 2025's `texmf.cnf`, bundled, as for the built-in
  tree: MiKTeX's TDS places are TeX Live's. One addition goes before it:
  `WEB2C` also searches `miktex/config`, where MiKTeX keeps `cp227.tcx`.
- **File index.** MiKTeX has no ls-R; its own index (`.fndb-5`, one per root
  in the data root's `miktex/data/le/<md5 of the root's path>.fndb-5`, with a
  change log beside it) is in its own format. TeXforge walks each root once
  (leaving out `doc/`, `source/` and MiKTeX's working files under `miktex/`,
  its `config` kept) and keeps the ls-R under `<data>/texmf-var/ls-R/`, named
  by the root's fingerprint: the FNDB's and its change log's size and time,
  which MiKTeX rewrites when it installs, updates or makes something there.
  A root with no FNDB found is walked at each open, its listing the
  fingerprint.
- **Formats** are built by TeXforge's engines from MiKTeX's sources
  (`latex.ltx`, `language.dat`, `pdftexconfig.tex` from its roots), as for
  TeX Live. Font maps are MiKTeX's own (`fonts/map/pdftex/pdftex.map` in the
  data root, which MiKTeX's updmap writes).
- **Missing packages.** TeXforge's engines do not trigger MiKTeX's
  install-on-the-fly. A missing file, babel's unknown language
  (`<lang>.ldf`), a Lua module not found and fontspec's font by file name
  are looked up in MiKTeX's package database
  (`miktex/config/package-manifests.ini` in the installation root: every
  package of its repository and its files); the diagnostic names the package
  and carries it (`needs: 'miktex-package'`, `package`), and the window offers
  **Install <package> with MiKTeX** (the owner's decision, 2026-12-20).
  Nothing is installed before that click. Main then runs MiKTeX's own
  `miktex packages install <package>` (found beside the MiKTeX in use; no
  shell; the name checked against a strict pattern) in MiKTeX's per-user
  mode, so no administrator rights are needed: the package goes into the
  user's MiKTeX root, which discovery includes and whose file index MiKTeX
  updates (the root's fingerprint changes), and the window opens its session
  again. A refusal (administrator rights, an unknown package, no repository)
  is said in MiKTeX's words (`main/miktex-install.ts`).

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

The remaining floor was TeX Live's `pdftex.map` (5.5 MB), parsed at its first
use (about 55 ms): in the preview both engines now parse it at boot and take
the parse at the first use when the file's bytes are the same (patch 0022,
`04-engine-abi.md` §7.4).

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

- Formats are built in a worker thread when one is available (§3a); a
  session given trees of its own (tests, `tf`), or without the worker's file,
  builds in slices of its own engine (`Engine.boot` then `run`, one slice per
  step, so the session stays responsive). The recipe: `-ini -etex -translate-file=cp227.tcx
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
  arguments. The tree fingerprint is that of the trees at the default
  shell-escape level (`TexTree.formatBase`, `formatTreeOf`): `/t/0`'s
  generated `texmf.cnf` differs with the project's level, the format does not
  depend on it (§3a).
- The built format is mounted as one more tree and named by path
  (`-fmt=/t/<n>/pdflatex.fmt -progname=pdflatex`).
- The built-in tree lacks `pdfetex.ini` and `pdftexmagfix.tex`; the plain
  recipe supplies the five lines of `pdfetex.ini` when the tree has none.
- Plain LuaTeX's `luatex.fmt` is TeX Live's `luatex.ini` built by tfluatex
  (`-ini -jobname=luatex -progname=luatex --utc luatex.ini`, as
  fmtutil.cnf's `luatex` line), keyed by tfluatex's build: 0.4 s, 1.26 MB on
  TeX Live 2025, whose own `luatex.fmt` it matches within 127 bytes (the
  version and the date); its log reads the same files.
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

## 3a. Preparation in workers, and ahead of time

The core's one thread serves every window's session (`11-app-shell.md`), so
work that holds it for seconds holds every window. What each engine needs once
is made in worker threads instead (`packages/core/src/host/prepare.ts`,
`prepare-worker.ts`; `out/prepare-worker.cjs` in the app):

- **Formats** (`prepareFormat`), **LuaLaTeX's cache tree** (`prepareLuaSeed`:
  the names database and Latin Modern's faces, or the database brought up to
  date) and **a face's cache** (`prepareLuaFaces`).
- The worker opens the same distribution again from the session's resources
  and checks that it arrives at the same format key or cache tree; if not (a
  session given trees of its own), or there is no worker file, the session
  does the work in its own thread as before. What a worker makes is what the
  session would make: the same code, trees and clock, written atomically to
  the same places. Measured: worker-built `pdflatex.fmt`, `latex.fmt`,
  `lualatex.fmt` and `xelatex.fmt` are byte-identical to in-thread ones from
  the same data folder; the names database too; a face's `.lua` cache can
  differ in the numbering luaotfload gives shared math-kern tables (Lua's
  string hash seed depends on addresses, so it already differed between runs
  of the session), and the PDF typeset with either is byte-identical.
- Each is made once per process however many ask: a job has an id (the
  format's key, the cache tree's folder) and a session asking for one being
  made waits for the same one. A session's job starts at once.
- **Faces** (`conductor/face-work.ts`): when another session is open,
  `EngineHost`'s `faceMiss` stops the run at the poll after luaotfload looked
  for a face's cache and did not find it; the conductor waits for a worker to
  make it (`buildLuaFaces`: luaotfload's own `otf.load` on the file the run
  had just looked at) and runs again from the checkpoint before the miss, as
  after a cache the run built itself. Alone, the run builds it as before: a
  worker's start costs about half a second per face, which only the session
  itself would pay. `TEXFORGE_LUA_FACES=worker|here` forces either. A face
  whose file the run did not name (an instance of a variable font), or that
  failed in the worker, is built by the run.
- **Ahead of time** (`prepareAhead`, from the app's core: `app/src/core/
  session-factory.ts`, `prepare-fonts.ts`): after the warm-up (which builds
  pdfLaTeX's format, joining the same job a session would), in order:
  pdfLaTeX's format, LuaLaTeX's, LuaLaTeX's cache tree, XeLaTeX's format,
  XeTeX's font list (`xetex-seed.ts`), and `latex.fmt` for the dvips route.
  Each item waits until no session has stepped for 1.5 s and the load per
  core is under 0.6, or 30 s after the previous one regardless
  (`TEXFORGE_PREPARE_WAIT_MS`). What is made already costs the worker a look
  (the distribution opened, a manifest or the format's folder read): 10 to
  50 ms per item at later launches. `TEXFORGE_PREPARE=0` turns it off; it is
  off under `TEXFORGE_HEADLESS` unless `TEXFORGE_PREPARE=1`
  (`TEXFORGE_PREPARE_FONTS`, the earlier name, is read too).
- **Memory.** Workers at once: one below 12 GB of memory, two from 12 GB
  (`workerLimit`). Below 12 GB a session's job stops a background one first
  (started again afterwards). A worker ends with its job, so its memory goes
  with it: the first LuaLaTeX open on an empty data folder peaked at 1.61 GB
  with the worker against 1.80 GB in the session's thread, and the process
  kept 1.50 GB after it against 1.80 GB.
- **Shell escape.** Formats are built and keyed on the trees at the default
  level, `restricted` (`openDistribution` sets `TexTree.formatBase` for
  another level), as TeX Live builds its formats once with `shell_escape =
  p` and uses them for `--shell-escape` runs. The level a run reports is its
  own: on the one `lualatex.fmt`, expl3's `\sys_if_shell_unrestricted:` and
  `status.shell_escape` gave off / restricted / unrestricted (0, 2, 1) at the
  three levels. Before, a project at `off` or `full` built formats of its own
  (and for LuaLaTeX a cache tree of its own: the names database and every face
  again), and the warm-up, at `off`, built a format the default project could
  not use. LuaLaTeX's cache tree is keyed without `/t/0` likewise.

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

**As built.** The font folders are mounted for LuaLaTeX only (texdist's
`system-fonts.ts`), after the TeX trees, one `/t/<n>` each, outside `TEXMF`,
and named by `OSFONTDIR = {/t/a,/t/b,…}`: TeX Live's `OPENTYPEFONTS`,
`TTFONTS`, `T1FONTS` and `AFMFONTS` end in `$OSFONTDIR//`, so luaotfload
indexes them with the trees' fonts (location `texmf`, found again through
kpathsea, which takes a TeX tree's file before a system font's of the same
file name). luaotfload's own list of system folders is not used: it scans
host paths the engine's file system does not have. Natively those fonts are
of location `system`, which luaotfload prefers to `texmf`; here a family
that is both in a tree and in a font folder may resolve to either copy.

On macOS the folders are `~/Library/Fonts`, `/Library/Fonts`,
`/Network/Library/Fonts`, `/System/Library/Fonts` and the folders of fonts
macOS downloads on demand
(`/System/Library/AssetsV2/com_apple_MobileAsset_Font<n>`, one `.ttc` per
asset); on Windows the user's and `%WINDIR%\Fonts`; on Linux fontconfig's
default folders (a configuration adding others is not read). Symbolic links
in them are followed. pdfTeX's trees, and so its formats, are unchanged.

- **Keys.** A folder's tree fingerprint names the folder, not its contents,
  and the fixed folders are mounted whether or not they exist: installing a
  font changes neither `texmf.cnf` nor the formats nor the cache tree's key.
  The font files (folder, relative path, size, time; 6 to 17 ms for
  700 files) are one more fingerprint, recorded in the cache tree's manifest.
- **Indexing** is part of seeding the cache tree `/v`, one run before
  the document's first. The names database is one Lua call, so it is made in
  a worker (§3a), where only the session that needs it waits; ahead of time
  too. A session given trees of its own seeds in its own thread, and every
  session in the core waits for it there. Measured on a Mac
  with 670 font files in its folders (1.1 GB, a fifth of them collections)
  and TeX Live 2025's: seeding took 12.7 to 15.5 s against 8.7 to 11.5 s
  without the system's fonts; the session's status says what is being
  prepared, and the window's status bar counts the seconds.
- **A font installed or removed** changes the font files' fingerprint. At
  the next LuaLaTeX open (or *Typeset from scratch*, which opens the
  distribution again) one run with the seeding configuration calls
  luaotfload's own `fonts.names.update` without forcing it: fonts whose file
  time is recorded are not read again, new ones are, missing ones are
  dropped (5.7 s here, in the worker). A session already running keeps its
  database until then.
- **Memory.** Making the database reads every font file in the trees and the
  folders whole through the VFS. The trees' memoised disks no longer keep
  font files' bytes (they kept 1.8 GB of TeX Live's for the life of the core
  process); the font folders are not memoised at all, since a font installed
  must be seen by the next session. The seeding run's own VFS still holds
  what it read until it ends: the process's peak was 3.8 GB against 2.35 GB
  without the system's fonts.
- **Plain LuaTeX** (`luatex`, tfluatex) has a cache tree of its own, keyed
  by its build as LuaLaTeX's is by tfluahbtex's, so the two never share a
  names database or a face's cache. Its format has no luaotfload, so the
  tree is made at open (the configuration files only) and not seeded: a
  document that never loads luaotfload starts at once. When a run looks for
  luaotfload's names database (`CacheWatch` reports the miss; with
  update-live off the run cannot make one), the session seeds the tree as
  LuaLaTeX's, with a plain document under the plain format
  (`luatex-var.ts` `PLAIN_SEED_DOC`: luaotfload loaded, its index asked for,
  Latin Modern Roman's cache), in the worker, and starts again
  (`session.ts` `#ready`, `#cacheMiss`): 11 to 12 s once on this Mac, with
  the system's fonts. From then on the tree is ready at open, and a font
  installed brings its database up to date as for LuaLaTeX. Faces are made
  in the worker under the plain format too (`buildLuaFaces` `format`).
- A face's cache for a large font (a CJK collection, the emoji font) takes
  up to 2.6 s, one step. While other sessions are open the face is made in
  a worker instead (§3a, `conductor/face-work.ts`), so that they are not held.

## 5a. Fonts for XeLaTeX

XeTeX finds a font named in quotes or by fontspec (`\setmainfont{TeX Gyre
Pagella}`) through fontconfig, as on Linux; a font named by its file is found
by kpathsea and never reaches fontconfig. TeX Live's own `xelatex` on macOS
uses CoreText, which sees the Mac's fonts and none of TeX Live's; here both
are seen. Code: core's `host/xetex-var.ts` and `host/xetex-seed.ts`.

- **Configuration.** One more tree after the others (`withXeTeXSupport`), in
  memory: `fonts/conf/fonts.conf`, written for the session's trees, and
  ICU's data (`icu/icudt76l.dat`, 21 MB, kept whole), which TeX Live's xetex
  has compiled in. `FONTCONFIG_FILE` and `ICU_DATA` name them. `fonts.conf`
  lists the trees' `fonts/opentype` and `fonts/truetype` (TeX Live's
  `texlive-fontconfig.conf` less `fonts/type1`: 8,400 files a document hardly
  ever names, which would double the scan), the cache directory
  `/v/fonts/cache`, and includes `/v/fonts/conf/local.conf`, which lists the
  computer's font folders (mounted as for LuaLaTeX, §5) by their `/t/<n>`.
- **The cache tree** is `<data>/texmf-var/xetex/<key>`, keyed by tfxetex's
  build and the trees' fingerprints after `/t/0` (the generated `texmf.cnf`
  differs by shell-escape level, the cache does not). fontconfig writes one
  cache file per directory there. Two things make that work through TFFS:
  `link()` answers EPERM, so that fontconfig takes its lock with a lock
  directory (Emscripten's default answer, EMLINK, made it give up writing
  any cache); and directories are given a time of 0 on a lookup's stat
  (`fontconfigView`), so that a cache is valid whatever the host's times and
  `SOURCE_DATE_EPOCH` (fontconfig records min(time, SOURCE_DATE_EPOCH) but
  compares the raw time when it loads, so with the session's date it would
  refuse every cache it wrote).
- **Invalidation is TeXforge's**, since fontconfig, told every directory is
  of time 0, trusts every cache. A tree that changes (`tlmgr`, which changes
  the tlpdb and the ls-R; a TEXMFHOME, fingerprinted by a listing of its
  files) changes the key: a new cache tree, filled from nothing. The
  computer's font folders are covered by the font files' fingerprint (§5;
  `.dfont` counted too): when it differs from the manifest's, the caches of
  those folders, found by the directory each cache file names, are removed
  and the folders read again; the trees' caches stay.
- **Filling** is one run of its own before the document's first, in a
  worker thread (`xetex-seed-worker.ts`, `out/xetex-seed-worker.cjs` in the
  app): IniTeX on `\font\x="Latin Modern Roman"`, which starts XeTeX's font
  manager and so fontconfig's scan. The worker opens the same distribution
  again and checks it arrives at the same cache tree; a session given its
  own trees (tests, `tf`) fills it on its own thread instead. The session
  starts the filling as soon as the trees are known, beside the format's
  build, and waits for it without blocking the core: other sessions go on.
  The application's core also starts it by itself, with the other
  preparation ahead of time (§3a), so that the first XeLaTeX document
  usually finds the list made.
  A document run that still writes a cache file (a font folder changed while
  the session was open) is taken again from before the miss, as for
  luaotfload's caches (`EngineHost.cacheInvalidation`).
- **xdvipdfmx**, linked into tfxetex (`04-engine-abi.md` §7.9), reads
  `dvipdfmx/dvipdfmx.cfg` and the map files it names (`pdftex.map`,
  `kanjix.map`, `ckx.map`) from the trees through kpathsea under the program
  name `dvipdfmx`, with TeX Live's `DVIPDFMXINPUTS` and `TEXFONTMAPS`; the
  filtered ls-R keeps them (`tree.ts` `indexExcludes`). TeX Live has them all
  (`pdftex.map` and `kanjix.map` in `texmf-var`, made by updmap); the
  built-in tree has `dvipdfmx.cfg` and `pdftex.map`, and a map file that
  cannot be opened is only a warning, which `-q` keeps quiet.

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
`--nosafer`, `--device`; `r-mpost -ini`, `-tex=`,
`-shell-escape`; `kpsewhich -mktex`). `repstopdf --gsopt` passes the policy
and is checked by the built-in repstopdf against epstopdf's own list of safe
Ghostscript options, as `epstopdf --restricted` checks it.

How a permitted command runs:

- **In wasm, when TeXforge has it:** `bibtex`, `makeindex` (from
  mp-tikz-wasm), `kpsewhich` (answered by the tree service, never run).
  `tf_system` is synchronous, so the wasm programs run on instances made
  ahead of time; a request that finds none ready is refused as retryable and
  the pass is repeated (natively only with the project's native-programs
  grant; without it, never a request for the grant). A makeindex request on
  the job's own `.idx` (imakeidx running makeindex itself) gets the
  project's index style in place of the document's `-s`, when makeindex
  would find it (`BuildSettings.indexStyle`; 05 §7). `mpost` in wasm is a
  later addition.
- **Built in:** `latexminted`, answered in-process by `@texforge/codehl`
  (`17-code-listings.md` §2); its files go to the overlay like a tool's.
  `extractbb` (`texdist/src/shell/extractbb.ts`, a port of TeX Live 2025's
  `extractbb.lua` v1.1.0): the `.xbb`/`.bb` of a PDF (the page box LuaTeX's
  img library picks, through scaled points, as extractbb.lua prints it),
  PNG or JPEG figure, with its options; EPS is refused as extractbb.lua
  refuses it ("Invalid page number: 1"); `CreationDate` from the session
  clock. `repstopdf` and `epstopdf` (`texdist/src/shell/epstopdf.ts`, a port
  of epstopdf.pl 2.36 in restricted mode: Getopt::Long's reading of the
  options, the refusals, the corrected PostScript, byte for byte what
  `repstopdf --nogs` writes, DOS EPS previews and PJL left out), when the
  session has Ghostscript: the conversion is a job (`kind: 'eps'`) of the
  graphics worker (`21-graphics-files.md`), with `-dSAFER`, `permit:
  'mounted'` (the project and the TeX trees, read-only) and the PostScript
  time limit (15 s), which the engine's thread waits for synchronously
  (`GraphicsRunner.runSync`: the worker posts to a second port and bumps a
  shared counter; the session thread answers its file questions while it
  waits). Results are kept by the PostScript's hash and options, checked
  again by the hashes of what Ghostscript read (`graphics/eps-convert.ts`).
  Under `full` with the grant these still answer; only an `epstopdf` command
  that needs the unrestricted program (`--gscmd`, `--nosafer`, `--device`,
  an unsafe `--gsopt`) runs TeX Live's natively. Export PDF uses the same
  built-ins and never a native program.

  epstopdf-base decides whether to convert by `\pdf@filemoddate`, and every
  project and generated file has the same date (05 §1), so a converted PDF
  in the generation would be "already uptodate" for ever. The conductor
  therefore drops it from the generation (a held path, like a figure's
  `droppedBy`) when the EPS file changes (`EpsConversions.staleBy`: the
  outputs this session made from the file, and `<name>-eps-converted-to.pdf`),
  and an export drops it for an EPS buffer the session has not applied yet;
  the next run asks for it again. XeLaTeX's EPS figures are converted by
  xdvipdfmx's `D` command (`rungs`), through `fork`/`execvp`, which the
  wasm engine cannot do: "Image inclusion failed". The engine refuses
  `popen`, so `\input|"extractbb -O …"` (the dvipdfmx and dvisvgm graphics
  drivers, animate) gets nothing either.
- **Natively, with the project's native-programs grant** (the one the
  installed biber needs): everything else on the list, from the TeX Live's bin directory
  only, and anything under `full`, through `/bin/sh` when the command uses
  the shell, its programs found in the TeX Live's bin directory, the PATH,
  `/etc/paths`, `/etc/paths.d` and Homebrew's directories (an application
  started from the Finder has a bare PATH: `fullShellPath`). Without the
  grant the request is refused with a warning carrying
  `needs: 'native-programs'`, which the application turns into its Allow
  for This Project… notice; the application opens a project that asks for
  `full` without the grant at `restricted`.
- **A TikZ figure request** (`\tikzexternalize`): a command whose first
  word is `pdflatex`, `lualatex`, `xelatex`, `pdftex`, `luatex` or `xetex`
  is recognised before the policy's checks and answered by a figure job of
  TeXforge's own engine (`19-tikz-externalisation.md`), or refused. Those six
  names never run natively, at any level, `full` with the grant included.
  The generated `texmf.cnf` adds them to `shell_escape_commands`, so that the
  engine's own check passes them to the host under `restricted`.
- **Otherwise** the request fails with a diagnostic that names what is
  needed.

The session makes the runner (`Distribution.shellEscape`) over the engine
host's VFS for the level the project was opened with; `EngineEvents.system`
reaches it. In restricted mode the engine has already checked the command
and hands `system()` its safe form, each argument in `sh`'s single quotes
(`latexminted 'config' '--timestamp' …`); the policy reads `'…'` as `sh`
does, and checks the words again.

A native command runs in a scratch directory populated from the VFS with the
files the request names, with a time limit; files it creates are taken into
the overlay. The request, its inputs' fingerprints and its outputs are a
journal entry, so a re-run after rollback replays the outputs without running
the program again, and a changed input runs it again.

`gnuplot`-backed plots (pgfplots) work this way under `full` with gnuplot
installed (checked with a Finder-like PATH). A command gets only the project
files it names (`populate: 'named'`), so one that reads others does not
get them. Externalised TikZ's `pdflatex` of the main file is not a native
command: it is a figure job (`19-tikz-externalisation.md`).
`pythontex` runs between passes, not through shell escape, and is not run.
`minted` needs none of this.

**File access** from inside the engine is limited the same way TeX Live's
`openin_any = a`/`openout_any = p` are, and more strictly on output: reads
anywhere under the project and the trees; writes only into the overlay.
Nothing the engine does can write to the user's disk outside the cache.

**As built: biblify, the bibliography program.** BibTeX's, biber's and
citeproc-lua's jobs run in one WebAssembly module, `biblify.wasm` (biblify,
GPL-3.0-or-later, built from a pinned commit with `engines/patches/biblify/`
by `engines/scripts/build-biblify.sh`; `handover/biblify.md`). The module has
no I/O: it asks the host for each file (`biblify_host.read`, `kind`, `find`,
`list`), and texdist's `biblifyFiles` answers through the tool's `ToolWorld`,
so a read outside the project is checked by `OutsideAccess` as an engine's is,
and the files it writes are returned and go to the overlay like any tool's.
`find` is kpathsea's search for the mode's program name (`bibtex`, `biber`,
`citeproc-lua`) over the trees, with an ls-R kept to the bibliography suffixes.
One worker thread per process (`BiblifyRunner`, 64 MB stack) keeps one
instance for every session, replaced after a trap or above 256 MiB, and
released after a minute's quiet. `bibtexTool` runs it by default (the older
`bibtex.wasm` route only with `TEXFORGE_BIBTEX=wasm`, or when the module is
missing; the session's notes say which); `biberTool` runs it unless the
project chose the installed biber (`BuildSettings.biber: 'native'`), and
refuses a `.bcf` of another version than 3.11 (biblatex 3.21) with a message
that names the native route. `cslTool` (`citeproc`) runs on the
citation-style-language package's `\csl@aux@…` lines, in `auto` mode. Its
`.bbl` and `.blg` for BibTeX, and its `.bbl` for biber and CSL, are byte for
byte those of TeX Live 2025's programs on every bibliography case in the
repository, but for the `.blg`'s first line: biblify names itself there ("This
is biblify, compatible with BibTeX 0.99d", patch 0007), not as BibTeX. None of these needs the grant, on any platform.

**As built (session beta): native programs only with the grant.** A native
program steered by the project's files (the installed biber reads the `.bcf` the document
wrote and opens the data sources it names, wherever they are) must be assumed
able to do anything the user can. Every native start goes through texdist's
`runNative`/`runNativeSync`, which throw `NativeProgramsRefused` unless given
a `NativeGrant`; only `nativeProgramsGrant(settings)` makes one, and only
when `BuildSettings.nativePrograms` is true (`03-session-protocol.md`,
"Programs outside the sandbox"). Without it, in a project set to the
installed biber, biber does not run (also with `bibliography: 'biber'`, and
when `auto` sees a `.bcf`); the document settles without its bibliography and
carries one warning with `needs: 'native-programs'`. The shell-escape runner turns `full` into `restricted`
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

**As built: per platform.** macOS and Linux run the same code: a native
program starts detached, in its own process group, and the time limit kills
the group whole. Windows has no tested counterpart (killing the program
leaves its children; `full` goes through `cmd.exe` with quoting never
checked), so there `nativeProgramsUnavailable()` refuses every native start,
grant or not: `runNative`/`runNativeSync` throw `NativeProgramsUnavailable`,
the installed biber reports a warning without `needs` (no grant would help,
so none is offered; the application opens a project set to it with the
built-in biber, with a warning), `full` is typeset as `restricted` with a
reason, and the shell-escape runner says so without asking for a grant.
BibTeX, biber, CSL, makeindex, kpsewhich, latexminted, repstopdf, extractbb
and TikZ's figures are TeXforge's own and work everywhere. Not yet run on a real Windows or Linux system
(`handover/win-linux.md`).

## 6a. DVI documents: dvips and Ghostscript

A document that needs PostScript (PSTricks, EPS figures through graphicx's
dvips driver, `\special{ps:…}`) is typeset as TeX Live's `latex` → `dvips`
→ `ps2pdf` would. The converter (core's `dvips/`) turns DVI into PDF with
mp-tikz-wasm's `dvips.wasm` (dvipsk 2025.1) and its Ghostscript 10.08.0 with
the pdfwrite device (`gs.wasm`, AGPL-3.0), in worker threads, so the
session's thread never waits for them.

- **A page:** pdfTeX hands over the DVI as it ships each page; `DviPages`
  (from mp-tikz-wasm) gives, for any complete page *n*, a DVI file of the
  preamble, the earlier pages as skeletons (their specials and font
  definitions, which is all dvips carries over: headers, paper size,
  landscape, colour stacks, background colour) and page *n* whole. `dvips -p
  =n -l =n` writes that page alone, with every header seen so far, and
  Ghostscript makes a one-page PDF with ps2pdf's arguments plus
  `-dOmitInfoDate -dOmitID -dOmitXMP` and every font embedded, and
  `-dUseFastColor` (the owner's decision, 2026-12-18: no ICC colour set-up,
  about 60 ms off each page that uses CMYK; pdfwrite keeps the document's
  colours as written). The same input gives the same bytes, in any order,
  from a restored `DviPages.state`, on any worker. The preview takes it as a
  `pdf-file` page.
- **The export:** the whole DVI, `dvips` then `ps2pdf` exactly: the PDF has
  the clock's dates and an `/ID`, as TeX Live's `ps2pdf` gives.
- **Files:** dvips runs over the same view of the world as bibtex (§6):
  kpathsea with the generated `texmf.cnf`, the project at `/p` (its working
  directory, where the DVI is placed as `<job>.dvi`), the trees at `/t/N`.
  The worker reads the trees itself, from the distribution the session's
  resources open, when it arrives at the same fingerprints; the project
  (and anything else) it asks of the calling thread, synchronously (it
  waits on a shared counter and reads the answer off a message port), which
  answers from the request's view. A directory's listing is asked once per
  request, so the lookups kpathsea makes in the working directory for fonts
  and headers cost nothing. dvips copies EPS figures and downloads fonts into
  the PostScript. A page's result names the project files dvips and
  Ghostscript read; dvips's font messages for fonts made only from Metafont
  are §1a's diagnostic.
- **What the PostScript reads:** TeX Live's `ps2pdf` runs with `-dSAFER`,
  which lets a document's PostScript open no file at all, not even one
  beside it (measured, Ghostscript 10.04 and 10.07: a relative name, `./`,
  `../`, an absolute path into TeX Live, all `invalidfileaccess`), so
  pst-geo's maps (`(data/river.dat) run`) fail there. Here the PostScript
  may read, and only read, the project's folder, its current directory, and
  TeX Live's folders (its trees, `TEXMFVAR`, `TEXMFCONFIG`, `TEXMFSYSVAR`,
  `TEXMFSYSCONFIG` and the font caches: texdist `TreeSet.texLiveDirs`).
  Ghostscript's file system holds those, read-only, at their host paths,
  besides the job's own directory: the project as the request's view gives
  it (the editor's text; a page that read a file is made again when it
  changes; outside-file rules as for dvips), TeX Live's folders from the
  disk through the module's NODEFS, read as asked, never copied. The job
  keeps `-dSAFER` and permits every file for reading through
  `gsapi_add_control_path` (Ghostscript matches permits against the name as
  written, so relative names need `*`; the file system is what confines
  it): the command line pdfwrite records is ps2pdf's, and where nothing is
  read the PDF is the same bytes as before. Writing stays as `-dSAFER` has
  it, and the folders refuse it besides (EROFS).
- **Workers:** one compiled module of each program per worker. A warm
  program would be faster, but its bytes would depend on what ran before;
  instead a page starts each program from a snapshot of its start-up, the
  same state a fresh start reaches, and the export starts both afresh:
  - *Ghostscript* (`dvips/ghostscript.ts`): the module's memory just after
    an interpreter has started with a page's arguments, taken when the
    worker starts and put back before each page.
  - *dvips* (texdist's `PreparedTool`, `tools/prepared.ts`), when
    `dvips.wasm` has mp-tikz-wasm's `tf_dvips_prepare` and
    `tf_dvips_finish` (its patch
    `patches/dvips/0001-prepare-finish-entry-points.patch`): one instance
    per worker runs dvips's start-up once (kpathsea, `texmf.cnf`, the trees'
    `ls-R`, `config.ps`, `~/.dvipsrc`, `psfonts.map`), and its linear memory
    and C stack pointer are copied; each page puts them back and runs only
    the job (`-p`, `-l`, `-o`, the DVI). Everything else the module holds is
    on the JavaScript side and is given back after each run: the file
    system (each run mounts its own view and takes it out again), open
    streams, the terminals' partial lines. The start-up's inputs: the trees
    are fixed by their fingerprints (a converter, and so its workers, is per
    set of fingerprints) and, with the environment (PRINTER among it), the
    project's folder and the working directory, are the snapshot's key; the
    questions the start-up asked outside the trees (`~/.dvipsrc` and the way
    to it, a `psfonts.map` in the project's folder) are put to each page's
    view again, in order. With the same answers the start-up would do the
    same, so the snapshot is used, and the page has asked what a fresh
    dvips asks (its dependencies, docs/08 §9, are the same); a different
    answer makes the start-up again, on that page. A page from the snapshot
    is a fresh dvips's, byte for byte, with the same messages and files read
    (`core/test/dvips/dvips-snapshot.test.ts`). In doubt (the module trapped,
    or the entry points refused a call) the page runs on a fresh instance and
    the kept one is replaced; after three, every page is fresh. The first
    page a worker converts makes the snapshot. A `dvips.wasm` without the
    entry points, or `TEXFORGE_DVIPS_SNAPSHOT=0`, gives a fresh dvips per
    page, as before.

  As many workers as requests wait for, up to what the computer allows when
  one more is wanted (`workerAllowance`: the cores the load average leaves,
  less two for the session's thread and the window, and one per 4 GiB of
  memory; at least two, at most eight; `TEXFORGE_DVIPS_WORKERS` sets it).
  The first two are kept; the others stop after 30 s without work. About
  140 MB each: Ghostscript's module (64 MiB) and snapshot (14.6 MiB), dvips's
  kept instance (19.3 MiB) and its snapshot (15.9 MiB), and one fresh dvips
  instance kept ready for the export.
- **Questions answered ahead:** what the last two pages of a project both
  asked of the calling thread (outside the trees: the project's headers,
  `~/.dvipsrc`, `/v`) is answered from the request's view when the job is
  handed to a worker and sent with it, so that the worker does not wait for
  the session's thread between its slices of TeX. The view records those
  answers as it records the worker's own questions, so a page made with them
  depends on them as on any read (docs/08 §9); a question not answered ahead
  is asked as before, and a file over 256 KB is never read ahead.
- **Measured** (TeX Live 2025's tree, M4 Max, medians,
  `scripts/dvips-bench/`): with fresh programs a text page took 60 ms in
  dvips and 34 ms in Ghostscript, a PSTricks page 52 + 30–84 ms, most of
  dvips's time kpathsea reading TeX Live's `ls-R`. From the snapshots
  (2026-12-18), dvips's start-up on a page is 1.4–1.6 ms instead of
  44–49 ms and Ghostscript's about 4 ms instead of 24; an edit on page 1 of
  a one-page PSTricks picture is shown 35 ms after it is made (73–82 ms
  before dvips's snapshot, 165 ms before Ghostscript's and its fast colour),
  on a text page 30 ms (76–78 ms before dvips's snapshot). The first page after a
  worker starts makes dvips's snapshot, and the first open is about as
  before (400 ms to the first page).
- **Messages:** dvips's `dvips: ! …` stops it (no PDF); a figure it cannot
  find is a warning; a font with no file is an error, with the PDF: its
  characters are blank, or (TeX Live's `config.ps`) set in cmr10.
  Ghostscript's messages are warnings (PSTricks's header always says that
  transparency is ignored, as TeX Live's `ps2pdf` does).
- **Limits:** links between pages dangle in one-page PDFs (hyperref's
  `/Dest (name)` to another page; URI links and links within a page work).
  Each page embeds its own fonts. A cancelled request is dropped; dvips stops
  at its next file request, Ghostscript runs to its end.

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

XeTeX's export run writes XDV (`-no-pdf`, as every XeTeX run here), and the
same instance then converts the finished file with the xdvipdfmx linked into
it (`Engine.convertXdv`, which is `xdvipdfmx -q -E -o <job>.pdf <job>.xdv`;
once per memory image, so only after the pass that settles): the fonts and
images are read by the paths XeTeX wrote, through the same trees. A tfxetex
linked with the stub has no converter, and XeTeX's export fails, saying so
(`export.ts` `xdvipdfmxInModule`).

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
texmf-var/fonts/       fonts made from Metafont: pk/<mode>/…, tfm/… (§1a)
```

macOS: `~/Library/Application Support/TeXforge`; Windows: `%LOCALAPPDATA%\TeXforge`
(settings in `%APPDATA%\TeXforge`); Linux: `$XDG_DATA_HOME/texforge` (settings in
`$XDG_CONFIG_HOME/texforge`). `TEXFORGE_DATA_DIR` and `TEXFORGE_CONFIG_DIR` override
them.

As built, the app's settings are in Electron's `userData`, which is
`%APPDATA%\TeXforge` on Windows and `$XDG_CONFIG_HOME/TeXforge` (capital
letters, the product's name) on Linux; the core's data (above) and the last
session's pages are in `%LOCALAPPDATA%\TeXforge` and `$XDG_DATA_HOME/texforge`
(main's `data-dir.ts`). On macOS both are `~/Library/Application Support/TeXforge`.

Everything under `texmf-var` and `cache` can be deleted at any time.

## 9. Package documentation

What `texdoc` does, reimplemented in simple form (`texdist/src/docs.ts`,
`PackageDocs`; the app's side is docs/11 §5g). Not a port: texdoc's Lua, its
configuration language and its scoring are left out; what is kept is the order
a user expects, the package's own manual first.

**Where.** The doc trees of the distribution already found (`docSource`): for
TeX Live, every tree's `doc/` folder except the per-user and per-system
variable trees and fonts, the main tree's `tlpkg/texlive.tlpdb`, and each
tree's `texdoc/texdoc.cnf` for aliases; for MiKTeX, each root's `doc/` and its
package manifests (`tpm/…`, `doc[]=`/`run[]=` lines, `texmf/` stripped);
TeXforge's built-in tree has none. The files of a tree come from its `ls-R`
(entries under `doc/`), else a bounded walk (300 000 entries, depth 10). The
index is built at the first lookup (about 0.1 s on TeX Live 2025, 4 680 names
offered for completion) and kept by main for ten minutes.

**What is a package's.** The tlpdb's `docfiles` of the package of that name,
of the package whose `runfiles` hold `<name>.sty` or `<name>.cls` (so
`amssymb` finds amsfonts' manuals), with the `details=`/`language=` TeX Live
gives some; the files of `doc/<area>/<name>/`; and any file anywhere called
`<name>.pdf` or `<name>-doc.pdf` and so on. An alias (`alias amsmath =
amsldoc`, `alias(9) …`) names a file by base name or stem.

**Order.** A score per file, highest first, at most twelve: an alias its
score (10.5 by default); the stem equal to the name 10 (a text file 2); the
name and one of texdoc's suffixes (`-doc`, `-manual`, `-guide`, `_en`, …) 9
for `…doc`, else 8.5; a file the tlpdb describes as documentation, a manual
or a guide 7; another PDF of the package 4; its README 3. A file in the
package's own folder or list gains a quarter, one in another language loses a
half; examples, samples and demos lose 1.5, tests and picture folders 3,
`latex-dev` 2; sources and licences are left out. Two paths to one file
count once (real path).

**Missing.** Said with a reason the window turns into words
(`MissingReason`): `builtin` (TeXforge's own tree), `no-doc-install` (TeX Live
installed with `--no-doc-install`: the tlpdb's `opt_install_docfiles:0`),
`files-missing` (listed, not there), `none-in-package` (TeX Live lists none),
`not-known`. A name is `PACKAGE_NAME` (letters, digits, `._+-`, at most 100):
anything else is not known, so a path is never a name.

**Confinement.** A file found is under `texmf-dist/doc/` of the TeX Live root
(from the tlpdb's place) or `doc/` of a tree; `..` is refused. `docFolders()`
gives the doc folders that exist, for main's check by real path before a read.
