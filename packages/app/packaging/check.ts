/**
 * Checks a built TeXforge.app and its dmg, and prints a pass/fail list. Run before notarising
 * (every check that does not need Apple) and after (`--notarized`: the stapled tickets and
 * Gatekeeper's verdict as well).
 *
 *   node packages/app/packaging/check.ts [--notarized] [--unsigned] [--app <TeXforge.app>] [--dmg <file.dmg>]
 *   node packages/app/packaging/check.ts --list <TeXforge.app>     print the app's file list (with app.asar's entries)
 *
 * Defaults: the build in packages/app/dist-app for the version identity.ts gives. `--unsigned`
 * checks a `npm run package` build (contents only). Exit status 1 if any check fails.
 *
 * What is checked (pre-notarisation):
 *   signature    codesign --verify --deep --strict on the app; Developer ID authority, a secure
 *                timestamp, the hardened runtime flag
 *   nested code  every Mach-O file and every nested bundle: signed, verifies on its own, the same
 *                team, a timestamp; executables with the hardened runtime (listed)
 *   entitlements codesign -d --entitlements: exactly allow-jit on the app and on each helper
 *   Info.plist   identifier, version, category, document types, icon, no camera/microphone strings
 *   contents     app.asar holds the bundles and nothing that must not ship; LICENSE, NOTICES and
 *                the Chromium licences in Resources; no default_app.asar; no symbolic link that
 *                leaves the bundle; no build-machine path in the bundles
 *   dmg          signed by the same team and verifying, checksum (hdiutil verify), mounts, holds
 *                TeXforge.app (whose code directory hash equals the built app's) and an
 *                Applications link; unmounted afterwards
 *   gatekeeper   (information only before notarising) spctl's verdict
 * After notarising (--notarized), also: xcrun stapler validate on the app and the dmg, and
 * spctl accepting both (the app as "Notarized Developer ID", the dmg as an "open" of its
 * primary signature).
 */

import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createHash } from 'node:crypto';

import { listAsar, readAsarHeaderText } from './asar.ts';
import { makeInspectable, readFuses } from './fuses.ts';
import { MCP_LAUNCHER, BIBLIFY_FILE, CHKTEX_FILES, lockedChktex, CONTEXT_ENGINE_FILES, ENGINE_FILES, GHOSTSCRIPT_FILES, lockedBiblify, METAFONT_FILES, TEXDIST_FILES, TEX_DIR, TIKZ_FILES, TOOL_FILES, XETEX_FILES, licenceFiles } from './resources.ts';
import { APP_ID, ARCH, CATEGORY, MACHO_ARCH, PRODUCT_NAME, appBundle, packageVersion, repoRoot } from './identity.ts';
import { capture } from './macos.ts';
import { FORBIDDEN_IN_APP, REQUIRED_APP_FILES } from './stage.ts';
import { DMG_FORMAT, FUSES, TEX_UTI } from './config.ts';

/** The entitlements every signed executable is meant to have (build-resources/*.plist). */
export const INTENDED_ENTITLEMENTS = { 'com.apple.security.cs.allow-jit': true };

type Status = 'PASS' | 'FAIL' | 'INFO';
interface Result {
  status: Status;
  name: string;
  detail?: string;
}

const results: Result[] = [];
function record(status: Status, name: string, detail?: string): void {
  results.push({ status, name, detail });
  const lines = detail ? `\n${detail.replace(/^/gm, '        ')}` : '';
  console.log(`${status === 'PASS' ? 'PASS' : status === 'FAIL' ? 'FAIL' : 'info'}  ${name}${lines}`);
}
const check = (ok: boolean, name: string, detail?: string): boolean => {
  record(ok ? 'PASS' : 'FAIL', name, detail);
  return ok;
};

/** Every file in a directory tree, relative, '/' separators, not following links. */
export function walk(root: string): Array<{ rel: string; abs: string; link: boolean; size: number }> {
  const out: Array<{ rel: string; abs: string; link: boolean; size: number }> = [];
  const rec = (rel: string): void => {
    for (const e of readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      const abs = path.join(root, r);
      if (e.isSymbolicLink()) out.push({ rel: r, abs, link: true, size: 0 });
      else if (e.isDirectory()) rec(r);
      else out.push({ rel: r, abs, link: false, size: statSync(abs).size });
    }
  };
  rec('');
  return out.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
}

