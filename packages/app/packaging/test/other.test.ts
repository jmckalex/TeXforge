/**
 * Unit tests of the Windows and Linux packaging (other.ts, package-other.ts, check-other.ts,
 * make-icon.ts's ICO): no build, nothing signed, nothing uploaded.
 *
 *   npm run test:packaging-other -w @texforge/app
 *
 * What a build holds is checked by check-other.ts on the build itself.
 */

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { deflateSync } from 'node:zlib';

import { binaryArch, checkMcpLauncher, peCertificateSize } from '../check-other.ts';
import { FUSES, electronFuses } from '../config.ts';
import { APP_ID, PRODUCT_NAME, buildResourcesDir, repoRoot, stagedResourcesDir } from '../identity.ts';
import { ICO_SIZES, decodePng, dibOf, icoOf } from '../make-icon.ts';
import { APPIMAGE_TOOLSET, DESKTOP_NAME, LINUX_EXECUTABLE, OTHER_ARCHS, artifactNames, checkTarget, nsisPayload, nsisSevenZipFilter, otherBuilderConfig, removeDefaultAppOther, textFor, unpackedDir } from '../other.ts';
import { parseOtherArgs } from '../package-other.ts';
import { MCP_LAUNCHER, MCP_LAUNCHER_WIN, mcpLauncherSource } from '../resources.ts';

type Config = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('targets and names', () => {
  test('Windows and Linux, each x64 and arm64; nothing else', () => {
    assert.deepEqual(OTHER_ARCHS, { win: ['x64', 'arm64'], linux: ['x64', 'arm64'] });
    assert.deepEqual(checkTarget('linux', 'arm64'), { platform: 'linux', arch: 'arm64' });
    assert.deepEqual(checkTarget('win', 'arm64'), { platform: 'win', arch: 'arm64' });
    assert.throws(() => checkTarget('win', 'ia32'), /built for x64 and arm64, not ia32/);
    assert.throws(() => checkTarget('mac', 'x64'), /unknown platform/);
  });

  test('arguments: one platform, an architecture, --dir; anything else refused', () => {
    assert.deepEqual(parseOtherArgs(['--win']), { platform: 'win', arch: 'x64', dir: false });
    assert.deepEqual(parseOtherArgs(['--linux', '--arch', 'arm64', '--dir']), { platform: 'linux', arch: 'arm64', dir: true });
    assert.throws(() => parseOtherArgs([]), /give --win or --linux/);
    assert.throws(() => parseOtherArgs(['--win', '--linux']), /one of/);
    assert.throws(() => parseOtherArgs(['--linux', '--sign']), /unknown argument/);
  });

  test("artifact names follow each format's custom", () => {
    assert.deepEqual(artifactNames('win', 'x64', '0.7.1'), { nsis: 'TeXforge-0.7.1-x64-setup.exe', zip: 'TeXforge-0.7.1-win-x64.zip' });
    assert.deepEqual(artifactNames('linux', 'arm64', '0.7.1'), { AppImage: 'TeXforge-0.7.1-arm64.AppImage', deb: 'texforge_0.7.1_arm64.deb', 'tar.gz': 'TeXforge-0.7.1-linux-arm64.tar.gz' });
    assert.equal(artifactNames('linux', 'x64', '1.0.0').deb, 'texforge_1.0.0_amd64.deb');
    assert.equal(artifactNames('linux', 'x64', '1.0.0').AppImage, 'TeXforge-1.0.0-x86_64.AppImage');
    assert.match(unpackedDir('linux', 'arm64'), /linux-arm64[/\\]linux-arm64-unpacked$/);
    assert.match(unpackedDir('win', 'x64'), /win-x64[/\\]win-unpacked$/);
    assert.deepEqual(artifactNames('win', 'arm64', '0.7.1'), { nsis: 'TeXforge-0.7.1-arm64-setup.exe', zip: 'TeXforge-0.7.1-win-arm64.zip' });
    assert.match(unpackedDir('win', 'arm64'), /win-arm64[/\\]win-arm64-unpacked$/);
  });

  test("the Windows installer's payload: its name, and no ARM64 filter its 7-Zip plugin cannot read", () => {
    assert.equal(nsisPayload('x64'), 'app-64.7z');
    assert.equal(nsisPayload('arm64'), 'app-arm64.7z');
    assert.equal(nsisSevenZipFilter('win', 'arm64'), 'BCJ');
    assert.equal(nsisSevenZipFilter('win', 'x64'), null);
    assert.equal(nsisSevenZipFilter('linux', 'arm64'), null);
  });
});

