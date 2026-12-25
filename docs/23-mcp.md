# 23 — The MCP server: TeXforge for an AI assistant

Stage A, as built: a server the assistant starts itself, over standard input and output, on one
project folder, with a headless session of its own. The assistant edits the files with its own
tools; TeXforge typesets what is on disk and reports back. Stage B, also built (§8): with the
user's setting on and the project allowed, the same server connects to the open window, reads
its buffers and edits them as one Undo step each. The user's page is the help's "Using TeXforge with an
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
- Windows: `resources\bin\texforge-mcp.cmd` (`packaging/bin/texforge-mcp.cmd`, staged in place
  of the shell script by `package-other.ts`, checked by `check-other.ts`): a batch file that
  clears `ELECTRON_RUN_AS_NODE`, sets `TEXFORGE_MCP=1` and runs `TeXforge.exe` two folders up
  with its arguments. An assistant's configuration can instead start `TeXforge.exe` itself
  with `TEXFORGE_MCP=1` in its environment (no batch file, so no `cmd /c` quoting and no
  console window); the help gives that form. Two things found in the Windows VM (Electron 44):
  the main process's `process.stdin` ends at once although descriptor 0 is the client's pipe,
  so the server reads descriptor 0 as a file there (`mcp/electron.ts` `serverInput`); and
  Electron writes an empty line (CRLF) to standard output as it starts, before any of
  TeXforge's code runs (also for `electron.exe --version`). A client reading line-delimited
  JSON must pass over it; the MCP SDKs' stdio transports report such a line as unreadable and
  go on. Not yet tried with a real assistant on Windows.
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
  `main/ai/live-mcp.ts`, docs/27 §5). At the other end the open TeXforge offers the tools of the
  side bar's answer: this server's, which main runs itself (§9) and passes on. The relay quits
  when either side closes. Checked by `packages/app/test/ai-live-mcp.test.ts`, Electron mocked.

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
(`outsideFiles`, the lint, and the document the window showed last, `projectMain`, which in a
folder of several papers is the main one), `outside-grants.json` (the paths granted for the project), the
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

### 3a. MCP support turned off (`mcp/enabled.ts`)

