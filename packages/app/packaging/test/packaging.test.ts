/**
 * Unit tests of the packaging scripts: no build, no signing, nothing uploaded.
 *
 *   npm run test:packaging -w @texforge/app
 *
 * (node:test rather than vitest: the root vitest configuration includes packages/<name>/test
 * only, and packaging/ is this package's own directory.)
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';

import { INTENDED_ENTITLEMENTS } from '../check.ts';
import { TEX_UTI, builderConfig, extendInfo } from '../config.ts';
import { APP_ID, PRODUCT_NAME, RELEASE_VERSION, appDir, buildResourcesDir, packageArch, packageVersion, repoRoot } from '../identity.ts';
import { RESOURCE_OVERRIDES, lockResources } from '../../src/main/packaged-resources.ts';
import { fuseBinary, fuseIsOn, refuseDebugging } from '../../src/main/release-guard.ts';
import { runSecret } from '../macos.ts';
import { ICONSET } from '../make-icon.ts';
import { generateNotices, noticesFile } from '../notices.ts';
import { parseArgs, takeAppleCredentials } from '../package.ts';
import { forbidden, REQUIRED_APP_FILES, stagedPackageJson } from '../stage.ts';
import { MCP_LAUNCHER, stageOneResources } from '../resources.ts';

const plistJson = (file: string): Record<string, unknown> => JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8' })) as Record<string, unknown>;

describe('arguments and credentials', () => {
  test('flags: --notarize implies --sign and needs --dmg; unknown flags are refused', () => {
    assert.deepEqual(parseArgs([]), { dmg: false, sign: false, notarize: false });
    assert.deepEqual(parseArgs(['--dmg', '--sign']), { dmg: true, sign: true, notarize: false });
    assert.deepEqual(parseArgs(['--dmg', '--notarize']), { dmg: true, sign: true, notarize: true });
    assert.throws(() => parseArgs(['--notarize']), /requires --dmg/);
    assert.throws(() => parseArgs(['--sing']), /unknown argument/);
  });

  test('without --notarize every Apple and signing variable leaves the environment', () => {
    const env: NodeJS.ProcessEnv = {
      APPLE_ID: 'a',
      APPLE_APP_SPECIFIC_PASSWORD: 'p',
      APPLE_TEAM_ID: 't',
      APPLE_KEYCHAIN_PROFILE: 'k',
      APPLE_API_KEY: 'x',
      CSC_LINK: 'l',
      CSC_NAME: 'n',
      PATH: '/usr/bin',
    };
    assert.equal(takeAppleCredentials(env, false), null);
    assert.deepEqual(env, { PATH: '/usr/bin' });
  });

  test('with --notarize the three variables are returned, not left in the environment', () => {
    const env: NodeJS.ProcessEnv = { APPLE_ID: 'a', APPLE_APP_SPECIFIC_PASSWORD: 'p', APPLE_TEAM_ID: 't' };
    assert.deepEqual(takeAppleCredentials(env, true), { APPLE_ID: 'a', APPLE_APP_SPECIFIC_PASSWORD: 'p', APPLE_TEAM_ID: 't' });
    assert.deepEqual(env, {});
  });

  test('a missing credential is named, and no value is shown', () => {
    const env: NodeJS.ProcessEnv = { APPLE_ID: 'someone@example.org', APPLE_TEAM_ID: 'TEAM' };
    assert.throws(
      () => takeAppleCredentials(env, true),
      (e: Error) => /APPLE_APP_SPECIFIC_PASSWORD/.test(e.message) && !e.message.includes('someone@example.org') && !e.message.includes('TEAM'),
    );
  });

  test('a failing command run with secrets reports its label, never its arguments', () => {
    const secret = 'not-a-real-password-0000';
    for (const [file, args] of [['/usr/bin/false', ['--password', secret]], ['/nonexistent/tool', ['--password', secret]]] as const) {
      assert.throws(
        () => runSecret(file, args, 'tool submit (credentials not shown)'),
        (e: Error) => e.message.includes('tool submit (credentials not shown)') && !e.message.includes(secret) && !String(e.stack).includes(secret),
      );
    }
  });

  test('TEXFORGE_PACKAGE_VERSION overrides the release version and must be a semantic version', () => {
    assert.equal(packageVersion({}), RELEASE_VERSION);
    assert.equal(RELEASE_VERSION, '0.8.0');
    assert.equal(packageVersion({ TEXFORGE_PACKAGE_VERSION: '0.1.1-dev.3' }), '0.1.1-dev.3');
    assert.throws(() => packageVersion({ TEXFORGE_PACKAGE_VERSION: 'latest' }), /not a semantic version/);
  });

  test('TEXFORGE_PACKAGE_ARCH chooses Apple silicon (the default) or Intel, and nothing else', () => {
    assert.equal(packageArch({}), 'arm64');
    assert.equal(packageArch({ TEXFORGE_PACKAGE_ARCH: 'arm64' }), 'arm64');
    assert.equal(packageArch({ TEXFORGE_PACKAGE_ARCH: 'x64' }), 'x64');
    assert.throws(() => packageArch({ TEXFORGE_PACKAGE_ARCH: 'universal' }), /neither arm64 nor x64/);
  });
});

describe('the electron-builder configuration', () => {
  const unsigned = builderConfig({ identity: null, notarize: false, version: '9.9.9' }) as Record<string, any>;
  const signed = builderConfig({ identity: 'Someone (TEAM123456)', notarize: false, version: '9.9.9' }) as Record<string, any>;

  test('identity, version and category', () => {
    assert.equal(unsigned.appId, APP_ID);
    assert.equal(unsigned.appId, 'org.jmckalex.texforge');
    assert.equal(unsigned.productName, PRODUCT_NAME);
    assert.deepEqual(unsigned.extraMetadata, { version: '9.9.9' });
    assert.equal(unsigned.mac.category, 'public.app-category.productivity');
  });

  test('never notarises unless asked, never publishes, no update files', () => {
    assert.equal(unsigned.mac.notarize, false);
    assert.equal(signed.mac.notarize, false);
    assert.equal(unsigned.publish, null);
    assert.equal(unsigned.dmg.writeUpdateInfo, false);
  });

  test('unsigned means identity null; signed names the identity without its prefix; hardened runtime', () => {
    assert.equal(unsigned.mac.identity, null);
    assert.equal(signed.mac.identity, 'Someone (TEAM123456)');
    assert.equal(signed.mac.hardenedRuntime, true);
    for (const f of [signed.mac.entitlements, signed.mac.entitlementsInherit, signed.mac.icon]) assert.ok(existsSync(path.join(appDir, f)), f);
  });

  test('only bundled JavaScript: no source maps, no node_modules, no rebuild, Electron from the local install', () => {
    assert.deepEqual(unsigned.files, ['package.json', 'out/**/*', '!out/**/*.map', '!node_modules/**/*']);
    assert.equal(unsigned.asar, true);
    assert.equal(unsigned.npmRebuild, false);
    assert.ok(existsSync(path.join(unsigned.electronDist, 'Electron.app')), 'electronDist holds Electron.app');
  });

  test('document types: .tex files and folders; camera and microphone strings removed', () => {
    const info = extendInfo() as Record<string, any>;
    const types = info.CFBundleDocumentTypes.flatMap((t: { LSItemContentTypes: string[] }) => t.LSItemContentTypes);
    assert.deepEqual(types, [TEX_UTI, 'public.folder']);
    assert.ok(info.CFBundleDocumentTypes.every((t: { LSHandlerRank: string }) => t.LSHandlerRank === 'Alternate'), 'never the default handler');
    assert.deepEqual(info.UTImportedTypeDeclarations[0].UTTypeTagSpecification['public.filename-extension'], ['tex']);
    assert.equal(info.NSCameraUsageDescription, null);
    assert.equal(info.NSMicrophoneUsageDescription, null);
  });

  test('the dmg: an Applications link, signed by package.ts rather than electron-builder', () => {
    assert.ok(unsigned.dmg.contents.some((c: { type: string; path?: string }) => c.type === 'link' && c.path === '/Applications'));
    assert.equal(unsigned.dmg.sign, false);
  });
});

