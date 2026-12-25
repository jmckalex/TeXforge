/**
 * Packages TeXforge for Windows or Linux, on a Mac (other.ts says what and why):
 *
 *   npm run package:win -w @texforge/app                    Windows x64: an NSIS installer and a zip
 *   npm run package:linux -w @texforge/app                  Linux x64: an AppImage, a .deb, a .tar.gz
 *   npm run package:linux -w @texforge/app -- --arch arm64  Linux arm64: the same
 *   … -- --dir                                              the unpacked folder only (quick check)
 *
 * Output: dist-app/<platform>-<arch>/ (or under TEXFORGE_PACKAGE_OUT), with electron-builder's
 * unpacked folder (`win-unpacked`, `linux-unpacked`, `linux-arm64-unpacked`) beside the
 * artifacts. Only that folder is emptied first: the rest of dist-app/ (the macOS builds) is left.
 *
 * Nothing is signed (there is no Windows certificate, and a Linux package has no signature of
 * this kind), and nothing is uploaded: every Apple and code-signing variable is taken out of the
 * environment before electron-builder runs, as package.ts does for an unsigned Mac build.
 * TEXFORGE_PACKAGE_VERSION=<semver> stamps a build that is not the release (identity.ts).
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, createReadStream, existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';

import { electronVersion } from './config.ts';
import { appDir, buildResourcesDir, packageVersion, stagedResourcesDir } from './identity.ts';
import { noticesFile, updateNotices } from './notices.ts';
import { LINUX_ICON_SIZES, LINUX_RESOURCE_ICON, LINUX_RESOURCE_ICON_SIZE, OTHER_TARGETS, artifactNames, checkTarget, electronDistMarker, electronPlatform, linuxIconsDir, nsisSevenZipFilter, otherBuilderConfig, otherElectronDist, otherOutDir, textFor, unpackedDir, type OtherArch, type OtherPlatform } from './other.ts';
import { takeAppleCredentials } from './package.ts';
import { MCP_LAUNCHER, MCP_LAUNCHER_WIN, TEX_DIR, mcpLauncherSource } from './resources.ts';
import { stage } from './stage.ts';

/** Signing variables of electron-builder's Windows signing, besides the CSC_* package.ts removes. */
const WINDOWS_SIGNING_VARS = ['WIN_CSC_LINK', 'WIN_CSC_KEY_PASSWORD', 'AZURE_TENANT_ID', 'AZURE_CLIENT_ID', 'AZURE_CLIENT_SECRET'] as const;

export interface OtherOptions {
  platform: OtherPlatform;
  arch: OtherArch;
  /** The unpacked folder only, no installer or archive. */
  dir: boolean;
}

export function parseOtherArgs(argv: readonly string[]): OtherOptions {
  let platform: string | null = null;
  let arch = 'x64';
  let dir = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--win' || a === '--linux') {
      if (platform) throw new Error('give one of --win and --linux');
      platform = a.slice(2);
    } else if (a === '--arch') arch = argv[++i] ?? '';
    else if (a === '--dir') dir = true;
    else throw new Error(`unknown argument ${a} (use --win or --linux, --arch x64|arm64, --dir)`);
  }
  if (!platform) throw new Error('give --win or --linux');
  return { ...checkTarget(platform, arch), dir };
}

/** Electron for the target: downloaded (checksum verified by @electron/get) and unpacked once. */
async function ensureElectron(p: OtherPlatform, a: OtherArch): Promise<string> {
  const dist = otherElectronDist(p, a);
  if (existsSync(path.join(dist, electronDistMarker(p)))) return dist;
  const { downloadArtifact } = await import('@electron/get');
  const zip = await downloadArtifact({ version: electronVersion(), platform: electronPlatform(p), arch: a, artifactName: 'electron' });
  await rm(dist, { recursive: true, force: true });
  await mkdir(dist, { recursive: true });
  execFileSync('ditto', ['-x', '-k', zip, dist], { stdio: 'pipe' });
  if (!existsSync(path.join(dist, electronDistMarker(p)))) throw new Error(`no ${electronDistMarker(p)} in ${zip}`);
  console.log(`  • Electron ${electronVersion()} for ${electronPlatform(p)}-${a} unpacked from ${path.basename(zip)}`);
  return dist;
}

export async function sha256(file: string): Promise<string> {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(file)) h.update(chunk as Buffer);
  return h.digest('hex');
}