describe('the electron-builder configuration', () => {
  const win = otherBuilderConfig({ platform: 'win', arch: 'x64', version: '0.7.1' }) as Config;
  const linux = otherBuilderConfig({ platform: 'linux', arch: 'arm64', version: '0.7.1' }) as Config;

  test('the identity, the staged app and resources, the release fuses: as on a Mac', () => {
    for (const c of [win, linux]) {
      assert.equal(c.appId, APP_ID);
      assert.equal(c.productName, PRODUCT_NAME);
      assert.equal(c.asar, true);
      assert.equal(c.npmRebuild, false);
      assert.equal(c.publish, null);
      assert.deepEqual(c.electronFuses, electronFuses());
      assert.equal(c.extraResources[0].from, stagedResourcesDir);
      assert.equal(c.extraMetadata.version, '0.7.1');
      assert.equal(c.afterExtract, removeDefaultAppOther);
      assert.ok(c.files.includes('!node_modules/**/*') && c.files.includes('!out/**/*.map'));
    }
    // RunAsNode, NODE_OPTIONS, inspect and file:// privileges off; asar integrity and asar-only on
    for (const f of FUSES) if (f.option) assert.equal(win.electronFuses[f.option], f.on, f.name);
  });

  test('Windows: NSIS per user without elevation, and a zip; nothing signed; no .tex association', () => {
    assert.deepEqual(win.win.target, [{ target: 'nsis', arch: ['x64'] }, { target: 'zip', arch: ['x64'] }]);
    assert.equal(win.win.signExecutable, false);
    assert.equal(win.win.icon, 'build-resources/icon.ico');
    assert.equal(win.win.fileAssociations, undefined);
    assert.equal(win.fileAssociations, undefined);
    assert.equal(win.nsis.perMachine, false);
    assert.equal(win.nsis.allowElevation, false);
    assert.equal(win.nsis.packElevateHelper, false);
    assert.equal(win.nsis.deleteAppDataOnUninstall, false);
    assert.equal(win.nsis.differentialPackage, false);
    assert.equal(win.linux, undefined);
  });

  test('Linux: AppImage, .deb, .tar.gz; .tex only; the window class; no --no-sandbox in the AppImage', () => {
    assert.deepEqual(linux.linux.target.map((t: Config) => t.target), ['AppImage', 'deb', 'tar.gz']);
    assert.deepEqual(linux.linux.mimeTypes, ['text/x-tex']);
    assert.equal(linux.linux.executableName, LINUX_EXECUTABLE);
    assert.equal(linux.linux.syncDesktopName, true);
    assert.equal(linux.extraMetadata.desktopName, DESKTOP_NAME);
    assert.match(linux.extraMetadata.homepage, /^https:\/\/github\.com\//);
    assert.deepEqual(linux.appImage.executableArgs, []);
    assert.equal(linux.win, undefined);
  });

  test('Linux: the static AppImage runtime (no libfuse2, no libz.so); the .deb depends on libgbm and ALSA', () => {
    assert.deepEqual(linux.toolsets, { appimage: APPIMAGE_TOOLSET });
    assert.notEqual(APPIMAGE_TOOLSET, '0.0.0');
    const depends: string[] = linux.deb.depends;
    // electron-builder's own list first (a `depends` list replaces it), then what it lacks
    for (const d of ['libgtk-3-0', 'libnss3', 'libxss1', 'libxtst6', 'xdg-utils', 'libatspi2.0-0', 'libuuid1', 'libsecret-1-0']) assert.ok(depends.includes(d), d);
    assert.ok(depends.includes('libgbm1'));
    assert.ok(depends.includes('libasound2t64 | libasound2'));
  });

  test('the default app goes from the unpacked folder', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'tf-other-'));
    try {
      const resources = path.join(dir, 'resources');
      mkdirSync(resources);
      writeFileSync(path.join(resources, 'default_app.asar'), 'x');
      removeDefaultAppOther({ appOutDir: dir });
      assert.equal(existsSync(path.join(resources, 'default_app.asar')), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('notices on Windows and Linux', () => {
  test('the places are named as they are there; the Mac text is unchanged', () => {
    const mac = 'file (TeXforge.app/Contents/Resources/LICENSES.chromium.html). Where they are in the application: Contents/Resources/tex, with engine/; gs.mjs in Contents/Resources/tex. Contents/Resources';
    const w = textFor('win', mac);
    const l = textFor('linux', mac);
    assert.doesNotMatch(w, /Contents|\.app/);
    assert.doesNotMatch(l, /Contents|\.app/);
    assert.match(w, /file \(resources\\LICENSES\.chromium\.html\)/);
    assert.match(w, /application: resources\\tex, with/);
    assert.match(l, /application: resources\/tex, with/);
    const notices = readFileSync(path.join(repoRoot, 'NOTICES'), 'utf8');
    assert.doesNotMatch(textFor('linux', notices), /Contents\/Resources|TeXforge\.app/);
    assert.match(notices, /Contents\/Resources\/tex/);
  });
});

/** A PNG of `w`×`h` RGBA pixels, each row with the given filter (0 none, 1 sub, 2 up). */
function png(w: number, h: number, rgba: Buffer, filter = 0): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b: Buffer) => {
    let c = 0xffffffff;
    for (const x of b) c = crcTable[(c ^ x) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const rows: Buffer[] = [];
  for (let y = 0; y < h; y++) {
    const line = rgba.subarray(y * w * 4, (y + 1) * w * 4);
    const out = Buffer.alloc(w * 4);
    for (let x = 0; x < w * 4; x++) {
      const left = x >= 4 ? line[x - 4]! : 0;
      const up = y > 0 ? rgba[(y - 1) * w * 4 + x]! : 0;
      out[x] = (line[x]! - (filter === 1 ? left : filter === 2 ? up : 0)) & 0xff;
    }
    rows.push(Buffer.from([filter]), out);
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}

describe('the Windows icon', () => {
  test('PNG rows are decoded whatever their filter', () => {
    const pixels = Buffer.from(Array.from({ length: 3 * 2 * 4 }, (_, i) => (i * 37) & 0xff));
    for (const filter of [0, 1, 2]) assert.deepEqual(decodePng(png(3, 2, pixels, filter)).rgba, pixels);
  });

  test('a DIB is BGRA, bottom-up, with a clear mask', () => {
    const rgba = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]); // two rows of one pixel
    const dib = dibOf(1, 2, rgba);
    assert.equal(dib.readInt32LE(8), 4);
    assert.deepEqual([...dib.subarray(40, 48)], [7, 6, 5, 8, 3, 2, 1, 4]);
    assert.equal(dib.length, 40 + 8 + 2 * 4);
  });

  test('build-resources/icon.ico holds every size, 256 px as PNG, as make-icon.ts writes it', () => {
    const ico = readFileSync(path.join(buildResourcesDir, 'icon.ico'));
    assert.equal(ico.readUInt16LE(2), 1);
    assert.equal(ico.readUInt16LE(4), ICO_SIZES.length);
    ICO_SIZES.forEach(({ px, png: isPng }, i) => {
      const e = 6 + 16 * i;
      assert.equal(ico[e] || 256, px);
      const at = ico.readUInt32LE(e + 12);
      assert.equal(ico.readUInt32BE(at) === 0x89504e47, isPng, `${px} px`);
    });
    const one = icoOf([{ px: 16, data: Buffer.alloc(10) }]);
    assert.equal(one.readUInt32LE(6 + 12), 22);
  });
});

describe('check-other.ts readers', () => {
  test('the architecture of an ELF or PE executable; an unsigned PE has no certificate table', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'tf-other-'));
    try {
      const elf = Buffer.alloc(64);
      elf.writeUInt32BE(0x7f454c46, 0);
      elf.writeUInt16LE(0xb7, 18);
      writeFileSync(path.join(dir, 'elf'), elf);
      assert.equal(binaryArch(path.join(dir, 'elf')), 'arm64');
      const pe = Buffer.alloc(512);
      pe.write('MZ', 0, 'latin1');
      pe.writeUInt32LE(0x80, 0x3c);
      pe.write('PE\0\0', 0x80, 'latin1');
      pe.writeUInt16LE(0x8664, 0x84);
      pe.writeUInt16LE(0x20b, 0x80 + 24);
      writeFileSync(path.join(dir, 'pe'), pe);
      assert.equal(binaryArch(path.join(dir, 'pe')), 'x64');
      assert.equal(peCertificateSize(path.join(dir, 'pe')), 0);
      pe.writeUInt32LE(4096, 0x80 + 24 + 112 + 4 * 8 + 4);
      writeFileSync(path.join(dir, 'pe'), pe);
      assert.equal(peCertificateSize(path.join(dir, 'pe')), 4096);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the MCP server's launcher on Windows", () => {
  test('a batch file: TeXforge.exe beside resources, TEXFORGE_MCP=1, RunAsNode cleared, the arguments passed on, CRLF', () => {
    const text = readFileSync(mcpLauncherSource(MCP_LAUNCHER_WIN), 'latin1');
    assert.match(text, /^@echo off\r\n/);
    assert.ok(!/[^\r]\n/.test(text), 'every line ends in CRLF');
    assert.ok(text.includes('\r\nset "ELECTRON_RUN_AS_NODE="\r\n'));
    assert.ok(text.includes('\r\nset "TEXFORGE_MCP=1"\r\n'));
    assert.ok(text.includes(`\r\n"%~dp0..\\..\\${PRODUCT_NAME}.exe" %*\r\n`));
    assert.ok(!/RUN_AS_NODE=1|--inspect|--remote-debugging/i.test(text), 'nothing loosened');
  });
  test('check-other finds it in a made-up Windows folder, and refuses the shell script there', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'tf-launcher-'));
    try {
      const bin = path.join(dir, 'resources', 'bin');
      mkdirSync(bin, { recursive: true });
      writeFileSync(path.join(bin, MCP_LAUNCHER_WIN), readFileSync(mcpLauncherSource(MCP_LAUNCHER_WIN)));
      assert.equal(checkMcpLauncher(dir, 'win'), true);
      writeFileSync(path.join(bin, MCP_LAUNCHER), readFileSync(mcpLauncherSource(MCP_LAUNCHER)));
      assert.equal(checkMcpLauncher(dir, 'win'), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
