/**
 * Packages TeXforge for macOS (Apple silicon; with TEXFORGE_PACKAGE_ARCH=x64 for Intel, in
 * `dist-app/mac/` and `TeXforge-<version>-x64.dmg`), following the owner's recipe in Clew
 * (~/Source/Clew/Clew-app/scripts/package.js), whose header records what was learnt about
 * electron-builder, signing and notarising on this machine:
 *
 *   npm run package -w @texforge/app                 dist-app/mac-arm64/TeXforge.app, UNSIGNED (quick check)
 *   npm run package:dmg -w @texforge/app             + dist-app/TeXforge-<version>-arm64.dmg (unsigned)
 *   npm run package:dmg -w @texforge/app -- --sign   the app signed (hardened runtime, entitlements),
 *                                                    the dmg signed; nothing is uploaded
 *   npm run package:dist -w @texforge/app            --dmg --sign --notarize: the app notarised and
 *                                                    stapled before the dmg is built, then the dmg
 *                                                    signed, notarised and stapled
 *
 * Steps: regenerate NOTICES (notices.ts); render the icon if it is missing (make-icon.ts); stage
 * the bundles and resources (stage.ts); electron-builder with the configuration of config.ts;
 * then, as asked, verify the signature, sign the dmg, notarise and staple. dist-app/ is emptied
 * first, so every build starts from a clean output directory.
 *
 * Signing (--sign) uses the one "Developer ID Application" identity in the login keychain. Without
 * it, CSC_IDENTITY_AUTO_DISCOVERY=false and identity null, so a test build never touches the
 * certificate. CSC_LINK, CSC_NAME and the like are removed from electron-builder's environment so
 * that nothing ambient changes who signs.
 *
 * Notarising (--notarize, which implies --sign and needs --dmg) needs APPLE_ID,
 * APPLE_APP_SPECIFIC_PASSWORD and APPLE_TEAM_ID in the environment, the path Clew proved. They are
 * checked to be set and never printed. electron-builder notarises the moment it finds Apple
 * credentials in its environment, so (as in Clew) every APPLE_* variable is removed from the
 * environment unless --notarize is given, and `mac.notarize` is false in the configuration too.
 * A signed test build therefore cannot upload anything.
 *
 * TEXFORGE_PACKAGE_VERSION=<semver> stamps a build that is not the release (identity.ts).
 */

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';

import { DMG_FORMAT, builderConfig, electronDist, electronVersion } from './config.ts';
import { ARCH, appBundle, appDir, buildResourcesDir, distDir, packageVersion } from './identity.ts';
import { developerIdIdentity, run, runSecret } from './macos.ts';
import { noticesFile, updateNotices } from './notices.ts';
import { stage } from './stage.ts';

const APPLE_VARS = [
  'APPLE_ID',
  'APPLE_APP_SPECIFIC_PASSWORD',
  'APPLE_TEAM_ID',
  'APPLE_API_KEY',
  'APPLE_API_KEY_ID',
  'APPLE_API_ISSUER',
  'APPLE_KEYCHAIN',
  'APPLE_KEYCHAIN_PROFILE',
] as const;
const SIGNING_VARS = ['CSC_LINK', 'CSC_KEY_PASSWORD', 'CSC_NAME', 'CSC_KEYCHAIN', 'CSC_INSTALLER_LINK', 'CSC_INSTALLER_KEY_PASSWORD'] as const;

export interface PackageOptions {
  dmg: boolean;
  sign: boolean;
  notarize: boolean;
}

export function parseArgs(argv: readonly string[]): PackageOptions {
  const known = new Set(['--dmg', '--sign', '--notarize']);
  const unknown = argv.filter((a) => !known.has(a));
  if (unknown.length > 0) throw new Error(`unknown argument(s): ${unknown.join(' ')} (use --dmg, --sign, --notarize)`);
  const notarize = argv.includes('--notarize');
  const o = { dmg: argv.includes('--dmg'), sign: notarize || argv.includes('--sign'), notarize };
  if (o.notarize && !o.dmg) throw new Error('--notarize requires --dmg (a ticket is stapled to the disk image)');
  return o;
}

/**
 * Take the Apple credentials out of the environment, returning them only if notarising. Called
 * before anything else runs, so no child process (electron-builder's included) inherits them
 * unless they are meant for it.
 */
export interface AppleCredentials {
  APPLE_ID: string;
  APPLE_APP_SPECIFIC_PASSWORD: string;
  APPLE_TEAM_ID: string;
}

export function takeAppleCredentials(env: NodeJS.ProcessEnv, notarize: boolean): AppleCredentials | null {
  const saved: Record<string, string | undefined> = {};
  for (const k of APPLE_VARS) {
    saved[k] = env[k];
    delete env[k];
  }
  for (const k of SIGNING_VARS) delete env[k];
  if (!notarize) return null;
  const missing = ['APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID'].filter((k) => !saved[k]);
  if (missing.length > 0) throw new Error(`--notarize needs ${missing.join(', ')} in the environment`);
  return { APPLE_ID: saved.APPLE_ID!, APPLE_APP_SPECIFIC_PASSWORD: saved.APPLE_APP_SPECIFIC_PASSWORD!, APPLE_TEAM_ID: saved.APPLE_TEAM_ID! };
}