describe('the packaged core resources and the fuses', () => {
  test('packaged, the environment cannot redirect the core: every override goes, the directory is Resources/tex', () => {
    const env: NodeJS.ProcessEnv = { HOME: '/Users/x', TEXFORGE_DATA_DIR: '/d', TEXFORGE_WARM_UP: '0' };
    for (const k of RESOURCE_OVERRIDES) env[k] = '/elsewhere';
    const dir = lockResources(env, '/Applications/TeXforge.app/Contents/Resources');
    assert.equal(dir, '/Applications/TeXforge.app/Contents/Resources/tex');
    assert.deepEqual(env, { HOME: '/Users/x', TEXFORGE_DATA_DIR: '/d', TEXFORGE_WARM_UP: '0', TEXFORGE_RESOURCES_DIR: dir });
    for (const k of ['TEXFORGE_RESOURCES_DIR', 'TEXFORGE_ENGINE_DIR', 'TEXFORGE_TEXDIST_DIR', 'MPTIKZ_DIR', 'TEXFORGE_TEXMF', 'TEXFORGE_CHKTEX_DIR']) assert.ok((RESOURCE_OVERRIDES as readonly string[]).includes(k), k);
  });

  test('the release guard: a debugging switch is refused unless the inspect fuse is on', () => {
    const devExe = path.join(repoRoot, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron');
    assert.equal(fuseIsOn(fuseBinary(devExe, 'darwin'), 3), true, "development Electron's inspect fuse is on");
    const none = () => false;
    const port = (s: string) => s === 'remote-debugging-port';
    const pipe = (s: string) => s === 'remote-debugging-pipe';
    assert.equal(refuseDebugging(none, '/nonexistent/TeXforge'), false, 'no switch: nothing is read, nothing refused');
    assert.equal(refuseDebugging(port, devExe), false, 'inspect fuse on: allowed');
    const dir = mkdtempSync(path.join(os.tmpdir(), 'texforge-guard-'));
    try {
      const fake = path.join(dir, 'Contents', 'MacOS', 'TeXforge');
      assert.equal(refuseDebugging(port, fake), true, 'no fuse wire found: refused');
      assert.equal(refuseDebugging(pipe, fake), true, 'the pipe switch too');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('the release fuses: RunAsNode, NODE_OPTIONS, inspect and file:// privileges off; asar integrity and asar-only on', () => {
    const fuses = builderConfig({ identity: null, notarize: false, version: RELEASE_VERSION }).electronFuses;
    assert.deepEqual(fuses, {
      runAsNode: false,
      enableNodeOptionsEnvironmentVariable: false,
      enableNodeCliInspectArguments: false,
      enableEmbeddedAsarIntegrityValidation: true,
      onlyLoadAppFromAsar: true,
      grantFileProtocolExtraPrivileges: false,
    });
  });
});

describe('entitlements', () => {
  test('both plists grant exactly allow-jit, as check.ts expects', () => {
    for (const name of ['entitlements.mac.plist', 'entitlements.mac.inherit.plist']) {
      assert.deepEqual(plistJson(path.join(buildResourcesDir, name)), INTENDED_ENTITLEMENTS, name);
    }
  });
});

describe('staging rules', () => {
  test('the staged package.json has no dependencies and the bundled main', () => {
    const p = stagedPackageJson('1.2.3');
    assert.equal(p.main, 'out/main.cjs');
    assert.equal(p.version, '1.2.3');
    assert.equal(p.license, 'AGPL-3.0-or-later');
    assert.ok(!('dependencies' in p) && !('devDependencies' in p));
  });

  test('what must not ship is caught; what must ship is not', () => {
    assert.equal(forbidden(['out/main.cjs', 'out/renderer/file-icons/test.svg', 'out/renderer/file-icons/src.svg', 'out/renderer/mupdf-wasm.wasm']).length, 0);
    for (const bad of ['out/main.cjs.map', 'src/main/main.ts', 'node_modules/x/index.js', 'out/test/a.js', 'bench/x.js', 'out/a.test.js', 'out/.DS_Store']) {
      assert.ok(forbidden([bad]).length >= 1, bad);
    }
  });
});

describe('the MCP server’s launcher (docs/23-mcp.md)', () => {
  test('staged as Resources/bin/texforge-mcp; the server’s bundle and MuPDF’s wasm are required files', () => {
    const r = stageOneResources().find((x) => x.to === `bin/${MCP_LAUNCHER}`);
    assert.ok(r && existsSync(r.from), 'staged from packaging/bin');
    for (const f of ['out/mcp.mjs', 'out/mupdf-wasm.wasm', 'out/chktex-worker.cjs']) assert.ok(REQUIRED_APP_FILES.includes(f), f);
  });

  test('it starts the app’s own binary with TEXFORGE_MCP=1 and its arguments, nothing loosened, through a link too', () => {
    const src = stageOneResources().find((x) => x.to === `bin/${MCP_LAUNCHER}`)!.from;
    const text = readFileSync(src, 'utf8');
    assert.ok(!/RUN_AS_NODE=1|--no-sandbox|--inspect|remote-debugging|NODE_OPTIONS/.test(text), 'nothing that a fuse or the release guard keeps off');
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'texforge-launcher-'));
    try {
      const app = path.join(tmp, `${PRODUCT_NAME}.app`, 'Contents');
      execFileSync('mkdir', ['-p', path.join(app, 'Resources', 'bin'), path.join(app, 'MacOS')]);
      execFileSync('cp', ['-p', src, path.join(app, 'Resources', 'bin', MCP_LAUNCHER)]);
      // a stand-in for the app's binary: says what it was given
      const fake = path.join(app, 'MacOS', PRODUCT_NAME);
      writeFileSync(fake, '#!/bin/sh\necho "MCP=$TEXFORGE_MCP RAN=${ELECTRON_RUN_AS_NODE-unset} $*"\n', { mode: 0o755 });
      const run = (file: string): string => execFileSync(file, ['--project', '/a b'], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', ELECTRON_RUN_AS_NODE: '1' } }).trim();
      assert.equal(run(path.join(app, 'Resources', 'bin', MCP_LAUNCHER)), 'MCP=1 RAN=unset --project /a b');
      symlinkSync(path.join(app, 'Resources', 'bin', MCP_LAUNCHER), path.join(tmp, 'texforge-mcp'));
      assert.equal(run(path.join(tmp, 'texforge-mcp')), 'MCP=1 RAN=unset --project /a b');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('icon', () => {
  test('icon.icns holds all ten images, from the SVG sources kept beside it', () => {
    assert.ok(existsSync(path.join(buildResourcesDir, 'icon.svg')) && existsSync(path.join(buildResourcesDir, 'icon-small.svg')));
    const work = mkdtempSync(path.join(os.tmpdir(), 'texforge-icns-'));
    try {
      execFileSync('iconutil', ['--convert', 'iconset', '--output', path.join(work, 'x.iconset'), path.join(buildResourcesDir, 'icon.icns')]);
      assert.deepEqual(readdirSync(path.join(work, 'x.iconset')).sort(), ICONSET.map((i) => i.name).sort());
      for (const { name, px } of ICONSET) {
        const out = execFileSync('sips', ['-g', 'pixelWidth', path.join(work, 'x.iconset', name)], { encoding: 'utf8' });
        assert.match(out, new RegExp(`pixelWidth: ${px}\\b`), name);
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});

describe('licences', () => {
  test('LICENSE is the official AGPL-3.0 text (the copy in node_modules/mupdf and Homebrew\'s ghostscript)', () => {
    const text = readFileSync(path.join(repoRoot, 'LICENSE'));
    assert.equal(createHash('sha256').update(text).digest('hex'), '57c8ff33c9c0cfc3ef00e650a1cc910d7ee479a8bc509f6c9209a7c2a11399d6');
    assert.match(text.toString('utf8'), /^\s+GNU AFFERO GENERAL PUBLIC LICENSE\n\s+Version 3, 19 November 2007/);
  });

  test('NOTICES is up to date and names every component that ships or will ship', async () => {
    const text = await generateNotices();
    assert.equal(readFileSync(noticesFile, 'utf8'), text, 'NOTICES is out of date: npm run notices -w @texforge/app');
    for (const name of ['Electron 44', 'LICENSES.chromium.html', 'MuPDF', '@codemirror/view', '@lezer/common', 'smol-toml', 'Material Icon Theme', 'pdfTeX', 'LuaTeX', 'kpathsea', 'BibTeX', 'makeindex', 'MakeIndex Distribution Notice', 'dvips(k) 2025.1', 'the Dvips copyright', 'Metafont 2.71828182', 'GFtoPK 2.4', 'modes.mf', 'Ghostscript 10.08.0', 'Artifex Software', 'GNU GENERAL PUBLIC LICENSE\n                       Version 2', 'GNU LESSER GENERAL PUBLIC LICENSE\n                       Version 2.1', '7b. biblify', 'https://github.com/jmckalex/biblify', 'engines/patches/biblify/', 'This is biblify, compatible with', 'reads them from the citation-style-language package', 'GNU GENERAL PUBLIC LICENSE\n                       Version 3', 'Rust crates compiled into this module', '7d. ChkTeX', 'chktex-1.7.9.tar.gz', 'engines/src/chktex/']) {
      assert.ok(text.includes(name), `NOTICES names ${JSON.stringify(name)}`);
    }
  });
});
