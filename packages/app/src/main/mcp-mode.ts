/**
 * TeXforge started as an MCP server (docs/23-mcp.md §5): `Contents/Resources/bin/texforge-mcp`
 * runs the app's own binary with TEXFORGE_MCP=1 (no RunAsNode: that fuse stays off). This
 * process opens no window, shows nothing in the Dock, takes no single-instance lock (an open
 * TeXforge is not disturbed), and keeps Chromium's own files in a folder of its own, removed when
 * it ends. It reads TeXforge's settings folder (never writes it) and shares the data folder with
 * the app through the preparation lock. The server itself is out/mcp.mjs (mcp/electron.ts).
 *
 * With `--connect <socket>` the process is instead the link between Claude Code and an open window
 * (docs/27-ai-side-bar.md): it loads nothing of the server, reads none of TeXforge's folders, and
 * only passes lines between its standard streams and that window's socket (main/ai/live-mcp.ts).
 * On a Mac /usr/bin/nc is the link instead (linkToWindow there), and this process only where nc is
 * missing: started on a Mac, it has an icon in the Dock for the moment before this script runs.
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { app } from 'electron';

import type { runInApp } from '../mcp/electron.ts';
import { chktexDir } from './assist/chktex-service.ts';
import { coreDataDir } from './data-dir.ts';

export const isMcpLaunch = (env: NodeJS.ProcessEnv): boolean => env.TEXFORGE_MCP === '1';

/** `--connect <socket>`: this process only passes lines between its standard streams and an open window. */
export function relayTarget(argv: readonly string[]): string | null {
  const i = argv.indexOf('--connect');
  const p = i >= 0 ? argv[i + 1] : undefined;
  return p && path.isAbsolute(p) ? p : null;
}

/**
 * How long after `ready` the relay quits. Quit at once, Chromium writes its "Local State" into the
 * folder just removed, which then stays in the temporary folder.
 */
const SETTLE_MS = 200;

export interface RelayStreams {
  stdin: NodeJS.ReadableStream;
  stdout: NodeJS.WritableStream;
  stderr: NodeJS.WritableStream;
}

/** Passes what comes in to the socket and back until one side closes; `end` is called once. */
export function startRelay(socket: string, end: (code: number) => void, io: RelayStreams = process): void {
  let ended = false;
  const once = (code: number): void => {
    if (ended) return;
    ended = true;
    end(code);
  };
  const s = net.connect(socket);
  io.stdin.pipe(s);
  s.pipe(io.stdout);
  s.on('error', (e) => {
    io.stderr.write(`texforge-mcp: ${e.message}\n`);
    once(1);
  });
  s.on('close', () => once(0));
  // the assistant has gone: an error left unheard would open Electron's dialog
  io.stdin.on('error', () => once(0));
  io.stdout.on('error', () => once(0));
  io.stderr.on('error', () => undefined);
}

/** Shows nothing: no Dock icon, and Chromium's files in a folder of their own, which the returned function removes as it quits. */
function stayHidden(): (code: number) => void {
  const own = fs.mkdtempSync(path.join(os.tmpdir(), 'texforge-mcp-app-'));
  app.setPath('userData', own);
  app.setPath('sessionData', own);
  app.disableHardwareAcceleration();
  if (process.platform === 'darwin') app.setActivationPolicy('prohibited');
  return (code) => {
    fs.rmSync(own, { recursive: true, force: true });
    app.exit(code);
  };
}

/** Turns this process into the MCP server, or the relay: call before the app is ready, instead of the window's start. */
export function startMcpMode(given: string | null, io: RelayStreams = process): void {
  const socket = relayTarget(process.argv);
  if (socket !== null) {
    const end = stayHidden();
    let leaving = false;
    // the lines pass at once; quitting waits until Chromium has finished starting, and a moment more
    const leave = (code: number): void => {
      if (leaving) return;
      leaving = true;
      void app.whenReady().then(() => setTimeout(() => end(code), SETTLE_MS));
    };
    // SIGINT and SIGTERM are a wish to quit to Electron, and a quit would pass `end` by and leave the
    // folder behind; Claude Code in print mode ends its server with both, and SIGKILL 400 ms later
    app.on('before-quit', (e) => {
      e.preventDefault();
      leave(0);
    });
    startRelay(socket, leave, io);
    return;
  }
  // TeXforge's settings folder, as the app would use it; then Chromium is given one of its own
  const settingsDir = given ?? app.getPath('userData');
  const dataDir = coreDataDir({ platform: process.platform, userData: settingsDir, userDataGiven: given !== null, env: process.env, home: os.homedir() });
  process.env.TEXFORGE_DATA_DIR = dataDir;
  const end = stayHidden();
  void app
    .whenReady()
    .then(async () => {
      const m = (await import(pathToFileURL(path.join(__dirname, 'mcp.mjs')).href)) as { runInApp: typeof runInApp };
      const skip = app.isPackaged ? 1 : 2;
      const code = await m.runInApp({
        args: process.argv.slice(skip),
        settingsDir,
        dataDir,
        resourcesDir: process.env.TEXFORGE_RESOURCES_DIR ?? null,
        packaged: app.isPackaged,
        outDir: __dirname,
        appCommand: app.isPackaged ? [process.execPath] : [process.execPath, app.getAppPath()],
        chktexDir: chktexDir(app.isPackaged, process.resourcesPath, process.env, __dirname),
        version: app.getVersion(),
      });
      end(code);
    })
    .catch((e: unknown) => {
      process.stderr.write(`texforge-mcp: ${(e as Error).stack ?? String(e)}\n`);
      end(1);
    });
}
