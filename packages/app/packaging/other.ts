/**
 * Windows and Linux builds (handover/win-linux.md): what they are, where they go, and the
 * electron-builder configuration. The macOS build (config.ts, package.ts, check.ts) is left as
 * it is; these builds reuse its staging (stage.ts: the same app.asar, the same Resources/tex),
 * its fuses (config.ts FUSES) and its identity (identity.ts).
 *
 *   Windows x64     an NSIS installer (per user, no administrator) and a zip; unsigned: there is
 *                   no Windows certificate. The executable's icon and version resources are
 *                   written by electron-builder's own resource editor (resedit), without Wine.
 *   Linux x64/arm64 an AppImage, a .deb and a .tar.gz.
 *
 * Built on a Mac: Electron for the target is downloaded by @electron/get (checked against the
 * release's SHASUMS256.txt) and unpacked into node_modules/.cache, as package.ts does for an
 * Intel Mac build. electron-builder downloads its own tools (NSIS, the AppImage runtime, fpm).
 */

import { rmSync } from 'node:fs';
import path from 'node:path';

import { electronFuses, electronVersion } from './config.ts';
import { APP_ID, AUTHOR, COPYRIGHT, DESCRIPTION, PRODUCT_NAME, distDir, repoRoot, stageDir, stagedAppDir, stagedResourcesDir } from './identity.ts';

export type OtherPlatform = 'win' | 'linux';
export type OtherArch = 'x64' | 'arm64';

/** The architectures built for each platform. */
export const OTHER_ARCHS: Record<OtherPlatform, readonly OtherArch[]> = { win: ['x64', 'arm64'], linux: ['x64', 'arm64'] };

/** electron-builder's targets for each platform. */
export const OTHER_TARGETS: Record<OtherPlatform, readonly string[]> = { win: ['nsis', 'zip'], linux: ['AppImage', 'deb', 'tar.gz'] };

/** Electron's and Node's name for the platform. */
export const electronPlatform = (p: OtherPlatform): 'win32' | 'linux' => (p === 'win' ? 'win32' : 'linux');

/** The repository, as update-check.ts's RELEASES_PAGE and shared/report.ts's ISSUE_URL name it. */
export const PROJECT_HOMEPAGE = 'https://github.com/jmckalex/TeXforge';

/** The Linux program's name (the .deb puts it at /opt/TeXforge/texforge, linked from /usr/bin). */
export const LINUX_EXECUTABLE = 'texforge';
/** The package's name in the .deb (the staged package.json's `name`). */
export const DEB_PACKAGE = 'texforge';

/** The program a build starts, relative to its unpacked folder. */
export const executableOf = (p: OtherPlatform): string => (p === 'win' ? `${PRODUCT_NAME}.exe` : LINUX_EXECUTABLE);

export function checkTarget(platform: string, arch: string): { platform: OtherPlatform; arch: OtherArch } {
  if (platform !== 'win' && platform !== 'linux') throw new Error(`unknown platform ${platform} (win or linux)`);
  if (!(OTHER_ARCHS[platform] as readonly string[]).includes(arch)) throw new Error(`${platform} is built for ${OTHER_ARCHS[platform].join(' and ')}, not ${arch}`);
  return { platform, arch: arch as OtherArch };
}

/** Where one platform and architecture's build goes (inside distDir, git-ignored). */
export const otherOutDir = (p: OtherPlatform, a: OtherArch): string => path.join(distDir, `${p}-${a}`);

/** electron-builder's unpacked folder: `win-unpacked`, `linux-unpacked`, `linux-arm64-unpacked`. */
export function unpackedDir(p: OtherPlatform, a: OtherArch): string {
  const name = p === 'win' ? 'win' : 'linux';
  return path.join(otherOutDir(p, a), a === 'x64' ? `${name}-unpacked` : `${name}-${a}-unpacked`);
}

/** The artifacts a build makes, by target. Names follow each format's custom for the architecture. */
export function artifactNames(p: OtherPlatform, a: OtherArch, version: string): Record<string, string> {
  if (p === 'win') return { nsis: `${PRODUCT_NAME}-${version}-${a}-setup.exe`, zip: `${PRODUCT_NAME}-${version}-win-${a}.zip` };
  const appImageArch = a === 'x64' ? 'x86_64' : 'arm64';
  const debArch = a === 'x64' ? 'amd64' : 'arm64';
  return {
    AppImage: `${PRODUCT_NAME}-${version}-${appImageArch}.AppImage`,
    deb: `${DEB_PACKAGE}_${version}_${debArch}.deb`,
    'tar.gz': `${PRODUCT_NAME}-${version}-linux-${a}.tar.gz`,
  };
}

