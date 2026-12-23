# 23 — The MCP server: TeXforge for an AI assistant

Stage A, as built: a server the assistant starts itself, over standard input and output, on one
project folder, with a headless session of its own. The assistant edits the files with its own
tools; TeXforge typesets what is on disk and reports back. Stage B (connecting to the open
window) is designed at the end, not built. The user's page is the help's "Using TeXforge with an
AI assistant (MCP)" (`packages/app/src/help/content/13-ai-assistant.md`).

## 1. Running it

- Development: `tf mcp --project <dir> [--user-data <dir>] [--resources <dir>]`
  (`packages/cli`, which loads `@texforge/app/mcp` = `packages/app/src/mcp/index.ts` only for
  this command). `TEXFORGE_DATA_DIR` names the data folder; `TEXFORGE_MCP_APP` (a JSON array)
  the command that starts TeXforge, for `open_in_app`.
- Packaged: `TeXforge.app/Contents/Resources/bin/texforge-mcp --project <dir>`
  (`packaging/bin/texforge-mcp`, staged by `packaging/resources.ts` `stageOneResources`). The
  script runs the app's own binary with `TEXFORGE_MCP=1` and nothing else: the RunAsNode fuse
  stays off. `main/main.ts` sees it before the single-instance lock and calls
  `main/mcp-mode.ts` `startMcpMode`: no window, activation policy `prohibited` (no Dock icon),
  no hardware acceleration, no single-instance lock (an open TeXforge is not disturbed), and
  Chromium's own files (`userData`, `sessionData`) in a temporary folder of its own, removed at
  the end, so that two processes never share Chromium's profile. TeXforge's settings folder is
  read where the app keeps it (`TEXFORGE_USER_DATA` for tests), and the data folder is the
  app's (`coreDataDir`). When the app is ready it imports `out/mcp.mjs` (`mcp/electron.ts`; an
  ES module because MuPDF's has a top-level await, with MuPDF's wasm copied beside it as
  `out/mupdf-wasm.wasm` and given to it by `mcp/mupdf-setup.ts`). The release guards (no
  debugging switches, the sandbox) and `lockResources` apply as to the app.
- It quits when its input closes (`runServer`: stdin `end`/`close`), releasing its sessions
  and its scratch cache.
- Checked by `package:check` (`checkMcpLauncher`: present, executable, sealed in
  `CodeResources`, answers `initialize` and nothing else on stdout, exits 0 when its input
  closes) and `test:packaging` (staged; runs the app's binary with `TEXFORGE_MCP=1` and its
  arguments, through a link too, with `ELECTRON_RUN_AS_NODE` removed).
- With `TEXFORGE_MCP=1` and `--connect <socket>` (an absolute path) the process is no server but a
  relay for the AI side bar: `startMcpMode` keeps it unseen as above, loads no `out/mcp.mjs`,
  reads neither the settings folder nor the data folder, and only passes lines between its
  standard streams and that Unix socket. Claude Code starts it so, from the MCP configuration
  `main/ai/claude-code.ts` gives it, on other systems than a Mac, and on a Mac without
  `/usr/bin/nc`; on a Mac it is otherwise `nc -U <socket>` (`linkToWindow` in
  `main/ai/live-mcp.ts`, docs/24 §5). At the other end the open TeXforge offers the side bar's five
  tools (`live-mcp.ts`, `shared/ai-tools.ts`). The relay quits when either side closes. Checked by
  `packages/app/test/ai-live-mcp.test.ts`, Electron mocked.

## 2. The protocol (`mcp/jsonrpc.ts`, `mcp/server.ts`)

No SDK: JSON-RPC 2.0, one message per line, of our own (about 500 lines with validation).
Both eras of MCP:

- The current revision, `2026-07-28`, stateless: every request carries `_meta` with
  `io.modelcontextprotocol/protocolVersion` and `clientCapabilities`; `server/discover` answers
  the versions, capabilities, instructions and server identity; results carry
  `resultType: "complete"` and the server's identity in `_meta`. An unsupported version is
  `-32022` with the supported list.
