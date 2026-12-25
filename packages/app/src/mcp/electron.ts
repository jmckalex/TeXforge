/**
 * The MCP server inside the TeXforge app (docs/23-mcp.md §5): bundled as out/mcp.mjs (an ES
 * module: MuPDF's has a top-level await) and loaded by main/mcp-mode.ts when the app's own
 * binary is started by `Contents/Resources/bin/texforge-mcp`. No window, no Dock icon, no
 * single-instance lock; it quits when its input closes.
 */
import './mupdf-setup.ts';

import fs from 'node:fs';
import path from 'node:path';

import { developmentResources, resourcesIn } from '@texforge/core';

import { claimStdout, parseArgs, runServer, takeSideBarOwn, takeSideBarTicket } from './index.ts';

export interface AppRunOptions {
  /** process.argv, less the executable (and in development the app's folder). */
  args: string[];
  /** TeXforge's settings folder: settings, grants, the windows' view (read only). */
  settingsDir: string;
  dataDir: string;
  /** The packaged resources (Contents/Resources/tex): lockResources has set them. Null: the development layout. */
  resourcesDir: string | null;
  packaged: boolean;
  /** The bundle's folder (out/): its workers are beside it. */
  outDir: string;
  /** What starts TeXforge for open_in_app: the app's own executable (and in development its folder). */
  appCommand: string[];
  chktexDir: string | null;
  version: string;
}

/**
 * The server's input. On Windows, Electron's main process gives `process.stdin` as a stream that
 * ends at once (found in the Windows VM, Electron 44), though descriptor 0 is the client's pipe:
 * it is read as a file there, which ends when the client closes its end.
 */
export function serverInput(platform: NodeJS.Platform = process.platform): NodeJS.ReadableStream {
  return platform === 'win32' ? fs.createReadStream('', { fd: 0, autoClose: false, highWaterMark: 64 * 1024 }) : process.stdin;
}

const USAGE = 'usage: texforge-mcp --project <dir>   (TeXforge’s MCP server for an AI assistant; see TeXforge’s help, “Using TeXforge with an AI assistant”)';

export async function runInApp(o: AppRunOptions): Promise<number> {
  const a = parseArgs(o.args, false);
  if ('help' in a) {
    process.stderr.write(`${USAGE}\n`);
    return 0;
  }
  if ('error' in a) {
    process.stderr.write(`texforge-mcp: ${a.error}\n${USAGE}\n`);
    return 2;
  }
  if (!o.resourcesDir && o.packaged) {
    process.stderr.write('texforge-mcp: this TeXforge has no resources folder\n');
    return 2;
  }
  const write = claimStdout();
  return new Promise<number>((resolve) => {
    void runServer({
      project: a.project,
      userData: o.settingsDir,
      dataDir: o.dataDir,
      liveDataDir: o.dataDir,
      ticket: takeSideBarTicket(process.env),
      resources: o.resourcesDir ? resourcesIn(o.resourcesDir, o.dataDir) : developmentResources(),
      info: { name: 'texforge', title: 'TeXforge', version: o.version },
      tools: { appCommand: o.appCommand, chktex: { dir: o.chktexDir, workerFile: path.join(o.outDir, 'chktex-worker.cjs') }, own: takeSideBarOwn(process.env) },
      input: serverInput(),
      write,
      log: (line) => process.stderr.write(`texforge-mcp: ${line}\n`),
      exit: resolve,
    });
  });
}
