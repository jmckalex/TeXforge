/**
 * Who the packaged app is, and where packaging reads and writes. One place, so that the
 * electron-builder configuration, the staging, the checks and the tests agree.
 *
 * The version lives here rather than in packages/app/package.json (whose 0.0.0 is the
 * workspace's) so that a release is stamped by packaging alone; TEXFORGE_PACKAGE_VERSION
 * overrides it for a build that is not the release (Clew's CLEW_PACKAGE_VERSION).
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PRODUCT_NAME = 'TeXforge';
/** The owner's convention (Clew is org.jmckalex.clew). */
export const APP_ID = 'org.jmckalex.texforge';
export const RELEASE_VERSION = '0.7.4';
export const CATEGORY = 'public.app-category.productivity';
export const LICENCE = 'AGPL-3.0-or-later';
export const AUTHOR = 'J. McKenzie Alexander';
export const COPYRIGHT = `Copyright © 2026 ${AUTHOR}. Free software under the GNU AGPL, version 3 or later.`;
export const DESCRIPTION = 'Live-preview editor for TeX and LaTeX, built on incremental WebAssembly TeX engines';

export function packageVersion(env: NodeJS.ProcessEnv = process.env): string {
  const v = env.TEXFORGE_PACKAGE_VERSION;
  if (v === undefined || v === '') return RELEASE_VERSION;
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(v)) throw new Error(`TEXFORGE_PACKAGE_VERSION=${v} is not a semantic version`);
  return v;
}

/**
 * The architecture of a build: Apple silicon unless TEXFORGE_PACKAGE_ARCH=x64 asks for Intel. The
 * application has no native code of its own (the engines and the renderer are WebAssembly), so
 * the two builds differ only in Electron.
 */
export type PackageArch = 'arm64' | 'x64';
export function packageArch(env: NodeJS.ProcessEnv = process.env): PackageArch {
  const a = env.TEXFORGE_PACKAGE_ARCH;
  if (a === undefined || a === '' || a === 'arm64') return 'arm64';
  if (a === 'x64') return 'x64';
  throw new Error(`TEXFORGE_PACKAGE_ARCH=${a} is neither arm64 nor x64`);
}
export const ARCH: PackageArch = packageArch();
/** The same, as `lipo -archs` names it. */
export const MACHO_ARCH = ARCH === 'x64' ? 'x86_64' : 'arm64';
/** electron-builder names the folder after the arch, and leaves the name off for x64. */
export const BUILD_FOLDER = ARCH === 'x64' ? 'mac' : `mac-${ARCH}`;

export const packagingDir = path.dirname(fileURLToPath(import.meta.url));
export const appDir = path.resolve(packagingDir, '..');
export const repoRoot = path.resolve(appDir, '../..');
export const buildResourcesDir = path.join(appDir, 'build-resources');
/**
 * Everything packaging writes (ignored by git). TEXFORGE_PACKAGE_OUT puts a build somewhere else,
 * so that a local test build never empties dist-app/ and the release build in it; inside the
 * repository (the mirror build finds node_modules from there) and git-ignored, such as
 * packages/app/dist/<name>/.
 */
export const distDir = process.env.TEXFORGE_PACKAGE_OUT ? path.resolve(process.env.TEXFORGE_PACKAGE_OUT) : path.join(appDir, 'dist-app');
export const stageDir = path.join(distDir, 'stage');
/** The mirror in which bin/build.ts runs, so that the development `out/` is never touched. */
export const mirrorDir = path.join(stageDir, 'build');
/** The application directory electron-builder packs into app.asar: package.json and out/. */
export const stagedAppDir = path.join(stageDir, 'app');
/** Files that go to Contents/Resources beside app.asar (LICENSE, NOTICES, …). */
export const stagedResourcesDir = path.join(stageDir, 'resources');

export const appBundle = (version = packageVersion()): { app: string; dmg: string } => ({
  app: path.join(distDir, BUILD_FOLDER, `${PRODUCT_NAME}.app`),
  dmg: path.join(distDir, `${PRODUCT_NAME}-${version}-${ARCH}.dmg`),
});

/** Electron as installed for development: its version and the unpacked distribution. */
export const electronPackageDir = path.join(repoRoot, 'node_modules', 'electron');