export async function packageOther(o: OtherOptions): Promise<{ unpacked: string; artifacts: string[] }> {
  takeAppleCredentials(process.env, false);
  for (const k of WINDOWS_SIGNING_VARS) delete process.env[k];
  process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'false';
  // macOS's tar and ditto would add AppleDouble files (`._name`) for extended attributes to an archive
  process.env.COPYFILE_DISABLE = '1';
  const filter = nsisSevenZipFilter(o.platform, o.arch);
  if (filter) process.env.ELECTRON_BUILDER_7Z_FILTER = filter;
  else delete process.env.ELECTRON_BUILDER_7Z_FILTER;
  const version = packageVersion();

  if (await updateNotices()) console.log(`  • ${path.relative(process.cwd(), noticesFile)} regenerated: it differed from what the app bundles (commit it)`);
  if (o.platform === 'win' && !existsSync(path.join(buildResourcesDir, 'icon.ico'))) {
    const { makeIco } = await import('./make-icon.ts');
    makeIco();
  }
  const electron = await ensureElectron(o.platform, o.arch);

  await rm(otherOutDir(o.platform, o.arch), { recursive: true, force: true });
  const staged = await stage(version);
  // What differs from the Mac's staging: Chromium's licences as the target's Electron has them,
  // and the notices naming the places as they are on the target.
  copyFileSync(path.join(electron, 'LICENSES.chromium.html'), path.join(stagedResourcesDir, 'LICENSES.chromium.html'));
  for (const rel of ['NOTICES', path.join(TEX_DIR, 'licenses', 'README.txt')]) {
    const f = path.join(stagedResourcesDir, rel);
    writeFileSync(f, textFor(o.platform, readFileSync(f, 'utf8')));
  }
  if (o.platform === 'win') {
    // the MCP server's launcher as Windows runs one: a batch file, not the shell script
    rmSync(path.join(stagedResourcesDir, 'bin', MCP_LAUNCHER));
    copyFileSync(mcpLauncherSource(MCP_LAUNCHER_WIN), path.join(stagedResourcesDir, 'bin', MCP_LAUNCHER_WIN));
  }
  console.log(`  • staged ${staged.appFiles.length} files for app.asar, ${staged.resources.length} for resources`);
  if (o.platform === 'linux') {
    // the hicolor sizes, as make-icon.ts draws them for the Mac (the small drawing up to 32 px)
    await mkdir(linuxIconsDir, { recursive: true });
    for (const px of LINUX_ICON_SIZES) {
      const svg = path.join(buildResourcesDir, px <= 32 ? 'icon-small.svg' : 'icon.svg');
      execFileSync('rsvg-convert', ['--width', String(px), '--height', String(px), '--format', 'png', '--output', path.join(linuxIconsDir, `${px}x${px}.png`), svg]);
    }
    // resources/icon.png: the windows' icon and Help → About's (src/main/linux-icon.ts)
    copyFileSync(path.join(linuxIconsDir, `${LINUX_RESOURCE_ICON_SIZE}x${LINUX_RESOURCE_ICON_SIZE}.png`), path.join(stagedResourcesDir, LINUX_RESOURCE_ICON));
  }

  const { build, Platform, Arch } = await import('electron-builder');
  const platform = o.platform === 'win' ? Platform.WINDOWS : Platform.LINUX;
  await build({
    projectDir: appDir,
    targets: platform.createTarget(o.dir ? ['dir'] : [...OTHER_TARGETS[o.platform]], Arch[o.arch]),
    config: otherBuilderConfig({ platform: o.platform, arch: o.arch, version }) as never,
    publish: 'never',
  });

  const unpacked = unpackedDir(o.platform, o.arch);
  if (!existsSync(unpacked)) throw new Error(`electron-builder did not produce ${unpacked}`);
  const artifacts = o.dir ? [] : Object.values(artifactNames(o.platform, o.arch, version)).map((n) => path.join(otherOutDir(o.platform, o.arch), n));
  const missing = artifacts.filter((f) => !existsSync(f));
  if (missing.length > 0) throw new Error(`electron-builder did not produce ${missing.join(', ')}`);

  console.log(`\nPackaged for ${electronPlatform(o.platform)} ${o.arch} (unsigned), ${version}:`);
  console.log(`  ${unpacked}`);
  for (const f of artifacts) console.log(`  ${path.basename(f)}  ${statSync(f).size} bytes  sha256 ${await sha256(f)}`);
  return { unpacked, artifacts };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await packageOther(parseOtherArgs(process.argv.slice(2)));
}
