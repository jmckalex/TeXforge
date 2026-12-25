/**
 * TeXforge's MCP server (docs/23-mcp.md): an AI assistant starts it over standard streams, on one
 * project folder, and drives TeXforge's typesetting with its tools.
 *
 *   tf mcp --project <dir> [--user-data <dir>] [--resources <dir>]      (development: packages/cli)
 *   TeXforge.app/Contents/Resources/bin/texforge-mcp --project <dir>   (the app: electron.ts)
 *
 * Standard output carries the protocol and nothing else: anything else that would be written
 * there (a library's console.log) goes to standard error, as do the server's own logs. The
 * server quits when its input closes.
 */
import './mupdf-setup.ts';

import os from 'node:os';
import path from 'node:path';

import { defaultDataDirOf, developmentResources, resourcesIn, type SessionResources } from '@texforge/core';

import { coreDataDir } from '../main/data-dir.ts';
import { SIDE_BAR_OWN_ENV, SIDE_BAR_TICKET_ENV } from '../shared/assistant-api.ts';
import { MCP_OFF, mcpTurnedOff } from './enabled.ts';
import { LineReader } from './jsonrpc.ts';
import { LiveLink } from './live.ts';
import { McpServer, type ServerInfo } from './server.ts';
import { makeTools, type ToolsOptions } from './tools.ts';
import { Workspace } from './workspace.ts';

export const INSTRUCTIONS = [
  'TeXforge typesets one LaTeX project folder (project_info names it) with its own TeX engines, and reports back. Start with project_info: it says whether this server is connected to TeXforge’s open window for the project.',
  'Connected to the window: the tools read the open buffers (unsaved changes included) and the window’s own typesetting. editor_state gives the tabs, the file in front, the cursor and the selection; read_buffer gives a buffer’s text and version; edit_buffer, insert_at_cursor and replace_selection change a buffer as one step the user can undo, and are refused if the text changed since you read it (read again then). They never save: the user does. Prefer them to writing files the window has open.',
  'Not connected: you edit the files with your own tools and TeXforge reads them from disk; text with unsaved changes in the window is not on disk (list_tabs says which tabs have them).',
  'After editing, call typeset (or any tool about the document: they bring it up to date first). diagnostics gives TeX’s errors and warnings with file and line, and ChkTeX’s hints for a file; page_image shows a page; source_to_page and page_to_source map between source lines and pages.',
  'render_snippet typesets a fragment (a tikzpicture, an equation) with the document’s preamble and shows it, without writing anything: use it to try diagrams before putting them in a file. open_in_app shows a file in TeXforge. No tool saves, writes, deletes or renames a file.',
].join(' ');

export interface RunOptions {
  project: string;
  userData: string | null;
  dataDir: string;
  resources: SessionResources;
  info: ServerInfo;
  tools: ToolsOptions;
  /** The running TeXforge's data folder, where it says where it listens for an assistant (stage B); null: no link. */
  liveDataDir: string | null;
  /** The AI side bar's server: its ticket, sent over the link (docs/23 §9). */
  ticket?: string | null;
  input: NodeJS.ReadableStream;
  /** Writes one line of protocol (the real standard output). */
  write: (line: string) => void;
  log: (line: string) => void;
  /** Called once the input has closed and everything is released. */
  exit: (code: number) => void;
}

/** Runs the server until its input closes. */
export async function runServer(o: RunOptions): Promise<void> {
  // MCP support turned off in TeXforge's settings: no project opened, no tools, and the assistant
  // told why; turned off later, the tools are refused from the next request on (enabled.ts)
  const refusal = (): string | null => (mcpTurnedOff(o.userData) ? MCP_OFF : null);
  let ws: Workspace | null = null;
  if (refusal()) o.log('MCP support is turned off in TeXforge’s settings: no project opened, no tools offered');
  else {
    try {
      ws = await Workspace.open({ root: o.project, userData: o.userData, dataDir: o.dataDir, resources: o.resources, log: o.log });
    } catch (e) {
      o.log(`cannot open the project ${o.project}: ${(e as Error).message}`);
      o.exit(2);
      return;
    }
  }
  // the open window, when TeXforge runs with its setting on and the project allows it (live.ts)
  const live = ws && o.liveDataDir ? new LiveLink({ dataDir: o.liveDataDir, root: ws.root, log: o.log, ticket: o.ticket ?? null }) : null;
  const server = new McpServer({
    info: o.info,
    instructions: ws ? INSTRUCTIONS : MCP_OFF,
    tools: ws ? makeTools(ws, { ...o.tools, live }) : [],
    write: o.write,
    log: o.log,
    onClient: (name, version) => live?.setClient(name, version),
    refusal,
  });
  const reader = new LineReader(
    (line) => server.receive(line),
    () => server.oversize(),
  );
  let ended = false;
  const end = (): void => {
    if (ended) return;
    ended = true;
    reader.end();
    server.close();
    live?.close();
    ws?.close();
    o.exit(0);
  };
  o.input.on('data', (chunk: Buffer | string) => reader.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk));
  o.input.on('end', end);
  o.input.on('close', end);
  o.input.on('error', end);
  if (ws) o.log(`serving ${ws.root} (data ${o.dataDir}${o.userData ? `, settings ${o.userData}` : ''})`);
}

/**
 * The ticket of the AI side bar's server (main/ai/tool-host.ts), taken out of the environment, so
 * that nothing the server starts has it.
 */