- The handshake revisions (`2025-11-25`, `2025-06-18`, `2025-03-26`): `initialize` (the
  client's version echoed if supported, else ours), `notifications/initialized`, then the
  requests; anything but `ping` before `initialize` is refused.
- `ping`, `tools/list` (no pages: a cursor is refused), `tools/call`, `notifications/cancelled`
  (the tool's signal is aborted and no answer is sent).

Strict: a parse error, a batch, a wrong `jsonrpc`, a null or fractional id, params that are not
an object, unknown parameters, a method we do not have, an id already in flight, more than 16
in flight: each a JSON-RPC error. A line over 1 MiB is dropped whole and answered with id
null. Tool arguments are checked against each tool's schema (`mcp/schema.ts`, a validator of
the subset the tools use; `checkSchema` makes sure every string has a bound and every object
forbids other properties); a violation is a tool error (`isError`), which the model can act on.
An answer over 24 MiB is an internal error. Standard output carries the protocol and nothing
else (`claimStdout` sends `console.log` and stray writes to standard error).

## 3. The project and its documents (`mcp/workspace.ts`, `mcp/doc-session.ts`)

One folder, from the command line, by its real path. Every path a tool is given goes through
`paths.ts` `resolveInside(root, rel, { links: 'confine' })`: a climb, an absolute path, and a
symbolic link that leads out are refused, whatever the user's `outsideFiles` (the link policy
is set to `confine` for the process). The listing is the side bar's (`listProjectFiles`).

What the project is allowed is read as the window reads it, never written: `settings.json`
(`outsideFiles`, the lint), `outside-grants.json` (the paths granted for the project), the
programs grant (texdist `FileGrantStore`). `loadProject` gives the main document, the engine
and the build settings; `serverBuild` then takes away what would write into the project or
start a program: figures in memory, full shell escape typeset as restricted, the installed
biber replaced by TeXforge's, `nativePrograms: false`, and says so (`project_info`).

