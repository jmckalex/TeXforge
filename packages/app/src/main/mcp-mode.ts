/**
 * TeXforge started as an MCP server (docs/23-mcp.md §5): `Contents/Resources/bin/texforge-mcp`
 * runs the app's own binary with TEXFORGE_MCP=1 (no RunAsNode: that fuse stays off). This
 * process opens no window, shows nothing in the Dock, takes no single-instance lock (an open
 * TeXforge is not disturbed), and keeps Chromium's own files in a folder of its own, removed when
 * it ends. It reads TeXforge's settings folder (never writes it) and shares the data folder with
 * the app through the preparation lock. The server itself is out/mcp.mjs (mcp/electron.ts).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { app } from 'electron';

import type { runInApp } from '../mcp/electron.ts';
import { chktexDir } from './assist/chktex-service.ts';
import { coreDataDir } from './data-dir.ts';

export const isMcpLaunch = (env: NodeJS.ProcessEnv): boolean => env.TEXFORGE_MCP === '1';

/** Turns this process into the MCP server: call before the app is ready, instead of the window's start. */
export function startMcpMode(given: string | null): void {
  // TeXforge's settings folder, as the app would use it; then Chromium is given one of its own
  const settingsDir = given ?? app.getPath('userData');
  const dataDir = coreDataDir({ platform: process.platform, userData: settingsDir, userDataGiven: given !== null, env: process.env, home: os.homedir() });
  process.env.TEXFORGE_DATA_DIR = dataDir;
  const own = fs.mkdtempSync(path.join(os.tmpdir(), 'texforge-mcp-app-'));
  app.setPath('userData', own);
  app.setPath('sessionData', own);
  app.disableHardwareAcceleration();
  if (process.platform === 'darwin') app.setActivationPolicy('prohibited');
  const end = (code: number): void => {
    fs.rmSync(own, { recursive: true, force: true });
    app.exit(code);
  };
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
