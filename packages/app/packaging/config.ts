/**
 * The electron-builder configuration, as an object (package.ts passes it to electron-builder's
 * `build()`), modelled on the `build` section of Clew's package.json.
 *
 * What differs from Clew, and why:
 * - The app directory is a staging directory (stage.ts) holding only a generated package.json
 *   and the bundles: this is an npm-workspaces monorepo with hoisted node_modules, and the app's
 *   own package.json names workspace packages and development tools that must not ship.
 *   `!node_modules/**` in `files` keeps electron-builder's dependency collector out (below).
 * - Electron is taken from the development install (`electronDist`), the same binary the tests
 *   run, so nothing is downloaded. electron-builder then keeps Electron's default_app.asar,
 *   which it removes only from a distribution it downloaded itself: `afterExtract` removes it.
 * - Electron's Info.plist asks for camera, microphone and Bluetooth in its usage strings;
 *   TeXforge uses none (main refuses every permission request), so they are removed.
 * - Notarising is off unless asked for (`notarize: false` here and the Apple variables removed
 *   from the environment by package.ts): a signed test build must never upload anything.
 * - Entitlements: allow-jit only (build-resources/entitlements.mac*.plist say why).
 * - No update information, no blockmap, never publish: there is no update feed yet.
 */

import { readFileSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';

import { APP_ID, ARCH, CATEGORY, COPYRIGHT, PRODUCT_NAME, distDir, electronPackageDir, repoRoot, stagedAppDir, stagedResourcesDir } from './identity.ts';

/**
 * The format of the dmg that ships: lzma, measured 102 MB against 135 MB for electron-builder's
 * lzfse (ULFO) on the 0.1.0-beta.1 image. Needs macOS 10.15; Electron 44 itself needs macOS 12.
 */
export const DMG_FORMAT = 'ULMO';

/**
 * Electron's fuses (one-byte switches compiled into Electron Framework), as the release build has
 * them. electron-builder flips them just before signing; check.ts reads them back. Index = the
 * fuse's position in the wire (@electron/fuses FuseV1Options); Electron 44 has 9.
 *
 *   RunAsNode off                        ELECTRON_RUN_AS_NODE cannot turn the app into a Node binary
 *   EnableNodeOptionsEnvironmentVariable NODE_OPTIONS is ignored (no --require of other code)
 *   EnableNodeCliInspectArguments off    --inspect and its kind are ignored (no debugger attaches)
 *   EnableEmbeddedAsarIntegrityValidation app.asar is checked against the hash in Info.plist
 *   OnlyLoadAppFromAsar on               the app is loaded from app.asar only, never from app/
 *   GrantFileProtocolExtraPrivileges off file:// gets no extra privileges: the app's pages come
 *                                        from texforge://app/ and file:// requests are refused
 *
 * EnableCookieEncryption, LoadBrowserProcessSpecificV8Snapshot and WasmTrapHandlers keep
 * Electron's defaults (off, off, on): no cookies are kept, no custom snapshot, and the trap
 * handlers make WebAssembly faster.
 */
export const FUSES = [
  { index: 0, name: 'RunAsNode', option: 'runAsNode', on: false },
  { index: 1, name: 'EnableCookieEncryption', option: null, on: false },
  { index: 2, name: 'EnableNodeOptionsEnvironmentVariable', option: 'enableNodeOptionsEnvironmentVariable', on: false },
  { index: 3, name: 'EnableNodeCliInspectArguments', option: 'enableNodeCliInspectArguments', on: false },
  { index: 4, name: 'EnableEmbeddedAsarIntegrityValidation', option: 'enableEmbeddedAsarIntegrityValidation', on: true },
  { index: 5, name: 'OnlyLoadAppFromAsar', option: 'onlyLoadAppFromAsar', on: true },
  { index: 6, name: 'LoadBrowserProcessSpecificV8Snapshot', option: null, on: false },
  { index: 7, name: 'GrantFileProtocolExtraPrivileges', option: 'grantFileProtocolExtraPrivileges', on: false },
  { index: 8, name: 'WasmTrapHandlers', option: null, on: true },
] as const;

/** The fuse the packaged smoke test turns back on in its copy, so that Playwright can drive it. */
export const INSPECT_FUSE = 3;

export function electronFuses(): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const f of FUSES) if (f.option) out[f.option] = f.on;
  return out;
}

/** Identifiers of the document types the app declares (Info.plist). */
export const TEX_UTI = 'org.tug.tex';

export interface ConfigOptions {
  /** Signing identity without its "Developer ID Application: " prefix, or null for unsigned. */
  identity: string | null;
  notarize: boolean;
  version: string;
}

export function electronVersion(): string {
  return (JSON.parse(readFileSync(path.join(electronPackageDir, 'package.json'), 'utf8')) as { version: string }).version;
}

