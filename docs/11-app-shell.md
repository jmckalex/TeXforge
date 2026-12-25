# 11 — The application shell

Electron: the windows, the processes, the security boundary, packaging and
licences.

## 1. Why Electron

- **One rendering engine and one JavaScript engine on all three systems.**
  The preview's speed depends on V8's WebAssembly compiler, on
  `OffscreenCanvas`, `ImageBitmap` transfer and Web Workers. A system-webview
  shell (Tauri) would mean WebKit on macOS and Linux and Chromium on Windows:
  three performance profiles and three sets of bugs.
- **Node in the core process**, for the TeX tree, worker threads and child
  processes.
- **The owner already ships an Electron application** and has the signing and
  packaging in hand.

The cost is size, about 100 MB before the TeX tree. For a TeX environment
that is not the number that matters.

## 2. Processes

As in `02-architecture.md` §1. Main creates the window and a `utilityProcess`
for the core, makes a `MessageChannelMain`, and gives one port to each. After
that, main is not on any data path.

One core process serves all windows, with one actor thread per project. If
the core process dies, main restarts it and each window reopens its project;
the editors keep their text throughout.

As built (M6, `packages/app`):

- **Control channel.** Main talks to the core only through the utility
  process's parent port, with three messages: `connect` (a connection id, the
  project root main has granted the window, and one `MessagePort`),
  `disconnect`, and `memory` (below), which the core answers with a report.
  No document data crosses it. A window has a connection for each document
  it keeps (a *slot*, `CorePortMessage.slot`; main's `core-host.ts` numbers
  them); a `connect` on a slot replaces its session.
- **The core enforces the grant.** Each connection may open a session only on
  the root main named in `connect`; an `open` naming any other folder is
  refused with a fatal diagnostic. A renderer therefore cannot point the core
  at a folder the user did not open. Likewise programs installed on the
  computer: `connect` says whether main allows the project them (its grant,
  `grant` when that changes, sent before the window hears of the change), and
  an `open` asking for `nativePrograms` without it is opened without them. A
  window may ask for slots 0 to `CORE_SLOTS` − 1 (16; it keeps four).
- **The seam.** The core hosts one session per connection behind
  `SessionHost` (`packages/protocol/src/host.ts`): `receive(ClientMessage)`,
  `dispose()`, an optional `memory()` (below), and an `emit` callback given
  at creation. The host owns the
  transport, so the same session can run in the app, behind `tf watch
  --serve`, or in a test. Until `@texforge/core` provides its session, a stub
  stands behind the seam (`packages/app/src/core/session-factory.ts` is the
  one line to change).
- **Memory.** Every window keeps a session for each of the last four
  documents it has shown (§4, "The document typeset"), all in the one core
  process, and a session is large: the engine's linear memory, which only
  grows, and its checkpoints (`06-checkpoints.md` §6). So the sessions of all
  windows together have a budget, besides the count. While some window has
  a hidden session, main sends `memory` every 5 s; the core answers with
  each connection's `SessionMemory` (`memory()` on the seam: the engine's
  memory and the checkpoint store's slabs, counted whole, and its compressed
  checkpoints; O(1)). When the total passes the budget, main asks the windows
  to let hidden sessions go (`release-session` with the slot), the one shown
  least recently first across all windows, until the total is within; each
  window tells main which slot it shows (`core.show`), and a shown
  document's session never goes. The window drops it as one beyond the count
  (`renderer/document-sessions.ts` `release`): shown again, the document is
  typeset from the start. The logic is `main/session-memory.ts`.
  The budget is a quarter of the machine's memory, at least 1 GiB and at most
  8 GiB (`TEXFORGE_SESSION_BUDGET_MB` sets it, for tests): kept sessions are
  a convenience, so they should never press the system into swapping, which
  a quarter leaves room against, beside the shown sessions' growth and other
  programs; above 8 GiB, typesetting a document again (seconds) costs less
  than the memory. Measured (warm caches, one session each): pdfLaTeX
  documents 190 to 320 MB (engine 128 MB; checkpoints 64 MB for a few pages,
  192 MB for `book-300`); LuaLaTeX with an OpenType family (`fontspec`)
  0.9 to 1.0 GB (engine 382 MB, checkpoints 512 to 640 MB); `book-300` under
  LuaLaTeX 670 MB; XeLaTeX with `fontspec`, 28 pages, about 0.53 GB (engine
  360 MB, its tables sized for Unicode; checkpoints 155 to 180 MB), as much
  as LuaLaTeX for the same document. So with 8 GB of memory (a 2 GiB budget)
  about two such LuaLaTeX documents are kept (three XeLaTeX ones of that
  size), or six to ten pdfLaTeX ones; with 16 GB about four LuaLaTeX ones,
  one window's worth. The figure is the session's own, not
  the core process's resident size (`app.getAppMetrics()`): that also holds
  what all sessions share (formats, the tree, fonts) and each session's pages
  and objects (not counted: tens of MB, about 150 MB for `book-300`), and on
  macOS it falls only some time after a session has gone, so judging by it
  would let one session after another go for the same excess. Measured too:
  the first LuaLaTeX run of a project, which builds luaotfload's font cache,
  raised the core's resident size by about 3 GB, two more than the session
  reports, and it stayed there.
- **Who restarts.** Main does, not the renderer (`02-architecture.md` §1 says
  the renderer notices the port close and asks): main sees the utility
  process exit at once, also when no window has a port. Restarts back off
  within a minute: immediately, then 0.25, 1, 3 and 10 s.
- **Reopening.** After a restart every window with a project gets a new port.
  The renderer sends `open`, then the whole text of every buffer changed since
  it was read, at its current version (the new session reads unchanged files
  from disk, as version 0).
- **Epochs across restarts.** A new session counts epochs from zero again.
  The renderer shifts each new session's epochs past the highest it has seen,
  so the panes see epochs only increase and the new session's first
  `invalidated` (from page 0) marks the old pages stale, which they are.
- **Bytes are copied, not transferred.** Electron's `MessagePortMain` can
  transfer only ports, so byte arrays from the core (page objects, fonts)
  reach the renderer by structured clone. `03-session-protocol.md` says they
  are transferred; on this path they are copied once. Measure before it
  matters (fonts are sent once per epoch in which they are new).
- **Re-sends go as markers.** The session sends a page and its Sync again
  whenever a pass reaches them, mostly with the same bytes (about half the
  pages a key brings in a long article, nearly all in a book). On each
  connection the core keeps a copy of the last payload it sent per page and
  compares (`src/core/dedup.ts`); an identical page goes out as `same-page`
  with only what may differ (epoch, label, box, versions, provisional), an
  identical Sync as `same-sync`. The window's link
  (`src/renderer/dedup-receive.ts`, before the epoch shift) rebuilds the
  message from the last one it holds, so nothing above it sees the
  difference. Both sides forget at the client's `open` (the core sends
  `dedup-reset` first), at an `invalidated` with a `total` (indexes from the
  total on), and with a new port. The markers are the app's transport, not
  the session protocol. Saves 1-1.8 MB a key over the link and
  0.3-0.7 ms of core time (`handover/perf-app.md`, phase 2). The trace
  (`TEXFORGE_TRACE`) logs the session's messages, not the markers.

## 3. Security

A TeX document is a program. A `.tex` file from a stranger must not be able
to do more than typeset.

- **Renderer:** `contextIsolation` on, `sandbox` on, `nodeIntegration` off, a
  strict Content-Security-Policy (no remote scripts, `wasm-unsafe-eval` for
  MuPDF only). The preload script exposes a narrow, typed API: open and save
  dialogs, reading and writing files *inside an opened project*, settings,
  and the port to the core.
- **Core:** the engines are WebAssembly and can reach only what the VFS
  gives them: the project (read), the trees (read), the overlay (write).
  Shell escape and downloads are mediated by policy
  (`10-tex-distribution.md` §4, §6).