/** The app's file list: bundle files, links shown with their targets, app.asar's entries inside it. */
export function fileList(app: string): string[] {
  const out: string[] = [];
  for (const f of walk(app)) {
    if (f.link) out.push(`${f.rel} -> ${readlinkSync(f.abs)}`);
    else {
      out.push(f.rel);
      if (f.rel.endsWith('.asar')) for (const e of listAsar(f.abs)) out.push(`${f.rel}/${e.path}${e.link ? ` -> ${e.link}` : ''}`);
    }
  }
  return out;
}

function isMachO(file: string): boolean {
  try {
    const fd = readFileSync(file, { flag: 'r' }).subarray(0, 4);
    const magic = fd.readUInt32BE(0);
    return [0xfeedfacf, 0xcffaedfe, 0xfeedface, 0xcefaedfe, 0xcafebabe, 0xbebafeca].includes(magic);
  } catch {
    return false;
  }
}

interface SignInfo {
  team: string | null;
  authority: string | null;
  runtime: boolean;
  timestamp: boolean;
  cdhash: string | null;
  identifier: string | null;
}

function signInfo(target: string): SignInfo {
  const { out } = capture('codesign', ['-dv', '--verbose=4', target]);
  return {
    team: /^TeamIdentifier=(.+)$/m.exec(out)?.[1] ?? null,
    authority: /^Authority=(.+)$/m.exec(out)?.[1] ?? null,
    runtime: /flags=0x[0-9a-f]*\([^)]*runtime[^)]*\)/.test(out),
    timestamp: /^Timestamp=/m.test(out),
    cdhash: /^CDHash=([0-9a-f]+)$/m.exec(out)?.[1] ?? null,
    identifier: /^Identifier=(.+)$/m.exec(out)?.[1] ?? null,
  };
}

