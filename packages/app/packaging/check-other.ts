/**
 * Checks a Windows or Linux build made by package-other.ts, on a Mac, without running it (it
 * cannot run here): the unpacked folder, then each artifact unpacked again and compared with it.
 *
 *   npm run package:check-other -w @texforge/app -- --win
 *   npm run package:check-other -w @texforge/app -- --linux [--arch arm64]
 *
 * What it checks: app.asar (the bundles, nothing forbidden, the version), the fuses in the
 * program, Electron's version and architecture, resources/tex (as check.ts), the notices, no
 * default app, the MCP server's launcher; on Windows the executable's version and icon resources, the asar integrity
 * resource against app.asar's header, and that nothing is signed; on Linux the .deb's control
 * file, desktop entry and icons. Each artifact's files are compared with the unpacked folder,
 * byte for byte. The installer and the AppImage are opened with electron-builder's 7-Zip.
 *
 * Exit status 0 if every check passes. Nothing here starts TeXforge.
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

import { readAsarHeaderText, listAsar } from './asar.ts';
import { walk } from './check.ts';
import { FUSES, electronVersion } from './config.ts';
import { readFusesIn } from './fuses.ts';
import { PRODUCT_NAME, packageVersion, repoRoot } from './identity.ts';
import { DEB_DEPENDS, DEB_PACKAGE, DESKTOP_NAME, LINUX_EXECUTABLE, LINUX_ICON_SIZES, LINUX_RESOURCE_ICON, LINUX_RESOURCE_ICON_SIZE, artifactNames, checkTarget, executableOf, nsisPayload, otherOutDir, unpackedDir, type OtherArch, type OtherPlatform } from './other.ts';
import { MCP_LAUNCHER, MCP_LAUNCHER_WIN, mcpLauncherSource, BIBLIFY_FILE, CHKTEX_FILES, lockedChktex, CONTEXT_ENGINE_FILES, ENGINE_FILES, GHOSTSCRIPT_FILES, lockedBiblify, METAFONT_FILES, TEXDIST_FILES, TEX_DIR, TIKZ_FILES, TOOL_FILES, XETEX_FILES, licenceFiles } from './resources.ts';
import { FORBIDDEN_IN_APP, REQUIRED_APP_FILES } from './stage.ts';

/** electron-builder's AppArmor profile for the .deb (abi 4.0, userns, unconfined otherwise). */
const DEB_APPARMOR = 'resources/apparmor-profile';

/** resedit (CommonJS): electron-builder's own resource editor, pure JavaScript. */
const require_ = createRequire(import.meta.url);

type Status = 'PASS' | 'FAIL' | 'INFO';
const results: Array<{ status: Status; name: string }> = [];
function record(status: Status, name: string, detail?: string): void {
  results.push({ status, name });
  const lines = detail ? `\n${detail.replace(/^/gm, '        ')}` : '';
  console.log(`${status === 'PASS' ? 'PASS' : status === 'FAIL' ? 'FAIL' : 'info'}  ${name}${lines}`);
}
const check = (ok: boolean, name: string, detail?: string): boolean => {
  record(ok ? 'PASS' : 'FAIL', name, detail);
  return ok;
};

/** The machine an ELF or PE executable is built for, as Node names architectures. */
export function binaryArch(file: string): string | null {
  const b = readFileSync(file);
  if (b.readUInt32BE(0) === 0x7f454c46) {
    const machine = b.readUInt16LE(18);
    return machine === 0x3e ? 'x64' : machine === 0xb7 ? 'arm64' : `elf-${machine}`;
  }
  if (b.toString('latin1', 0, 2) === 'MZ') {
    const pe = b.readUInt32LE(0x3c);
    const machine = b.readUInt16LE(pe + 4);
    return machine === 0x8664 ? 'x64' : machine === 0xaa64 ? 'arm64' : `pe-${machine.toString(16)}`;
  }
  return null;
}