/**
 * A build for another architecture than this machine's needs that architecture's Electron: the
 * same version as the development install, downloaded from Electron's releases by @electron/get
 * (which verifies it against the release's SHASUMS256.txt) and unpacked with ditto, which keeps
 * the frameworks' symbolic links.
 */
async function ensureElectronDist(): Promise<void> {
  const dist = electronDist();
  if (existsSync(path.join(dist, 'Electron.app'))) return;
  const { downloadArtifact } = await import('@electron/get');
  const zip = await downloadArtifact({ version: electronVersion(), platform: 'darwin', arch: ARCH, artifactName: 'electron' });
  await rm(dist, { recursive: true, force: true });
  await mkdir(dist, { recursive: true });
  execFileSync('ditto', ['-x', '-k', zip, dist], { stdio: 'pipe' });
  if (!existsSync(path.join(dist, 'Electron.app'))) throw new Error(`no Electron.app in ${zip}`);
  console.log(`  • Electron ${electronVersion()} for ${ARCH} unpacked from ${path.basename(zip)}`);
}

export async function packageApp(o: PackageOptions): Promise<{ app: string; dmg: string | null }> {
  const creds = takeAppleCredentials(process.env, o.notarize);
  if (!o.sign) process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'false';
  const version = packageVersion();
  const identity = o.sign ? developerIdIdentity() : null;
  if (identity) console.log(`  • signing as ${identity.name}`);
  if (creds && identity && creds.APPLE_TEAM_ID !== identity.team) {
    throw new Error(`APPLE_TEAM_ID does not match the signing identity's team (${identity.team})`);
  }

  if (await updateNotices()) console.log(`  • ${path.relative(process.cwd(), noticesFile)} regenerated: it differed from what the app bundles (commit it)`);
  if (!existsSync(path.join(buildResourcesDir, 'icon.icns'))) {
    const { makeIcon } = await import('./make-icon.ts');
    makeIcon();
  }

  await ensureElectronDist();
  await rm(distDir, { recursive: true, force: true });
  const staged = await stage(version);
  console.log(`  • staged ${staged.appFiles.length} files for app.asar, ${staged.resources.length} for Resources`);

  // electron-builder reads the Apple variables when it notarises; they are present only now.
  if (creds) Object.assign(process.env, creds);
  const { build, Platform, Arch } = await import('electron-builder');
  await build({
    projectDir: appDir,
    targets: Platform.MAC.createTarget(o.dmg ? ['dmg'] : ['dir'], Arch[ARCH]),
    config: builderConfig({ identity: identity?.builderName ?? null, notarize: o.notarize, version }) as never,
    publish: 'never',
  });

  const { app, dmg } = appBundle(version);
  if (!existsSync(app)) throw new Error(`electron-builder did not produce ${app}`);
  if (o.dmg && !existsSync(dmg)) throw new Error(`electron-builder did not produce ${dmg}`);

  if (o.dmg) {
    // Recompress the image (electron-builder's own formats stop at lzfse); before signing it.
    const converted = `${dmg.slice(0, -4)}.${DMG_FORMAT}.dmg`;
    run('hdiutil', ['convert', dmg, '-format', DMG_FORMAT, '-o', converted, '-quiet']);
    await rename(converted, dmg);
  }

  if (identity) {
    // A signature that fails here would fail notarisation minutes later.
    run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app]);
  }
  if (identity && o.dmg) {
    // electron-builder signs the app but leaves the image unsigned; an unsigned dmg has no
    // signature for Gatekeeper to assess, even stapled. Apple's order: sign, notarise, staple.
    run('codesign', ['--sign', identity.sha1, '--timestamp', '--force', dmg]);
    run('codesign', ['--verify', '--strict', '--verbose=2', dmg]);
  }

  if (creds) {
    // The app inside the dmg was notarised and stapled by electron-builder before the image was
    // made (so a copy dragged out launches offline). Now the image itself.
    runSecret(
      'xcrun',
      ['notarytool', 'submit', dmg, '--apple-id', creds.APPLE_ID, '--password', creds.APPLE_APP_SPECIFIC_PASSWORD, '--team-id', creds.APPLE_TEAM_ID, '--wait'],
      `xcrun notarytool submit ${path.basename(dmg)} --wait   (credentials from the environment, not shown)`,
    );
    for (const k of Object.keys(creds)) delete process.env[k];
    run('xcrun', ['stapler', 'staple', dmg]);
    run('xcrun', ['stapler', 'staple', app]);
    console.log('\n  • notarised and stapled; verifying (packaging/check.ts --notarized)');
    run(process.execPath, ['--no-warnings', path.join(appDir, 'packaging', 'check.ts'), '--notarized']);
  }

  console.log(`\n${o.notarize ? 'Notarised and stapled' : identity ? 'Packaged and signed' : 'Packaged (unsigned)'}:`);
  console.log(`  ${app}`);
  if (o.dmg) console.log(`  ${dmg}`);
  return { app, dmg: o.dmg ? dmg : null };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await packageApp(parseArgs(process.argv.slice(2)));
}