The user setting `assistant.mcp` (on by default; Settings → *AI Assistant*, "Let AI assistants
use TeXforge's MCP server") turns the whole of it off. The server reads it from `settings.json`
(`mcpTurnedOff`, never written; a missing or unreadable file, or any value but `false`, leaves
it on, as the app reads it). Off when the server starts: `runServer` opens no workspace (the
project folder is not even resolved), makes no `LiveLink`, offers no tools, and its
`instructions` are `MCP_OFF`, which says why and where to turn it on. Turned off while a server
runs: `McpServer`'s `refusal()` is asked before each `tools/list` (empty while it says why) and
`tools/call` (refused with that text, before the tool is looked up), so the change holds from
the next request without the server's restart; the window stops listening at once
(`assistantConnects` in main/settings.ts: `mcp && connect`), and a live link gets `turned-off`.
Turned on again, a server started while it was off has no tools until the assistant restarts
it (the capabilities say `listChanged: false`). `initialize` and `ping` are answered either
way, so the assistant can tell the user what is wrong rather than report a failed server.

`render_snippet`: a session whose main file is a buffer named `texforge-mcp-snippet.tex`
beside the main document (a name the project does not have; never written), holding the
document's preamble, `\pagestyle{empty}` and the snippet. The page's ink is cropped; error
lines are counted in the snippet. For the side bar's server under its own rules it reads less
than the document may (§9, docs/27 §3).

The server keeps that one session and typesets the next snippet in it, when the document,
engine, build settings and reading rules are the same and its runs have written no files of
their own but the usual ones (LaTeX does not write a `filecontents` file a second time). Calls
are typeset one after another. The listing does not tell this session of the disk: before each
answer it looks again at what it has read (`DocSession.lookAgain`), so that this does not grow
with the folder. `rest` is given the epoch from before the change: it counts the end of any
later run, also one over before it listens (it is not heard again), and no end while a change is
still queued (a new session's first run can be over before it has taken up the text). The
answer has only the pages and errors of that run.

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
  needs (`needs: 'outside-file'`) is reported, never granted. Typesetting (each tool that
  typesets, `render_snippet` included) therefore reads files outside the project as the window's
  would: under the default `outsideFiles: allow`, any the user's account can read; with `ask`,
  only those allowed. (The `render_snippet` of the side bar's server under the side bar's own
  rules reads only what its model may, docs/27 §3.)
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
- `packages/app/test/mcp-snippet-session.test.ts`: `render_snippet`'s session and its wait: a
  run that ends before anyone listens, the next snippet in the same session, nothing kept of
  the one before, files changed on disk, calls at once, Stop.
- `packages/core/test/prepare-lock.test.ts`: the lock.
- `npm run e2e:mcp -w @texforge/app`: the app's binary as the server beside the open app with
  the same settings: answers, typesets, sees the unsaved tab, opens a file at a line in the
  window (single-instance hand-over), one window, quits on end of input.
- `package:check`, `test:packaging`: §1. `package:check-other --win` checks Windows'
  launcher (`checkMcpLauncher`).
- Stage B (§8): `packages/app/test/assistant-live.test.ts` (the handshake, a wrong key either
  side, a replayed or reflected proof, nonces of the wrong length, the timeout, the failure
  limit, the endpoint file's contents and modes, the profile check with Windows paths as
  strings and by real path, main's end with a raw client, Disconnect forgetting the answer, the
  MCP server's link against a stand-in main and an impostor), `npm run e2e:mcp-live`.
- The side bar's host and connection (§9): `packages/app/test/ai-tool-host.test.ts` (a stand-in
  server that misbehaves; `tf mcp` on a made-up project), `ai-side-bar-tools.test.ts` (one server
  a window and when it ends, the permission, a call), the ticket, the question and the
  listener in `assistant-live.test.ts`, and in `npm run e2e:mcp-live` the app's binary as the
  side bar's server, reading and editing the open buffer.
- On Windows (2026-12-22, Windows 11 on Arm in a VM, the arm64 zip, by hand with a driver
  script): the window's link through `texforge-mcp.cmd` and through `TeXforge.exe` with
  `TEXFORGE_MCP=1` (read, insert at the cursor, one Undo in the window removes it), a client
  with the wrong key, one skipping the handshake, a replayed proof, a reader that cannot write,
  a second server on main's pipe name (`EADDRINUSE`), an impostor on a crashed TeXforge's pipe
  name (told nothing), a data folder outside the profile (refused, with the reason).

## 8. Stage B: connecting to the open window (as built)

Stage A cannot see the window's own state: unsaved text, the session the window already has
warm, edits that appear in the editor as the user's do. Stage B is a channel from the MCP
server into the running app, used when it is there and allowed, and stage A otherwise.

The `--connect` relay of §1 is not this channel, and neither is the `nc` that takes its place on a
Mac: they serve only the Claude Code that the AI side bar starts itself, each of those processes
with a new socket of its own (in a folder of mode 0700 under the temporary folder, one connection,
then no listener) and the tools of its answer, which main passes on (§9). It has no setting,
consent dialog, indicator or handshake (§8.1) of its own, and an assistant started elsewhere is
not given it.

### 8.1 The pieces

```
assistant ──stdio/MCP── texforge-mcp (mcp/live.ts LiveLink)
                         │ reads <dataDir>/assistant/endpoint.json: { endpoint, key, pid, version }
                         └──the handshake, then JSON lines── endpoint ── main (main/assistant/server.ts)
                                                                          └──IPC── window (renderer/assistant-link.ts)

endpoint: macOS, Linux <dataDir>/assistant/live.sock; Windows \\.\pipe\texforge-assistant-<128 random bits>
```

- **The setting** `assistant.connect` (user settings only; off by default), and
  `assistant.reviewEdits` ("Review an assistant's edits first"). Both are main's: the renderer
  is told `review` with each request. Settings → *AI Assistant* shows them with a note saying
  whether main listens (`AssistantServer.words()`). Main listens only while `assistant.mcp` is
  on too (§3a); while it is off, both rows say that they do nothing.
- **The endpoint** (`main/assistant/socket.ts`, `server.ts`): while the setting is on and the
  app runs, main listens, and writes where with a fresh key to
  `<dataDir>/assistant/endpoint.json`: `{ endpoint, key, pid, version: 1 }`, the key 256 random
  bits as 64 lowercase hex digits, new each time main listens. The file is written atomically
  (a new file opened exclusively with mode 0600, renamed over the old one) and removed when the
  setting is turned off or TeXforge quits, only if it still holds this listener's key (the file
  is renamed aside first, then read, and put back if it is not this listener's).
  - macOS and Linux: the endpoint is `<dataDir>/assistant/live.sock`, as before: the folder
    made 0700 and checked (a real folder, not a link, owned by the user), the socket chmod
    0600 as soon as it is made (the folder keeps others out meanwhile; the process's umask is
    not changed), the file 0600 beside it. A path longer than 103
    bytes is not used (the note says why).
  - Windows: a named pipe, `\\.\pipe\texforge-assistant-<32 hex digits>`, a fresh random
    name each time main listens. libuv creates a server's first pipe instance with
    `FILE_FLAG_FIRST_PIPE_INSTANCE`, so a name that already exists is `EADDRINUSE`: main then
    makes another name, and gives up after three. The assistant folder must be inside the
    user's profile: main checks that the real paths of the settings folder (`userData`) and of
    the assistant folder are inside the real path of `%USERPROFILE%` (`os.homedir()`), case
    ignored, another drive or a network path outside (`checkProfile`, `insideFolder`). A
    portable or moved data folder is refused, with the reason in Settings; there is no
    override.
  - Another TeXforge's file whose endpoint proves the file's key (the handshake, as the server
    makes it, `endpointProves`) means another TeXforge is listening with the same data folder:
    this one does not listen (the note says so). An endpoint that answers without proving the
    key is not it: on Windows, main listens on a fresh name as always; on macOS and Linux a
    socket that still answers at the fixed path is left, and main does not listen. A file left
    by a crash, and a stale socket, are replaced.
  - Turning the setting off, or quitting, says `bye` to each connection, closes the server and
    removes the file, the socket and the folder if empty.
- **The handshake** (`main/assistant/auth.ts`), before anything else either way:
  1. the server sends `{type:'hello', protocol: 2, nonce}`, 32 random bytes in hex;
  2. main answers `{type:'challenge', nonce, proof}`: its own 32 random bytes, and
     `HMAC-SHA256(key, "server" ‖ clientNonce ‖ mainNonce)`;
  3. the server checks that proof (`crypto.timingSafeEqual`) and closes on a mismatch (an
     impostor in TeXforge's place); it then sends `{type:'proof', proof}`,
     `HMAC-SHA256(key, "client" ‖ mainNonce ‖ clientNonce)`;
  4. main checks it the same way, closes on a mismatch, and answers `{type:'authenticated'}`.

  Nonces, proofs and the key are read only at their exact lengths, in lowercase hex; a message
  with any other field is refused. Before the proofs pass, each side reads at most 4 KiB, and
  main says nothing but its challenge: a failure closes the connection without a word. Main
  gives a connection 5 s to prove itself; after 20 failed handshakes in a minute it stops
  answering for a minute (new connections are closed at once) and logs it. The MCP server
  reads the endpoint file only if it is private (macOS, Linux: the folder 0700 and the file
  0600, both the user's, the file opened without following a link; Windows: its real path in
  the profile) and only an endpoint main would make (the socket beside it, or a pipe of that
  name pattern); it trusts the endpoint only once main's proof checks.
- **The project message**: the server connects at the first tool call that needs the window,
  and after the handshake sends `{type:'project', root, client:{name, version}}` (root: the
  project's real path; client: MCP `clientInfo` from `initialize`, "An AI assistant" without
  one; the side bar's server adds its `ticket`, §9), within 10 s of connecting. Main finds the
  window that has that project open (none: `refused`, and the tools work as stage A), looks up
  the project's answer (`main/assistant/grants.ts`, `<userData>/assistant-grants.json`, mode
  0600, keyed by `projectKey`, never inside the project), and asks the first time in its own
  dialog (`prompt.ts` purpose `assistant`; Allow / Don't Allow, Don't Allow the default; one
  question per project at a time). Don't Allow is kept too, and refused. Allowed: `welcome`,
  and the window is told who is connected (`assistant-state`).
- **Requests** `{type:'request', id, op, …}`, answered `{type:'answer', id, ok, result|error}`.
  Main checks each one (`shared/assistant-api.ts` `checkLiveRequest`) and hands it to the
  window (`assistant-request` with a nonce; `assistant:answer` back, accepted only from that
  window), except `open`, which main does itself (the path confined by real path, then
  `reveal-file`). Ops: `state`, `read`, `edit`, `insert`, `replace-selection`, `doc`,
  `page`, `forward`, `inverse`, `open`. Bytes cross the socket as `{"$bytes": base64}`.
- **The window** (`renderer/assistant-link.ts`): the indicator in the status bar (the client's
  name, Disconnect → `assistant:disconnect`); the answers from the editor pane and the
  window's own session:
  - `state`: the tabs with version and unsaved flag, the file in front, cursor and selection;
  - `read`: a buffer's text and its version (`FileBuffer.version`);
  - `edit`: replacements `{old, new, line?}` resolved against the buffer now (editor
    `assistant-edit.ts`): `old` must occur once, or begin on `line` (an empty `old` is only for a
    buffer that has no text yet, and then the one replacement is all of it); at an older version the
    line is mapped through the buffer's version log and `old` must still be there, else
    refused ("has changed since version N; read the buffer again"). Changes elsewhere do not
    matter. `insert` (at the cursor) and `replace-selection` (with `expected` the selected
    text) take an exact version if given;
  - each edit is made by `outsideEditSpec` (editor `outside-edit.ts`, which the picture
    window's Apply now uses too): one transaction, `isolateHistory('full')` so it is one Undo
    step of its own, user event `input.assistant` (hard wrap leaves it alone), flashed for
    2.5 s and scrolled into view. With review on it is shown as a suggestion (struck-through
    and inserted-text decorations, a notice with Accept and Reject); Accept checks the text
    again first. Review is on whatever the setting in a project allowed to run programs
    (`build.nativePrograms`): the window typesets its buffers with the project's own
    permissions, which stage A's `serverBuild` never uses (`AssistantServer.#reviewIn`, read at
    each request and in the question);
  - `doc`: the shown document's status, page count, diagnostics (lines mapped to the buffers
    now) and structure, after waiting for a run newer than the last change when asked; and for a
    paper in a subfolder the files outside its folder that it read with unsaved changes
    (`as_saved`: the typesetting reads those as they are saved, docs/03 "A document in a
    subfolder"), which `typeset_by` then names;
  - `page`: the page's message and the shared objects it needs from the session's snapshot
    (asked for if missing); the MCP server assembles the page (`livePagePdf`) and draws it
    with MuPDF as in stage A;
  - `forward` / `inverse`: the session's own SyncTeX requests, answered by id before the panes
    see them.
- **The tools** (`mcp/tools.ts`): all twenty listed always. With the link,
  `typeset`, `diagnostics`, `page_image`, `source_to_page`, `page_to_source`, `outline`,
  `labels`, `citations` answer from the window's typesetting (a `DocView` either way; a
  `document` the window does not show falls back to stage A with a note), `read_file` reads
  an open buffer with its version, `list_tabs` and `open_in_app` go through the window,
  `render_snippet` uses the buffer's preamble, and five more work: `editor_state`,
  `read_buffer`, `edit_buffer`, `insert_at_cursor`, `replace_selection`. Without the link the
  five return a tool error saying why and how to turn it on, and `project_info.window` says
  `connected: false` with the reason. The log tail is not read through the window.
- **Disconnect** closes every connection to the window with `bye` and forgets the project's
  answer (`AssistantServer.userDisconnect`: removed from `assistant-grants.json`), so the next
  connection, from any assistant, is asked again with main's dialog, Don't Allow the default.
  The answer withdrawn in Project Settings → *Programs and Files* → *AI assistant* → Forget the
  Answer does the same. An assistant that merely goes (its process ends, the connection drops)
  leaves the answer as it is. After either `bye` the server does not connect again in that
  process.

### 8.2 Security note (for the pre-release review)

**Who can connect.** Only programs that can read a file of the user's own: the key in
`endpoint.json`. Both ends prove they hold it before anything else is said (§8.1, the
handshake), so a program that cannot read the file gets a random nonce and nothing more, and
the MCP server never talks to an impostor in TeXforge's place. Nothing listens on a network
port; the connection is a local socket or pipe, and exists only while the user's setting is on
and the app runs. The key is new each time main listens, so a key from an earlier run is worth
nothing.

- **macOS and Linux.** The key is a second guard: the socket is in a folder of mode 0700 and
  has mode 0600, both checked, so other accounts cannot reach it in the first place. Node gives
  no peer-credential call (`getpeereid`/`SO_PEERCRED`, in the first design), so the file modes
  and the key are the guards.
- **Windows.** The key is the guard. Node cannot set a named pipe's access list, and libuv's
  default (the system's default security descriptor) lets other accounts, and the anonymous
  account, open the pipe for reading. Such a reader can connect but cannot write, so it cannot
  send a hello; main says nothing before a hello, and closes it after 5 s. One that can write
  (an administrator) still gets nothing without the key. The key is private because the file is
  in the user's profile, which Windows gives only to the user's account, SYSTEM and
  administrators; that is why main refuses a data folder or settings folder outside the profile
  (by real path, so a link or junction does not pass), with no override. A portable install or a
  data folder moved elsewhere therefore cannot use the connection.
- **A name taken first (squatting).** Pipe names on Windows are visible to every account, so
  another account could try to make a server of the same name, to be connected to in
  TeXforge's place. The name is random (128 bits) and new each time, so it cannot be made
  before main makes it; while main holds it, libuv's first-instance flag and the default access
  list (no `FILE_CREATE_PIPE_INSTANCE` for other accounts) refuse a second server of that name;
  a name already taken when main listens is `EADDRINUSE`, and main takes another. After TeXforge
  quits (or crashes, leaving the file) the name is free, and someone could take it; the MCP
  server then gets a challenge it cannot check, says "could not prove it is TeXforge", and has
  sent only a hello with a nonce: no project, no name, no text.
- **What is not covered.** A program of the same account can read the key and connect without
  `texforge-mcp`, but such a program can already read and write the user's files and settings
  directly; the connection adds no power it lacks. SYSTEM, administrators and root can connect,
  as they can do anything. Repeated failures from another account (20 a minute) make main stop
  answering for a minute: that account can delay the assistant, not get in.

**What a connected assistant can do**: read the open tabs' text (unsaved included), the cursor
and selection, and the window's typesetting (pages, diagnostics, structure, SyncTeX); edit open
buffers (replace, insert at the cursor, replace the selection), each one Undo step; ask the
window to show a project file. **What it cannot**: save, close, delete, rename or create a
file; open a tab except by `open` (a project file, confined by real path); name a file outside
the project in a request; change a setting, a permission or its own consent; reach another
window's tabs; start a program (in a project allowed to run programs, every edit waits for the
user's Accept before the window typesets it). There is no request for any of these.
**Typesetting reads what any typesetting of the project reads**: under the default
`outsideFiles: allow`, the window's typesetting of an assistant's edit can read files outside
the project (an `\input` the assistant wrote, for example), as it can for the user's own
typing, and the pages and diagnostics it reads back show what was read. With `outsideFiles:
ask`, only the files the user has allowed. It still cannot write a file or start a program by
it. Autosave, if the user has it on, saves the buffer as it would after
typing.

**Prompt injection.** An assistant may be misled by text it reads (a file from someone else, a
package's documentation) into edits the user did not want. What limits the damage: consent per
project, asked by main, Don't Allow by default; the indicator while connected, and Disconnect,
which also forgets the project's Allow;
edits only to open buffers, never saved by the assistant, each one Undo step and highlighted;
refusal when the text changed since it was read, so it cannot overwrite the user's typing;
"review first" for users who want to accept each edit; programs stay behind the permissions
of stage A, which the assistant cannot grant; files outside the project are read by typesetting
as the project's `outsideFiles` setting allows (above), so a user who wants an assistant kept
to the project's files sets it to `ask`.

**Validation and limits.** Every message is checked strictly (unknown fields and ops refused;
file ids through `isProjectPath`, at most 1024 characters; ids, line numbers, pages and
coordinates bounded): the handshake within 5 s and the project message within 10 s, or the
connection is closed; at most 16 connections waiting for the handshake at once (more are closed
at once); at most 4 KiB read either way before the handshake passes; lines at most 2 MiB in
and 64 MiB out (an answer larger is replaced by an error); 8 requests in flight per connection;
over 1 MiB of answers waiting to be read, no more requests are read from that connection, and
one that reads none for 30 s, or would have more than 128 MiB waiting, is closed;
64 replacements per edit; 256 KiB per text; waits at most 600 s; after 20 invalid requests the
connection is closed. The client's name is cleaned of control and direction characters and cut
to 60 characters before main's dialog or the indicator shows it. The window's answers are taken
only from the window the connection belongs to, by nonce.

## 9. The side bar's own connection

The AI side bar's tools are this server's. Main starts it for a window's project
(`main/ai/tool-host.ts`, `serverCommand`): the app's own program with `TEXFORGE_MCP=1` and
`--project <root>`, as `texforge-mcp` does, with only the environment it needs (no key that
TeXforge's own environment may hold; PATH without what is relative or lies in the project).
The host speaks the handshake revision (2025-11-25) over the standard streams: it starts the
server at the first use, lists its tools and passes calls on (`notifications/cancelled` for one
that is stopped). It ends it by closing its input, with SIGTERM after 2 s and SIGKILL 5 s later.
A server that ends by itself is started again at the next use, at most three times a minute; one
that writes what is not the protocol, or answers no ping after a stopped call (a loop in TeX),
is ended.

**The ticket.** Main makes 32 random bytes for a window's project
(`AssistantServer.ticketFor`) and gives them to the server as `TEXFORGE_SIDE_BAR`. The server
takes them out of its environment and sends them in its project message (`ticket`, 64 hex
digits, checked like the other fields). A connection with a good ticket for that window's
project is the side bar's: it is “AI side bar” in the status bar and in the question, and each
of its `assistant-request` events has `sideBar: { turn, own }`: the answer of the side bar that
runs, and whether its own rules hold (`ai.tools`; docs/27 §3). Main asks its side bar for that
(`sideBarAnswers`); while no answer runs in the window it answers the request “Stopped by the
user.” itself and sends the window nothing, so that nothing is edited after a stop. It tells the
side bar of each edit the window made for it (`onSideBarEdit`), also one made after the call was
over. A ticket is good for one connection. A connection that is refused for another reason (Don't
Allow, the setting turned off while the question was up) leaves it good, so that the server's next
try is told that reason again. A new one takes the window's earlier one back, and those of a window
that closes or shows another project go. A wrong or used ticket is refused (`refused`, reason
`ticket`). A connection without one is another assistant's, whatever it calls itself. The ticket
names a connection; it guards nothing that the key does not (§8.2).

**The rules.** While the side bar's own rules hold (`ai.tools` is `own`), the server is also given
`TEXFORGE_SIDE_BAR_OWN=1`, which it reads once and takes out of its environment like the ticket: its
`render_snippet` then reads no more than the model may itself (docs/27 §3). A server started under
other rules than the next answer's is ended and a new one started.

**The question** is the project's, with one answer for the side bar and for other assistants
(`grants.ts`). For the side bar it says what the side bar can read and do, and that what it
reads goes to the model chosen there. `consent(record)` asks it before the side bar's first
message; `access(record)` says whether the side bar's model may work in a window now and, if
not, why, in the words the side bar shows; `allow(record)` is the button beside them, which takes
back a Don't Allow and asks again, at most three times a minute for a window (past that it asks and
changes nothing). `onAccess` tells main's side bar when access may have changed
(a setting, an answer, the connection).

**Ending.** After a `bye` for Disconnect or a withdrawn answer the server does not connect
again in its process, and after any other end of its connection its ticket is spent.
`onDisconnected` tells main of a Disconnect, of a withdrawn answer, and whenever main ends the
side bar's connection for another reason, so that the side bar's host is closed and the next use
starts a new server with a new ticket. When else the side bar ends its server, and what it does
with a call, is in docs/27 §3 (`main/ai/side-bar-tools.ts`).