- **Paths.** Every path from a document is resolved against the project root
  and rejected if it leaves it (after resolving `..` and symbolic links),
  unless it is in a TeX tree. Absolute paths in `\input` are refused unless
  the user allows them for the project.
  *Superseded (2026-12-13, the owner's decision; docs/03 "Files outside the
  project"):* by default (the user setting `outsideFiles: "allow"`) a
  document reads any file the user can read, by absolute path or through a
  symbolic link, and the application sends `BuildSettings.outside: 'any'`.
  With `outsideFiles: "ask"` the rule above holds, with the user's grants as
  the exceptions. Writing outside the project is never allowed, with one
  exception that the user must confirm each time: Rename Label or Citation
  Key… may change a citation key in a `.bib` file outside the project (see
  below).
- **PDF content.** The renderer draws PDF objects the engine produced.
  JavaScript in PDFs is not run; MuPDF's build has none. Links open
  externally only after confirmation. (As built, app beta: main asks, in its
  own dialog, showing the address; only `http`, `https` and `mailto` are
  opened at all, `packages/app/src/main/external.ts`.)
- **Updates** are signed, over HTTPS, through the platform's mechanism.
- **Network.** The app makes no connection except: update checks, and package
  downloads after consent. No telemetry.
  *As built:* the update check (`packages/app/src/main/updates.ts`) is one
  GET of GitHub's public API for the repository's latest release
  (`api.github.com/repos/jmckalex/TeXforge/releases/latest`), with the
  User-Agent `TeXforge/<version>`, from an in-memory session of its own (no
  cookies, no cache; the windows' session keeps refusing the network). It is
  made when the user chooses Check for Updates… (the TeXforge menu on macOS,
  Help elsewhere), and automatically about 30 s after the start and then at
  most once a day (`checkForUpdates` in `settings.json`, on by default; the
  time of the last automatic check and a skipped version in `updates.json`;
  a packaged app only, since a development run's version is `0.0.0`).
  The command answers in a dialog; the automatic check is silent unless a
  newer version is out, and then shows a notice with Download (the release
  page in the browser) and Skip This Version, in the focused window, the
  welcome screen included (2026-12-18, the owner's decision: the check runs
  once a day whatever is open; `update-check.ts` `noticeWindow`; the welcome
  screen sits in the window's column under the notices strip, which stays
  when a project opens there). The same IPC answers it, for a version this
  process offered only. Nothing is installed.
  *As built (2026-12-19), Download and Open, on a Mac only*
  (`update-download.ts` rules without Electron, `update-fetch.ts` the
  download, `update-verify.ts` codesign/spctl/sysctl; elsewhere the release
  page as before): a button in the dialog (the default) and in the notice,
  and only on a press, one download at a time. The image is the asset named
  exactly `TeXforge-<version>-<arm64|x64>.dmg` at exactly
  `github.com/jmckalex/TeXforge/releases/download/<tag>/<name>`, chosen for
  the machine (`hw.optional.arm64`, `sysctl.proc_translated`: Apple silicon
  gets arm64 under Rosetta too), with GitHub's `size` and `digest`
  (`sha256:`; no digest, no download). It goes through the update session,
  whose own `webRequest` lock (`UpdateNetworkLock`) allows a GET of the
  latest-release address and, while a download the user started runs, that
  download's address and redirects to `release-assets.githubusercontent.com`
  or `objects.githubusercontent.com` (https, no credentials, at most three);
  the windows' session is untouched. It is written to `<name>.part` in the
  Downloads folder under a browser's unique name (` (1)`), its length held to
  the size and its SHA-256 computed as it comes; then Gatekeeper's verdict
  (`spctl -a -t open --context context:primary-signature`: "Notarized
  Developer ID") and the image's Team Identifier against the running app's
  own (`codesign -dv`), compared in memory, never logged or kept; skipped
  only when the running app has no team (a development build), which the
  notice says. Only then is it linked to its name (never over a file) and
  marked `com.apple.quarantine` as a browser marks a download (`0083;<hex
  time>;TeXforge;<uuid>`, `xattr`; the owner's decision, 2026-12-19), so that
  Gatekeeper checks the new app and asks once when it is first opened, and
  opened with `shell.openPath`; the notice says to quit, replace the app in
  Applications and reopen, with Show in Finder. A failed check deletes the
  file and offers the release page; Cancel and quitting delete the partial
  file; a second Check for Updates… shows the progress. Off the Mac,
  spelling's dictionaries are the other connection (main/assist/spelling.ts).
  *As built (2026-12-22), Add Entry from DOI or arXiv…* (docs/09 §7): only
  when the user presses Fetch, one GET of `https://doi.org/<DOI>` with
  `Accept: application/x-bibtex` or of
  `https://export.arxiv.org/api/query?id_list=<ID>`, the address made from
  the ID alone (`lookupRequest`), main reading the ID again from what the
  window sent (`main/bib-fetch.ts`). User-Agent `TeXforge/<version>` (no
  contact address, though Crossref asks for one), Accept-Language `en`, no
  cookies, cache or referrer, from an in-memory session of its own
  (`texforge-lookup`) whose `webRequest` lock allows GETs of `doi.org`,
  `dx.doi.org`, `api.crossref.org`, `data.crossref.org`, `api.datacite.org`,
  `data.datacite.org` and `export.arxiv.org` over HTTPS and nothing else.
  Redirects are followed by hand (at most four, each checked; one elsewhere,
  as for a DOI whose registry gives no BibTeX, ends it with a message), the
  answer is cut at 1 MiB, 20 s is a timeout, at most three at once. Headless
  the seam `texforgeLookupSeam` answers, or it is offline.
  *As built (2026-12-22), VS Code colour themes* (§5): only when the user
  searches the VS Code Marketplace in the Settings window's Themes part, or
  presses Install there. A search is one POST of the words typed to
  `https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery`;
  an install is that POST with the extension's ID, then a GET of the package's
  address from the answer, on `gallerycdn.vsassets.io` (both run by
  Microsoft). User-Agent `TeXforge/<version>`, Accept-Language `en`, no
  cookies, cache or referrer, from an in-memory session of its own
  (`texforge-marketplace`) whose `webRequest` lock allows HTTPS to those hosts
  only (and their subdomains for the packages), POST only to the query's
  address (`main/themes/marketplace-rules.ts`). Redirects are followed by hand
  (at most four, each checked), a search's answer is cut at 4 MiB and a
  package at 40 MiB, 20 s is a timeout. The session's spell checker is off and
  has no language, so Chromium fetches no dictionary for it; no dictionary
  address is set for it, since Electron keeps one for all sessions, the
  editor's included. An answer that names another extension than the one asked
  for installs nothing. Headless the seam `texforgeMarketplaceSeam` answers, or
  it is offline. The window's page asks main and never touches the network.
  *As built, the AI side bar* (docs/27): requests to the servers of Settings'
  list, only when the user sends a message, opens the side bar's model menu
  or presses Check there, from an in-memory session of its own (`texforge-ai`:
  no cookies, no cache) whose `webRequest` lock lets through the origins of the
  answers that are running and of the request being made, and nothing else;
  `https` anywhere, plain `http` only to this Mac, private networks and
  Tailscale, redirects refused. Claude Code, while its entry is on, connects to
  Anthropic itself, under the user's own sign-in; TeXforge starts it on those
  same three occasions.

As built (M6):

- **Origin.** The renderer is served from a privileged custom scheme,
  `texforge://app/`, not `file://`: it has a real origin, can load only its
  own bundle, and gets its policy as a response header (a `<meta>` copy too).
- **The policy:** `default-src 'none'; script-src 'self'; style-src 'self';
  img-src 'self' blob: data:; font-src 'self'; connect-src 'self';
  worker-src 'self' blob:; frame-src 'none'; object-src 'none';
  base-uri 'none'; form-action 'none'; frame-ancestors 'none'`
  (`packages/app/src/main/app-protocol.ts`). No WebAssembly runs in the
  renderer yet, so `'wasm-unsafe-eval'` is not in it; the preview (M7) adds
  it to `script-src` when MuPDF arrives.
- **Belt and braces.** Requests from the renderer to `http`, `https`, `ws`,
  `wss`, `ftp` and `file` are cancelled at the session level; every
  permission request is denied; navigation, redirects, new windows and
  `<webview>` are refused. The one request let through: with spelling on
  (`editor.spellcheck`) and off the Mac, Chromium's Hunspell dictionaries
  from Google's dictionary URLs (`main/assist/spelling.ts`,
  `spellDownloadAllowed`); on a Mac the checker is the system's and nothing is
  downloaded. With spelling off the session's checker is off too.
- **IPC.** Every handler first checks that the request comes from our own top
  frame at `texforge://app`. The renderer names files only by project-relative
  `FileId`; which project a window has is known to main alone. Granting trust
  happens in a native dialog shown by main, never on the renderer's word.
- **The path check** (`packages/app/src/main/paths.ts`): a `FileId` may not be
  absolute (a leading `/` or `\`, a drive letter), may not contain NUL or a
  backslash (a separator on Windows only, so refused everywhere), and may not
  climb out of the project root (itself resolved) with `..`: in every mode.
  What happens at a symbolic link depends on the user setting `outsideFiles`
  (as built, 2026-12-13):
  - `"allow"` (the default): a path lexically inside the project is accepted
    even if a symbolic link in it leads out. The side bar lists linked files
    and the contents of linked folders (marked with a small arrow); the
    editor opens them and saves through the link (the target is written, the
    link stays); the watcher also watches where each link out of the project
    leads, and reports a change there under the link's path. A linked folder
    already entered, or one containing or inside a folder entered, is not
    entered again, so link cycles end.
  - `"ask"`: the real path must be inside the project too, as before: links
    that lead out are not listed, opened or followed.
  In both, for a file about to be created no missing component may be a
  dangling link (a write would follow it), and link loops are refused. On
  Windows, reserved device names and `:` are refused. The renderer's own
  files (`texforge://app`) are always confined to its bundle.
- **A linked bibliography outside the project** (2026-12-22, the owner's
  grant; user setting `bib.treatLinkedAsProject`, default `false`;
  `main/linked-bib.ts`). Opening and saving a linked file is the link rule's
  above, with or without it. The setting changes only the .bib tools, which
  otherwise treat such a file as outside: with it on, a `.bib` file in the
  project tree whose own name is a symbolic link (a chain allowed), in a
  folder whose real path is inside the project, whose real path is outside
  the project and is a regular file named `.bib`, counts as the project's.
  Then Find in Project's search lists it as a project file (so Rename ticks
  it and Add Entry from DOI or arXiv… puts entries in its buffer), main's
  replace in a closed file (`project-tools/replace.ts`, Rename's and Find in
  Project's) and its Undo write its real target atomically, and Rename's
  `bibliographies` call it `inside` under the link's path, by any name that
  reaches its target. Main decides each time from real paths resolved then
  (`linkedOutsideBib`): a link since pointed elsewhere, at another kind of
  file, or into the project is judged as it is now. Not covered: a link to a
  folder, a `.bib` reached through a linked folder, other kinds of file,
  paths the document names outside the project unless a link in the project
  leads to the same file, and everything in `"ask"` mode. Only the user's
  settings file and the Settings window set it: a project's `.texforge.toml`
  has no such key, a document window's settings patch leaves it out
  (`mergeRenderer`), and `rendererView` does not send it. Rename's own write
  outside the project (below) is unchanged.
- **Git is read, never run** (as built, project tools, 2026-12-13;
  `handover/project-tools.md`). The change marks compare the editor's text
  with HEAD's copy of the file. The app gains no way to run a program that
  the project's files choose, so it does not run `git` (whose config,
  hooks, filters and `core.fsmonitor` a repository chooses): main reads the
  repository's files itself (`packages/app/src/main/project-tools/git/`, no
  dependency): `.git` as a folder or as a `gitdir:` file (linked worktrees,
  `commondir`), `HEAD` symbolic or detached, loose refs and `packed-refs`,
  loose objects and packfiles (index v1 and v2, offset and reference
  deltas), alternates, trees, annotated tags. Nothing in the repository is
  written. Where git would run a program or change the bytes, the app shows
  no marks rather than guess: a file with a `filter` (Git LFS and the like),
  `ident` or `working-tree-encoding` attribute, an LFS pointer, `-diff` or
  `binary`; line endings are normalised to LF on both sides, as the editor
  does. Unsupported, and shown as no marks: SHA-256 repositories, reftable,
  `core.worktree`, bare repositories, submodules' contents, files over 8 MiB.
  The repository folder may be above the project (a paper in a subfolder of
  a repository): reading it follows the outside-read rule above. With
  `outsideFiles: "allow"` it is read wherever it is; with `"ask"` nothing
  outside the project or its grants is read, and a repository above the
  project shows no marks, not a question. Main also refuses a symbolic link
  as the file, and caps every read. The renderer only names a project file
  and gets text back.
  *Bounds* (a repository may be made to do harm: someone else's, opened as a
  project; past any bound the file has no marks, `too-large`, never a hang):
  one cap on every object, 8 MiB (a blob over it is not shown anyway; the
  largest trees in the repositories measured are 10–51 KB, and a folder of
  20,000 files would make about 1 MB), checked against the size a delta, a
  pack entry or a loose object declares before anything is allocated or
  read, and given to zlib as its output limit; a loose object's file at most
  that size too; pack entry headers end with their 32 bytes; a delta chain
  at most 4095 long (git cannot write a longer one), an offset delta that
  names itself and a cycle of deltas refused; a budget per file asked for:
  16,384 objects, 512 MiB made (inflated and by deltas), 5 s. Small files
  read only if they are regular files (a named pipe would block), each with
  a cap: `.git` as a file, `HEAD`, loose refs, `commondir` 16 KiB; `config`
  1 MiB; `packed-refs` 32 MiB (70 bytes a ref: a mirror with 100,000 pull
  requests' refs is about 14 MB); alternates 64 KiB; each `.gitattributes`
  and `info/attributes` 64 KiB, 4,096 rules in all. Attribute globs are
  matched without regular expressions (at most |pattern| × |name| steps,
  4 million steps a file). Ref names follow git's rules and have no
  backslash or colon (`refs/a\..\..\x` would climb on Windows). The reader
  runs in a worker thread of main (`git-host.ts`; on main's thread a cold
  read cost 4–48 ms of the interface thread on real repositories), ended
  and restarted if a question runs past 10 s; a worker that cannot start
  means no marks, never a read on main's thread.
- **Find in Project writes inside the project only.** Replacing in a file
  not open in the editor is done by main (`main/project-tools/replace.ts`):
  the path is checked as every `FileId` is, the file is opened without
  following a symbolic link at its end, and a file whose real path is outside
  the project (a link out of it) is refused in either `outsideFiles` mode
  (but for a linked bibliography with `bib.treatLinkedAsProject`, above);
  the write is atomic, re-checks the file's stamp, and keeps the file's
  encoding and line endings (a file with mixed line endings is refused).
  Searching reads only files the side bar lists, in a worker thread of main.
- **Rename Label or Citation Key… may change a `.bib` file outside the
  project**, the one write outside the project (2026-12-21; `main/rename.ts`,
  `main/rename-bib.ts`, `shared/rename-api.ts`). Inside the project it writes
  through Find in Project's replace, under the rules above. For a citation key,
  the window names the bibliographies as the document does, and main resolves
  them as for editing assistance (below). It reads a file outside the project
  only under the outside-read rule, without following a link at its end, and
  sends the text and its stamp for the preview. It refuses a file whose bytes
  do not survive decoding and encoding, or one with mixed line endings. The
  window can ask main to write such a file. Main then resolves the name again
  and refuses unless the result is the same path, outside the project, with a
  `.bib` path and real path. The stamp must be unchanged, the new key must
  pass the key check, and every place sent must be a citation-key place of
  that file (an entry's key, or `crossref`, `xref`, `xdata`, `related`,
  `entryset`, `ids`, a citation command in a field) holding the old key, with
  no overlaps. Main asks in its own dialog, naming the file (purpose
  `rename-outside`). Only then does it write atomically, in the file's own
  encoding and line endings. It keeps the bytes it replaced, in memory, for
  that window's Undo, which writes them back only if the file is still as the
  rename left it. The window cannot name a path, choose the bytes, or skip the
  question. In the dialog such a file is listed apart and unticked.
- **Editing assistance** (`main/assist/`, `shared/assist-api.ts`;
  handover/editor-assist.md). *Bibliographies:* the renderer names the
  `.bib` files as the document does (`\bibliography{refs}`, a full path,
  `~/…`); main resolves them (full path, home, the main file's folder, the
  project's root; `.bib` added when missing), reads only a file whose path
  and real path end in `.bib`, reads a file outside the project only under
  the outside-read rule above (with `"ask"`, only inside a grant), caps the
  size (64 MB) and the count (64), parses in a worker thread and returns a
  packed index, never a path it was not given. *Images:* for a drop, the
  renderer gets each file's path from `webUtils.getPathForFile` (a path the
  user dropped) and main answers only with the text for `\includegraphics`;
  a pasted image is converted to PNG in the window (`createImageBitmap`, a
  canvas) and main decodes no image: it writes the bytes as they are only
  when they are a PNG whose first chunk is a well-formed IHDR (checksum,
  sides at most 32768, at most 16384² pixels, a valid depth and colour type),
  and refuses anything else, saying so; at most 64 MB; in the
  project only: the folder is resolved with links confined, created if
  missing, its real path checked, and the file opened with `wx` under a new
  dated name, so nothing is overwritten. Reveal in Finder works only for a
  file this window saved. *Spelling:* the window asks the checker about words
  through `webFrame` (at most 64 at a time); the menu on a marked word is
  main's own native menu, which returns the choice.

## 4. Files and settings

- **User settings:** JSON in the platform's configuration directory. Editor
  preferences, key bindings, tree choice, per-project trust (shell escape),
  window state.
- **Project settings:** `.texforge.toml` in the project, meant for the
  repository (`01-product.md` §4).
- **Cache:** per user, per project hash (`10-tex-distribution.md` §8).
  Saved typesetting in `typeset-cache` beside it (`06-checkpoints.md` §7).
- **Session state:** open files, cursor positions, scroll, split: in the
  cache, not the project.

Saving is atomic (write a temporary file, rename). Line endings and encoding
are preserved as found; new files are UTF-8 with LF. TeXforge never rewrites
a file it has not been asked to change.

As built (M6):

- **User settings** are `settings.json` in Electron's `userData` directory
  (`~/Library/Application Support/TeXforge`, `%APPDATA%\TeXforge`,
  `~/.config/TeXforge`). Invalid fields are ignored one by one; a file that is
  not JSON is set aside as `settings.json.corrupt-<time>`, never overwritten.
  Trust is kept by project root with symbolic links resolved. The renderer can
  read and change only the editor and interface parts.
- **Trust caps the project's request.** A `.texforge.toml` asking for
  `shell-escape = "full"` gets `restricted`, with a warning, until the user
  allows the project to run programs; a grant never raises what the project
  asks for.
- **Running programs (app beta).** One grant per project covers both the
  installed biber (`[build] biber = "native"`; TeXforge's own biber, the
  default, needs none) and full shell escape. It is kept by main in `shell-escape-grants.json` in
  `userData` (texdist's `FileGrantStore`), keyed by the project root with
  symbolic links resolved, so a moved or copied project is not trusted and a
  linked one is the folder it points to. `OpenProject.settings.nativePrograms`
  is read from that store alone: nothing in the project sets it (a
  `.texforge.toml` key that tries is ignored, with a warning), and the
  renderer can only ask (`project.requestTrust('programs')`), which makes main
  show its question: allowing lets this project's files run programs with the
  user's permissions, allow only sources you trust; *Don't Allow* is the
  default. When the session reports a diagnostic with
  `needs: 'native-programs'`, it is listed in Problems and one notice, not
  modal and shown once per project, offers *Allow for This Project…*.
  *Project → Allow Programs for This Project…* and *Stop Allowing…* do the
  same from the menu, beside a line that shows the state; either reopens the
  session (`packages/app/src/main/programs.ts`). The older per-project
  `shellEscapeFull` setting is dropped when settings are read.
- **Files outside the project (app beta, 2026-12-13).** The user setting
  `outsideFiles` in `settings.json` (never a project's, never the
  renderer's; applied at once: every open project's session is re-opened):
  `"allow"` (the default) sends `BuildSettings.outside: 'any'`; `"ask"`
  sends the paths the user allowed for this project, from main's store
  `outside-grants.json` in `userData`, keyed by the project's real path
  (`packages/app/src/main/outside.ts`). In `"ask"` mode a diagnostic with
  `needs: 'outside-file'` gives one notice with a row per path, each with
  *Allow This File* and, where it is safe, *Allow Its Folder…*; main asks in
  its own dialog (the full path, read not change, *Don't Allow* the
  default). Paths in `~/.ssh`, `~/.gnupg`, `~/.aws`, `~/.config`,
  `~/Library/Keychains`, any dot folder in home, `/etc` and `/private` get a
  warning and only *Allow This File*; home, a folder above it and `/` are
  never offered. *Project → Files Outside the Project…* lists the grants,
  each with *Remove*. A `.texforge.toml` key that tries to allow anything
  is ignored, with a warning.
- **TikZ figures (2026-12-18).** The user setting `tikzFigures` in
  `settings.json` (a boolean, default `true`; never a project's; applied at
  once: every open project's build settings are sent again), shown in the
  Settings window as *Save TikZ figures in the project folder*: `true` sends
  `BuildSettings.figures: 'write'`, `false` `'memory'`
  (`19-tikz-externalisation.md` §7). There is no project key, by the
  owner's decision.
- **Saved typesetting (2026-12-19).** The user settings
  `savedTypesetting.enabled` (default `true`) and
  `savedTypesetting.sizeLimitMB` (an integer from 256 to 102400, default
  2048), never a project's, in the Settings window's own section *Saved
  Typesetting*, with a line giving what the cache takes now and a **Clear**
  button (the Settings window's only action, `SETTINGS_ACTIONS`). Sent to the
  core at once (`saved-typesetting`); one document may take a quarter of the
  room (`06-checkpoints.md` §7).
- **Settings apply at once (app beta).** `settings.json` is watched; a change
  made by hand or by another window reaches every window without a restart.
  `.texforge.toml` is watched too, and its `[wrap]` table wins over the
  user's own wrap setting, key by key. *Project → Wrap* writes the project's
  wrap mode to its `.texforge.toml`, changing that one key.
  `editor.wrap.keepBreaks` (default `true`; *Project → Wrap → Keep
  Typed Line Breaks*, enabled in the hard modes only) is the user's alone: a line break typed inside a
  paragraph is marked with a tab at the end of its line and kept when the
  paragraph is rewrapped (09-editor.md §3.2, §4.2).
- **Tab re-indents (2026-12-19).** `editor.tabReindents` (a boolean,
  default `true`; *Tab re-indents the line (as AUCTeX)*, the last of the
  Editor section): Tab gives the cursor's line, or every line of the
  selection, the indentation hard wrap gives it, as AUCTeX's Tab does; off,
  Tab is CodeMirror's indent by a unit (09-editor.md §6). The pane applies it
  at once through the base keymap's compartment (`setTabReindents`). *Edit →
  Re-indent Lines* (`edit.reindent-lines`, no key) runs the same command.
- **Brace indentation and items (2026-12-19).** `editor.wrap.braceIndent`
  (a boolean, default `true`; *Indent inside braces* in the Settings window)
  and `editor.wrap.itemIndent` (`"hanging"`, AUCTeX's layout and the default
  since the owner's decision of 2026-12-19, or `"nested"`; *Items*) are the
  user's values of the `[wrap]` keys `brace-indent` and
  `item-indent` (09-editor.md §2, §4.1); a project that sets a key wins over
  them, key by key, as for the other wrap keys. Project Settings shows both,
  `brace-indent` as a popup (*Not set*, *Yes*, *No*: not set is a value of
  its own, so not a switch), the first of `PROJECT_KEYS`' kind `boolean`.
- **The Settings window (2026-12-17).** *TeXforge → Settings…* (⌘,; *Help →
  Settings…*, Ctrl+, elsewhere) opens one window for the app
  (`main/settings-window.ts`, page `src/settings/`, its own preload and IPC,
  answered only for its page). Its form is made in main from the settings
  themselves (`main/settings-form.ts`): every entry of
  `defaultUserSettings()`, described by its entry in the help's
  `SETTINGS_DOC` (label, help, and the `check` that `test/help.test.ts`
  holds to the validation), grouped by the start of its path, with a control
  for its type: a switch, a number with its range, a popup, a text field. Left
  out: what TeXforge keeps for itself, the keys of commands (the Keyboard
  Shortcuts page) and `tree.choice`, which nothing reads yet. A change applies
  at once, with no OK button: main checks the value with
  `sanitizeUserSettings`, as when the file is read, and writes it through the
  store, whose listeners broadcast it as for an edit by hand. A refused value
  is not written; the window marks the field with main's reason. The form
  follows the store, so an edit by hand or a menu shows in it. *Open
  settings.json* opens the file in the system's JSON program, as Settings…
  did before. The store writes the settings over what the file held, so
  entries it does not know (at the top, and inside `editor`, `editor.wrap`,
  `ui`, `tree`) and the file's `version` are kept (`settingsToWrite`).
- **Project Settings (2026-12-17).** *Project → Project Settings…* (a registry
  command, greyed out without a project) opens a window of the project window
  (`main/project-settings-window.ts`, the same page folder, its own preload
  and IPC). Its form is made from `PROJECT_KEYS` (`main/project-settings.ts`):
  the keys TeXforge reads in `.texforge.toml`, a value checked by the readers
  themselves (`parseProjectToml`, the wrap package's `settingsFromWrapTable`);
  the engines offered are `ASKED_ENGINES`, the main files the project's
  documents of their own (`main-file.ts` `projectDocuments`). A change is
  written by `main/toml-edit.ts`, which changes the one entry in place (or
  adds it after the table's last entry, or the table at the end; *Not set*
  removes it, and a table left bare), keeps every other byte, and refuses
  forms it does not edit (dotted keys, inline tables, a file that is not
  TOML) after checking that the result reads back as the old file with only
  that change. The file is made only when a value is first set. Then the
  project is read again (`refreshProject`, adopting a main file chosen there),
  so the window's session follows. Main refuses any key outside
  `PROJECT_KEYS`.
- **One section at a time (2026-12-22).** Both windows show their sections
  one at a time: a side bar on the left lists the sections' titles, and the
  section chosen is the only one shown beside it, from its top
  (`src/settings/form.ts`, the form's `sidebar` option, so the two windows
  share it; the choice itself, pure, in `src/settings/sections.ts`). The side
  bar is a vertical `tablist` of `tab`s, each section a `tabpanel` labelled by
  its tab; one Tab stop, Up and Down move one section (stopping at the ends),
  Home and End to the ends, the section following the keys. The keyboard
  starts on the chosen tab. The page tells main the section it shows
  (`section` on each preload, an id checked by `isSectionId`); main keeps it
  in memory, one for Settings and one for every Project Settings window, and
  the next window opens there (the first section at the first opening after
  the app starts); nothing is written to any file. Opened at a setting
  (`ProjectSettingsState.focus`: Project → Wrap → Fill Column…), the window
  shows that setting's section first (`form.reveal`). A section holding a
  value main refused, or a value the file has wrong (`FormField.problem`),
  has its title marked (red, amber) with words for a screen reader, so that
  nothing wrong hides in a section not shown. Neither window has a search
  field. Sizes: Settings 800×680 (at least 640×420), Project Settings
  780×640 (at least 620×400), the side bar 184 px; rows are fluid, and e2e
  `settings` checks that no section is wider than its window.
- **Shell escape in Project Settings (2026-12-17).** `build.shell-escape`
  (off, restricted, full) is a key of the form like the others: the window
  writes what the project asks for, as a hand edit would. The permission to
  run programs stays out of the file and out of the form: with `full` and no
  permission the row says the project stays restricted, with **Allow
  Programs…** beside it, and the programs line at the end has the same button
  (or **Stop Allowing Programs**). The buttons send main an action name
  (`PROJECT_ACTIONS`); main runs `requestTrust`, the very function the menu's
  *Allow Programs for This Project…* runs (main's own question, then the
  grant), or `stopPrograms`, each only when the menu item would be enabled.
  Nothing else in the window touches the grants; `outsideFiles` is shown
  only. e2e `settings` and beta gate 6 hold it.
- **A document's own engine (2026-12-17).** `.texforge.toml`'s `[engines]`
  table names an engine per document: keys are paths from the project's
  folder with `/`, quoted (`"figures/plot.tex" = "latex"`), `./` taken out
  (`shared/standalone.ts` `engineKey`); values are `ASKED_ENGINES`. Paths are
  compared as the disk compares names, case and Unicode normalisation ignored
  (`pathKey`, as file-ops.ts compares names). A bad key or value, or a second
  key for one document, is a warning and ignored; a key for a file not in the
  project is a warning. The engine of a document, strongest first: its
  `[engines]` entry (`EngineSource` `toml-file`), `[project] engine`
  (`toml`), a `% !TeX program` line (`magic`), what it needs (`plain`,
  `package`, `pstricks`), the default (`engineFor`). `ProjectInfo.askedEngines`
  carries both keys to the window, which chooses the engine of each document
  it shows (`engineForFile`); main does the same for the document it opens
  with and, on `refreshProject`, for the document the window has
  (`main-file.ts` `documentEngine`). Project Settings' Document section has a
  row per document (`engines:<path>`, *As the project* first, which takes the
  entry out); past six documents, only those with an entry and those chosen
  in *Add a file…* (`engines-add`, kept by main while the window is open).
  The TOML editor writes a key that is not bare in quotes and treats a quoted
  key with dots as one key; it renames a key in place (`renameTomlKey`).
  Renaming a file or folder in the file list renames the `[engines]` keys
  under it, and `[project] main` when it names the document or one inside the
  folder (`moveProjectPaths`, through `file-ops.ts`
  `followRenameInProjectFile`, from `windows.ts` `#followMove`); the window is
  sent the project after it has followed the rename. A move to the Trash
  leaves the key. The CLI (`tf watch`, `tf fuzz`) reads `[engines]` for the
  main file too. Nothing in the table grants anything; it chooses engines
  only.
- **Typeset → Engine (2026-12-17)** sets the `[engines]` entry of the
  document the focused window typesets, from the menu: radio items
  *Automatic*, then each of `ASKED_ENGINES` with Project Settings' labels
  (`ENGINE_LABELS`), LaTeX engines and plain TeX ones in two groups. They are
  registry commands (`typeset.engine-<engine>`, `run: 'main'`, `Command.engine`;
  no default keys), so the palette and the help's tables list them. The window
  tells main what its status bar shows (`commands.docEngine`: the document, its
  engine and source, and what *Automatic* would give it without the entry,
  `shared/engine-menu.ts` `automaticEngine`), and `registry-menu.ts`
  `setMenuEngine` builds the menu again when that changes; the checked item is
  the entry's engine for `toml-file`, else *Automatic*, whose label says what
  it resolves to and why ("Automatic: XeLaTeX, from % !TeX program",
  "Automatic: LuaLaTeX, the project's engine"). A choice goes through Project
  Settings' own writer (`ProjectSettingsManager.setDocumentEngine`, the same
  queue and `projectSet` as the form's row for that document, making the file
  if there is none); *Automatic* takes the entry out. Then `refreshProject`,
  as after any change to the file: the window's session follows and an open
  Project Settings window shows the value. A refusal (the file is not TOML)
  is shown in main's message box. e2e `settings` holds it.
- **An engine a run asked for (2026-12-18, the owner's decision: kept).**
  When pdfTeX, chosen automatically (`mayFallBack`: source `default` or
  `pstricks`), stops with one of the messages `shared/engine-fallback.ts`
  reads (`runNeedOf`, `runNeedInLog`), the window typesets the document again
  with the engine it names (`shell.ts` `#checkRun`, notice `engine-run`;
  `EngineSource` `run`, *Automatic*'s label "Automatic: LuaLaTeX, for luacas,
  from the last run"). The switch is remembered by main for the next window
  on the project: `main/run-engines.ts` `RunEngineStore`, `run-engines.json`
  beside the user settings, by the project folder's real path and document
  (`RunSwitch`: engine, what asked for it, `preambleKey` of the document's
  preamble then, a 53-bit hash of what stands before `\begin{document}` with
  comments and spacing left out), sent by `project.runEngine` and handed to
  each window in `ProjectInfo.runEngines`. Nothing goes into the project:
  `.texforge.toml` is the user's. The window decides (`#afterRuns`): a switch
  it made holds while it lives; one remembered is taken when the document is
  shown only while its preamble's key is the same (read from the open buffer
  or the disk), and is forgotten, here and in main, when the preamble has
  changed (a run that still needs the engine switches again: one pdfTeX run
  lost) or when the engine is no longer chosen automatically, that is, when
  the user names one for the document (its `[engines]` entry, as Typeset →
  Engine writes it, `[project] engine`, a program line) or the preamble scan
  finds one itself. Choosing *Automatic* again after that starts with pdfTeX.
  A rename in the file list moves the document's switch, a move to the Trash
  drops it (`windows.ts` `#followMove`). Unit: `run-engines.test.ts`,
  `engine-fallback.test.ts`; e2e `beta` (a new window starts with LuaLaTeX, a
  changed preamble tries pdfTeX again, an engine chosen forgets).
- **The left side bar's width** is `ui.sidebarWidth`, in pixels (150–600,
  default 230). Its right edge is dragged to change it (the arrow keys move
  it by 10 when the edge has the focus; a double click gives back 230); a
  side bar never takes more than half the window (§5, *Panels*).
- **The AI side bar** (docs/27): `ui.aiBar` (on or not) and
  `ui.aiBarWidth` (the right side bar's width, 240–700, default 340; its left
  edge is dragged as the left one's right edge).
  `ai` holds the list of backends (`backends`, at most 20: Claude Code, oMLX,
  OpenAI and Claude endpoints, each on or off), who answers (`backend`, an
  entry's ID, or '' for nobody), each entry's model and effort (`models`,
  `efforts`), the favorite models (`favorites`), whose rules the tools follow
  (`tools`) and whether the APA 7th switch is shown (`apa7Switch`); a window
  can change `backend`, `models`, `efforts` and `favorites` only, and is told
  `where` each entry's text goes, not the addresses. Server keys are
  in `ai-keys.json` beside `settings.json`, encrypted with `safeStorage`
  (in memory when headless). The APA 7th switch is kept for each project,
  as `ai.style` of its view (`project-view.json`, §5e).
- **Autosave (app beta):** `editor.autosave` is `off`, `delay` (the default;
  `editor.autosaveDelayMs` after the last change) or `focus` (when the window
  loses focus). Closing a window or quitting with unsaved changes asks
  *Save*, *Cancel* or *Don't Save*.
- **Spelling and typewriter mode:** `editor.spellcheck` (Edit → Spelling →
  Check Spelling While Typing; absent means on on a Mac, off elsewhere, where
  turning it on downloads Chromium's dictionaries, as the item's description
  says) and `editor.typewriter` (View → Typewriter Mode, off by default). Both
  are remembered and apply at once (docs/09 §7).
- **Wrapping, one choice (2026-12-19, for 0.7.2):** `editor.wrap.mode` is
  `"fill"`, `"sentence"` (hard wrap) or `"soft"` (`"off"`, its earlier name,
  read as soft and left as written in the file); `[wrap] mode` in
  `.texforge.toml` takes the same values and wins. `editor.wrap.column` is
  hard wrap's column and soft wrap's bound. `editor.softWrap`, the switch of
  earlier versions (*View → Soft Wrap*), is ignored without a word and kept
  in the file as written; the menu item is gone. *Project → Wrap*: radio items
  *Hard Wrap: Fill to the Column*, *Hard Wrap: One Sentence per Line*, *Soft
  Wrap* (ids `wrap-fill`, `wrap-sentence`, `wrap-soft`; checked at the mode in
  force, the project's else the user's), then *Fill Column…* (`wrap-column`:
  Project Settings with the keyboard at `wrap.column`) and *Keep Typed Line
  Breaks*. The Settings window's section is *Wrapping*, and so is Project
  Settings'. The editor header's menu shows the mode in force and its source
  (Settings, the project, this session) and sets it for the session.
  `editor.wrapChoice` (internal, absent by default): the first time hard wrap
  breaks a typed line while the user's own fill applies (no project mode, no
  session choice) the pane asks once, in a notice, *Keep Hard Wrap* (`"hard"`)
  or *Switch to Soft Wrap* (`"soft"`, and `editor.wrap.mode = "soft"`); the
  store records `"set"` when the mode changes before it was asked. Switching
  a file to soft wrap, by any of the three, offers in a notice to unwrap the
  file shown (and the paragraph the question marked); never silently
  (docs/09 §4.2, §7).
- **Reference previews (2026-12-19):** `editor.referencePreviews` (a boolean,
  default `true`; *Reference previews* in the Settings window, no menu item).
  The pointer resting on a `\ref`, `\eqref`, `\cref` or a citation shows
  its target cut from the preview's page. The shell hands it to the pane
  (`setReferencePreviews`), which reconfigures a compartment in every open
  buffer; and it answers the editor's `EditorHost.referencePreview` by asking
  the preview (`PreviewPane.peek`) and, failing that, the session for a
  forward search of its own (docs/09 §7, "Reference previews").
- **Checks of `.bib` files (2026-12-22):** `bib.checks` and `bib.hints`
  (booleans, default `true`; the Settings window's *Bibliography Files*
  section, no menu items). The shell hands them to the pane
  (`setBibChecks`); off, a `.bib` file's own problems leave its marks and
  Problems at once. `bib.hints` drops the hints only (capitals in titles,
  one-hyphen page ranges), which Problems never lists anyway (docs/09 §7,
  "Bibliography files").
- **Lint with ChkTeX (2026-12-22):** `lint.chktex` (a boolean, default
  `true`) and `lint.warnings` (text, at most 300 characters, default empty:
  ChkTeX's warning numbers, `-24` to leave one out and `+46` to turn on one
  it leaves off, 1 to 49; anything else is refused, `parseWarningList`). The
  Settings window's *Lint (ChkTeX)* section, no menu items. The shell hands
  them to the pane (`setLint`); off, every mark and the ChkTeX group in
  Problems go at once. Main reads them itself for each check and turns the
  list into ChkTeX's `-wN`/`-nN` (docs/09 §7, "Lint"). On by default because
  the hints are faint, listed apart from TeX's problems and never slow typing.
- **Tables from a spreadsheet (2026-12-19):** `editor.pasteTables` (a
  boolean, default `true`; *Paste spreadsheet cells as tables* in the
  Settings window's Editor section, no menu item). A paste of a
  spreadsheet's cells or tab-separated text into a LaTeX source becomes a
  booktabs table (docs/09 §7, "Tables from a spreadsheet"); off, a paste is
  text. The editor's assistance reads it itself, as it reads
  `editor.spellcheck`. *Edit → Paste as Table* (`edit.paste-table`) and
  *Edit → Paste and Match Style* (`edit.paste-plain`, ⌥⇧⌘V) work either way;
  they read the clipboard through main (`assist:clipboard`).
- **Formatted text as LaTeX (2026-12-21):** `editor.pasteRichText` (a
  boolean, default `true`; *Paste formatted text as LaTeX* in the Settings
  window's Editor section, after the tables' switch, no menu item). Text
  pasted from Word, Google Docs, Pages, TextEdit, LibreOffice or a web page
  into a LaTeX source becomes LaTeX (docs/09 §7, "Formatted text as LaTeX");
  off, a paste is text. Read by the editor's assistance as `pasteTables` is.
  *Edit → Paste as LaTeX* (`edit.paste-latex`, no key: an ordinary paste
  converts by itself) stands with the other paste commands after Edit →
  Paste and converts either way, through main's clipboard read; *Paste and
  Match Style* gives the text of HTML that comes without plain text (macOS's
  RTF).
- **Bibliography files (2026-12-22):** `bib.fieldOrder` (a string of field
  names separated by commas or blanks, default empty: each type's usual order
  in the file) and `bib.layOutPastes` (a boolean, default `true`), in the
  Settings window's section Bibliography Files. Read by the editor's
  assistance (`EditorAssist`, from the renderer view's `bib`), for Tidy
  Entry, Tidy File, templates and pasted entries (docs/09 §7, "Writing
  entries"). `bib.treatLinkedAsProject` (a boolean, default `false`) is read
  by main only (§3, "A linked bibliography outside the project").
- **Files changed on disk (app beta).** The project folder is watched. A file
  changed by another program is reloaded if its buffer has no unsaved
  changes, and offered (*Keep Mine* / *Load from Disk*) if it has; the session
  is told the new text either way, as it is of a file deleted or created.
  A file whose tab was closed gets its new text sent whole (`#closedChanged`).
  Any other file (never opened) is the session's: the window sends the names
  (`disk`, docs/03 §2) and the session reads again those the document read,
  so a `.bib` a reference manager exports, a figure a script makes again or a
  chapter edited elsewhere brings the pages up to date from the first that
  read it. The watcher is main's one recursive watch of the folder
  (`main/watch.ts`); on a made-up project of 2,000 files the app's processes
  together used 0.37–0.65 % of one core at idle (two runs of 60 s), and a script touching all
  2,000 files gave one `disk` message and no run (main 100 ms of CPU, the
  core 20 ms).
- **The document typeset:** main chooses the one a project opens with
  (`main-file.ts`): `[project] main` in `.texforge.toml`, else the document
  shown last time in the folder, else the file that `% !TEX root` lines point
  to, else a document of its own by preference (named after the folder, then
  `main.tex`, then the shallowest). Nothing is asked. The window then
  typesets whichever document of its own has its tab shown (`shell.ts`
  `#considerDocument`, judged by `shared/standalone.ts` from the buffer's
  text); a part leaves it. Each document shown keeps its session, up to four
  a window (`renderer/document-sessions.ts`, the least recently shown goes
  first), so changing back is immediate: what the session sent is kept,
  compacted to what shows the document as it stands
  (`renderer/document-state.ts`), and given to the cleared panes again, its
  epochs shifted past every epoch they have seen. The core runs every
  session on one thread, so a hidden session is not sent the edits made
  meanwhile; they are kept, per file, and sent when its document is shown
  again. A change of engine or build settings starts a new session. Hidden
  sessions also go when all windows' sessions together pass a memory budget
  (§2, "Memory").
  It tells main (`project.showDocument`), which makes it the record's main
  file (Export's name and proposed folder, the folder for pasted images and
  bibliographies) and remembers it. The panes and project tools see the
  project through `renderer/document-api.ts`, with that document as its main
  file.
- **A document in a subfolder** of the folder is typeset from its own folder
  (docs/03 "A document in a subfolder"): the window keeps the folder that was
  opened and every path it sees is relative to it, while TeX and its tools
  look names up beside the document first.
- **Encodings recognised:** UTF-8 with or without a BOM; UTF-16 LE or BE with
  a BOM; anything else is read as ISO-8859-1, which maps every byte to one
  character and back, so a file of unknown 8-bit encoding is saved byte for
  byte as it was. A character the file's encoding cannot hold (say `€` in a
  Latin-1 file) makes the save fail, naming the line.
- **Mixed line endings cannot be preserved** by an editor that holds lines,
  as CodeMirror and a `<textarea>` both do. Such a file is saved with its most
  frequent line ending, and the editor says so when it opens the file. (This
  corrects "preserved as found" for that one case.)
- **The atomic save:** a temporary file beside the target, flushed, given the
  target's permissions, renamed over it, then the directory flushed. Saving
  through a symbolic link inside the project writes its target and keeps the
  link. Like every rename-based save it does not keep hard links or extended
  attributes. If the file changed on disk since the buffer read it
  (modification time or size), nothing is written and the user is asked.
- **What the session is sent.** Offsets and texts are the bytes of the file as
  it will be on disk: its encoding, its line endings, a BOM counted. That is
  what the engine reads. `03-session-protocol.md` says "UTF-8", which is the
  same thing for a UTF-8 file.
- **Session state (2026-12-19):** not in the cache but beside the user
  settings, never in the project. The window as it was left (tabs, cursors,
  the preview's place, the file list's open folders) is in
  `project-view.json` with the preview's zoom and layout; the pages a project
  showed last are in `last-pages/`, one file a project. Both in §5e.

## 5. The window

- A split of editor and preview; either may be detached into its own window.
- Side bars: files, outline, problems, search, notes and AI, movable between
  them (*Panels*, below).
- Status bar: engine, phase (`typesetting`, `settling`, `settled`), pages,
  the last keystroke-to-page time (in development builds), wrap mode.
- Command palette. Menus native on each platform.
- Themes: light and dark for the interface, the editor's colours with it
  (docs/09 §7); the preview has its own choice (paper white, or inverted for
  night work, applied as a filter on the bitmaps). A VS Code colour theme can
  give the interface and the editor its colours instead (*Colour themes*,
  below).

The interface is plain web components or a small framework at the builder's
choice (Solid, Preact or Lit; not a heavy one). The editor and the preview
are the application; the rest is chrome.

As built (M6): plain DOM in TypeScript, no framework. The two panes sit
behind `EditorPane` and `PreviewPane` (`packages/app/src/renderer/panes.ts`:
mount into an element, receive every session message, send through a host);
`panes-config.ts` is the one place that names their implementations: since
the app beta, the CodeMirror editor (`packages/editor`) and the MuPDF viewer
(`packages/preview`); the placeholders are gone. The shell owns the
session's life, saving, the side bars (*Panels*, below) and the status
bar. The side bar's files are a tree of folders, closed until opened (or
until the active file is in one; the open ones are kept per project, §5e), each row with the icon Clew's explorer
gives its name (`handover/file-icons.md`). Its entries can be renamed in
their rows (Return, or the context menu, which main builds natively:
`main/file-menu.ts`), moved to the Trash (⌘⌫; `shell.trashItem`, asking only
when an open file in it has unsaved changes) and made (New File…, New
Folder). Main does each one (`main/file-ops.ts`: only in the project's own
folders, links resolved; a link is renamed or trashed as the link) and
tells its watcher the events are its own; the window follows (`shell.ts`
`#moved`, `#trashEntry`): a renamed file's tab keeps its buffer, unsaved
text and undo history, the document typeset is typeset under its new name
from a new session, and the session is told the old paths are gone and is
given the files under the new ones, since it keeps what it has read.
The same menu has **Reveal in Finder** (**Show in Explorer** on Windows, **Show
in Folder** elsewhere) for every entry of the list, also one the editor does not
open, and for the opened folder itself. Main checks the path (`file-ops.ts`
`shownEntry`) and shows the entry with `shell.showItemInFolder`, a link as the
link it is; as nothing is changed, a file in a linked folder that leads out of
the project can be shown too. Headless it keeps the path in `texforgeRevealed`
instead, so that no test opens the Finder.
`.texforge.toml` follows a rename (2026-12-18, the owner's decision): its
`[project] main` and its `[engines]` keys that name the entry, or a document
inside a renamed folder, are changed where they stand by the TOML editor
(`main/toml-edit.ts`: comments and the rest of the file kept, the result read
back), all or nothing, and written atomically
(`project-settings.ts` `moveProjectPaths`, `file-ops.ts`
`followRenameInProjectFile`). A file the editor refuses (a dotted
`project.main`, an inline table, not TOML while naming the entry) or cannot
write is left byte for byte as it was; the rename's answer then carries a
`note` (`FileOpResult`), shown by the window as a notice saying the file still
names the old path. Sources are not rewritten.
Not yet: search in the side bar (since built, §5d), the command palette (since built, §5a), detaching a pane,
the preview's own theme.

As built (app beta), what the shell joins up:

- **Status bar** in a writer's words (`renderer/status-words.ts`): *Up to
  date*, *Typesetting…*, *Updating cross-references (pass 2)…*, *Preparing
  LaTeX for its first use (about 5 seconds)…* with a running count of
  seconds, *No TeX installation found*. Busy words appear only after 400 ms,
  so a keystroke's typesetting does not make the bar flicker; identical
  words are never redrawn.
- **Notices**: one strip above the panes for things that need a decision or
  explain a failure (no TeX, an engine the preview cannot run, a file changed
  on disk, running programs, an export's result). Not modal; each has its
  buttons and a close box.
- **Problems** lists the session's diagnostics with their lines mapped
  through the edits made since; a click goes there. The editor shows the same
  ones in its gutter and underlined.
- **The editor's header** (`packages/editor/src/tabs.ts`, `pane.ts`): a tab
  for each open file, in the order opened: its base name (with as much of
  its folder as tells it from another open file of the same name), its path
  as the tooltip, a dot while it has unsaved changes, a close button; the
  strip scrolls sideways and keeps the active tab in view. Opening a file
  from anywhere (the files, Problems, the outline, search, ⌘-click in the
  preview) adds a tab or shows the one it has, so a problem in `main.bbl`
  leaves the file being written a click away. Closing a tab saves it first
  (if the save fails the tab stays and the status bar says why); the session
  keeps the file as it has it, and the shell sends it the disk's text if the
  file changes there later. File → Close Tab is ⌘W, which with one tab or
  none closes the window, as before (File → Close Window, ⇧⌘W); Next and
  Previous Tab are ⇧⌘] ⇧⌘[ (Ctrl+PageDown / PageUp elsewhere), and Ctrl+Tab
  / Ctrl+Shift+Tab everywhere (fixed, `FIXED_KEYS`). The tabs are a
  `tablist`: ←/→, Home, End move and show, Enter goes to the text, Delete
  closes; a middle click closes. Open tabs come back when the project is
  opened again (§5e). To the right: the version sent to the session, the wrap in force, the wrap
  mode for this session (a native `<select>`, drawn as the header's text),
  the encoding and line ending.
- **Outline** from the session's `Structure`; a click goes to the heading.
  The session's outline has pages but no source lines, so the shell finds a
  heading by its text on its page and asks the session where that is
  (inverse search). The current section follows the cursor: where the
  session finds the cursor (its `forward` reply with `id: 0` while typing; a
  quiet `forward` request of the shell's own when the cursor rests) against
  where each heading is on its page.
- **The preview** follows the cursor, highlights where it is briefly, goes
  to the source on ⌘-click (also on a page that is out of date), follows
  internal links through the session's `Destinations` and asks main before
  an external one. A page drawn from out-of-date input is marked as such.
- **Menus** with each platform's shortcuts: Open Folder / File / Recent,
  Save, Save As… (§5k), Save All, Export PDF… (progress, result, *Show in Finder*), Typeset
  from Scratch, Follow Cursor, zoom, Find in each pane, Show in Preview
  (forward search), Rewrap Paragraph, the project's wrap mode, light / dark /
  system appearance (`ui.theme`, applied through the root's `data-theme` and
  `nativeTheme`) or a colour theme, About.
- **The AI side bar** (docs/27): View → AI Side Bar (⌃⇧⌘I; Ctrl+Alt+Shift+I
  elsewhere), a check item, off without a project. A panel of the side bars
  (*Panels*), on the right at first and made at its first showing, in which
  the user asks about the document and a model edits it; showing it puts the
  cursor in its input.

**Colour themes (2026-12-22).** A VS Code colour theme gives TeXforge's
windows and source editor their colours; the typeset pages keep Paper and
Night.

- A theme is a set of values for the stylesheets' custom properties, which
  every colour in the windows and the editor reads
  (`shared/color-theme.ts`: the conversion from VS Code's `colors` and
  `tokenColors`, and `colorThemeCss`). An assistant's edit is highlighted as a
  search match, and a suggestion is drawn in the colours of the compare editor
  (`--ed-suggest-del`, `--ed-suggest-ins`). The switched-off table and picture
  editors (`shared/features.ts`) have no theme colours yet: the themes' test
  (`color-theme.test.ts`) reads their files once one is switched on.
- **The installed themes** are one JSON file each in `themes/` beside
  `settings.json` (`main/themes/store.ts`). Their IDs are
  `<publisher>.<extension>/<label as a slug>`, or `file/<label as a slug>` for
  a theme read from a file, at most 200 characters. A file's theme keeps the
  file's full path, and the same file read again replaces it. A stored theme
  holds only what the conversion reads, the included files merged in, and is
  converted when it is asked for: at a start, only the theme in use. One that
  cannot be read when it is chosen (Settings' Use, View → Appearance) is not
  chosen: the choice stays as it was, and TeXforge says so.
- **Limits** (`main/themes/vsix.ts`, `shared/color-theme.ts`): a package
  40 MB; a theme file 2 MB, packed 64 KB more; 500 themes, and 16 MB of theme
  files (an included file counted for each theme that includes it, and a theme
  file installed alone counted with what it includes); 40 files in a chain of
  includes, read in turn and merged once; 5000 selectors in one scope text, and
  20 000 selectors and 10 000 colours in a theme, includes merged; a name or a
  label 100 characters, a version 64. The themes of VS Code and of its popular
  extensions are far below the limits on size and number (the largest: a file of
  75 KB, 467 selectors).
- **The setting** `ui.colorTheme` holds the ID of the theme in use, or `""`.
  It is main's alone: not sent to the windows and not changed by their
  patches. An ID that is not installed leaves TeXforge on `ui.theme` and stays
  in the file. While a theme is in use, its kind (light or dark) stands for
  `ui.theme` (`settings.ts` `appearanceOf`): in `nativeTheme.themeSource`, and
  in the `ui.theme` the windows put in `data-theme`.
- **Main applies it** (`main/themes/apply.ts`): the theme's stylesheet goes
  into every page under `texforge://app` with `webContents.insertCSS` (author
  origin) at each `dom-ready`, and is replaced when the theme changes (the
  setting, settings.json edited by hand included, or the store). Pages and
  preloads have no code for applying a theme. Every window takes the theme's
  background, and has its own again when the theme goes (`ownBackground`: Help
  and Report a Problem have another than the rest).
- **View → Appearance** has Follow the System, Light and Dark, each of which
  clears `ui.colorTheme`, then a radio item for each installed theme and
  *Install VS Code Theme…*, which opens the Settings window at its Themes
  part. The menu follows the store.
- **The Themes part** of the Settings window is a section of its own after
  Window (`src/settings/themes-part.ts`; what it shows, without a page, in
  `themes-model.ts`). Its calls go through the window's preload to
  `main/settings-window.ts`, which answers only its page and checks every
  argument: the installed themes, each with Use and Remove (removing the one
  in use clears the setting); a search of the VS Code Marketplace (300 ms
  after the typing stops, or Return; answers kept five minutes), with
  Install; and Install from File… (main's dialog, `prompt.ts`; `.vsix`,
  `.json`, `.jsonc`). A new theme is used at once, the first of an
  extension's several. The Marketplace's words are drawn as text. A theme
  store that cannot be loaded does not keep TeXforge from starting; the part
  says so. MCP mode loads none of this.

**Panels (2026-12-23).** Six panels (files, outline, problems, search,
notes, AI) stand in four places: the left or the right side bar, top or
bottom. At first the first five are at the top of the left side bar and AI at
the top of the right one, each row with its tabs.

- **The model** (`shared/panels.ts`, pure; main and the window use it). In
  `ui` of `settings.json`, the same in every window: `panelPlaces` (the place
  of each panel, all six written each time, since `ui` is merged when saved);
  the panel in front in each place, the left side bar's top one as
  `sidebarTab`, so that an older version shows the same tab, the others as
  `frontPanels`; `aiInFront` (AI covers the panel in front in its place, kept
  apart so that the panel comes back when AI is switched off); `sidebar` and
  `rightSidebar` (shown); `sidebarSplit` and `rightSidebarSplit` (the top
  place's share of the height); `sidebarWidth` and `aiBarWidth` (the left and
  the right side bar's width). A left side bar with AI in it is shown at
  least 240 px wide, its saved width unchanged. An older version does not
  know the new keys, says nothing of them and writes them back as they are.
- **The frame** (`renderer/side-bars.ts`): two side bars, their places, edges
  and dividers. The panels' elements are moved, never made again, and the
  scroll places, the keyboard and a selection in a field are put back after a
  move or once a hidden panel is seen again; a scroll place as *at the end*
  or as the element at the top of the view, since the panel may be narrower
  or lower now (so an answer arriving stays followed, and what was being read
  stays in view). A name being typed in the file list is not taken as given
  by the move (`Sidebar.keeping`). `Sidebar` owns what is in five of the
  panels, the AI dock puts its bar in the sixth.
- **Moving.** A right click on a tab (a native menu, `main/panel-menu.ts`);
  dragging a tab (pointer events, after 5 px; the four places are drawn as
  targets; Esc or a release elsewhere changes nothing; not the browser's drag
  and drop, which the editor takes for dropped files); View → Move Panel,
  radio items and *Put All Panels Back*, the way with the keyboard and
  VoiceOver. A move is said once in the status bar. The panel moved comes to
  the front of its new place and that side bar opens; moving AI while it is
  off switches it on.
- **Showing.** Every command that shows a panel (View → Files, Outline,
  Problems, Notes; Edit → Find in Project; the preview's *Show Problems*)
  opens the side bar where the panel is and brings it to the front
  (`showPanel`). View → AI Side Bar switches AI off if it is seen, else on and
  to the front, and is checked while it is seen. View → Toggle Left Side Bar
  (⌥⌘B) and Toggle Right Side Bar (⌥⇧⌘B; no key off a Mac, where
  Ctrl+Alt+Shift+B is Insert → Cite from Bibliography…) are greyed for a side
  bar without a panel.
- **Sizes.** Each side bar's edge by the panes is dragged, moved by 10 px with
  ← and →, and gives the usual width on a double click; never more than half
  the window. The divider between two places likewise (↑ and ↓; a double
  click gives half each); each place keeps 100 px, the one with the AI panel
  in front 210 px, and in a lower side bar the two share the height. What a
  place cannot hold is cut off at its own edge; the AI bar's input takes fewer
  lines in a low panel, so that Send stays in view. The share saved is the one
  shown.
- **Saving.** The window sends only the `ui` keys that changed, at once (the
  splitter and Swap Panes too; an edge or a divider being dragged once it is
  let go), and keeps its own `ui` while such a change is on its way to main;
  the store does not take the file of an earlier write of its own for an edit
  by hand (`reload`).
- Tests: `panels.test.ts`, `panels-menu.test.ts`; e2e `panels` (`npm run
  e2e:panels`; with `TEXFORGE_PANEL_OLD_APP=<app folder of an earlier build>`
  also that the earlier version starts with the settings written, and with
  `TEXFORGE_PANEL_PICTURES=<folder>` pictures).

### 5a. Commands, keys, the Insert menu and the toolbar

As built (UI pass: `handover/ui-insert.md`). **One command registry**
(`packages/app/src/shared/commands/`) is a typed table of entries: id,
title, menu place, default key (`Mod` is ⌘ on a Mac, Ctrl elsewhere),
toolbar place and icon, and how it runs (`insert`: a template; `editor`: a
function of the editor package; `window`: a function of the renderer;
`main`: a function of the main process). The native Insert menu and the
registry's items in File, Edit, View, Typeset, Project and Help (at a
menu's end, or beside the menu item they name: Find in Project after Find
in Preview…, Tidy Table after Rewrap File, the preview's layout after Fit
Page, Typewriter Mode after the source text size), the
toolbar, the key bindings, the command palette, the Keyboard Shortcuts page
and the table below are all made from it; nothing is declared twice. Other
packages add their commands to it ("Adding a command" in the handover).

- **Keys.** A test checks that no two commands share a chord and that none
  takes a chord that the app's menus, CodeMirror's default and search
  keymaps, macOS or the Emacs-style Ctrl keys (on a Mac) already use
  (`shared/keys.ts` lists them with their holders). The exceptions are
  few, deliberate and listed with their reasons in
  `shared/commands/taken.ts`: ⌘I is Italic (CodeMirror's select parent
  syntax gives way, and is taken out of the editor's keymap while Italic
  has the key, not merely shadowed), ⌘E is Emphasis (macOS's Use Selection
  for Find is a Cocoa menu convention TeXforge's menus do not have), and on
  a Mac Ctrl-L is recentre, Emacs's own. Off the Mac, Italic keeps
  Ctrl+Shift+I, since Ctrl-I stays CodeMirror's there. Commands that insert
  act only while the source editor has the focus: ⌘B in a search field
  does nothing. A key the menu also shows runs once.
- **Rebinding.** settings.json's `"keys"` maps a command's id to a key in
  CodeMirror's notation (`"insert.bold": "Mod-b"`; `null` or `"none"`
  removes it). An unknown id, an unreadable key or a chord that is taken is
  reported in a notice and in the Keyboard Shortcuts page (Help → Keyboard
  Shortcuts, and the command palette), never ignored silently. The page
  lists every command with its key, records a new chord (refusing a taken
  one, with the reason, and never running the command bound to it), and
  resets one or all; it writes `"keys"` and the new key takes effect at
  once in the menus, the tooltips and the palette.
- **Insert menu** (after Edit): sectioning, text, mathematics, lists and
  environments, figures and tables, references, files, and Symbol (the
  palette's table by tab). An insertion wraps the selection, puts the
  cursor in the first field (Tab and ⇧Tab move between fields, Escape
  leaves them), is one undo step, works with several cursors, indents a
  multi-line construct as the project's settings say and is not touched by
  the hard-wrap filter. Environment… offers the environments the document
  already uses; Close Environment ends the innermost open one. Figure… and
  Graphics… ask for a picture, `\input` and `\include` for a file: the path
  is relative to the main file's folder when the file is in the project and
  its full path otherwise (§4: TeX reads outside the project). Table… and
  Tabular… ask for rows × columns, with booktabs' rules when the document
  loads booktabs. `\citep` and `\citet` show only when natbib is loaded. A
  construct whose package the document does not load inserts and offers the
  `\usepackage` line in a notice.
- **Toolbar** at the top of the editor pane, laid out as Clew's: groups
  with separators, a dropdown each for sectioning, text, mathematics,
  environments, figures and tables and references, the table size picker,
  Σ for the symbol palette, and at the right Show Log (with the number of
  errors) and Export PDF. What does not fit goes into "more". Every control
  has a tooltip with its key and an accessible name, and the bar is reached
  with Tab and moved along with the arrows (↓ opens a dropdown, Escape goes
  back to the editor); a click never takes the focus from the editor. View →
  Hide Toolbar (⌥⌘T) is remembered (`ui.toolbar`). The icons are drawn for
  TeXforge (`renderer/toolbar-icons.ts`, inline SVG, no icon font, no
  network) and are under the app's own licence. The error count changes
  only once it has held for 800 ms (docs/08 §4).
- **Command palette** (⇧⌘P, Help → Command Palette…): every registry
  command and every native menu item with its key, filtered as one types
  (on the title and the menu path); Return runs, Escape closes and gives the
  focus back.

The keys (macOS; elsewhere ⌘ is Ctrl and ⌃⌘ is ⇧Alt, and Italic is Ctrl+Shift+I; `npm run shortcuts -w
@texforge/app` prints this table, and a test compares it with the registry):

<!-- shortcuts:begin -->
| Command | Menu | Key |
|---|---|---|
| \\part | Insert → Sectioning |  |
| \\part* | Insert → Sectioning |  |
| \\chapter | Insert → Sectioning | ⌥⌘0 |
| \\chapter* | Insert → Sectioning |  |
| \\section | Insert → Sectioning | ⌥⌘1 |
| \\section* | Insert → Sectioning |  |
| \\subsection | Insert → Sectioning | ⌥⌘2 |
| \\subsection* | Insert → Sectioning |  |
| \\subsubsection | Insert → Sectioning | ⌥⌘3 |
| \\subsubsection* | Insert → Sectioning |  |
| \\paragraph | Insert → Sectioning | ⌥⌘4 |
| \\paragraph* | Insert → Sectioning |  |
| Bold | Insert → Text | ⌘B |
| Italic | Insert → Text | ⌘I |
| Emphasis | Insert → Text | ⌘E |
| Typewriter | Insert → Text | ⇧⌘T |
| Small Capitals | Insert → Text | ⇧⌘C |
| Underline | Insert → Text |  |
| Quotation Marks | Insert → Text | ⌥⌘' |
| Footnote | Insert → Text | ⌃⌘N |
| URL | Insert → Text |  |
| Link | Insert → Text | ⌘K |
| Inline Mathematics | Insert → Mathematics | ⌃⌘M |
| Display Mathematics | Insert → Mathematics | ⌃⇧⌘M |
| Equation | Insert → Mathematics | ⌃⇧⌘E |
| Align | Insert → Mathematics | ⌃⌘A |
| Gather | Insert → Mathematics |  |
| Cases | Insert → Mathematics |  |
| Fraction | Insert → Mathematics | ⌃⌘/ |
| Square Root | Insert → Mathematics | ⌃⌘V |
| Subscript | Insert → Mathematics | ⌃⌘- |
| Superscript | Insert → Mathematics | ⌃⌘6 |
| Sum | Insert → Mathematics |  |
| Integral | Insert → Mathematics |  |
| Matrix | Insert → Mathematics |  |
| Math Symbols… | Insert → Mathematics | ⌃⌘S |
| Itemize | Insert → Lists and Environments | ⌃⌘U |
| Enumerate | Insert → Lists and Environments | ⌃⌘O |
| Description | Insert → Lists and Environments |  |
| \\item | Insert → Lists and Environments | ⌃⌘I |
| Quote | Insert → Lists and Environments |  |
| Center | Insert → Lists and Environments |  |
| Verbatim | Insert → Lists and Environments |  |
| Abstract | Insert → Lists and Environments |  |
| Theorem | Insert → Lists and Environments |  |
| Proof | Insert → Lists and Environments |  |
| Minipage | Insert → Lists and Environments |  |
| Environment… | Insert → Lists and Environments | ⌃⌘B |
| Close Environment | Insert → Lists and Environments | ⌃⌘C |
| Figure… | Insert → Figures and Tables | ⌃⌘G |
| Graphics… | Insert → Figures and Tables |  |
| Table… | Insert → Figures and Tables | ⌃⌘T |
| Tabular… | Insert → Figures and Tables |  |
| Listing (minted) | Insert → Code |  |
| \\mintinline | Insert → Code |  |
| \\inputminted… | Insert → Code |  |
| Listing (listings) | Insert → Code |  |
| \\lstinline | Insert → Code |  |
| \\lstinputlisting… | Insert → Code |  |
| \\label | Insert → References | ⌃⌘L |
| \\ref | Insert → References | ⌃⌘R |
| \\eqref | Insert → References |  |
| \\cite | Insert → References | ⌃⌘K |
| \\citep | Insert → References |  |
| \\citet | Insert → References |  |
| Cite from Bibliography… | Insert → References | ⌃⇧⌘B |
| \\input… | Insert → Files |  |
| \\include… | Insert → Files |  |
| TeXforge Help | Help |  |
| Report a Problem… | Help |  |
| Package Documentation… | Help |  |
| Documentation for Package at Cursor | Help |  |
| Command Palette… | Help | ⇧⌘P |
| Keyboard Shortcuts | Help |  |
| Hide Toolbar | View | ⌥⌘T |
| Show Log | Typeset | ⌥⌘L |
| Next Problem | Typeset | ⌘' |
| Previous Problem | Typeset | ⇧⌘' |
| Apply Fix | Typeset | ⌘. |
| Open TeX Installation File… | File |  |
| Close Tab | File | ⌘W |
| Next Tab | View | ⇧⌘] |
| Previous Tab | View | ⇧⌘[ |
| Export PDF… | File | ⌥⌘E |
| Paste and Match Style | Edit | ⌥⇧⌘V |
| Paste as Table | Edit |  |
| Paste as LaTeX | Edit |  |
| Table from Clipboard | Insert → Figures and Tables |  |
| Tidy Table | Edit | ⌥⌘A |
| Keep Line Break | Edit |  |
| Centre Cursor Line | View | ⌃L |
| Wrap to Window Width | View | ⌥Z |
| Fit Editor to Fill Column | View |  |
| Scale Text to Editor Width | View |  |
| Typewriter Mode | View |  |
| Check Spelling While Typing | Edit → Spelling |  |
| Fold All Entries | View |  |
| Unfold All Entries | View |  |
| @article | Edit → BibTeX → New Entry |  |
| @book | Edit → BibTeX → New Entry |  |
| @incollection | Edit → BibTeX → New Entry |  |
| @inproceedings | Edit → BibTeX → New Entry |  |
| @inbook | Edit → BibTeX → New Entry |  |
| @phdthesis | Edit → BibTeX → New Entry |  |
| @mastersthesis | Edit → BibTeX → New Entry |  |
| @techreport | Edit → BibTeX → New Entry |  |
| @misc | Edit → BibTeX → New Entry |  |
| @unpublished | Edit → BibTeX → New Entry |  |
| @proceedings | Edit → BibTeX → New Entry |  |
| @online | Edit → BibTeX → New Entry |  |
| Other Type… | Edit → BibTeX → New Entry |  |
| Make Key | Edit → BibTeX |  |
| Tidy Entry | Edit → BibTeX |  |
| Tidy File | Edit → BibTeX |  |
| Sort Entries by Key | Edit → BibTeX |  |
| Sort Entries by Author and Year | Edit → BibTeX |  |
| Sort Entries by Year and Author | Edit → BibTeX |  |
| Add Entry from DOI or arXiv… | Insert → References |  |
| Find in Project | Edit | ⇧⌘F |
| Fit Width | View | ⌘9 |
| Fit Page | View | ⌘8 |
| Actual Size | View | ⌘0 |
| Lock Horizontal Scrolling | View |  |
| Two-Page Spread | View |  |
| Two-Page Spread, First Page Alone | View |  |
| Page Thumbnails | View | ⌥⌘P |
| Session Inspector | View |  |
| Notes | View | ⇧⌘D |
| Show Changes from Git | View |  |
| Word Count | Project |  |
| Rename Label or Citation Key… | Edit | F2 |
| Go to Line… | Edit | ⌘L |
| Re-indent Lines | Edit |  |
| Unwrap Paragraphs | Edit |  |
| Toggle Comment | Edit | ⌘/ |
| Automatic | Typeset → Engine |  |
| pdfLaTeX | Typeset → Engine |  |
| LuaLaTeX | Typeset → Engine |  |
| XeLaTeX | Typeset → Engine |  |
| LaTeX (dvips) | Typeset → Engine |  |
| pdfTeX (plain TeX) | Typeset → Engine |  |
| LuaTeX (plain TeX) | Typeset → Engine |  |
| XeTeX (plain TeX) | Typeset → Engine |  |
| ConTeXt (LMTX) | Typeset → Engine |  |
| Extract Cited References… | Project |  |
| Inline Bibliography from .bbl | Project |  |
| Remove Inlined Bibliography | Project |  |
| Project Settings… | Project |  |
| Snippets Here… | Scripts | ⌥⌘J |
| Why Didn’t It Expand? | Scripts |  |
| Start Recording Macro | Scripts | ⌥⌘R |
| Replay Macro | Scripts | ⌥⌘Y |
| Replay Macro Several Times… | Scripts |  |
| Replay Macro on Each Selected Line | Scripts |  |
| Save Macro as Command… | Scripts |  |
| Edit Snippets… | Scripts |  |
| New Snippet from Selection… | Scripts |  |
| Import Snippets… | Scripts |  |
| Open Snippets Folder | Scripts |  |
<!-- shortcuts:end -->

### 5b. The symbol palette

Insert → Math Symbols… (⌃⌘S, Σ on the toolbar) opens a palette modelled on
Folio's LaTeX symbol tool: 360 symbols and templates in eight tabs (Greek,
relations, operators, arrows, delimiters, accents and constructs,
miscellaneous, templates), each entry with the package it needs
(`shared/symbols.ts`; a test typesets the whole table under pdfLaTeX and
LuaLaTeX). It is a child window of the project's, always on top, that
**never takes the focus**: a click inserts at the cursor and typing goes on
in the editor. Its search field takes the keyboard only while it is used.
A row of recently used symbols; an entry whose package the document does
not load says so and offers the `\usepackage` line; templates insert with
fields. It follows the appearance, closes with its window and remembers its
place, tab and recent row (`palette` in settings.json).

Security as for the main window (§3): sandboxed, context-isolated, the
app's CSP and `texforge://` protocol, and a preload of its own
(`palette-preload.cjs`) that exposes only `window.palette`. Main accepts from
it only a table entry's id (checked against the table) and the tab name;
the LaTeX that is inserted comes from the app's own table, never from the
page.

**The bibliography panel.** Insert → References → Cite from Bibliography…
(⌃⇧⌘B; the book on the toolbar's references group) opens and closes a
second child window of the same kind (`main/bib-panel.ts`,
`src/bib-panel/`). It lists the entries of the `.bib` files the document
names (`\bibliography`, `\addbibresource`; else the project's `.bib`
files), as main reads them for citation completion
(`main/assist/bib-service.ts`): names, year, title, where it appeared, and
the key. Its list is `<bib-search>`, adapted from the bib-search web
component (MIT licence) with the app's look: a search where every word is
a case-blind regular expression and accents are optional, ticks kept
across searches, All and None, and the citation command (`\cite`,
natbib's `\citep` and `\citet`, biblatex's `\parencite`, `\textcite` and
`\autocite`, `\nocite`, or the keys alone; the first choice follows the
packages the document loads, then the one chosen last, `bibPanel` in
settings.json with the window's place). Insert (or Return in the search
field, or a double-click) cites the ticked entries in the order ticked, or
the highlighted one: inside the braces of a citation command the keys join
its list after the key the cursor is in, without repeats; elsewhere a new
`\command{keys}` replaces the selection (`editor/src/cite.ts`). ↑ ↓ move
the highlight, Shift-Return ticks, Escape clears the search and then gives
the keyboard back. Opened, the panel's search field has the keyboard;
after an Insert the keyboard goes back to the editor. It follows the
files: a change on disk reaches it at once, another `\bibliography` name
when the panel next takes the keyboard (or is opened again).

Security as for the palette: its own preload (`bib-panel-preload.cjs`,
`window.bibPanel` only), entries built as text (never HTML) since they come
from the user's files, and main cites only keys of entries it served that
panel, with a command from its list.

**The help (as built).** *Help → TeXforge Help* (registry command
`help.open`, `run: 'main'`; no key on a Mac, where ⇧⌘/ is the system's
search of the Help menu; F1 elsewhere) opens one window for the whole app
(`main/help.ts`), brought forward if already open. Its page, `help.html`,
is made at build time (`src/help/build.ts`) from one Markdown file per
section in `src/help/content/`; the keyboard-shortcut and settings tables
are generated from the registry, `MENU_KEYS` and `defaultUserSettings()`,
and every `[[Menu → Item]]` the text names is followed by its key and
checked against the menus (`test/help.test.ts`, `test/smoke/help.e2e.ts`).
The window is sandboxed and context-isolated with **no preload**, under the
app's CSP; it navigates only within itself, and an http(s) link opens in
the system's browser.

**Report a Problem (as built).** *Help → Report a Problem…* (registry
command `help.report-problem`, `run: 'main'`, no key) opens one small
window for the whole app (`main/report.ts`, page `src/report/`), brought
forward as it is if already open. Main gathers the facts when it opens
(`shared/report.ts` `ReportFacts`): the version, the system and
architecture (Rosetta said), the TeX installation as texdist's
`findTexLive` finds it, without running kpsewhich, the core process's
state and restarts, and from the window the command was chosen in its
project's shell escape, program grant and outside-files mode, and the
window's own account of its session, asked with `session-facts-wanted`
and a nonce (its document, engine and engine source, last phase and
failure, the message text of the errors shown, the number of warnings),
1.5 s at most; a window that does not answer is reported as silent. Never
the document's text, the log, or a diagnostic's file and line. The page
shows a title, the user's own words ("What happened") and the details,
all editable; the details are made in the page from the facts, with the
home folder written `~` and, unless a box is ticked, the project folder
as `<project>`, each project file's path, name and stem as `<file N>`, and
other paths in a user's folders as `~/…` (`scrubber`). Nothing is sent:
Copy writes the whole report to the clipboard through main; Open in
GitHub hands the text to main, which makes the link to the repository's
new-issue page (`issueLink`: under 8000 characters, cutting the details at
a line and saying so, never the title or the user's words; refused when
those alone are too long) and gives it to `shell.openExternal`. Security
as for the palette: its own preload (`report-preload.cjs`,
`window.report` only); the page never names a URL.

### 5c. Logs and problems

**Typeset → Show Log** (⌥⌘L, and on the toolbar) opens the Log panel under
the panes: the engine's log, the BibTeX, biber, CSL and makeindex logs and the
terminal transcript in tabs, as the session lists them (docs/03 §3, *Logs*;
fetched with `resource` requests for the negative numbers, and only those
whose stamp changed). The log and terminal of the last run that stopped
stay, in tabs of their own, until another run stops. Errors and warnings
coloured; filters (all, errors, warnings, bad boxes); search with the
matches marked; Copy; Save Log As…. Positions in the log (`l.123`,
`./chapter.tex:45`, `on input line 12`) are links to the source. A log the
session cut (over 1 MiB) says so above it.

A **Problems** row can be opened (*More*) to show the lines of the log
around it, TeX's own help and, for about twenty common errors, two plain
sentences: what it means and what to try (`shared/tex-errors.ts`; a test
typesets a sample of each and checks that the message is matched). *Show in
Log* opens the log at the problem: the whole log of the run whose problems
are listed (docs/03 §3, *Logs*), its line centred in the panel once the
panel has its size, and centred again if that size changes while the panel
settles, until the user scrolls (`renderer/log-panel.ts`). Typeset → Next
Problem and Previous Problem (⌘' and ⇧⌘') go from problem to problem in the
source.

A problem with an obvious fix carries it (docs/09 §7 "Quick fixes";
`renderer/quick-fixes.ts`): its row's first button is the fix (*Add
\usepackage{graphicx}*, *Change to \textbf*, *Choose File…*), in the accent
colour, with *More Fixes…* (a menu) when there are several; the error mark's
tooltip has them all; Typeset → Apply Fix (⌘.) applies the fix of the error
on the cursor's line, or shows the menu at the cursor. The shell tells the
extras the problems before the editor and the sidebar draw them, so that both
can ask for the fixes; when something the fixes need arrives later, the
problems are shown again.

### 5d. Find in Project, change marks, word count

As built (project tools, `handover/project-tools.md`; code in
`packages/app/src/{main,renderer}/project-tools/`, the registry entries in
`shared/commands/project-tools.ts`).

**Find in Project** (Edit → Find in Project, ⇧⌘F) opens the side bar's
*Search* panel. Literal or regular expression (JavaScript syntax), Match
Case, Whole Word. It searches every text file the side bar lists, open
files as they are in the editor (unsaved text is what is searched), in a
worker thread of main: typing in the query waits 250 ms and never delays the
source editor. Not searched, and said so in the panel: build output (`.aux`,
`.log`, `.pdf`, `.synctex.gz`, `_minted*`, …), binary files (a NUL in the
first 8 KiB, or a binary extension), files over 2 MiB; at most 5,000 files
and 10,000 matches (2,000 in one file). Results are grouped by file with the
line around each match and a count; a click opens the file at the match.
With a replacement each row shows what the match becomes (the preview);
`$1`, `$<name>`, `$&` work in a regular expression's replacement. *Replace*
(one match), *Replace in File*, *Replace All…* (after a summary of what will
change). A file open in the editor is changed through its document: one
undo step per file, Undo there undoes it. A file not open is changed by main
(§3), with *Undo* in the panel for the last replacement. A match that moved
or changed since the search is left alone and counted. The replacement is
inserted as written: its user event (`replace.project`) is not typing, so
the hard wrap refills nothing and the environment rename renames nothing
(tested in fill and sentence modes). When the document reads files outside
the project (absolute `\input` paths, links out of it), the panel says that
those are not searched or not changed. Measured: the 300-page book (13
files, 0.7 MB) in 5 ms in the worker, 6–40 ms round trip; 2,000 files of
50 MB in about 320 ms.

**Change marks** (View → Show Changes from Git, a checkbox, `ui.gitMarks`,
on by default): bars in the gutter for lines added (green), changed (blue)
and a wedge where lines were deleted (red), since HEAD, updated as the user
types (the line diff runs in a Web Worker 180 ms after typing pauses; marks
are mapped over the edits made meanwhile, never cleared first). A click on a
mark shows the old text and *Revert This Change* (one undo step; its user
event `revert.git` is not typing either). HEAD is asked again every 2.5 s
while the window has the focus, when it gets the focus and when files change
on disk, so a commit or a checkout made elsewhere is noticed (about 1–2 s in
the test). Not in a repository, a new, untracked or ignored file, or a file
git would filter: no marks and no message. How the repository is read: §3.

**Word count** in the status bar: the document's words (the main file and
everything it inputs, open files as they are in the editor), and *n of N
words* while there is a selection. A click opens a table by section (the
headings of the document, as in the outline) with the cursor's section
marked; captions and notes in columns of their own. Counted in a Web Worker
600 ms after typing pauses; the number is replaced in place. The rules are
`texcount`'s defaults with `-merge` (`shared/word-count.ts` is a port of
texcount 3.2's parser): a word is a run of letters and digits (accents
written as macros, `\"o`, `\ss`, included; `'`, `-` and `.` may join its
parts); a CJK character is a word of its own; running text and headings are counted (the
status bar shows their sum, texcount's *words in text* plus *words in
headers*); words in captions and in footnotes, margin notes, endnotes and
`\thanks` are counted apart (texcount's *words outside text*, split in two);
math, commands, their options and arguments that are not text (labels,
references, file names, lengths), comments, `verbatim`, and the preamble are
not counted; `\input`, `\include`, `\subfile`, `\import` are followed (not
inside a float, as texcount); texcount's package rules for the packages it
knows apply. `packages/app/test/project-tools/word-count.test.ts` runs
`/Library/TeX/texbin/texcount -merge` (a test tool only; the app never runs
it) on every document under `corpus/` and finds the same counts in each.
Inputs outside the project (a full path in `\input`, a `../` name, a link
out) are counted as the documents read them, under the outside rule (§3):
by default; with `outsideFiles: ask` only under the project's grants. Main
reads them for the count (`projectTools.readInput`: read only, at most
8 MB, outside the project only a TeX source by its name, `.tex`, `.sty`,
`.bbl`…); one it refuses is not counted, and the table says which and why
("Some inputs were not counted: …"). Never a question.

**Notes** (View → Notes, ⇧⌘D; the side bar's fifth tab): the notes left in
the document's files, the main file and everything it brings in (`\input`,
`\include`, `\subfile`, the import package's commands; also inside a float,
unlike the word count), open files as they are in the editor. A note is a
comment whose first word is a tag (`TODO`, `FIXME`, `FIX`, `XXX` by
default) followed by a colon in any case, `TODO(kim):` included, or written
in capitals and followed by a blank or the line's end (the "word and a colon"
of the wrap's tag lines, docs/09 §3.2, with the tags named); or a note
command (`\todo`, `\missingfigure` by default) with its options (`*`,
`[…]`, `<…>`, one line break allowed before the argument), in the text or
in a comment (`% \rec{…}`), but not in a comment that starts with a tag
(it is that tag's note). The text shown is the first line of the first
braced argument, or the rest of the tag's comment, blanks collapsed, at
most 300 characters. Not notes: `\%`, `\verb`, the inside of `verbatim`,
`Verbatim` and its kin, `lstlisting`, `minted`, `comment`, `filecontents`,
`luacode`, `tcblisting`; a command being defined (`\newcommand{\todo}…`,
`\def\todo`, `\let\todo`, or within a definition's body: `#1` on the
line). The list is grouped by file in the order the document reads them,
each row its line, its tag or command and its text; a click or Return opens
the file at the note with the tag selected, arrows move between rows;
buttons above it show one tag or command alone, with their counts; the
summary says how many notes in how many files, and the tab's tooltip how
many. The scan (`shared/notes.ts`, a pure function) runs in the tools Web
Worker 400 ms after typing pauses (250 ms after files change on disk, at
once on a change of main file, settings or project file); the texts are the
editor's buffers and the word count's disk reads (`word-count-view.ts`
`textOf`), the same outside rule; names not yet read come back as `wanted`
and are read for the next round (at most 8 rounds, 2,000 files, 2,000 rows
shown). The tags and commands are each person's (`notes.tags`,
`notes.commands`, strings of names separated by commas or blanks, at most
500 characters, empty for none) plus the project's `[notes] tags` and
`[notes] commands` lists in `.texforge.toml` (docs/01), which add to them.

**Rename Label or Citation Key…** (Edit menu, after Find in Project; F2,
free on every platform; 2026-12-21; `renderer/project-tools/rename.ts`, the
registry entry in `shared/commands/rename.ts`). It renames the label or
citation key at the cursor everywhere, in a modal dialog with a preview.
Places come from `editor/src/key-sites.ts`, the scanner that the reference
previews use too (docs/09 §7). For a label, the places are its definitions
(`\label`, `\zlabel`, `label=` in the options of `lstlisting`, `tcolorbox`,
`tcblisting`, `\lstinputlisting`, `\tcbox`) and every reference command of
LaTeX, hyperref, varioref, cleveref, zref and prettyref. For a citation key,
they are every citation command (those with `cite` in the name, `\nocite`,
multicite groups, volcite's keys, `\bibentry`), `\bibitem`, and, in a
`.bib` file, an entry's key and `crossref`, `xref`, `xdata`, `related`,
`entryset`, `ids`. Keys in lists, after optional arguments, in starred
forms, and across a line or a comment are found. Keys in comments
(`%`, the `comment` environment) are renamed and counted apart, while keys in
`\verb` and verbatim environments are not.

The candidate files come from one Find in Project search for the key between
delimiters (a regular expression), with open buffers as they stand. Only TeX
sources and `.bib` files are kept, and the scanner confirms each place, so a
key in running text is never changed. The `.bib` files outside the project
come from main (§3). The new name is checked as it is typed: characters a
key cannot have (`keyProblem`), and a collision. A definition of the new name
in the project or in an outside bibliography refuses it, saying where. A
name only referred to, or defined in a comment, is a warning. Open files
change through `replaceIn` (one undo step, `replace.project`, so hard wrap
refills nothing). Closed files change through `projectTools.replace` with
the places given (`only`), so a place that moved is left alone and counted,
and outside `.bib` files through main (§3). Closed and outside files get an
Undo in the dialog. A `.bib` outside the project is unticked by default; one
inside is ticked. Not handled: CSL JSON or YAML data files, and apacite's
`<…>` arguments. The command is in the Edit menu, the palette, on F2 and in
the editor's context menu: a right click on a key (`keySiteAt`, the same
reading) offers **Rename Label ‘key’…** or **Rename Citation Key ‘key’…**;
choosing it puts the cursor on the clicked key and runs `edit.rename-key`
(see "The editor's context menu" below). Unit:
`editor/test/key-sites.test.ts`, `app/test/rename-main.test.ts`; e2e
`rename` (a label from the menu, a key with F2, an outside `.bib` ticked,
Undo; the pages are the same after each step).

**The editor's context menu** (2026-12-22). One path for the editor's right
click: `editor/src/context-menu.ts` `contextTargetAt` says what is under the
pointer (a package or a class name by `packageAt`, which says which from the
command, else a label or citation key by key-sites' `keySiteAt`, the file's
name deciding TeX or `.bib`), and
`editorContextMenu` hands it to `EditorHost.contextMenu` with a `place()`
that puts the cursor on the clicked key (refused if the text changed). The
shell sends `editor:menu` with the kind and the key only; main
(`main/editor-menu.ts`) checks them (a package name by texdist's
`PACKAGE_NAME`; a key of at most 200 characters, one line, no control
characters), shows one native menu (**Show Documentation for ‘name’** and
**Open ‘name.sty’ (Read-Only)**, `.cls` for a class; or **Rename Label
‘key’…** / **Rename Citation Key ‘key’…**; then Cut, Copy, Paste as roles)
and answers `docs`, `source`, `rename` or null. The window does the choice:
`docs:open` for the documentation, `shell.openInstallationFile` (§5h,
`tex-files:open` with the file's name, confined to the installation's trees)
for Open, `place()` then the registry command `edit.rename-key` for Rename.
No path is sent and main reads nothing for the menu itself. Nothing recognised: the event is left alone (no menu, as
before). The spelling menu on a misspelt word stays its own
(`assist/spelling.ts`, its handler earlier in the extensions; keys and
package lists are never checked, so the two never meet). Headless, a seam
(`texforgeEditorMenuSeam`) picks an item by its label. Unit:
`editor/test/context-menu.test.ts`, `app/test/editor-menu.test.ts`; e2e
`context-menu` (\ref and a citation open Rename on their key, a `.bib`
entry's key too, a package name its documentation and its `.sty` from a
made-up TEXMFHOME in a read-only tab, a misspelt word the spelling menu,
plain text none).

### 5e. Opening a project again

As built (2026-12-19). A project opens as it was left, from Open Folder,
Open Recent or at launch; there is no setting to turn it off (nothing found
that someone would want to lose, and nothing of it is written in the
project).

**The window as it was left** (`renderer/session-view.ts`, main's
`project-tools/view-state.ts`). Per project, in `project-view.json` under
`session` beside the preview's zoom, spread, strip and lock (§5d,
`docs/08-preview.md`): the tabs in their order, each with its anchor and head
as line and column and the line at the top of its view (`{line, offset}` in
pixels: `packages/editor/src/places.ts`, the pane's `places` and `setPlace`);
the tab in front; the preview's place as the page at its top and the view's
top left on it in points, to 0.01 pt (`ViewerController.place`,
`restorePlace`); the file list's open folders. Kept 600 ms after a change (a tab, the cursor, a
scroll in either pane, a folder), when the window loses focus and when it
closes, never twice the same; each request names its project root and main
drops one for a project the window no longer has. Main checks what it is
given and what it reads (`sanitizeSessionView`: relative paths inside the
project, at most 64 tabs and 500 folders, numbers in range) and, when it is
asked for the view, leaves out the tabs of files that are gone or no longer
reachable under the link policy (`existingSessionView`). The window opens
the remaining tabs in their order without showing them (so no document is
switched to on the way), puts back each place, clamped to the text as it is
now (a line past the end is the last line, a column past its end the end,
never between the halves of a surrogate pair), shows the tab that was in
front, and opens the main file only if no tab could be opened; a tab that
cannot be read is dropped without a word. The document on screen is main's
remembered one (`settings.projectMain`, §4), unless `.texforge.toml` names a
main file; the front tab then chooses as ever (`#considerDocument`). The
preview's place is put back by the project tools after the zoom, and kept
wanted, while the pages below it are too few to bring it to the top, until
they come or the user moves the view. It is put back across as well as down,
with the horizontal lock on too (since 2026-12-22; before, a locked preview
came back at the left edge): the point of the page at the view's left edge
is the same, so the same pane at the same zoom shows the same picture to the
pixel, and a pane of another width keeps the page's left edge where it was.
The place is first put back on the last session's pages; the new run's
pages replace them without moving it (`e2e:preview-restore`). The zoom is
kept to 1/10000 of a scale, 400 ms after it changes and at once as the
window closes (before, a zoom changed in the last 400 ms, or longer in a
hidden window whose timers are slowed, was lost).

**The last session's pages** (`renderer/last-pages.ts`, `main/last-pages.ts`).
A project is typeset from the beginning when it opens; until its pages come
the preview shows the pages its last session settled on. After a run of the
shown document settles, its session's compacted messages
(`DocumentState.replay`) are filtered to the shared objects and the newest
page of each index (`keptPages`), epochs from 0, between an `invalidated`
with the page count and one at the next epoch that marks them all stale.
Sent to main 1.5 s after the first settled run, then at most every 20 s, and
when the window closes, only when the pages changed; main writes them
(magic, a JSON header with the document, the main file, engine and build
settings and a SHA-256, then the byte arrays) to
`<userData>/last-pages/<hash of the project key>.pages`, mode 0600, through a
temporary file, and holds the quit for up to 3 s while a write is under way.
Bounds: 64 MiB a project (more, and nothing is kept for it), 256 MiB in all
(the files written least recently go first). On opening, they are shown only
for the same main file, engine and build settings (`sameDocument`), and only
into panes that have been given nothing (`DocumentSessions.preload`): the
session's epochs are shifted past them, so each page replaces its old one as
it comes, keeping its bitmap when the page is drawn the same (the preview's
`samePageOutput`). A damaged or unreadable file is removed and nothing is
shown. A label, *From the last session*, sits over the preview while one of
those pages is in view (`LastSessionMark`); another document shown, or the
project changed, clears it. No bitmap is kept for them: they are page
messages, drawn by the viewer like any other.

Typeset state across launches is the core's saved typesetting
(`06-checkpoints.md` §7): `<data>/typeset-cache`, read back when a document
opens again, so its pages are live at once and replace the last session's
before they are noticed. The user's settings `savedTypesetting.enabled` (on)
and `savedTypesetting.sizeLimitMB` (2048) reach the core by the control
message `saved-typesetting`, sent as the core starts and when they change
(`CoreHost.savedTypesettingChanged`); off stops every session's saving at
once. Settings → Saved Typesetting shows what it takes (main reads the folder)
and **Clear** (`clear-saved-typesetting`; the core drops saves in progress and
empties the folder). Quitting is held (`main/quit-hold.ts`, which the last
pages' write uses as well) until the core answers `flush`: every session
closed, each saving as it closes; 5 s at most, then the core is stopped on
`quit`.

Not kept: undo history; unsaved text (the window asks before it closes).

### 5f. The bibliography for a submission

As built (code in `packages/app/src/renderer/bib-tools.ts`,
`main/bib-tools.ts`, the pure parts in `shared/bib-cited.ts`,
`shared/bib-extract.ts` and `shared/bib-inline.ts`; registry entries in
`shared/commands/bibliography.ts`). Three commands in the Project menu, a
section of their own before Project Settings…, with no keys (Keyboard
Shortcuts… gives them one). They work from the latest finished run: the
window asks the session for its bibliography files, object `-6` of a
`resource` request (`03-session-protocol.md` §3, "The bibliography's files":
the `.aux` files, `.bcf` and `.bbl` of the generation, which live only in the
session's memory, the program they call for, and whether the `.bbl` is up to
date). While the session is typesetting the command waits for a settled
status (a notice says so; three minutes at most).

**Extract Cited References…** The cited keys and the data files named, from
the program's record (`\citation`/`\bibdata` in the job's `.aux` and the
`.aux` files it `\@input`s; `<bcf:citekey>`/`<bcf:datasource>` in the `.bcf`,
every refsection; `id={…}` of `\csl@aux@cite` and `\csl@aux@data`; `*` for
`\nocite{*}`), go to main (`bib-tools:extract`), which resolves each data
file as the bibliography panel does (`assist/bib-service.ts`: beside the main
file, then the project root, full and `~` paths, under the outside rule),
reads it as bytes (one character per byte, so no encoding is assumed and none
is changed), and makes the new file: every cited entry copied verbatim (from
its `@` to its closing delimiter), with the entries it names through
`crossref`, `xref`, `xdata`, `related` and `entryset`, transitively; the
`@string` definitions those entries and every `@preamble` use, through other
strings too; every `@preamble`; in the files' order (the `\bibdata` order,
then source order), which keeps a cross-referenced entry after the entries
that name it and a string before its use. Keys are matched without regard to
case and the first entry of a key wins, as in BibTeX; biblatex's `ids` aliases
are honoured. The scanner follows bibtex.web's grammar (braces, quotes,
numbers, `#`, parentheses as delimiters, `@comment` skipped); an entry it
cannot read is skipped and reported with its line. Main then asks where to
save (`prompt.ts` purpose `extract-bib`; default the main file's folder,
`<bib>-cited.bib` for one data file, else `<job>-cited.bib`), refuses a path
that is one of the files read, and writes. The notice reports the entries,
strings and preamble written, cited keys with no entry, linked entries
missing, files not read, data sources that are not `.bib` files (biblatexml,
remote, globbed), and skipped entries. The document is not changed. For
BibTeX and a file inside the project, the notice offers *Use in
\bibliography*: the one active `\bibliography{…}` line's argument becomes the
new file's name relative to the main file's folder, one undo step.

**Inline Bibliography from .bbl**, **Remove Inlined Bibliography.** Only for
BibTeX, and only with an up-to-date `.bbl` (`current`, below). The document's
files are the main file and the text files of the latest `structure.inputs`,
as the editor has them (a file not open is read, and opened without being
shown when it is edited). The place is the one line with `\bibliography` in
force (more than one, or more after it on its line, is refused); without
one, a single line that is a comment naming `\bibliography`. The line gets a
`%` before `\bibliography` and ` % TeXforge: inlined below` at its end (a
commented line is left as it is), and the `.bbl`, decoded in the file's
encoding, goes on the next lines between `% >>> TeXforge: inlined
bibliography, from <job>.bbl` (and a line saying how to take it out) and
`% <<< TeXforge: end of inlined bibliography`. Removing takes out every such
block and gives the line back to the byte. Edits are made through the editor
(user event `input.bibliography`, not typing, so the hard wrap refills
nothing), one undo step per file. `\bibliographystyle` is left in force on
purpose: it only writes `\bibstyle` into the `.aux`, which runs nothing
without `\bibdata`, but LaTeX reads the `.aux` at `\begin{document}` and natbib
defines `\bibstyle` to set the citation punctuation (`\bibstyle@plainnat`:
`\bibpunct{[}{]}{,}{a}{,}{,}`), as do apacite, jurabib, gbt7714 and classes
such as acmart; commented out, the citations would change on the next run.
The inlined document typesets to the same pages (the e2e suite
`test/smoke/bib-tools.e2e.ts` compares exported PDFs pixel by pixel, with
every `.bib` file taken away).

Refused, with the reason: a run not finished or failed; biblatex (its `.bbl`
is `\entry … \endentry` data read by biblatex, tied to its version: a
submission ships the `.bbl` file); citation-style-language (it reads the
`.bbl` at `\begin{document}` into a property list for the citations as well
as the bibliography, `\__csl_load_bbl:`, and under LuaLaTeX uses no `.bbl`;
pasting it at `\printbibliography` cannot work); no `\bibdata`; no `.bbl`;
a `.bbl` that is not current.

**Up to date.** The rerun loop (`generation/rerun.ts`) records which tool
wrote each generated file and the fingerprint of the inputs it ran on
(`#made`, kept in its save with the fingerprints). A tool reports the files
it wrote unchanged (`ToolResult.unchanged`: biblify leaves an output that is
the same as before out of `outputs`), which stay its own; a `.bbl` BibTeX
could not remake (a `.bib` or `.bst` it could not find: the older `.bbl` is
kept, as latexmk does) is in neither, so it keeps the earlier fingerprint.
`outputState(path)` is current when the tool's fingerprint on the generation
now equals the one it last ran on and the one that wrote the file. The
session adds that it has settled in this epoch with nothing waiting.

### 5g. Package documentation

What `texdoc` does, in TeXforge's windows (2026-12-22). The lookup is
texdist's (docs/10 §9); this is the app's side: `shared/docs-api.ts`,
`main/package-docs.ts` (`PackageDocsManager`), `preload/docs-preload.ts`,
`src/docs/` (the window's page), `editor/src/package-docs.ts` (the name at the
cursor).

**Asking.** Help → Package Documentation… (`help.package-docs`, run in
main, no project needed) brings the last documentation window forward with
its field focused, or opens one. Help → Documentation for Package at
Cursor (`help.package-docs-at-cursor`, run in the window) takes the name the
cursor is on in `\usepackage`, `\RequirePackage`, `\documentclass`,
`\LoadClass`, their `WithOptions` forms and `\PassOptionsToPackage`/`Class`
(`packageAt`: the name under the cursor in a list, else the only one) and
asks main (`docs:open`); with none, it opens the field. A right click on such
a name goes through the editor's context menu (§5d: `editor:menu`, main's
native menu **Show Documentation for ‘name’**, Cut, Copy, Paste; then
`docs:open`).
No hover: the editor has none on package names. No key by default.

**The window.** One per package shown, reused when asked again; sandboxed,
context-isolated, `docs.html` from `texforge://app` under the app's CSP, its
own preload (`window.docs`: state, lookup, names, load, ctan, link), no
session. A PDF is shown by the preview's viewer (`@texforge/preview/pane`,
MuPDF in its raster workers, no scripts): main reads the file and its page
boxes (core's `pdfPages`, without digests, in a worker thread of main,
`docs-worker.ts`: pgfmanual's 1,300 pages take about 0.4 s, which on main's
own thread held up every window; the worker has a heap of at most 1 GB and
each file 30 s, past which it is stopped, the file is said not to be
readable, and a new worker reads the next; only a worker that cannot start
at all sends the reading back to main's thread) and the page gives the viewer one
`pdf-file` page per page, all sharing one bytes object, which the workers
receive once (`file`/`forget-file`, docs/08). Find, zoom and the page box
are the viewer's; the View menu's zoom and find reach the window when it is in
front (`menu.ts` asks `docsCommand` first). The Follow button is hidden: there
is no source. Several files: a menu, the best first; a README or `.txt` is
shown as text (2 MB at most; a PDF 256 MB).

**Security.** The project window's API gains `docs.open(name)` and
`docs.menu(name)` and nothing else; the documentation channels answer only
frames at `texforge://app/docs.html` in one of the manager's windows. A
window names a package and an index into main's own answer, never a path;
main re-looks the name up, then reads only a regular file whose real path is
inside a doc folder (`insideFolders`), read-only. A link in a manual goes
through `link` (`externalUrl`, then asked, as in the preview). Nothing is
fetched: when the documentation is not installed the window says so
(`missingWords`: TeX Live's `tlmgr option docfiles 1`, then `tlmgr install
--reinstall <package>`; MiKTeX Console; a TeX distribution for the built-in
tree) and offers **Open the Package's Page on CTAN**, which opens
`https://ctan.org/pkg/<name>` in the browser on the click, as the help's web
links do. `TEXFORGE_DOC_TREE` names a TeX Live root for tests; the packaged
app removes it (`packaged-resources.ts`).

### 5h. Files of the TeX installation, read-only

The owner's decision (2026-12-22): the editor may open the TeX
installation's files in a read-only tab. `shared/tex-files-api.ts`,
`main/tex-files.ts` (`TexFilesManager`), the pane's read-only tabs
(`editor/src/pane.ts` `openReadOnly`, `setup.ts` `readOnlyExtensions`,
`tabs.ts`), `renderer/tex-file-picker.ts`, `shell.ts` `openInstallationFile`.

**Where they open from.** A Metafont character made in a tree file (TeX
Live's `romanu.mf` for `cmr10`): the page click and its Outline entry open
that file at the `beginchar` (`inverse`'s and the outline's `elsewhere`,
docs/21 §5). A Problems row whose place is in a tree file
(`Diagnostic.treeFile`: the core's `diagnosticOf` for an engine path
`/t/<n>/…`, the graphics session's `/job/t/…`) shows the file's name and line
and opens it there. File → Open TeX Installation File… (`file.open-tex-file`,
a registry command run in the window; no key): a field over the window, as the
command palette's, completing package and class names (`.sty`, `.cls`) from
the installation's file list, other files once the prefix has a dot; Return
opens the row chosen or the name as typed (`amsmath` tries `.sty`, `.cls`,
`.tex`). Other code calls `shell.openInstallationFile(what, line?)` (`what`: a
name, or a path in a tree when it has a `/`); the editor's own commands reach
it through `EditorHost.openInstallationFile` (forwarded by `wrapEditorHost`).

**The tab.** A lock before the name, the name in italics, the tooltip and the
header say *Read-only · TeX Live: fonts/source/public/cm/romanu.mf* (the tree's
label: TeX Live, texmf-local, TEXMFHOME, MiKTeX, TeX tree). Coloured and
folded as its language (`.sty`/`.cls`/`.tex` as LaTeX, `.mf` Metafont, `.mp`
MetaPost, `.bib` BibTeX), with line numbers, Find, Go to Line, selection and
copying; its state is `EditorState.readOnly` and a change filter refuses every
change, whoever makes it. It is none of the pane's buffers: `active` is null
while it is shown, and `tabs()`, `buffers()`, `places()`, the session's
`files`/`view` messages, saving, autosave, the watcher's reload offers,
completion's index, spelling, ChkTeX, Find in Project, the file list, Rename,
change marks and the choice of the document never see it. Insert, cite and
rewrap do nothing there. File → Save is disabled while one is in front (the
window tells main, `tex-files:shown`); File → Save As… makes an editable copy
(the panel starts in the project's folder; the copy's tab replaces the
read-only one, or the copy opens in its own window outside the project). It closes as any tab (close button,
middle click, Delete, ⌘W; read-only tabs count as tabs for ⌘W's last-tab
rule). It is not restored when the project is opened again: it is a
reference, not part of the project, and reopening reads nothing of the TeX
trees.

**Security.** The window's API gains `texFiles.open(request)`,
`texFiles.complete(prefix)` and `texFiles.shown(flag)`, answered only for
project windows (`fromSender`). A request is a file name
(`TEX_FILE_NAME`, no folders) or a path inside a tree (`isTreePath`: relative,
no empty, `.`/`..` or dot-first part, no backslash, colon or control
character); never a path on the computer. Main resolves a name in the trees'
file list (`InstallationIndex`: each tree's `ls-R`, walked when it has none;
not `doc/` nor the fonts' binary folders), as kpsewhich would (the first tree
in TEXMF order, TeX's folders for that kind of file first), and a tree path by
trying each tree in order. It then reads only a regular file whose real path
(links followed) is inside one of the trees' real paths, opened with
`O_NOFOLLOW | O_NONBLOCK` and checked on the handle (a FIFO cannot hold the
read), at most 8 MB, text only (no NUL in the first 8 KiB unless UTF-16). The
trees: those texdist finds without running anything (`findTexLive`) — TeX
Live's TEXMFDIST/TEXMFMAIN, TEXMFLOCAL, other TEXMF trees, and TEXMFHOME when
it exists and TEXMF names it; MiKTeX's installation and TEXMF roots, not its
config and data roots; or the settings' tree. Not TEXMFSYSVAR,
TEXMFSYSCONFIG, the user's TEXMFVAR/TEXMFCONFIG, TeXforge's per-user tree,
nor anything else in the home folder. Nothing is written. Tests use a made-up
tree as TEXMFHOME (kpathsea's own variable; nothing for the packaged app to
remove).

### 5i. Picture windows (the TikZ editor, stages 3 to 5)

The window of docs/22 §3 (2026-12-22): one `tikzpicture` of the paper,
typeset by a picture session (core `picture/`, docs/22 §3.3), beside its
source. `shared/picture-api.ts` (channels, the requests' checks, the keys),
`main/picture-window.ts` (`PictureWindows`), `preload/picture-preload.ts`,
`src/picture/` (the page: `main.ts`, the pure `model.ts`, `hands.ts` and `draw.ts`,
`style-panel.ts` and `dom.ts`, `picture.css`),
`renderer/picture-links.ts` (the project window's side),
`editor/src/picture-link.ts` (the link in the main editor).

**Opening.** Edit → Edit Picture (`edit.picture`, run in the window, ⌥⌘O)
asks the editor for the picture at the cursor (`pictureAtCursor`: the
`tikzpicture` around it by `packages/tikz` `pictureAt`; inline `\tikz`,
library environments, pictures in a definition and unclosed ones refused in
words), links its range in the buffer (a `StateField`, mapped through every
change, an insertion at either end outside, tinted) and sends main
`picture:open` with the link's number, the file, the shown document's slot,
the buffer's version and the picture's byte range, its text, line and
`\label`. Main brings forward the window of that link if there is one,
else makes one.

**The window.** Sandboxed, context-isolated, `picture.html` from
`texforge://app` under the app's CSP, its own preload (`window.picture`:
state, ready, apply, pending, close, onApplyAndClose, onKey); not a child
window, bounds remembered for the run and cascaded, closed (destroyed, not
asked) with its project window. When the page is ready main asks the core
host for a picture session (`connectPicture`) and hands the page its port
(the `core-port` message, as the project window's). The canvas is the
preview's viewer (`@texforge/preview/pane`, its toolbar hidden, one raster
worker) fed the session's `page`, `resources` and `invalidated`; the page
answers only the viewer's `resource` requests. The outlines are an SVG
in the viewer's page element, in page points (`model.ts canvasTransform`).
The source pane is CodeMirror in a shadow root (adopted style sheets, the
CSP allows no `<style>`). The application menu stays the project windows':
main takes ⌘S (Apply), ⌘Return (Apply and Close), ⌘W (Close), ⌘=/⌘−/⌘0,
and ⌘Z/⇧⌘Z (the source pane's Undo and Redo, wherever the focus is) in
`before-input-event`, before the menu (`pictureKey`); the Edit menu's other
roles (Copy, …) act on the page as on any.

**Hands (stage 4, docs/22 §8 "Stage 4, as built").** All in the page; no
new channel. Handles, drags, nudges and the Inspector edit the source
pane's text through `packages/tikz`'s edit functions, one CodeMirror
transaction each; the canvas follows through the ordinary candidates,
sent one at a time while dragging (the newest next). Apply is unchanged:
whatever was dragged is in the text it sends.

**Drawing (stage 5, docs/22 §8 "Stage 5, as built").** Also in the page:
the tools (`draw.ts`: the statements, snapping, edges to nodes, align and
distribute), the style panel (`style-panel.ts` over `packages/tikz`
`style.ts`), Arrange (`packages/tikz` `arrange.ts`), a node's text in
place. Main takes ⌘D, ⌘G, ⇧⌘G, ⌘], ⌘[, ⇧⌘] and ⇧⌘[ for the window too
(`pictureKey`; ⌘] and ⌘[ indent in the source pane when it has the focus).

**A new picture.** Insert → Picture… (`insert.picture`) adds
`\usepackage{tikz}` to the main file's preamble if no package that loads
TikZ is there (`usepackageChange`), and asks the editor for an empty link
at the cursor (`newPictureAtCursor`: refused in a picture or the preamble);
`picture:open` carries an empty range and empty text (`checkOpenRequest`
allows `from === to` only so), and the window's state has `fresh`. The
page starts from `\begin{tikzpicture}\n\end{tikzpicture}` and draws on a
surface of its own until TeX draws something. Its Apply carries `wrap
{figure, caption, label}` (main checks it: `checkApplyExtra`), and the
editor puts the text on lines of its own at the place, in a `figure` when
asked (`newPictureBlock`). The core's link is empty too (`mapPoint`): the
insertion at its place fills it, and the link becomes the
`tikzpicture` inside (`pictureIn`).

**Libraries.** The page sends with Apply the TikZ libraries the text needs
that its base did not (`librariesNeeded`, of the fixed list
`TIKZ_LIBRARIES`; checked by `checkLibraries`). The project window adds the
missing ones to the main file's preamble (`usetikzlibraryChange`): in the
same transaction as the picture when the picture is in the main file,
else as an outside edit of its own in the main file, opened first if it is
not. The picture session loads those the candidate needs and the main
file's preamble lacks in the job's first line, at `\begin{document}`
(`librariesLine`; a `\usetikzlibrary` in the body would fail in vertical
mode); the job then differs from its start, so it does not open from the
paper's checkpoint until Apply has added them.

**Save as Figure File…** The page sends a name, its text, base and
libraries (`picture-window:figure`); main checks the name
(`checkFigureName`: one path component, no `..`) and relays
`picture-figure`; the project window writes `figures/<name>.tex` through
`api.fs.write` with no expected version (the project write path: inside
the project, a file that exists refused, folders made), then applies
`\input{figures/<name>}` in the picture's place as an ordinary Apply.
Main closes the window when it succeeds.

**Apply.** The page sends its text and its base (`picture-window:apply`);
main checks both (strings, 1 MiB at most) and sends the parent window
`picture-apply {nonce, link, base, text}`; the editor makes one transaction
(`pictureApplySpec`: the link's range must hold the base, else it is
refused in words; history isolated, user event `input.picture`, which hard
wrap leaves alone) through its own edit path, so the session gets it as
any typing; the window answers `picture:applied(nonce, result)`, which main
takes only from the window the nonce went to (10 s, else "did not answer").
Closing the picture window tells the parent (`picture-closed`), which drops
the link.

**Sessions.** The core gets `connect-picture {id, parent, file}`: a
`Connection` that takes only `picture-open`, `picture-text`, `picture-view`
and `resource`, refuses a `picture-open` of any file but `file`, and makes a
`PictureSession` from the parent connection's TeX session once it has one
(`session-factory.ts pictureFactory`; a parent that is a graphics session
fails in words). The core host keys it `picture:n`, connects it after its
parent's, again when the parent's slot reconnects or the core restarts, and
drops it with its window, or with the project window. A picture session
counts in the memory budget as shown (it is never let go while its window is
open).

### 5j. An AI assistant in the window (MCP stage B)

Design and security: docs/23 §8. Main: `main/assistant/server.ts`
(`AssistantServer`: the socket, or on Windows a named pipe of a fresh
random name, while `assistant.mcp` and `assistant.connect` are on
(`assistantConnects`; `assistant.mcp` off turns the MCP server off too,
docs/23 §3a); the handshake, the project
message, the project's question, checking requests; Disconnect forgetting
the answer), `auth.ts` (the mutual HMAC-SHA256 challenge-response on a key
only the user's account can read, fixed lengths, the failure limit),
`grants.ts` (the answers, `assistant-grants.json`), `socket.ts` (the
endpoint file `<dataDir>/assistant/endpoint.json` with the endpoint and
the key, written atomically and read with the same checks by the MCP
server; the folder's and socket's modes on macOS and Linux, the user's
profile on Windows; a stale socket or file). The window: `renderer/assistant-link.ts`. Editor:
`outside-edit.ts` (`outsideEditSpec`, the flash and the suggestion; the
picture window's Apply goes through it too), `assistant-edit.ts` (resolving
replacements, refusing stale ones), and the pane's `outsideState`,
`applyOutside`, `suggest`, `offsetOfLine`.

IPC (all checked in main against the sender's window):

- `assistant-request` (main → window): a checked op
  (`shared/assistant-api.ts` `LiveOp`) with `nonce` and `review`;
- `assistant:answer(nonce, {ok, result|error})` (window → main): taken only
  from the window the nonce went to; main times out at the request's wait
  plus 15 s;
- `assistant-state {clients}` (main → window): who is connected, for the
  indicator (sent again when the page reloads);
- `assistant:disconnect` (window → main): the indicator's Disconnect; every
  connection to that window gets `bye`, and the project's answer is
  forgotten (asked again next time).

Project Settings has the project's answer as a note in *Programs and
Files* with the action `forget-assistant` (`PROJECT_ACTIONS`); Settings has
the *AI Assistant* section with the note `assistant-status`.

### 5k. Save As…

File → Save As… (⇧⌘S, Ctrl+Shift+S elsewhere; a menu command `save-as`,
which scripts may not run) writes the tab on screen to a file the user names
in main's own save panel (`main/save-as.ts`, `WindowManager.saveAs`, IPC
`fs:save-as`). The window sends the text, its format, which file the tab has
and its open tabs; none of it is a path that is written: the file only says
where the panel starts (beside it, with its name; a read-only tab's copy in
the project's folder) and the tabs only refuse. The panel asks before
replacing a file. The write is atomic, as Save's, through a link to the file
it names; the tab's own file is left as it is on disk, so unsaved changes go
to the new file only (autosave waits meanwhile).

- **In the project:** the tab follows the new file as after a rename (`pane.rename`:
  text, undo history, place, a picture window's link) and is marked saved;
  the session gets the old file back as it is on disk (an `\input` of it
  still reads it: Save As never rewrites sources). If the tab's file was the
  document typeset (or the graphics file drawn), the new one is chosen first
  (`#chooseDocument`, `#showGraphics`), so it is typeset from its own session
  under its own job name, and main remembers it (`project.showDocument`). The
  old document's session is kept as any other's.
- **Outside the project:** main opens the new file as File → Open File… does
  (`openFile`: the window whose project holds it, else its folder's project in
  a new window); the original window keeps its tab on the old file, its
  unsaved changes taken back with one undoable reload, so that no autosave
  writes them into the old file.
- **A read-only tab** of the TeX installation (§5h): the copy's tab, editable,
  replaces it; the session is told of the new file (a package in the project
  comes before the installation's). The installation's own file is refused.
- **Refused, nothing written:** a name open in another tab of the window
  (close it first: the safer choice, since the tab following the new name
  would replace that buffer); a folder; a broken link; a link out of a
  project whose links are confined (`outsideFiles = "ask"`). A file open in
  another window is not refused: that window's watcher reloads a clean tab
  and asks about unsaved changes, as for any program's change. The tab's own
  file chosen is a plain Save.
- **Open Recent:** the new file's project goes to the top.

## 6. Licences

| Component | Licence |
| --- | --- |
| pdfTeX, LuaTeX, the web2c library | GPL-2.0-or-later |
| kpathsea | LGPL-2.1-or-later |
| xpdf (in pdfTeX, for PDF inclusion) | GPL-2.0-only or GPL-3.0-only |
| Lua | MIT |
| **MuPDF** | **AGPL-3.0-or-later** |
| CodeMirror 6, Electron, the npm dependencies | MIT, BSD, Apache-2.0 |
| Material Icon Theme's file icons (the side bar; `packages/app/vendor/material-icons/LICENSE`) | MIT |
| The file-icon lookup and table, from the owner's Clew | GPL-3.0-or-later |
| VS Code colour themes: the conversion, the Marketplace query and the Themes part's behaviour, adapted from Hermes Agent's desktop app (Nous Research; the notice is in each file's header) | MIT |
| The TeX tree | per package: LPPL, GPL, OFL, public domain, others |

The owner chose an open-source, GPL-compatible licence. With MuPDF linked
into the application, the combined work must be offered under
**AGPL-3.0-or-later**, which the GPL-2.0-or-later engines permit. TeXforge's
own source can carry `AGPL-3.0-or-later` directly.

*If AGPL is not wanted*, swap the renderer for PDFium (BSD-3-Clause) behind
the same interface, and the application can be GPL-3.0-or-later. The owner
has built PDFium to wasm before. This is the one decision in the design that
the owner should confirm before a public release; nothing built before then
depends on it.

Obligations either way:

- ship the licence texts (`LICENSES/`, and an *About → Licences* panel);
- offer the complete corresponding source of the engines as built: the
  pinned TeX Live source, TeXforge's patches, glue and build scripts. All are
  in this repository or named by `engines/SOURCES.lock`;
- keep the engines' modifications documented, which the numbered patches do;
- TeX packages are redistributed unmodified from TeX Live, as TeX Live
  itself does.

## 7. Packaging

`electron-builder`.

| System | Targets |
| --- | --- |
| macOS | `dmg` and `zip`, arm64 and x64, hardened runtime, notarised |
| Windows | NSIS installer, x64 and arm64, signed |
| Linux | AppImage and `deb`, x64 and arm64 |

The engines, tools and MuPDF are WebAssembly and identical everywhere; there
is no native code of TeXforge's own to compile per platform.

**The built-in tree** is about 90 MB. It ships inside the installer by
default, as files outside the `asar` archive so that they can be read
directly. A "small" installer without it, for machines that have TeX Live,
is a later nicety.

**Auto-update** through `electron-updater`, with the releases hosted where
the owner chooses.

As built (packaging, stages 1 and 2; `handover/packaging.md`):

- **macOS, Apple silicon only** for now, as the owner's Clew builds: a
  `.app` and a `.dmg` (lzma, `ULMO`), no `zip`, no x64. `npm run package`,
  `package:dmg` (`-- --sign` to sign), `package:dist` (sign, notarise and
  staple the app, build the dmg, sign, notarise and staple it), all from
  `packages/app/packaging/`, following Clew's `scripts/package.js`.
- **What ships:** `app.asar` holds a generated `package.json` and the
  esbuild bundles of `bin/build.ts` (with MuPDF's wasm, the raster worker and
  the file icons), nothing else: no source, map, test or `node_modules`.
  `Contents/Resources` holds `LICENSE`, `NOTICES` and Electron's
  `LICENSES.chromium.html` (§6's `LICENSES/` is these files; the *About*
  panel names them).
- **Entitlements:** `com.apple.security.cs.allow-jit` only, on the app and
  its helpers. Without it the app dies at launch; with it alone, WebAssembly
  runs in the main process, the utility (core) process and the renderer's
  workers under the hardened runtime.
- **The engines ship; the built-in tree does not.** `Contents/Resources/tex/`
  holds pdfTeX and LuaTeX, BibTeX and makeindex (all WebAssembly), texdist's
  `texmf-tl2025.cnf` and their licences, in core's `resourcesIn()` layout.
  When packaged, main points the core at it from `process.resourcesPath`
  and removes every environment override first
  (`src/main/packaged-resources.ts`). The built-in tree (107 MB, 55.5 MiB
  compressed) is left out of this beta, so the machine's TeX Live is
  required; "a small installer without it" is, for now, the only one.
- **Fuses** (release build): RunAsNode, `NODE_OPTIONS`, the inspect
  arguments and file:// extra privileges off; asar integrity and
  app-from-asar-only on. `check.ts` reads them back.
- **`TEXFORGE_MCP=1`** (docs/23 §1) starts the app as its MCP server, for
  whatever process sets it. A process of the user's own account can thus use
  the server's tools: read a project's files, typeset them (reading what a
  document may read, per `outsideFiles`) and get the pages. That adds no
  reading power the account lacks, except where macOS's privacy controls
  (Documents, Desktop, removable volumes) have granted TeXforge folders that
  the other process has not been granted: through TeXforge it reaches those
  without a prompt. It cannot run code by it: the fuses above stay as they are,
  `release-guard.ts` refuses debugging and an unsandboxed start before MCP mode
  begins, and the server's tools write nothing and start no installed program.
- **No auto-update** yet, so no update feed, no `latest-mac.yml`, no
  blockmap. The app only checks for a newer release and opens its page
  (§3, Network). Installing updates itself would need, with Electron's
  `autoUpdater` (Squirrel.Mac) or `electron-updater`: a signed and
  notarised `zip` of the app beside each disk image, published with the
  release, and a feed naming the latest (`latest-mac.yml` with its SHA-512,
  or a JSON feed for Squirrel); then the download in the background, the
  signature's check against the running app's designated requirement, and
  the swap on quit.
- **Windows and Linux** (experimental; `handover/win-linux.md`), built on a
  Mac by `npm run package:win` and `package:linux` (`packaging/other.ts`,
  `package-other.ts`) from the same staging as the Mac's (the same
  `app.asar` and `resources/tex`, the same fuses), and checked by
  `package:check-other` without running them (`check-other.ts`: the bundles,
  the fuses, Electron's version and architecture, `resources/tex`, the
  notices; each artifact unpacked again and compared with the unpacked
  folder byte for byte):

  | System | Artifacts |
  | --- | --- |
  | Windows x64 | NSIS installer (per user, no elevation, `%LOCALAPPDATA%\Programs\TeXforge`) and a zip; **unsigned** (no certificate): SmartScreen warns. The exe's icon and version resources are written by electron-builder's resedit; the asar integrity resource is checked against `app.asar`'s header. No `.tex` association (it would take the default from an installed TeX editor). |
  | Linux x64, arm64 | AppImage, `.deb` (in `/opt/TeXforge`, `/usr/bin/texforge`, an AppArmor profile for user namespaces on Ubuntu 24.04 and later) and `.tar.gz`. The desktop entry offers `text/x-tex`; the window class is `texforge`. Electron does not check asar integrity on Linux. |

  Chromium's sandbox stays on: the AppImage's desktop entry does not pass
  `--no-sandbox`, and a packaged build on Windows or Linux refuses that switch
  (`release-guard.ts`), so an AppImage on a system that refuses user
  namespaces (whose launcher adds the switch) does not start; the `.deb` is
  the package for those systems. Programs installed on the computer (the
  installed biber, `full` shell escape) are refused on Windows (docs/10 §6). Nothing has run on
  a real Windows or Linux system yet.

## 8. The command line

`tf` is the core without a window. It ships inside the application and as an
npm package.

```
tf watch main.tex            typeset, follow changes on disk, print status and diagnostics
tf build main.tex -o out.pdf a clean export
tf fmt [--check] files…      hard wrap (09-editor.md §6)
tf replay script.json        apply an edit script to a project, report timings; used by the tests
tf bench …                   the performance suite
tf doctor                    which tree, which engines, which tools were found
```

`tf watch` with a `--serve` option speaks the session protocol on its
standard streams, so another editor could use TeXforge's core as a live
preview back end.

## 9. Automation

The app is bundled with esbuild (`packages/app/bin/build.ts`): Electron's
Node does not strip TypeScript types, so unlike the rest of the repository
the app is not run from source. Two environment variables serve tests on a
machine someone else is using:

| Variable | Effect |
| --- | --- |
| `TEXFORGE_HEADLESS=1` | no window is ever shown, no Dock icon, no modal prompt (a dirty window closes without asking); quit with the last window |
| `TEXFORGE_USER_DATA=dir` | user settings and caches in `dir`, not the user's own |
| `TEXFORGE_HEADLESS_DIALOGS=1` | (with headless) questions are asked through a test seam instead of being skipped: main calls `globalThis.texforgePromptSeam(purpose, options)` for a button index and `texforgePathSeam(purpose, options)` for a path; without a seam a question gets its cancel button and a file dialog is cancelled (`packages/app/src/main/prompt.ts`) |
| `TEXFORGE_TRACE=file` | the core writes one JSON line per message received and sent, with times, for the keystroke measurement (`packages/app/src/core/trace.ts`) |

They are environment variables rather than switches because Chromium owns
`--headless`. The smoke test (`npm run smoke -w @texforge/app`) drives the
app this way through Playwright's Electron support.