/** Electron's distribution for the target, unpacked by package-other.ts. */
export function otherElectronDist(p: OtherPlatform, a: OtherArch): string {
  return path.join(repoRoot, 'node_modules', '.cache', 'texforge-electron', `electron-v${electronVersion()}-${electronPlatform(p)}-${a}`);
}

/** The 7-Zip archive inside the NSIS installer that holds the program: `app-64.7z`, `app-arm64.7z`. */
export const nsisPayload = (a: OtherArch): string => (a === 'x64' ? 'app-64.7z' : `app-${a}.7z`);

/**
 * The filter electron-builder's 7-Zip is told to use for the installer's payload
 * (ELECTRON_BUILDER_7Z_FILTER), or null for its own choice. 7-Zip 23 and later pick the ARM64
 * filter for Arm64 programs and libraries by themselves, and the installer's 7-Zip plugin
 * (nsis7z) cannot read it: on Windows on Arm the installer silently left out TeXforge.exe and
 * every DLL (found in the Parallels VM, 2026-12-20). BCJ, which nsis7z reads, replaces it.
 */
export const nsisSevenZipFilter = (p: OtherPlatform, a: OtherArch): string | null => (p === 'win' && a === 'arm64' ? 'BCJ' : null);

/** What must be in an Electron distribution for the target before electron-builder takes it. */
export const electronDistMarker = (p: OtherPlatform): string => (p === 'win' ? 'electron.exe' : 'electron');

/** electron-builder hook, after Electron is copied: remove its default app, as config.ts does on a Mac. */
export function removeDefaultAppOther(context: { appOutDir: string }): void {
  rmSync(path.join(context.appOutDir, 'resources', 'default_app.asar'), { force: true });
}

/**
 * NOTICES and tex/licenses/README.txt as they ship on Windows and Linux: the same text, with the
 * places named as they are there (`resources\tex`, not `Contents/Resources/tex`). The macOS text
 * (the committed NOTICES) is not changed.
 */
export function textFor(p: OtherPlatform, text: string): string {
  const sep = p === 'win' ? '\\' : '/';
  return text
    .replaceAll('TeXforge.app/Contents/Resources/', `resources${sep}`)
    .replaceAll('Contents/Resources/tex', `resources${sep}tex`)
    .replaceAll('Contents/Resources', 'resources')
    .replaceAll('TeXforge.app', 'TeXforge');
}