/** The PE certificate table's size: 0 when the executable is not signed. */
export function peCertificateSize(file: string): number {
  const b = readFileSync(file);
  const pe = b.readUInt32LE(0x3c);
  const optional = pe + 24;
  const magic = b.readUInt16LE(optional);
  const dirs = optional + (magic === 0x20b ? 112 : 96);
  return b.readUInt32LE(dirs + 4 * 8 + 4); // data directory 4: the certificate table
}

/** Every file under `dir` with its size and SHA-256, '/' separators. */
function digestTree(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const f of walk(dir)) out.set(f.rel, f.link ? `link` : `${f.size} ${createHash('sha256').update(readFileSync(f.abs)).digest('hex')}`);
  return out;
}

/** Differences between an artifact's files and the unpacked folder's (`allowed`: extra files expected). */
function compareTrees(got: string, want: Map<string, string>, allowed: readonly string[] = []): string[] {
  const have = digestTree(got);
  const diffs: string[] = [];
  for (const [rel, d] of want) {
    const h = have.get(rel);
    if (h === undefined) diffs.push(`missing: ${rel}`);
    else if (h !== d) diffs.push(`differs: ${rel}`);
  }
  for (const rel of have.keys()) if (!want.has(rel) && !allowed.includes(rel)) diffs.push(`extra: ${rel}`);
  return diffs;
}

function run(cmd: string, args: string[], cwd?: string): { ok: boolean; out: string } {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, COPYFILE_DISABLE: '1' } });
  return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

async function sevenZip(): Promise<string> {
  const { getPath7za } = (await import('app-builder-lib/out/toolsets/7zip.js')) as { getPath7za: () => Promise<string> };
  return getPath7za();
}