Each document asked about gets a core session of the server's own (`DocSession`: up to three,
the least recently used closed first), with a scratch cache folder of the process (never the
project's `.texforge/`, never the saved typesetting). Before each answer the workspace stats
the project's files (size, time, inode) against what that session was last told and passes
the changed and removed ones to `session.diskChanged`, then waits for the run to settle or
fail (or the tool's time limit). SyncTeX is searched from the `sync` records the session sends
(`sync.forwardSearch`, `sync.inverseSearch`), not the session's own `forward`, whose line
history is the editor's. A page is the session's page output assembled into a one-page PDF
(`@texforge/preview` `assemblePage`, the objects fetched by `resource` requests) and drawn by
MuPDF (`mcp/render.ts`), encoded by `mcp/png.ts`.

`render_snippet`: a session whose main file is a buffer named `texforge-mcp-snippet.tex`
beside the main document (a name the project does not have; never written), holding the
document's preamble, `\pagestyle{empty}` and the snippet. The page's ink is cropped; error
lines are counted in the snippet.

## 4. The tools (`mcp/tools.ts`)

All read; `open_in_app` asks the window to show a file. Caps: 60 000 characters of text, 2 000
lines of a file, 4 MiB files, 4 megapixels and 6 MiB per picture (drawn smaller if need be),
300 dpi, 200 diagnostics, 600 s of waiting; each answer says what it left out.

| Tool | Returns |
| --- | --- |
| `project_info` | folder, main and why, engine and why, documents of their own, build as the server typesets, notes, warnings, the TeX installation |
| `list_files` | path, size, kind (optionally under a folder) |
| `read_file` | numbered lines of a project file, or of a TeX installation file by name (`findInBaseTrees`, as kpsewhich) |
| `typeset` | status (settled, failed, timeout), pages, seconds, errors, warnings, the first errors, what the document needs permission for |
| `diagnostics` | TeX's errors and warnings (file, line, message, help, TeX's context line, `needs`), ChkTeX's hints for a file, the log's tail |
| `page_image` | PNG of a page or a region (points from the top left), with the page's size |
| `source_to_page` | pages and rectangles for a file's line |
| `page_to_source` | file and line for a point |
| `outline` | headings: level, title, page, file, line |
| `labels` | each label: printed number, page, kind, defined at, referenced at; undefined references |
| `citations` | each key: printed label, cited at, its `.bib` entry (file, line, text) or missing |
| `render_snippet` | cropped PNG, errors in snippet lines |
| `package_docs` | the documentation files texdoc would show; a README's text or pages of the PDF manual as text |
| `list_tabs` | the window's tabs for the project: file, shown, unsaved; whether TeXforge is running |
| `open_in_app` | asks TeXforge to show a project file at a line; whether the window then recorded it shown |

`list_tabs` reads `project-view.json`, which the window keeps for reopening the project
(`renderer/session-view.ts`, a moment after each change); its `SessionView` now has `unsaved`
(the tabs with unsaved text, `renderer/shell.ts` `#currentView`). TeXforge is running when
Chromium's `SingletonLock` in the settings folder names a live process on this host.

`open_in_app` starts the app's executable (packaged: the binary itself) with
`--texforge-project=<root> --texforge-open=<file> --texforge-line=<n>`
(`main/open-request.ts`). A running TeXforge receives them through Electron's
`second-instance` and calls `WindowManager.openFile(file, null, { line, root })`: the project's
window (opened if need be, at the root given) gets `reveal-file`, and the shell reveals the
line. A TeXforge not running starts with them and does the same once its windows exist. No
listener of any kind is added; the switches give nothing that `open -a TeXforge file` does not.

## 5. Security

- Standard streams only: no socket, no port, no listener (the relay of §1 is not the server).
- One project root; paths confined by real path; TeX installation files by name only.
- No tool writes, deletes or renames a file, edits or saves a buffer, closes a tab, or changes
  a setting or permission. The project's permissions apply as in the window; what a document
  needs (`needs: 'outside-file'`) is reported, never granted.
- No program installed on the computer is started (see `serverBuild`); `package_docs` reads
  texdoc's database without running texdoc (`nodeHost({ allowRun: false })`).
- The sessions reach the shared caches only through their own view (`OverlayDisk`); the
  preparation jobs are the only writers.
- Bounded answers and inputs (§2, §4).

## 6. Sharing the data folder

The app and any number of servers use one data folder (formats, LuaLaTeX's and XeTeX's font
caches). Everything a preparation job writes was already atomic and the same whoever makes it
(`FormatCache.put`: a temporary folder renamed; NodeDisk: a temporary file renamed). What two
processes could do is make the same thing twice at once. So a job now takes a lock between
processes before its worker starts (`core/src/host/prepare-lock.ts`): a file
`<dataDir>/locks/prepare-<kind>.lock` created exclusively, holding the process and host,
touched every 5 s; broken when older than 20 s or when its process is gone; counted within a
process; none at all where the folder cannot be made. The names are coarse (a format's kind,
`luaseed` for LuaLaTeX's seed and faces, `xeseed`, `context`) so that the window's
ahead-of-time job and a server session's job for the same format wait for each other; the one
that waited finds the thing made. The servers keep no saved typesetting, so they never write
the app's other caches.

## 7. Tests

- `packages/app/test/mcp-protocol.test.ts`: framing, both eras, validation, cancellation,
  schemas of every tool, PNG, the open request's switches.
- `packages/app/test/mcp-server.test.ts`: `tf mcp` as a child process on a made-up project:
  initialize and tools/list, typeset, diagnostics with an error and ChkTeX, page_image (page
  and region), SyncTeX both ways through an `\input` file, outline/labels/citations, a TikZ
  snippet and a snippet error, confinement (climb, absolute, link to a file, link to a
  folder), a document reading outside refused and told what it needs (`outsideFiles: ask`),
  list_tabs from a made-up record, open_in_app's switches (a stand-in app), nothing but
  protocol on stdout, nothing written into the project; two servers and a session of the
  window's kind on a fresh data folder.
- `packages/core/test/prepare-lock.test.ts`: the lock.
- `npm run e2e:mcp -w @texforge/app`: the app's binary as the server beside the open app with
  the same settings: answers, typesets, sees the unsaved tab, opens a file at a line in the
  window (single-instance hand-over), one window, quits on end of input.
- `package:check`, `test:packaging`: §1.

## 8. Stage B: connecting to the open window (designed, not built)

What the assistant cannot have in stage A is the window's own state: unsaved text, the
session the window already has warm, edits that appear in the editor as the user's do. That
needs a channel into the running app, and with it:

1. **A socket**, not a port: a Unix domain socket in the user's data folder, mode 0600, in a
   folder of mode 0700, created by the app only while the user has it turned on (a setting
   that is the user's, never a project's), removed on quit. The server (`texforge-mcp
   --connect`) relays between its stdio and the socket; a peer whose user id is not the app's
   is refused (`getpeereid`/`SO_PEERCRED`).
2. **Consent**: the first connection for a project asks in the window (as the outside-file and
   programs permissions do: a dialog of TeXforge's own, Don't Allow by default), naming the
   client from its `clientInfo`; the answer kept per project, revocable in Project Settings.
3. **An indicator** while connected: a mark in the window's status bar, with Disconnect.
4. **Edits as the user's**: an edit from the assistant applied to the buffer as one
   transaction, so one Undo takes it back, marked in the undo history as the assistant's; never
   a save, never a close, a tab opened only when asked.
5. **Reads of unsaved text**: the buffers' text instead of the disk's; the window's session's
   pages, diagnostics and SyncTeX rather than a second session's.
6. **The same tools**, answered by the window where it can (the tool schemas stay), plus
   `edit` and `save` only if the user's consent covers them.

Until then the user is told (help, `list_tabs`) that unsaved text is not seen.

The `--connect` relay of §1 is not this channel, and neither is the `nc` that takes its place on a
Mac: they serve only the Claude Code that the AI side bar starts itself, each of those processes
with a new socket of its own (in a folder of mode 0700 under the temporary folder, one connection,
then no listener) and the side bar's five tools. It has no setting, consent dialog, indicator or
peer check (points 1 to 3), and an assistant started elsewhere is not given it.
