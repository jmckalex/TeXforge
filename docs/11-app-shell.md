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
  process's parent port, with two messages: `connect` (a window id, the
  project root main has granted that window, and one `MessagePort`) and
  `disconnect`. No document data crosses it.
- **The core enforces the grant.** Each connection may open a session only on
  the root main named in `connect`; an `open` naming any other folder is
  refused with a fatal diagnostic. A renderer therefore cannot point the core
  at a folder the user did not open.
- **The seam.** The core hosts one session per connection behind
  `SessionHost` (`packages/protocol/src/host.ts`): `receive(ClientMessage)`,
  `dispose()`, and an `emit` callback given at creation. The host owns the
  transport, so the same session can run in the app, behind `tf watch
  --serve`, or in a test. Until `@texforge/core` provides its session, a stub
  stands behind the seam (`packages/app/src/core/session-factory.ts` is the
  one line to change).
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
  the exceptions. Writing outside the project is never allowed.
- **PDF content.** The renderer draws PDF objects the engine produced.
  JavaScript in PDFs is not run; MuPDF's build has none. Links open
  externally only after confirmation. (As built, app beta: main asks, in its
  own dialog, showing the address; only `http`, `https` and `mailto` are
  opened at all, `packages/app/src/main/external.ts`.)
- **Updates** are signed, over HTTPS, through the platform's mechanism.
- **Network.** The app makes no connection except: update checks, and package
  downloads after consent. No telemetry.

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
  the project (a link out of it) is refused in either `outsideFiles` mode;
  the write is atomic, re-checks the file's stamp, and keeps the file's
  encoding and line endings (a file with mixed line endings is refused).
  Searching reads only files the side bar lists, in a worker thread of main.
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
- **Running programs (app beta).** One grant per project covers both biber
  and full shell escape. It is kept by main in `shell-escape-grants.json` in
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
- **Settings apply at once (app beta).** `settings.json` is watched; a change
  made by hand or by another window reaches every window without a restart.
  `.texforge.toml` is watched too, and its `[wrap]` table wins over the
  user's own wrap setting, key by key. *View → Wrap* writes the project's
  wrap mode to its `.texforge.toml`, changing that one key.
- **Autosave (app beta):** `editor.autosave` is `off`, `delay` (the default;
  `editor.autosaveDelayMs` after the last change) or `focus` (when the window
  loses focus). Closing a window or quitting with unsaved changes asks
  *Save*, *Cancel* or *Don't Save*.
- **Spelling and typewriter mode:** `editor.spellcheck` (Edit → Spelling →
  Check Spelling While Typing; absent means on on a Mac, off elsewhere, where
  turning it on downloads Chromium's dictionaries, as the item's description
  says) and `editor.typewriter` (View → Typewriter Mode, off by default). Both
  are remembered and apply at once (docs/09 §7).
- **Files changed on disk (app beta).** The project folder is watched. A file
  changed by another program is reloaded if its buffer has no unsaved
  changes, and offered (*Keep Mine* / *Load from Disk*) if it has; the session
  is told the new text either way, as it is of a file deleted or created.
- **The main file (app beta):** `[project] main` in `.texforge.toml`, else
  the file that `% !TEX root` lines in the project point to, else the one
  file with `\documentclass` and `\begin{document}`. If several could be,
  the user is asked once and the answer is remembered for the folder.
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

## 5. The window

- A split of editor and preview; either may be detached into its own window.
- Side bar: files, outline, problems, search.
- Status bar: engine, phase (`typesetting`, `settling`, `settled`), pages,
  the last keystroke-to-page time (in development builds), wrap mode.
- Command palette. Menus native on each platform.
- Themes: light and dark for the interface; the preview has its own choice
  (paper white, or inverted for night work, applied as a filter on the
  bitmaps).

The interface is plain web components or a small framework at the builder's
choice (Solid, Preact or Lit; not a heavy one). The editor and the preview
are the application; the rest is chrome.

As built (M6): plain DOM in TypeScript, no framework. The two panes sit
behind `EditorPane` and `PreviewPane` (`packages/app/src/renderer/panes.ts`:
mount into an element, receive every session message, send through a host);
`panes-config.ts` is the one place that names their implementations: since
the app beta, the CodeMirror editor (`packages/editor`) and the MuPDF viewer
(`packages/preview`); the placeholders are gone. The shell owns the
session's life, saving, the side bar (files, outline, problems) and the status
bar. The side bar's files are a tree of folders, closed until opened (or
until the active file is in one), each row with the icon Clew's explorer
gives its name (`handover/file-icons.md`).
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
  closes; a middle click closes. Open tabs are not kept across launches. To
  the right: the version sent to the session, the wrap in force, the wrap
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
  Save, Save All, Export PDF… (progress, result, *Show in Finder*), Typeset
  from Scratch, Follow Cursor, zoom, Find in each pane, Show in Preview
  (forward search), Rewrap Paragraph, the project's wrap mode, light / dark /
  system appearance (`ui.theme`, applied through the root's `data-theme` and
  `nativeTheme`), About.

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
| \\label | Insert → References | ⌃⌘L |
| \\ref | Insert → References | ⌃⌘R |
| \\eqref | Insert → References |  |
| \\cite | Insert → References | ⌃⌘K |
| \\citep | Insert → References |  |
| \\citet | Insert → References |  |
| \\input… | Insert → Files |  |
| \\include… | Insert → Files |  |
| Command Palette… | Help | ⇧⌘P |
| Keyboard Shortcuts | Help |  |
| Hide Toolbar | View | ⌥⌘T |
| Show Log | Typeset | ⌥⌘L |
| Next Problem | Typeset | ⌘' |
| Previous Problem | Typeset | ⇧⌘' |
| Close Tab | File | ⌘W |
| Next Tab | View | ⇧⌘] |
| Previous Tab | View | ⇧⌘[ |
| Export PDF… | File | ⌥⌘E |
| Tidy Table | Edit | ⌥⌘A |
| Centre Cursor Line | View | ⌃L |
| Typewriter Mode | View |  |
| Check Spelling While Typing | Edit → Spelling |  |
| Find in Project | Edit | ⇧⌘F |
| Fit Width | View | ⌘9 |
| Fit Page | View | ⌘8 |
| Actual Size | View | ⌘0 |
| Two-Page Spread | View |  |
| Two-Page Spread, First Page Alone | View |  |
| Page Thumbnails | View | ⌥⌘P |
| Show Changes from Git | View |  |
| Word Count | Project |  |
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

### 5c. Logs and problems

**Typeset → Show Log** (⌥⌘L, and on the toolbar) opens the Log panel under
the panes: the engine's log, the BibTeX, biber and makeindex logs and the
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
Log* opens the log at the problem. Typeset → Next Problem and Previous
Problem (⌘' and ⇧⌘') go from problem to problem in the source.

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
- **No auto-update** yet, so no update feed, no `latest-mac.yml`, no
  blockmap.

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