/** The unpacked program folder, as electron-builder made it. */
function checkUnpacked(dir: string, p: OtherPlatform, a: OtherArch, version: string): void {
  console.log(`\n${dir}\n`);
  if (!check(existsSync(dir), 'the unpacked folder exists')) return;
  const resources = path.join(dir, 'resources');
  const exe = path.join(dir, executableOf(p));
  check(existsSync(exe), `the program is ${executableOf(p)}`);
  check(readFileSync(path.join(dir, 'version'), 'utf8').trim() === electronVersion(), `Electron ${electronVersion()}`);
  const archOf = (rel: string) => binaryArch(path.join(dir, rel));
  const binaries = p === 'win' ? [executableOf(p), 'ffmpeg.dll'] : [LINUX_EXECUTABLE, 'chrome-sandbox', 'chrome_crashpad_handler', 'libffmpeg.so'];
  const archs = binaries.map((b) => `${b}: ${archOf(b)}`);
  check(binaries.every((b) => archOf(b) === a), `the program and its libraries are built for ${a}`, archs.join('\n'));

  // the fuses, as config.ts FUSES (on Windows and Linux the wire is in the program itself)
  let wire = '';
  try {
    wire = readFusesIn(exe);
  } catch (e) {
    check(false, 'the fuse wire is readable', String(e));
  }
  const bad = FUSES.filter((f) => wire[f.index] !== (f.on ? '1' : '0')).map((f) => `${f.index} ${f.name}: '${wire[f.index]}' (intended ${f.on ? 'on' : 'off'})`);
  check(wire.length === FUSES.length && bad.length === 0, `fuses as on a Mac: ${FUSES.map((f) => (f.on ? '1' : '0')).join('')}`, `${wire}${bad.length ? `\n${bad.join('\n')}` : ''}`);

  // app.asar
  const asar = path.join(resources, 'app.asar');
  if (!check(existsSync(asar), 'resources/app.asar exists')) return;
  const entries = listAsar(asar).map((e) => e.path);
  const missing = REQUIRED_APP_FILES.filter((f) => !entries.includes(f));
  check(missing.length === 0, `app.asar holds the bundles (${REQUIRED_APP_FILES.length} required files; ${entries.length} entries in all)`, missing.join('\n'));
  const forbidden = entries.flatMap((f) => FORBIDDEN_IN_APP.filter((r) => r.test.test(f)).map((r) => `${f}: ${r.why}`));
  check(forbidden.length === 0, 'app.asar holds no sources, maps, tests, node_modules or development files', forbidden.slice(0, 20).join('\n'));
  check(entries.every((f) => f.startsWith('out/') || f === 'package.json'), 'app.asar holds only package.json and out/');
  const buf = readFileSync(asar);
  const hits = [repoRoot, os.homedir()].filter((n) => buf.includes(Buffer.from(n)));
  check(hits.length === 0, 'no build-machine path inside app.asar', hits.join('\n'));
  const pkg = JSON.parse(extractAsarFile(asar, 'package.json')) as Record<string, unknown>;
  check(pkg.version === version && pkg.productName === PRODUCT_NAME, `app.asar's package.json: ${PRODUCT_NAME} ${version}`, `${String(pkg.productName)} ${String(pkg.version)}`);
  if (p === 'linux') check(pkg.desktopName === DESKTOP_NAME, `package.json's desktopName is ${DESKTOP_NAME} (the window's class)`, String(pkg.desktopName));

  for (const name of ['LICENSE', 'NOTICES', 'LICENSES.chromium.html']) check(existsSync(path.join(resources, name)), `resources/${name} ships`);
  checkMcpLauncher(dir, p);
  if (p === 'linux') {
    // the windows' icon and Help → About's (src/main/linux-icon.ts)
    const icon = path.join(resources, LINUX_RESOURCE_ICON);
    const head = existsSync(icon) ? readFileSync(icon).subarray(0, 24) : Buffer.alloc(0);
    const png = head.length === 24 && head.readUInt32BE(0) === 0x89504e47;
    const size = png ? `${head.readUInt32BE(16)}x${head.readUInt32BE(20)}` : 'none';
    check(png && size === `${LINUX_RESOURCE_ICON_SIZE}x${LINUX_RESOURCE_ICON_SIZE}`, `resources/${LINUX_RESOURCE_ICON} is TeXforge's icon, a ${LINUX_RESOURCE_ICON_SIZE} px PNG (windows, About)`, size);
  }
  check(!existsSync(path.join(resources, 'default_app.asar')), "Electron's default_app.asar is not shipped");
  check(!existsSync(path.join(resources, 'app')) && !existsSync(path.join(resources, 'app.asar.unpacked')), 'no unpacked app directory beside the archive');
  const notices = readFileSync(path.join(resources, 'NOTICES'), 'utf8');
  check(!notices.includes('Contents/Resources') && notices.includes(p === 'win' ? 'resources\\tex' : 'resources/tex'), 'NOTICES names the programs where they are on this platform');

  // resources/tex, as check.ts checks Contents/Resources/tex
  const tex = path.join(resources, TEX_DIR);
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
  const absent = want.filter((f) => !existsSync(path.join(tex, f)) || statSync(path.join(tex, f)).size === 0);
  check(absent.length === 0, `resources/${TEX_DIR} holds the engines, the tools, Ghostscript, texmf.cnf, ICU's data, the capture macros and their licences (${want.length} files)`, absent.join('\n'));
  const biblify = path.join(tex, 'tools', BIBLIFY_FILE);
  const biblifySha = existsSync(biblify) ? createHash('sha256').update(readFileSync(biblify)).digest('hex') : null;
  check(biblifySha !== null && biblifySha === lockedBiblify(), `resources/${TEX_DIR}/tools/${BIBLIFY_FILE} is the module engines/SOURCES.lock pins`, `${biblifySha} vs ${lockedBiblify()}`);
  const chktexPins = lockedChktex();
  const chktexBad = CHKTEX_FILES.filter((f) => {
    const file = path.join(tex, 'tools', f);
    return !existsSync(file) || createHash('sha256').update(readFileSync(file)).digest('hex') !== chktexPins.get(f);
  });
  check(chktexBad.length === 0, `resources/${TEX_DIR}/tools/chktex.mjs, chktex.wasm and chktexrc are the files engines/SOURCES.lock pins`, chktexBad.join(', '));
  const extra = existsSync(tex) ? walk(tex).filter((f) => !want.includes(f.rel)).map((f) => f.rel) : [];
  check(extra.length === 0, `resources/${TEX_DIR} holds nothing else`, extra.slice(0, 20).join('\n'));
  const links = walk(dir).filter((f) => f.link);
  check(links.length === 0, 'no symbolic links in the program folder', links.map((l) => l.rel).join('\n'));

  if (p === 'win') checkWindowsExecutable(exe, asar, version);
}

