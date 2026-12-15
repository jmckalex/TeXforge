/**
 * Development: bundle in watch mode and run Electron. A change to main, preload or the core
 * restarts Electron; a change to the renderer is rebuilt, and Developer → Reload (Cmd-R) shows
 * it. Arguments are passed on: `npm run dev -w @texforge/app -- ~/papers/thesis` opens a folder.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';

import * as esbuild from 'esbuild';

import { appDir, checkPreload, configs, copyStatic } from './build.ts';

const electronPath = createRequire(import.meta.url)('electron') as string;
const args = process.argv.slice(2);

let child: ChildProcess | null = null;
let relaunch = false;
let stopping = false;

function launch(): void {
  child = spawn(electronPath, ['.', ...args], { cwd: appDir, stdio: 'inherit', env: { ...process.env, ELECTRON_ENABLE_LOGGING: '1' } });
  child.on('exit', (code) => {
    child = null;
    if (relaunch) {
      relaunch = false;
      launch();
    } else if (!stopping) void stop(code ?? 0);
  });
}

function restart(): void {
  if (child) {
    relaunch = true;
    child.kill('SIGTERM');
  } else launch();
}

const contexts: esbuild.BuildContext[] = [];
const firstBuilds: Promise<void>[] = [];
for (const { name, options } of configs()) {
  let first = true;
  let resolveFirst!: () => void;
  firstBuilds.push(new Promise((r) => (resolveFirst = r)));
  const plugin: esbuild.Plugin = {
    name: 'texforge-dev',
    setup(build) {
      build.onEnd(async (result) => {
        if (first) {
          first = false;
          resolveFirst();
          return;
        }
        if (result.errors.length > 0) return;
        if (name === 'renderer') console.log('[dev] renderer rebuilt; reload the window (Cmd-R)');
        else {
          if (name === 'preload') await checkPreload().catch((e: Error) => console.error(`[dev] ${e.message}`));
          console.log(`[dev] ${name} rebuilt; restarting Electron`);
          restart();
        }
      });
    },
  };
  contexts.push(await esbuild.context({ ...options, plugins: [plugin] }));
}

await copyStatic();
await Promise.all(contexts.map((c) => c.watch()));
await Promise.all(firstBuilds);
await checkPreload();
launch();

async function stop(code: number): Promise<void> {
  stopping = true;
  child?.kill('SIGTERM');
  await Promise.all(contexts.map((c) => c.dispose()));
  process.exit(code);
}

process.on('SIGINT', () => void stop(0));
process.on('SIGTERM', () => void stop(0));