/** Info.plist additions: document types (.tex files and folders) and folder-access prompts. */
export function extendInfo(): Record<string, unknown> {
  return {
    CFBundleDocumentTypes: [
      {
        CFBundleTypeName: 'TeX Document',
        CFBundleTypeRole: 'Editor',
        // Offered in Open With, never taken as the default from an installed TeX editor.
        LSHandlerRank: 'Alternate',
        LSItemContentTypes: [TEX_UTI],
        CFBundleTypeIconFile: 'icon.icns',
      },
      {
        CFBundleTypeName: 'Folder',
        CFBundleTypeRole: 'Viewer',
        LSHandlerRank: 'Alternate',
        LSItemContentTypes: ['public.folder'],
      },
    ],
    // Imported, not exported: TeXforge does not own the type. Declared so that `.tex` is
    // recognised on a Mac with no TeX distribution; one installed (MacTeX) declares the same.
    UTImportedTypeDeclarations: [
      {
        UTTypeIdentifier: TEX_UTI,
        UTTypeDescription: 'TeX Document',
        UTTypeConformsTo: ['public.plain-text'],
        UTTypeTagSpecification: { 'public.filename-extension': ['tex'], 'public.mime-type': ['text/x-tex'] },
      },
    ],
    NSDocumentsFolderUsageDescription: 'TeXforge opens TeX projects stored in your Documents folder.',
    NSDesktopFolderUsageDescription: 'TeXforge opens TeX projects stored on your Desktop.',
    NSDownloadsFolderUsageDescription: 'TeXforge opens TeX projects stored in your Downloads folder.',
    NSRemovableVolumesUsageDescription: 'TeXforge opens TeX projects stored on removable volumes.',
    NSNetworkVolumesUsageDescription: 'TeXforge opens TeX projects stored on network volumes.',
    // Electron's own Info.plist carries these; null removes a key (electron-builder drops nulls).
    NSCameraUsageDescription: null,
    NSMicrophoneUsageDescription: null,
    NSAudioCaptureUsageDescription: null,
    NSBluetoothAlwaysUsageDescription: null,
    NSBluetoothPeripheralUsageDescription: null,
  };
}

/** electron-builder hook, after Electron is copied: remove its default app (see above). */
export function removeDefaultApp(context: { appOutDir: string }): void {
  for (const name of readdirSync(context.appOutDir)) {
    if (name.endsWith('.app')) rmSync(path.join(context.appOutDir, name, 'Contents', 'Resources', 'default_app.asar'), { force: true });
  }
}

/**
 * Electron's unpacked distribution for the build's architecture: the development install when
 * the build is for this machine's architecture, otherwise a download of the same version, which
 * package.ts fetches (checksum verified) and unpacks here.
 */
export function electronDist(): string {
  if (ARCH === process.arch) return path.join(electronPackageDir, 'dist');
  return path.join(repoRoot, 'node_modules', '.cache', 'texforge-electron', `electron-v${electronVersion()}-darwin-${ARCH}`);
}

/** The configuration for one build. `Configuration` is electron-builder's type, kept loose here. */
export function builderConfig(o: ConfigOptions): Record<string, unknown> {
  return {
    appId: APP_ID,
    productName: PRODUCT_NAME,
    copyright: COPYRIGHT,
    electronVersion: electronVersion(),
    electronDist: electronDist(),
    // Bundled JavaScript only: nothing to rebuild, no node_modules to collect.
    npmRebuild: false,
    nodeGypRebuild: false,
    asar: true,
    afterExtract: removeDefaultApp,
    electronFuses: electronFuses(),
    directories: {
      app: stagedAppDir,
      output: distDir,
      buildResources: 'build-resources',
    },
    // Relative to the app directory. Source maps are left out (they would carry the sources).
    // `!node_modules`: electron-builder's dependency collector does not stop at the staged
    // package.json (which has no dependencies); it walks up to packages/app and the workspace
    // root and would copy every workspace package and its sources into the archive (seen in the
    // first build). Clew excludes node_modules the same way.
    files: ['package.json', 'out/**/*', '!out/**/*.map', '!node_modules/**/*'],
    extraResources: [{ from: stagedResourcesDir, to: '.', filter: ['**/*', '!**/.DS_Store'] }],
    extraMetadata: { version: o.version },
    publish: null,
    mac: {
      category: CATEGORY,
      icon: 'build-resources/icon.icns',
      target: [{ target: 'dir', arch: [ARCH] }],
      identity: o.identity,
      hardenedRuntime: true,
      gatekeeperAssess: false,
      entitlements: 'build-resources/entitlements.mac.plist',
      entitlementsInherit: 'build-resources/entitlements.mac.inherit.plist',
      notarize: o.notarize,
      extendInfo: extendInfo(),
      darkModeSupport: true,
    },
    dmg: {
      title: PRODUCT_NAME,
      // Named so for every architecture (electron-builder's default leaves `x64` out).
      artifactName: '${productName}-${version}-${arch}.dmg',
      // electron-builder's schema stops at ULFO (lzfse); package.ts converts the image to
      // DMG_FORMAT before signing it.
      format: 'ULFO',
      // package.ts signs the image itself (codesign --timestamp), as Clew does.
      sign: false,
      writeUpdateInfo: false,
      contents: [
        { x: 140, y: 200, type: 'file' },
        { x: 400, y: 200, type: 'link', path: '/Applications' },
      ],
      window: { width: 540, height: 380 },
    },
  };
}