/**
 * The MCP server's launcher (docs/23-mcp.md §1): on Windows resources\bin\texforge-mcp.cmd, the
 * batch file as committed, starting the program beside resources with TEXFORGE_MCP=1 and
 * ELECTRON_RUN_AS_NODE cleared, and no shell script; on Linux the shell script.
 */
export function checkMcpLauncher(dir: string, p: OtherPlatform): boolean {
  const bin = path.join(dir, 'resources', 'bin');
  const names = existsSync(bin) ? readdirSync(bin).sort() : [];
  if (p === 'win') {
    const file = path.join(bin, MCP_LAUNCHER_WIN);
    const text = existsSync(file) ? readFileSync(file, 'latin1') : '';
    const same = text !== '' && text === readFileSync(mcpLauncherSource(MCP_LAUNCHER_WIN), 'latin1');
    const runs = text.includes(`"%~dp0..\\..\\${executableOf(p)}" %*`) && /set "TEXFORGE_MCP=1"/.test(text) && /set "ELECTRON_RUN_AS_NODE="/.test(text) && /\r\n/.test(text);
    return check(same && runs && names.join(',') === MCP_LAUNCHER_WIN, `resources\\bin\\${MCP_LAUNCHER_WIN} ships, as committed: ${executableOf(p)} with TEXFORGE_MCP=1, RunAsNode cleared, and nothing else in bin`, names.join(', '));
  }
  const file = path.join(bin, MCP_LAUNCHER);
  const ok = existsSync(file) && readFileSync(file).equals(readFileSync(mcpLauncherSource(MCP_LAUNCHER)));
  if (ok) record('INFO', `resources/bin/${MCP_LAUNCHER} is ${(statSync(file).mode & 0o111) !== 0 ? '' : 'NOT '}executable`);
  return check(ok && names.join(',') === MCP_LAUNCHER, `resources/bin/${MCP_LAUNCHER} ships, as committed`, names.join(', '));
}

/** One file of an asar archive, as text (the header's offsets are after the header). */
function extractAsarFile(asar: string, rel: string): string {
  const header = readAsarHeaderText(asar);
  const json = JSON.parse(header) as { files: Record<string, { offset?: string; size?: number; files?: unknown }> };
  const node = json.files[rel];
  if (!node || node.offset === undefined || node.size === undefined) throw new Error(`${rel} not in ${asar}`);
  const buf = readFileSync(asar);
  const headerSize = buf.readUInt32LE(4); // the pickle that holds the header: its size follows the 4-byte size field
  const start = 8 + headerSize + Number(node.offset);
  return buf.subarray(start, start + node.size).toString('utf8');
}