export function takeSideBarTicket(env: NodeJS.ProcessEnv): string | null {
  const ticket = env[SIDE_BAR_TICKET_ENV] || null;
  delete env[SIDE_BAR_TICKET_ENV];
  return ticket;
}

/** Whether the AI side bar's own reading rules hold for this server, taken out of the environment as the ticket is. */
export function takeSideBarOwn(env: NodeJS.ProcessEnv): boolean {
  const own = env[SIDE_BAR_OWN_ENV] === '1';
  delete env[SIDE_BAR_OWN_ENV];
  return own;
}

/** Keeps standard output for the protocol: whatever else writes there is sent to standard error. Returns the protocol's writer. */
export function claimStdout(): (line: string) => void {
  const out = process.stdout;
  const write = out.write.bind(out) as (s: string) => boolean;
  const toErr = process.stderr.write.bind(process.stderr) as typeof process.stdout.write;
  out.write = toErr;
  const err = (...a: unknown[]): void => console.error(...a);
  console.log = err;
  console.info = err;
  console.debug = err;
  out.on('error', (e: NodeJS.ErrnoException) => {
    // the client has gone
    if (e.code === 'EPIPE') process.exit(0);
  });
  return (line: string) => {
    write(`${line}\n`);
  };
}

/** TeXforge's user settings folder on this platform (Electron's `userData` for the app's name). */
export function defaultUserData(env: NodeJS.ProcessEnv = process.env): string {
  if (env.TEXFORGE_USER_DATA) return path.resolve(env.TEXFORGE_USER_DATA);
  const home = os.homedir();
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'TeXforge');
  if (process.platform === 'win32') return path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'TeXforge');
  return path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'TeXforge');
}

const USAGE = 'usage: tf mcp --project <dir> [--user-data <dir>] [--resources <dir>]\n' +
  '  --project: the project folder the assistant works on (every path is confined to it)\n' +
  '  --user-data: TeXforge’s settings folder, read for the project’s permissions and the window’s tabs (default TEXFORGE_USER_DATA, else the platform’s)\n' +
  '  --resources: a packaged resources directory (engine/, tools/, texdist/); default the development layout\n' +
  '  TEXFORGE_DATA_DIR: TeXforge’s data folder (formats, caches), shared with the app\n' +
  '  TEXFORGE_MCP_APP: a JSON array, the command that starts TeXforge (for open_in_app; development only)';

/** The command line's options, checked: `--project <dir>`, and in development `--user-data`, `--resources`. */
export function parseArgs(argv: readonly string[], development: boolean): { project: string; userData: string | null; resources: string | null } | { help: true } | { error: string } {
  let project: string | null = null;
  let userData: string | null = null;
  let resources: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const v = (): string | null => (i + 1 < argv.length ? argv[++i]! : null);
    if (a === '--project') project = v();
    else if (development && a === '--user-data') userData = v();
    else if (development && a === '--resources') resources = v();
    else if (a === '--help' || a === '-h') return { help: true };
    else return { error: `unknown argument ${JSON.stringify(a.slice(0, 100))}` };
  }
  if (!project) return { error: 'no project folder (--project <dir>)' };
  return { project: path.resolve(project), userData: userData ? path.resolve(userData) : null, resources: resources ? path.resolve(resources) : null };
}

/** `tf mcp …` (packages/cli). */
export async function mcp(argv: string[]): Promise<number> {
  const a = parseArgs(argv, true);
  if ('help' in a) {
    console.error(USAGE);
    return 0;
  }
  if ('error' in a) {
    console.error(`tf mcp: ${a.error}\n${USAGE}`);
    return 2;
  }
  const write = claimStdout();
  const ticket = takeSideBarTicket(process.env);
  const own = takeSideBarOwn(process.env);
  const dataDir = defaultDataDirOf(process.env);
  let appCommand: string[] | null = null;
  try {
    const raw = process.env.TEXFORGE_MCP_APP ? (JSON.parse(process.env.TEXFORGE_MCP_APP) as unknown) : null;
    if (Array.isArray(raw) && raw.length > 0 && raw.every((x) => typeof x === 'string')) appCommand = raw as string[];
  } catch {
    // not JSON: no app
  }
  const repo = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..', '..', '..');
  const userData = a.userData ?? defaultUserData();
  // the app's data folder, worked out as main works it out (main/data-dir.ts): its endpoint file is there
  const appData = coreDataDir({ platform: process.platform, userData, userDataGiven: a.userData !== null || Boolean(process.env.TEXFORGE_USER_DATA), env: process.env, home: os.homedir() });
  return new Promise<number>((resolve) => {
    void runServer({
      project: a.project,
      userData,
      dataDir,
      liveDataDir: appData,
      ticket,
      resources: a.resources ? resourcesIn(a.resources, dataDir) : developmentResources(),
      info: { name: 'texforge', title: 'TeXforge', version: 'development' },
      tools: {
        appCommand,
        chktex: { dir: process.env.TEXFORGE_CHKTEX_DIR || path.join(repo, 'engines', 'dist'), workerFile: path.join(repo, 'packages', 'app', 'src', 'main', 'assist', 'chktex-worker.ts') },
        docTree: process.env.TEXFORGE_DOC_TREE ?? null,
        own,
      },
      input: process.stdin,
      write,
      log: (line) => process.stderr.write(`texforge-mcp: ${line}\n`),
      exit: resolve,
    });
  });
}