function entitlements(target: string): Record<string, unknown> {
  const xml = capture('codesign', ['-d', '--entitlements', '-', '--xml', target]).out;
  const start = xml.indexOf('<?xml');
  if (start < 0) return {};
  const json = capture('/bin/sh', ['-c', `printf '%s' "$1" | plutil -convert json -o - -`, 'sh', xml.slice(start)]).out;
  try {
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function plist(file: string): Record<string, unknown> {
  return JSON.parse(capture('plutil', ['-convert', 'json', '-o', '-', file]).out) as Record<string, unknown>;
}

const same = (a: Record<string, unknown>, b: Record<string, unknown>): boolean => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

function checkSignature(app: string): string | null {
  const v = capture('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app]);
  check(v.status === 0, 'codesign --verify --deep --strict --verbose=2 (app)', v.status === 0 ? undefined : v.out.trim());
  const info = signInfo(app);
  check(!!info.authority?.startsWith('Developer ID Application:'), 'signed with a Developer ID Application identity', info.authority ?? 'no authority');
  check(info.runtime, 'hardened runtime flag on the app (flags=0x10000(runtime))');
  check(info.timestamp, 'secure timestamp on the app signature');
  check(info.identifier === APP_ID, `signing identifier is ${APP_ID}`, info.identifier ?? '');
  return info.team;
}

function checkNested(app: string, team: string | null): void {
  const files = walk(app);
  const machO = files.filter((f) => !f.link && isMachO(f.abs));
  // Nested bundles (not the app itself): every .app and .framework below Contents.
  const nestedBundles = [
    ...new Set(files.flatMap((f) => [...f.rel.matchAll(/([^/]+\.(?:app|framework))(?=\/)/g)].map((m) => f.rel.slice(0, (m.index ?? 0) + m[1]!.length)))),
  ].sort();
  const lines: string[] = [];
  let ok = true;
  for (const b of nestedBundles) {
    const abs = path.join(app, b);
    const v = capture('codesign', ['--verify', '--strict', abs]);
    const i = signInfo(abs);
    const good = v.status === 0 && i.team === team && i.timestamp;
    ok &&= good;
    lines.push(`${good ? 'ok  ' : 'BAD '}${b}  [bundle; team ${i.team}${i.runtime ? ', runtime' : ''}${i.timestamp ? ', timestamp' : ''}]`);
  }
  for (const f of machO) {
    const v = capture('codesign', ['--verify', '--strict', f.abs]);
    const i = signInfo(f.abs);
    const kind = capture('file', ['-b', f.abs]).out.trim();
    const executable = /executable/.test(kind);
    const good = v.status === 0 && i.team === team && i.timestamp && (!executable || i.runtime);
    ok &&= good;
    lines.push(`${good ? 'ok  ' : 'BAD '}${f.rel}  [${executable ? 'executable' : /dynamically linked shared library|dylib/.test(kind) ? 'library' : 'Mach-O'}; team ${i.team}${i.runtime ? ', runtime' : ''}${i.timestamp ? ', timestamp' : ''}]`);
  }
  check(ok && machO.length > 0, `every nested bundle (${nestedBundles.length}) and Mach-O file (${machO.length}) is signed by team ${team}, timestamped, executables with the hardened runtime`, lines.join('\n'));
}

function checkEntitlements(app: string): void {
  const targets = [app, ...readdirSync(path.join(app, 'Contents', 'Frameworks')).filter((n) => n.endsWith('.app')).map((n) => path.join(app, 'Contents', 'Frameworks', n))];
  const lines: string[] = [];
  let ok = true;
  for (const t of targets) {
    const e = entitlements(t);
    const good = same(e, INTENDED_ENTITLEMENTS);
    ok &&= good;
    lines.push(`${good ? 'ok  ' : 'BAD '}${path.relative(path.dirname(app), t)}: ${JSON.stringify(e)}`);
  }
  // Frameworks and libraries carry no entitlements of their own (entitlements belong to processes).
  check(ok, `entitlements are exactly ${JSON.stringify(INTENDED_ENTITLEMENTS)} on the app and its ${targets.length - 1} helpers`, lines.join('\n'));
}

function checkInfoPlist(app: string, version: string): void {
  const p = plist(path.join(app, 'Contents', 'Info.plist'));
  check(p.CFBundleIdentifier === APP_ID, `CFBundleIdentifier ${APP_ID}`, String(p.CFBundleIdentifier));
  check(p.CFBundleName === PRODUCT_NAME && p.CFBundleExecutable === PRODUCT_NAME, `CFBundleName and CFBundleExecutable ${PRODUCT_NAME}`);
  check(p.CFBundleShortVersionString === version, `CFBundleShortVersionString ${version}`, String(p.CFBundleShortVersionString));
  check(p.LSApplicationCategoryType === CATEGORY, `LSApplicationCategoryType ${CATEGORY}`);
  check(p.CFBundleIconFile === 'icon.icns' && existsSync(path.join(app, 'Contents', 'Resources', 'icon.icns')), 'the icon (icon.icns) is in place');
  const types = (p.CFBundleDocumentTypes as Array<{ LSItemContentTypes?: string[] }> | undefined) ?? [];
  const contentTypes = types.flatMap((t) => t.LSItemContentTypes ?? []);
  check(contentTypes.includes(TEX_UTI) && contentTypes.includes('public.folder'), `document types: ${TEX_UTI} (.tex) and public.folder`, JSON.stringify(contentTypes));
  const imported = (p.UTImportedTypeDeclarations as Array<{ UTTypeIdentifier: string }> | undefined) ?? [];
  check(imported.some((t) => t.UTTypeIdentifier === TEX_UTI), `${TEX_UTI} declared (imported) with the .tex extension`);
  const unwanted = ['NSCameraUsageDescription', 'NSMicrophoneUsageDescription', 'NSBluetoothAlwaysUsageDescription', 'NSAudioCaptureUsageDescription'].filter((k) => k in p);
  check(unwanted.length === 0, 'no camera, microphone or Bluetooth usage strings', unwanted.join(', '));
}

function checkContents(app: string): void {
  const resources = path.join(app, 'Contents', 'Resources');
  const entries = listAsar(path.join(resources, 'app.asar')).map((e) => e.path);
  const missing = REQUIRED_APP_FILES.filter((f) => !entries.includes(f));
  check(missing.length === 0, `app.asar holds the bundles (${REQUIRED_APP_FILES.length} required files; ${entries.length} entries in all)`, missing.join('\n'));
  const bad = entries.flatMap((f) => FORBIDDEN_IN_APP.filter((r) => r.test.test(f)).map((r) => `${f}: ${r.why}`));
  check(bad.length === 0, 'app.asar holds no sources, maps, tests, node_modules or development files', bad.slice(0, 20).join('\n'));
  const outside = entries.filter((f) => !f.startsWith('out/') && f !== 'package.json');
  check(outside.length === 0, 'app.asar holds only package.json and out/', outside.slice(0, 20).join('\n'));
  for (const name of ['LICENSE', 'NOTICES', 'LICENSES.chromium.html']) {
    check(existsSync(path.join(resources, name)), `Resources/${name} ships`);
  }
  check(!existsSync(path.join(resources, 'default_app.asar')), "Electron's default_app.asar is not shipped");
  check(!existsSync(path.join(resources, 'app')) && !existsSync(path.join(resources, 'app.asar.unpacked')), 'no unpacked app directory beside the archive');

  const escaping = walk(app)
    .filter((f) => f.link)
    .filter((f) => {
      const target = path.resolve(path.dirname(f.abs), readlinkSync(f.abs));
      return !target.startsWith(`${app}/`);
    })
    .map((f) => `${f.rel} -> ${readlinkSync(f.abs)}`);
  check(escaping.length === 0, 'no symbolic link points outside the bundle (notarisation refuses them)', escaping.join('\n'));

  // The bundles are read from the archive; scan them for absolute paths of this machine.
  const asarPath = path.join(resources, 'app.asar');
  const buf = readFileSync(asarPath);
  const needles = [repoRoot, os.homedir()];
  const hits = needles.filter((n) => buf.includes(Buffer.from(n)));
  check(hits.length === 0, 'no build-machine path (the repository, the home directory) inside app.asar', hits.join('\n'));
  const lookups = ['mp-tikz-wasm', 'engines/dist', 'MPTIKZ_DIR', 'TEXFORGE_ENGINE_DIR'].filter((n) => buf.includes(Buffer.from(n)));
  record('INFO', 'development lookups compiled into the bundles (unused when packaged: main sets TEXFORGE_RESOURCES_DIR, removes the overrides)', lookups.join(', ') || 'none');
}

/** The program and Electron's framework are built for the build's architecture, and only for it. */
function checkArchitecture(app: string): void {
  for (const rel of [`Contents/MacOS/${PRODUCT_NAME}`, 'Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework']) {
    const r = spawnSync('lipo', ['-archs', path.join(app, rel)], { encoding: 'utf8' });
    check(r.status === 0 && r.stdout.trim() === MACHO_ARCH, `${path.basename(rel)} is built for ${MACHO_ARCH}`, (r.stdout || r.stderr).trim());
  }
}

/** Electron's fuses as config.ts FUSES intends, read back from Electron Framework. */
function checkFuses(app: string): void {
  let wire = '';
  try {
    wire = readFuses(app);
  } catch (e) {
    check(false, 'the fuse wire is readable', String(e));
    return;
  }
  const lines = FUSES.map((f) => {
    const got = wire[f.index];
    const ok = got === (f.on ? '1' : '0');
    return { ok, line: `${ok ? 'ok ' : 'BAD'} ${f.index} ${f.name}: ${got === '1' ? 'on' : got === '0' ? 'off' : `'${got}'`} (intended ${f.on ? 'on' : 'off'})` };
  });
  check(wire.length === FUSES.length, `the fuse wire has ${FUSES.length} fuses`, `${wire.length}: ${wire}`);
  check(lines.every((l) => l.ok), `fuses as intended: RunAsNode, NODE_OPTIONS and inspect arguments off; asar integrity and app-from-asar-only on; file:// extra privileges off`, lines.map((l) => l.line).join('\n'));
  // The integrity fuse checks app.asar against this hash at every start.
  const p = plist(path.join(app, 'Contents', 'Info.plist'));
  const integrity = (p.ElectronAsarIntegrity as Record<string, { algorithm?: string; hash?: string }> | undefined) ?? {};
  const entry = integrity['Resources/app.asar'];
  const actual = createHash('sha256').update(readAsarHeaderText(path.join(app, 'Contents', 'Resources', 'app.asar'))).digest('hex');
  check(
    entry?.algorithm === 'SHA256' && entry.hash === actual && Object.keys(integrity).length === 1,
    "Info.plist's ElectronAsarIntegrity is app.asar's header hash (and nothing else)",
    `${JSON.stringify(integrity)}\nheader sha256 ${actual}`,
  );
}

/** Processes whose command line names `dir`, and stopping them (TERM, then KILL). */
function pidsUnder(dir: string): number[] {
  return (spawnSync('pgrep', ['-f', dir], { encoding: 'utf8' }).stdout ?? '').split('\n').filter(Boolean).map(Number).filter((p) => p !== process.pid);
}
function stopUnder(dir: string): void {
  for (const sig of ['SIGTERM', 'SIGKILL'] as const) {
    for (const pid of pidsUnder(dir)) {
      try {
        process.kill(pid, sig);
      } catch {
        // gone
      }
    }
    spawnSync('sleep', ['1']);
  }
}

/**
 * A release build exposes no debugging endpoint: started with --remote-debugging-port=0 (or
 * --remote-debugging-pipe) it exits at once without listening (src/main/release-guard.ts). The
 * control: the smoke test's copy (the inspect fuse on, re-signed) does listen. Both run hidden
 * (TEXFORGE_HEADLESS), with their user data in a temporary directory.
 */
function checkDebuggingSwitches(app: string): void {
  // A build for the other architecture runs translated here (an Intel build under Rosetta), and
  // each fresh copy takes about half a minute to start: measured, 28 s against 2 s.
  const slow = ARCH !== process.arch ? 6 : 1;
  const tmp = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'texforge-check-debug-')));
  const env = { HOME: os.homedir(), PATH: '/usr/bin:/bin:/usr/sbin:/sbin', TMPDIR: os.tmpdir(), LANG: 'en_US.UTF-8', TEXFORGE_HEADLESS: '1', TEXFORGE_USER_DATA: path.join(tmp, 'user-data') };
  const run = (bundle: string, args: string[], ms: number): { out: string; status: number | null; signal: string | null; ms: number } => {
    const t0 = Date.now();
    const r = spawnSync(path.join(bundle, 'Contents', 'MacOS', PRODUCT_NAME), args, { env, cwd: tmp, encoding: 'utf8', timeout: ms });
    const took = Date.now() - t0;
    stopUnder(bundle);
    return { out: `${r.stdout ?? ''}${r.stderr ?? ''}`, status: r.status, signal: r.signal, ms: took };
  };
  try {
    const copy = path.join(tmp, 'release', `${PRODUCT_NAME}.app`);
    capture('mkdir', ['-p', path.dirname(copy)]);
    capture('ditto', [app, copy]);
    for (const args of [['--remote-debugging-port=0'], ['--remote-debugging-pipe']]) {
      const r = run(copy, args, 15_000 * slow);
      const exited = r.signal === null && r.status !== null;
      check(exited && r.status !== 0 && !/DevTools listening/.test(r.out), `the release build refuses ${args[0]}: exits at once, no debugging endpoint`, `exit ${r.status ?? r.signal} after ${r.ms} ms${r.out.trim() ? `; output: ${r.out.trim().slice(0, 300)}` : ''}`);
    }
    const control = path.join(tmp, 'inspectable', `${PRODUCT_NAME}.app`);
    capture('mkdir', ['-p', path.dirname(control)]);
    capture('ditto', [app, control]);
    makeInspectable(control, app);
    const c = run(control, ['--remote-debugging-port=0'], 10_000 * slow);
    check(/DevTools listening on ws:\/\/127\.0\.0\.1:\d+/.test(c.out), 'control: the smoke test copy (inspect fuse on) does listen on --remote-debugging-port', /DevTools listening on \S+/.exec(c.out)?.[0].replace(/\/devtools\/.*/, '/devtools/…') ?? c.out.slice(-300));
  } finally {
    stopUnder(tmp);
    rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * The MCP server's launcher (docs/23-mcp.md): Resources/bin/texforge-mcp is there, executable,
 * sealed by the app's signature (signed builds), and starts the app's binary as the server: it
 * answers `initialize` on standard output, with nothing else there, and quits when its input
 * closes. Run hidden, with its user data in a temporary directory, on a made-up project.
 */
function checkMcpLauncher(app: string, unsigned: boolean): void {
  const launcher = path.join(app, 'Contents', 'Resources', 'bin', MCP_LAUNCHER);
  if (!check(existsSync(launcher) && (statSync(launcher).mode & 0o111) !== 0, `Resources/bin/${MCP_LAUNCHER} ships, executable`)) return;
  if (!unsigned) {
    // (an XML plist with <data> values, which plutil cannot give as JSON: read as text)
    let sealed = '';
    try {
      sealed = readFileSync(path.join(app, 'Contents', '_CodeSignature', 'CodeResources'), 'utf8');
    } catch {
      // no seal: reported below
    }
    check(sealed.includes(`<key>Resources/bin/${MCP_LAUNCHER}</key>`), `the launcher is sealed by the app's signature (CodeResources names Resources/bin/${MCP_LAUNCHER})`);
  }
  const slow = ARCH !== process.arch ? 6 : 1;
  const tmp = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'texforge-check-mcp-')));
  try {
    const proj = path.join(tmp, 'project');
    spawnSync('mkdir', ['-p', proj]);
    const env = { HOME: os.homedir(), PATH: '/usr/bin:/bin:/usr/sbin:/sbin', TMPDIR: os.tmpdir(), LANG: 'en_US.UTF-8', TEXFORGE_USER_DATA: path.join(tmp, 'user-data') };
    const init = `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'check', version: '1' } } })}\n`;
    const t0 = Date.now();
    const r = spawnSync(launcher, ['--project', proj], { env, cwd: tmp, input: init, encoding: 'utf8', timeout: 30_000 * slow });
    const lines = (r.stdout ?? '').split('\n').filter(Boolean);
    let answer: { id?: number; result?: { serverInfo?: { name?: string; version?: string } } } = {};
    try {
      answer = JSON.parse(lines[0] ?? '{}') as typeof answer;
    } catch {
      // not JSON: reported below
    }
    check(
      lines.length === 1 && answer.id === 1 && answer.result?.serverInfo?.name === 'texforge' && r.status === 0,
      `${MCP_LAUNCHER} starts the server: answers initialize (and nothing else) on stdout, quits when its input closes`,
      `exit ${r.status ?? r.signal} after ${Date.now() - t0} ms; stdout: ${(r.stdout ?? '').slice(0, 300)}; stderr: ${(r.stderr ?? '').trim().slice(-300)}`,
    );
  } finally {
    stopUnder(tmp);
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** What the core typesets with (stage 2), in Contents/Resources/tex. */
function checkTexResources(app: string): void {
  const tex = path.join(app, 'Contents', 'Resources', TEX_DIR);
  const want = [
    ...ENGINE_FILES.map((f) => `engine/${f}`),
    ...CONTEXT_ENGINE_FILES.map((f) => `engine/${f}`),
    ...TOOL_FILES.map((f) => `tools/${f}`),
    `tools/${BIBLIFY_FILE}`,
    ...CHKTEX_FILES.map((f) => `tools/${f}`),
    ...METAFONT_FILES.map((f) => `tools/${f}`),
    ...TEXDIST_FILES.map((f) => `texdist/${f}`),
    ...XETEX_FILES.map((f) => `xetex/${f}`),
    ...GHOSTSCRIPT_FILES.map((f) => `ghostscript/${f}`),
    ...TIKZ_FILES.map((f) => `tikz/${f}`),
    ...licenceFiles().map((l) => `licenses/${l.name}`),
    'licenses/README.txt',
  ];
  const missing = want.filter((f) => !existsSync(path.join(tex, f)) || statSync(path.join(tex, f)).size === 0);
  check(missing.length === 0, `Resources/${TEX_DIR} holds the engines (pdfTeX, LuaTeX, LuaHBTeX, XeTeX), biblify, BibTeX, makeindex, dvips, MetaPost (mplib), Metafont and GFtoPK with the Metafont base, Ghostscript, texdist's texmf.cnf, ICU's data, the picture editor's capture macros and their licences (${want.length} files)`, missing.join('\n'));
  const biblify = path.join(tex, 'tools', BIBLIFY_FILE);
  const biblifySha = existsSync(biblify) ? createHash('sha256').update(readFileSync(biblify)).digest('hex') : null;
  check(biblifySha !== null && biblifySha === lockedBiblify(), `Resources/${TEX_DIR}/tools/${BIBLIFY_FILE} is the module engines/SOURCES.lock pins`, `${biblifySha} vs ${lockedBiblify()}`);
  // ConTeXt typesets live only with the patched engine and its module, as the manifest names it
  const ctxManifest = path.join(tex, 'engine', 'tfluametatex.json');
  const ctxModule = path.join(tex, 'engine', 'tf-lmtx.lua');
  const m = existsSync(ctxManifest) ? (JSON.parse(readFileSync(ctxManifest, 'utf8')) as { patches?: unknown; luaModuleSha256?: unknown }) : {};
  const moduleSha = existsSync(ctxModule) ? createHash('sha256').update(readFileSync(ctxModule)).digest('hex') : null;
  check(Array.isArray(m.patches) && m.patches.length > 0 && moduleSha !== null && moduleSha === m.luaModuleSha256, `Resources/${TEX_DIR}/engine: ConTeXt's live mode (the patched LuaMetaTeX and tf-lmtx.lua, as its manifest names it)`, `${moduleSha} vs ${String(m.luaModuleSha256)}`);
  const chktexPins = lockedChktex();
  const chktexBad = CHKTEX_FILES.filter((f) => {
    const file = path.join(tex, 'tools', f);
    return !existsSync(file) || createHash('sha256').update(readFileSync(file)).digest('hex') !== chktexPins.get(f);
  });
  check(chktexBad.length === 0, `Resources/${TEX_DIR}/tools/chktex.mjs, chktex.wasm and chktexrc are the files engines/SOURCES.lock pins`, chktexBad.join(', '));
  const extra = existsSync(tex) ? walk(tex).filter((f) => !f.link && !want.includes(f.rel)).map((f) => f.rel) : [];
  check(extra.length === 0, `Resources/${TEX_DIR} holds nothing else`, extra.slice(0, 20).join('\n'));
  check(!existsSync(path.join(tex, 'texmf')), 'no built-in tree in this beta (TeX Live is required; handover/packaging.md)');
  const notices = readFileSync(path.join(app, 'Contents', 'Resources', 'NOTICES'), 'utf8');
  check(/Contents\/Resources\/tex/.test(notices), 'NOTICES names the programs in Resources/tex');
}

function checkDmg(dmg: string, app: string, team: string | null): void {
  const v = capture('codesign', ['--verify', '--strict', '--verbose=2', dmg]);
  check(v.status === 0, 'codesign --verify --strict (dmg)', v.status === 0 ? undefined : v.out.trim());
  const i = signInfo(dmg);
  check(i.team === team && i.team !== null, `dmg signed by the same team (${team})`, `team ${i.team}, ${i.authority}`);
  check(i.timestamp, 'secure timestamp on the dmg signature');
  const format = /^Format: (\S+)/m.exec(capture('hdiutil', ['imageinfo', dmg]).out)?.[1] ?? null;
  check(format === DMG_FORMAT, `dmg format ${DMG_FORMAT} (lzma)`, String(format));
  const hv = capture('hdiutil', ['verify', dmg]);
  check(hv.status === 0, 'hdiutil verify (checksum)', hv.status === 0 ? undefined : hv.out.trim().split('\n').slice(-3).join('\n'));

  const mount = mkdtempSync(path.join(os.tmpdir(), 'texforge-dmg-'));
  const attach = capture('hdiutil', ['attach', '-nobrowse', '-readonly', '-noautoopen', '-noverify', '-mountpoint', mount, dmg]);
  if (!check(attach.status === 0, 'the dmg mounts (hdiutil attach -nobrowse -readonly)', attach.status === 0 ? undefined : attach.out.trim())) {
    rmSync(mount, { recursive: true, force: true });
    return;
  }
  try {
    const names = readdirSync(mount);
    const inner = path.join(mount, `${PRODUCT_NAME}.app`);
    check(existsSync(inner), `it holds ${PRODUCT_NAME}.app`, names.join(', '));
    const link = path.join(mount, 'Applications');
    const isLink = existsSync(link) && lstatSync(link).isSymbolicLink() && readlinkSync(link) === '/Applications';
    check(isLink, 'it holds an Applications link to /Applications', names.join(', '));
    if (existsSync(inner)) {
      const iv = capture('codesign', ['--verify', '--deep', '--strict', inner]);
      check(iv.status === 0, 'the app inside the dmg verifies (codesign --verify --deep --strict)', iv.status === 0 ? undefined : iv.out.trim());
      const a = signInfo(inner).cdhash;
      const b = signInfo(app).cdhash;
      check(a !== null && a === b, 'the app inside the dmg is the built app (same code directory hash)', `${a} vs ${b}`);
    }
  } finally {
    const d = capture('hdiutil', ['detach', mount]);
    if (d.status !== 0) capture('hdiutil', ['detach', '-force', mount]);
    check(!capture('mount', []).out.includes(mount), 'the dmg is unmounted again');
    rmSync(mount, { recursive: true, force: true });
  }
}

function checkGatekeeper(app: string, dmg: string | null, notarized: boolean): void {
  const sa = capture('spctl', ['--assess', '-vv', '--type', 'execute', app]);
  const sd = dmg ? capture('spctl', ['--assess', '-vv', '--type', 'open', '--context', 'context:primary-signature', dmg]) : null;
  if (!notarized) {
    record('INFO', 'spctl (expected to reject until notarised: "Unnotarized Developer ID")', [`app: ${sa.out.trim()}`, sd ? `dmg: ${sd.out.trim()}` : ''].filter(Boolean).join('\n'));
    return;
  }
  const st = capture('xcrun', ['stapler', 'validate', app]);
  check(st.status === 0, 'xcrun stapler validate (app)', st.out.trim());
  check(sa.status === 0 && /Notarized Developer ID/.test(sa.out), 'spctl -a -vv -t exec accepts the app as Notarized Developer ID', sa.out.trim());
  if (dmg && sd) {
    const sv = capture('xcrun', ['stapler', 'validate', dmg]);
    check(sv.status === 0, 'xcrun stapler validate (dmg)', sv.out.trim());
    check(sd.status === 0 && /accepted/.test(sd.out), 'spctl -a -vv -t open --context context:primary-signature accepts the dmg', sd.out.trim());
  }
}

function sizeOf(p: string): number {
  if (!existsSync(p)) return 0;
  const s = lstatSync(p);
  if (s.isSymbolicLink()) return 0;
  if (!s.isDirectory()) return s.size;
  return walk(p).reduce((n, f) => n + f.size, 0);
}

function mb(n: number): string {
  return `${(n / 1024 / 1024).toFixed(1)} MiB`;
}

function reportSizes(app: string, dmg: string | null): void {
  const items = walk(app)
    .filter((f) => !f.link)
    .sort((a, b) => b.size - a.size)
    .slice(0, 8)
    .map((f) => `${mb(f.size).padStart(9)}  ${f.rel}`);
  const asar = listAsar(path.join(app, 'Contents', 'Resources', 'app.asar'))
    .sort((a, b) => b.size - a.size)
    .slice(0, 5)
    .map((e) => `${mb(e.size).padStart(9)}  app.asar/${e.path}`);
  record('INFO', `sizes: app ${mb(sizeOf(app))}${dmg ? `, dmg ${mb(sizeOf(dmg))}` : ''}; largest files`, [...items, ...asar].join('\n'));
}

export function runChecks(o: { app: string; dmg: string | null; notarized: boolean; unsigned: boolean; version: string }): boolean {
  console.log(`Checking ${o.app}${o.dmg ? `\n     and ${o.dmg}` : ''}\n`);
  if (!check(existsSync(o.app), 'the app exists')) return false;
  let team: string | null = null;
  if (!o.unsigned) {
    team = checkSignature(o.app);
    checkNested(o.app, team);
    checkEntitlements(o.app);
  }
  checkInfoPlist(o.app, o.version);
  checkArchitecture(o.app);
  checkFuses(o.app);
  checkDebuggingSwitches(o.app);
  checkContents(o.app);
  checkTexResources(o.app);
  checkMcpLauncher(o.app, o.unsigned);
  if (o.dmg) {
    if (check(existsSync(o.dmg), 'the dmg exists') && !o.unsigned) checkDmg(o.dmg, o.app, team);
  }
  if (!o.unsigned) checkGatekeeper(o.app, o.dmg, o.notarized);
  reportSizes(o.app, o.dmg);
  const failed = results.filter((r) => r.status === 'FAIL');
  const passed = results.filter((r) => r.status === 'PASS');
  console.log(`\n${failed.length === 0 ? 'ALL PASSED' : 'FAILED'}: ${passed.length} passed, ${failed.length} failed${o.notarized ? '' : ' (pre-notarisation checks)'}`);
  for (const f of failed) console.log(`  FAIL  ${f.name}`);
  return failed.length === 0;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const argv = process.argv.slice(2);
  const opt = (name: string): string | undefined => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  if (argv[0] === '--list') {
    const app = argv[1] ?? appBundle().app;
    for (const line of fileList(app)) console.log(line);
  } else {
    const version = packageVersion();
    const defaults = appBundle(version);
    const app = path.resolve(opt('--app') ?? defaults.app);
    const dmgArg = opt('--dmg');
    const dmg = dmgArg ? path.resolve(dmgArg) : existsSync(defaults.dmg) ? defaults.dmg : null;
    const ok = runChecks({ app, dmg, notarized: argv.includes('--notarized'), unsigned: argv.includes('--unsigned'), version });
    process.exit(ok ? 0 : 1);
  }
}