/** TeXforge.exe's resources: version, icon, asar integrity; and that it is not signed. */
function checkWindowsExecutable(exe: string, asar: string, version: string): void {
  const ResEdit = require_('resedit') as typeof import('resedit');
  const bin = ResEdit.NtExecutable.from(readFileSync(exe));
  const res = ResEdit.NtExecutableResource.from(bin);
  const [info] = ResEdit.Resource.VersionInfo.fromEntries(res.entries);
  const lang = info?.getAllLanguagesForStringValues()[0];
  const strings = info && lang ? info.getStringValues(lang) : {};
  const fixed = info?.fixedInfo;
  const fileVersion = fixed ? `${fixed.fileVersionMS >>> 16}.${fixed.fileVersionMS & 0xffff}.${fixed.fileVersionLS >>> 16}` : '';
  check(
    strings.ProductName === PRODUCT_NAME && strings.ProductVersion?.startsWith(version) === true && strings.FileVersion?.startsWith(version) === true && fileVersion === version && strings.LegalCopyright?.includes('GNU AGPL') === true,
    `${PRODUCT_NAME}.exe's version resource: ${PRODUCT_NAME} ${version}`,
    Object.entries(strings).map(([k, v]) => `${k}: ${v}`).join('\n') + `\nfixed file version ${fileVersion}`,
  );
  const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
  const sizes = groups.flatMap((g) => g.icons.map((i) => i.width || 256)).sort((x, y) => x - y);
  check(groups.length === 1 && [16, 32, 48, 256].every((s) => sizes.includes(s)), `${PRODUCT_NAME}.exe's icon is TeXforge's (${sizes.join(', ')} px)`, `${groups.length} icon group(s)`);
  const integrity = res.entries.find((e) => e.type === 'INTEGRITY' && e.id === 'ELECTRONASAR');
  const header = createHash('sha256').update(readAsarHeaderText(asar)).digest('hex');
  const list = integrity ? (JSON.parse(Buffer.from(integrity.bin).toString('utf8')) as Array<{ file: string; alg: string; value: string }>) : [];
  check(
    list.length === 1 && list[0]!.file === 'resources\\app.asar' && list[0]!.alg === 'SHA256' && list[0]!.value === header,
    "the executable's asar integrity resource is app.asar's header hash (Electron checks it at every start)",
    `${JSON.stringify(list)}\nheader sha256 ${header}`,
  );
  record('INFO', `${PRODUCT_NAME}.exe is not signed (no Windows certificate): SmartScreen warns on first start`, `certificate table: ${peCertificateSize(exe)} bytes`);
}


/** An artifact unpacked into a temporary folder; null when it could not be. */
async function unpackArtifact(kind: string, file: string, tmp: string, p: OtherPlatform, a: OtherArch): Promise<{ root: string; meta: string } | null> {
  const out = path.join(tmp, kind);
  run('mkdir', ['-p', out]);
  if (kind === 'zip') {
    const r = run('ditto', ['-x', '-k', file, out]);
    return r.ok ? { root: out, meta: '' } : null;
  }
  if (kind === 'tar.gz') {
    const r = run('tar', ['-xzf', file, '-C', out]);
    const top = readdirSync(out);
    return r.ok && top.length === 1 ? { root: path.join(out, top[0]!), meta: top[0]! } : null;
  }
  if (kind === 'deb') {
    if (!run('tar', ['-xf', file, '-C', out]).ok) return null;
    const data = readdirSync(out).find((n) => n.startsWith('data.tar'));
    const control = readdirSync(out).find((n) => n.startsWith('control.tar'));
    run('mkdir', ['-p', path.join(out, 'data'), path.join(out, 'control')]);
    if (!data || !control || !run('tar', ['-xf', path.join(out, data), '-C', path.join(out, 'data')]).ok || !run('tar', ['-xf', path.join(out, control), '-C', path.join(out, 'control')]).ok) return null;
    return { root: path.join(out, 'data', 'opt', PRODUCT_NAME), meta: out };
  }
  const z = await sevenZip();
  if (kind === 'nsis') {
    if (!run(z, ['x', '-y', `-o${out}`, file]).ok) return null;
    const inner = path.join(out, '$PLUGINSDIR', nsisPayload(a));
    const app = path.join(tmp, 'nsis-app');
    if (!existsSync(inner) || !run(z, ['x', '-y', `-o${app}`, inner]).ok) return null;
    return { root: app, meta: out };
  }
  if (kind === 'AppImage') {
    // the AppImage's runtime is followed by its squashfs image (7-Zip finds it), then electron-builder's block map
    run(z, ['x', '-y', `-o${out}`, file]);
    return existsSync(path.join(out, 'AppRun')) ? { root: out, meta: out } : null;
  }
  return null;
}