/** The configuration of one build. `Configuration` is electron-builder's type, kept loose here. */
export function otherBuilderConfig(o: { platform: OtherPlatform; arch: OtherArch; version: string }): Record<string, unknown> {
  const common: Record<string, unknown> = {
    appId: APP_ID,
    productName: PRODUCT_NAME,
    copyright: COPYRIGHT,
    electronVersion: electronVersion(),
    electronDist: otherElectronDist(o.platform, o.arch),
    npmRebuild: false,
    nodeGypRebuild: false,
    asar: true,
    afterExtract: removeDefaultAppOther,
    // The release fuses, as on a Mac (config.ts FUSES). Electron checks app.asar's integrity on
    // Windows (a resource electron-builder writes into the executable); on Linux it does not.
    electronFuses: electronFuses(),
    directories: { app: stagedAppDir, output: otherOutDir(o.platform, o.arch), buildResources: 'build-resources' },
    files: ['package.json', 'out/**/*', '!out/**/*.map', '!node_modules/**/*'],
    extraResources: [{ from: stagedResourcesDir, to: '.', filter: ['**/*', '!**/.DS_Store'] }],
    extraMetadata: { version: o.version },
    publish: null,
  };
  if (o.platform === 'win') {
    return {
      ...common,
      win: {
        icon: 'build-resources/icon.ico',
        target: OTHER_TARGETS.win.map((target) => ({ target, arch: [o.arch] })),
        // There is no Windows certificate: nothing is signed. The icon and the version resources
        // are still written (resedit, no Wine).
        signExecutable: false,
        // the zip's name (the installer's is nsis.artifactName)
        artifactName: '${productName}-${version}-win-${arch}.${ext}',
        // .tex files: none claimed. electron-builder's associations would make TeXforge the
        // default for .tex, taking it from an installed TeX editor; on a Mac TeXforge is only an
        // alternative (config.ts extendInfo). Open With… finds the program without them.
      },
      nsis: {
        // per user, in %LOCALAPPDATA%\Programs\TeXforge: no administrator, no elevation
        oneClick: false,
        perMachine: false,
        allowElevation: false,
        packElevateHelper: false,
        allowToChangeInstallationDirectory: true,
        createDesktopShortcut: true,
        createStartMenuShortcut: true,
        shortcutName: PRODUCT_NAME,
        // the settings and the data folder stay when TeXforge is removed
        deleteAppDataOnUninstall: false,
        // no blockmap: there is no update feed
        differentialPackage: false,
        unicode: true,
        license: path.join(repoRoot, 'LICENSE'),
        artifactName: '${productName}-${version}-${arch}-setup.${ext}',
      },
    };
  }
  return {
    ...common,
    // A .deb must name a homepage: the repository, which the app already names (the update
    // check's release page, Report a Problem's issue form). desktopName: Electron gives the
    // window that class (X11 WM_CLASS, Wayland app_id), so a desktop puts it under the entry.
    extraMetadata: { version: o.version, homepage: PROJECT_HOMEPAGE, desktopName: DESKTOP_NAME },
    linux: {
      target: OTHER_TARGETS.linux.map((target) => ({ target, arch: [o.arch] })),
      executableName: LINUX_EXECUTABLE,
      category: 'Office',
      synopsis: 'Live-preview editor for TeX and LaTeX',
      description: DESCRIPTION,
      maintainer: AUTHOR,
      vendor: AUTHOR,
      // .tex in a desktop's Open With list; never folders (inode/directory would offer TeXforge as
      // a file manager)
      mimeTypes: ['text/x-tex'],
      syncDesktopName: true,
      icon: linuxIconsDir,
      artifactName: '${productName}-${version}-linux-${arch}.${ext}',
    },
    // No --no-sandbox in the AppImage's desktop entry (electron-builder's default with its
    // classic AppImage runtime): Chromium's sandbox is not turned off for TeXforge. Its AppRun
    // still adds the switch where user namespaces are refused, and the program then refuses to
    // start (src/main/release-guard.ts); the .deb installs an AppArmor profile that allows them.
    appImage: { artifactName: '${productName}-${version}-${arch}.${ext}', executableArgs: [] },
    // The AppImage's runtime: the static one (AppImage's type2-runtime, APPIMAGE_TOOLSET), not
    // electron-builder's classic one, which needs libfuse2 (not installed by default on Ubuntu
    // 22.04 and later) and, on arm64, the unversioned libz.so (only in zlib1g-dev).
    toolsets: { appimage: APPIMAGE_TOOLSET },
    deb: { packageName: DEB_PACKAGE, artifactName: '${name}_${version}_${arch}.${ext}', priority: 'optional', depends: [...DEB_DEPENDS] },
  };
}

/**
 * electron-builder's AppImage toolset: 1.0.3 is the static runtime (runtime 20251108), which links
 * FUSE in and needs only `fusermount`/`fusermount3` at run time (or none, with
 * `--appimage-extract-and-run`). "0.0.0", the default, is the classic runtime.
 */
export const APPIMAGE_TOOLSET = '1.0.3';

/**
 * The .deb's Depends: electron-builder's defaults (FpmTarget `getDefaultDepends`, which a `depends`
 * list replaces), and what Electron's program links that they do not bring on a minimal system:
 * libgbm (Mesa's buffer manager) and ALSA (`libasound2t64` since Ubuntu 24.04, `libasound2` before
 * and on Debian). Found by starting the 0.7.1 .deb on minimal Ubuntu 22.04 and 24.04
 * (handover/win-linux.md).
 */
export const DEB_DEPENDS = [
  'libgtk-3-0',
  'libnotify4',
  'libnss3',
  'libxss1',
  'libxtst6',
  'xdg-utils',
  'libatspi2.0-0',
  'libuuid1',
  'libsecret-1-0',
  'libgbm1',
  'libasound2t64 | libasound2',
] as const;

/** The desktop entry's name; Electron takes it from package.json for the window's class. */
export const DESKTOP_NAME = `${LINUX_EXECUTABLE}.desktop`;

/** The Linux icons (hicolor sizes), made at packaging time from the drawings (package-other.ts). */
export const linuxIconsDir = path.join(stageDir, 'linux-icons');
export const LINUX_ICON_SIZES = [16, 24, 32, 48, 64, 128, 256, 512] as const;

/**
 * The icon in a Linux build's resources folder, for its windows and Help → About
 * (src/main/linux-icon.ts LINUX_ICON_FILE): the 256 px drawing.
 */
export const LINUX_RESOURCE_ICON = 'icon.png';
export const LINUX_RESOURCE_ICON_SIZE = 256;