async function checkArtifacts(p: OtherPlatform, a: OtherArch, version: string, outDir: string): Promise<void> {
  const unpacked = unpackedDir(p, a).replace(otherOutDir(p, a), outDir);
  // The .deb's AppArmor profile is written into the unpacked folder when the .deb is made, which
  // may be before or after the other artifacts are taken from it: it is the .deb's alone.
  const want = digestTree(unpacked);
  want.delete(DEB_APPARMOR);
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'texforge-check-other-'));
  try {
    for (const [kind, name] of Object.entries(artifactNames(p, a, version))) {
      const file = path.join(outDir, name);
      console.log(`\n${file}\n`);
      if (!check(existsSync(file), `${name} exists`)) continue;
      const got = await unpackArtifact(kind, file, tmp, p, a);
      if (got === null) {
        check(false, `${name} unpacks`);
        continue;
      }
      if (kind === 'nsis') {
        check(binaryArch(file) !== null && peCertificateSize(file) === 0, 'the installer is a Windows program, not signed');
        check(existsSync(path.join(got.meta, '$R0', `Uninstall ${PRODUCT_NAME}.exe`)), 'the installer carries an uninstaller');
        // nsis7z, the installer's 7-Zip, cannot read the ARM64 filter: files packed with it are left out
        const methods = [...new Set(run(await sevenZip(), ['l', '-slt', path.join(got.meta, '$PLUGINSDIR', nsisPayload(a))]).out.match(/^Method = .+$/gm) ?? [])];
        check(methods.length > 0 && !methods.some((m) => /\bARM64\b/.test(m)), "the installer's payload uses no filter its 7-Zip plugin cannot read (ARM64)", methods.join(', '));
      }
      if (kind === 'AppImage') {
        // The AppImage's own root holds the program folder's files beside AppRun, the desktop entry and the icon.
        const allowed = walk(got.root).map((f) => f.rel).filter((r) => r === DEB_APPARMOR || r === 'AppRun' || r.endsWith('.desktop') || r === '.DirIcon' || r.startsWith('usr/') || /^[^/]+\.png$/.test(r));
        const diffs = compareTrees(got.root, want, allowed);
        check(diffs.length === 0, `its program folder is the unpacked folder, byte for byte (${want.size} files)`, diffs.slice(0, 20).join('\n'));
        check(binaryArch(file) === a, `its runtime is built for ${a}`, String(binaryArch(file)));
        // No --no-sandbox in the entry (other.ts). AppRun still adds it where `unshare -Ur` fails;
        // the program then refuses to start (release-guard.ts refuseUnsandboxed).
        checkDesktopEntry(path.join(got.root, DESKTOP_NAME), 'AppRun %U');
        const appRun = readFileSync(path.join(got.root, 'AppRun'), 'utf8');
        record('INFO', "AppRun adds --no-sandbox where user namespaces are refused; TeXforge then refuses to start", appRun.includes('NO_SANDBOX=(--no-sandbox)') ? 'as electron-builder writes it' : 'AppRun differs from the usual script');
        continue;
      }
      const diffs = compareTrees(got.root, want, p === 'linux' ? [DEB_APPARMOR] : []);
      check(diffs.length === 0, `its program folder is the unpacked folder, byte for byte (${want.size} files)`, diffs.slice(0, 20).join('\n'));
      if (kind === 'deb') check(existsSync(path.join(got.root, DEB_APPARMOR)), `the .deb carries ${DEB_APPARMOR} (user namespaces for the sandbox, Ubuntu 24.04 and later)`);
      if (kind === 'tar.gz') check(got.meta === `${PRODUCT_NAME}-${version}-linux-${a}`, `one top folder, ${PRODUCT_NAME}-${version}-linux-${a}`, got.meta);
      if (kind === 'deb') checkDeb(got.meta, a, version);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function checkDesktopEntry(file: string, exec: string): void {
  if (!check(existsSync(file), `the desktop entry ${path.basename(file)} ships`)) return;
  const text = readFileSync(file, 'utf8');
  const key = (k: string) => new RegExp(`^${k}=(.*)$`, 'm').exec(text)?.[1] ?? '';
  check(
    key('Name') === PRODUCT_NAME && key('Exec').endsWith(exec) && key('MimeType') === 'text/x-tex;' && key('StartupWMClass') === LINUX_EXECUTABLE && key('Icon') === LINUX_EXECUTABLE,
    `desktop entry: ${PRODUCT_NAME}, Exec …${exec}, text/x-tex only, the window class ${LINUX_EXECUTABLE}`,
    text.trim(),
  );
}

function checkDeb(root: string, a: OtherArch, version: string): void {
  const control = readFileSync(path.join(root, 'control', 'control'), 'utf8');
  const field = (k: string) => new RegExp(`^${k}: (.*)$`, 'm').exec(control)?.[1] ?? '';
  const debArch = a === 'x64' ? 'amd64' : 'arm64';
  check(field('Package') === DEB_PACKAGE && field('Version') === version && field('Architecture') === debArch, `control: ${DEB_PACKAGE} ${version} ${debArch}`, control.trim());
  // Depends: electron-builder's list and libgbm and ALSA, which a minimal Ubuntu lacks (other.ts DEB_DEPENDS)
  const depends = field('Depends').split(',').map((d) => d.trim());
  const lacking = DEB_DEPENDS.filter((d) => !depends.includes(d));
  check(lacking.length === 0, `control: Depends has ${DEB_DEPENDS.length} packages, libgbm1 and ALSA among them`, `Depends: ${field('Depends')}${lacking.length ? `\nlacking: ${lacking.join(', ')}` : ''}`);
  const data = path.join(root, 'data');
  checkDesktopEntry(path.join(data, 'usr', 'share', 'applications', DESKTOP_NAME), `/opt/${PRODUCT_NAME}/${LINUX_EXECUTABLE} %U`);
  const icons = LINUX_ICON_SIZES.filter((s) => existsSync(path.join(data, 'usr', 'share', 'icons', 'hicolor', `${s}x${s}`, 'apps', `${LINUX_EXECUTABLE}.png`)));
  check(icons.length === LINUX_ICON_SIZES.length, `hicolor icons ${LINUX_ICON_SIZES.join(', ')} px`, icons.join(', '));
  const postinst = readFileSync(path.join(root, 'control', 'postinst'), 'utf8');
  record('INFO', "postinst: links /usr/bin/texforge; chrome-sandbox setuid only where user namespaces are missing; AppArmor profile (userns) on Ubuntu 24.04 and later", postinst.includes('apparmor_parser') && postinst.includes('chrome-sandbox') ? 'as electron-builder writes it' : 'NOT the usual script');
}

export async function runOtherChecks(o: { platform: OtherPlatform; arch: OtherArch; version: string; outDir: string; artifacts: boolean }): Promise<boolean> {
  const unpacked = unpackedDir(o.platform, o.arch).replace(otherOutDir(o.platform, o.arch), o.outDir);
  checkUnpacked(unpacked, o.platform, o.arch, o.version);
  if (o.artifacts) await checkArtifacts(o.platform, o.arch, o.version, o.outDir);
  const failed = results.filter((r) => r.status === 'FAIL');
  const passed = results.filter((r) => r.status === 'PASS');
  console.log(`\n${failed.length === 0 ? 'ALL PASSED' : 'FAILED'}: ${passed.length} passed, ${failed.length} failed (${o.platform} ${o.arch}; nothing was run: this is a Mac)`);
  for (const f of failed) console.log(`  FAIL  ${f.name}`);
  return failed.length === 0;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const argv = process.argv.slice(2);
  const opt = (name: string): string | undefined => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const platform = argv.includes('--win') ? 'win' : argv.includes('--linux') ? 'linux' : '';
  const t = checkTarget(platform, opt('--arch') ?? 'x64');
  const outDir = path.resolve(opt('--out') ?? otherOutDir(t.platform, t.arch));
  const ok = await runOtherChecks({ ...t, version: packageVersion(), outDir, artifacts: !argv.includes('--dir') });
  process.exit(ok ? 0 : 1);
}
