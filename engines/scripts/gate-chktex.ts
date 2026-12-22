/**
 * gate-chktex.ts <dir> <scratch> -- the runs of gate-chktex.sh: each made-up document of
 * engines/test/chktex checked by the chktex.wasm in <dir>, through the lint's own runner
 * (packages/app/src/main/assist/chktex-run.ts, the code the app's worker runs), and by TeX Live's
 * native chktex, read-only, with the same options and the same files around it:
 *
 *   - the module: its imports are only file-system calls on its own memory (no process, no socket),
 *     and its glue names neither child_process nor the computer's file system;
 *   - its chktexrc is TeX Live's texmf-dist/chktex/chktexrc, byte for byte (what native reads);
 *   - every document: the same warnings, in the same order, at the same lines and columns, with
 *     the same lengths and messages (ChkTeX's output lines compared whole), the same exit status
 *     and the same complaints on stderr;
 *   - the outputs are also those recorded in engines/test/chktex/expected/ (made from native ChkTeX
 *     by `--record`), so the gate still means something on a computer without TeX Live.
 *
 * A document `<name>.tex` may come with `<name>.chktexrc` (the project's .chktexrc) and
 * `<name>.args` (the settings' options, such as `-n2 -w46`). Native runs in <scratch>/<name>/ with
 * the document as texforge.tex, that .chktexrc beside it, and an empty HOME, as the module does.
 * Exits 1 on a difference.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { CHECKED_NAME, chktexArgs, loadChktex, runChktex } from '../../packages/app/src/main/assist/chktex-run.ts';

const args = process.argv.slice(2);
const record = args.includes('--record');
const [dir, scratch] = args.filter((a) => a !== '--record').map((p) => path.resolve(p));
if (!dir || !scratch) throw new Error('usage: gate-chktex.ts <dir> <scratch> [--record]');
const DOCS = path.resolve(import.meta.dirname, '..', 'test', 'chktex');
const EXPECTED = path.join(DOCS, 'expected');
let failed = 0;
const fail = (what: string): void => {
  failed++;
  console.log(`FAIL ${what}`);
};

// ---- the module's boundary -----------------------------------------------------------------------
const ALLOWED_IMPORTS = new Set([
  'env.exit', 'env.emscripten_resize_heap',
  'env.__syscall_openat', 'env.__syscall_fcntl64', 'env.__syscall_ioctl', 'env.__syscall_getcwd', 'env.__syscall_faccessat',
  'env.__syscall_getdents64', 'env.__syscall_unlinkat', 'env.__syscall_rmdir', 'env.__syscall_renameat', 'env.__syscall_stat64',
  'wasi_snapshot_preview1.fd_close', 'wasi_snapshot_preview1.fd_write', 'wasi_snapshot_preview1.fd_read', 'wasi_snapshot_preview1.fd_seek',
  'wasi_snapshot_preview1.fd_fdstat_get', 'wasi_snapshot_preview1.environ_sizes_get', 'wasi_snapshot_preview1.environ_get',
]);
const imports = WebAssembly.Module.imports(new WebAssembly.Module(fs.readFileSync(path.join(dir, 'chktex.wasm')))).map((i) => `${i.module}.${i.name}`);
const extra = imports.filter((i) => !ALLOWED_IMPORTS.has(i));
if (extra.length > 0) fail(`chktex.wasm imports more than file calls on its memory: ${extra.join(', ')}`);
else console.log(`ok   chktex.wasm imports ${imports.length} functions, all file calls on its own memory`);
const glue = fs.readFileSync(path.join(dir, 'chktex.mjs'), 'utf8');
for (const word of ['child_process', 'NODERAWFS', 'NODEFS', 'execSync', 'spawnSync', 'eval(', 'new Function']) if (glue.includes(word)) fail(`chktex.mjs contains ${word}`);

// ---- native ChkTeX ---------------------------------------------------------------------------------
function nativeChktex(): string | null {
  if (process.env.CHKTEX_NATIVE) return process.env.CHKTEX_NATIVE;
  for (const bin of ['/usr/local/texlive/2025/bin/universal-darwin/chktex', '/usr/local/texlive/2025/bin/x86_64-linux/chktex', '/usr/local/texlive/2025/bin/aarch64-linux/chktex']) if (fs.existsSync(bin)) return bin;
  const r = spawnSync('/bin/sh', ['-c', 'command -v chktex'], { encoding: 'utf8' });
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : null;
}
const native = nativeChktex();
if (native) {
  console.log(`native: ${native} (${execFileSync(native, ['--version'], { encoding: 'utf8' }).split('\n')[0]})`);
  const kpse = path.join(path.dirname(native), 'kpsewhich');
  const nativeRc = fs.existsSync(kpse) ? path.join(execFileSync(kpse, ['-var-value=TEXMFMAIN'], { encoding: 'utf8' }).trim(), 'chktex', 'chktexrc') : null;
  if (nativeRc && fs.existsSync(nativeRc)) {
    if (!fs.readFileSync(nativeRc).equals(fs.readFileSync(path.join(dir, 'chktexrc')))) fail(`chktexrc differs from native ChkTeX's ${nativeRc}`);
    else console.log(`ok   chktexrc is ${nativeRc}, byte for byte`);
  }
} else {
  console.log('native: no chktex installed; comparing with the recorded outputs only');
  if (record) throw new Error('--record needs native ChkTeX');
}

// ---- the documents ---------------------------------------------------------------------------------
interface Run {
  stdout: string[];
  stderr: string[];
  exit: number | null;
}
const mod = await loadChktex(dir);
const home = path.join(scratch, 'home');
fs.rmSync(scratch, { recursive: true, force: true });
fs.mkdirSync(home, { recursive: true });
fs.mkdirSync(EXPECTED, { recursive: true });
const env: Record<string, string> = { PATH: '/usr/bin:/bin', HOME: home, LANG: 'C', LC_ALL: 'C' };
const docs = fs.readdirSync(DOCS).filter((f) => f.endsWith('.tex')).sort();
if (docs.length === 0) throw new Error(`no documents in ${DOCS}`);
let warnings = 0;
for (const doc of docs) {
  const name = doc.slice(0, -4);
  const text = fs.readFileSync(path.join(DOCS, doc), 'utf8');
  const rcFile = path.join(DOCS, `${name}.chktexrc`);
  const rc = fs.existsSync(rcFile) ? fs.readFileSync(rcFile, 'utf8') : null;
  const argFile = path.join(DOCS, `${name}.args`);
  const options = fs.existsSync(argFile) ? fs.readFileSync(argFile, 'utf8').trim().split(/\s+/).filter(Boolean) : [];
  const out = await runChktex(mod, { text, rc, options });
  const wasm: Run = { stdout: out.stdout, stderr: out.notes, exit: out.exit };
  warnings += out.warnings.length;
  const show = (r: Run): string => JSON.stringify(r, null, 1);
  if (native) {
    const work = path.join(scratch, name);
    fs.mkdirSync(work, { recursive: true });
    fs.writeFileSync(path.join(work, CHECKED_NAME), text);
    if (rc !== null) fs.writeFileSync(path.join(work, '.chktexrc'), rc);
    const r = spawnSync(native, chktexArgs(options), { cwd: work, env, encoding: 'utf8' });
    const lines = (s: string): string[] => s.split('\n').filter((l, i, a) => !(i === a.length - 1 && l === '')).map((l) => l.replace(/\s+$/, ''));
    const nat: Run = { stdout: lines(r.stdout), stderr: lines(r.stderr).map((l) => l.trim()).filter(Boolean), exit: r.status };
    const same = JSON.stringify(nat) === JSON.stringify({ ...wasm, stdout: wasm.stdout.map((l) => l.replace(/\s+$/, '')) });
    if (!same) {
      fail(`${doc}: WebAssembly and native ChkTeX differ`);
      fs.writeFileSync(path.join(work, 'native.json'), show(nat));
      fs.writeFileSync(path.join(work, 'wasm.json'), show(wasm));
      console.log(`     (${path.join(work, 'native.json')} and wasm.json)`);
    } else console.log(`ok   ${doc}: ${out.warnings.length} warnings, as native ChkTeX`);
    if (record) fs.writeFileSync(path.join(EXPECTED, `${name}.json`), show(nat) + '\n');
  }
  const expectedFile = path.join(EXPECTED, `${name}.json`);
  if (!fs.existsSync(expectedFile)) fail(`${doc}: no recorded output (${expectedFile}; run with --record where native ChkTeX is installed)`);
  else {
    const exp = JSON.parse(fs.readFileSync(expectedFile, 'utf8')) as Run;
    const norm = (r: Run): string => JSON.stringify({ ...r, stdout: r.stdout.map((l) => l.replace(/\s+$/, '')) });
    if (norm(exp) !== norm(wasm)) fail(`${doc}: differs from the recorded ${expectedFile}`);
  }
}
console.log(`${docs.length} documents, ${warnings} warnings; ${failed === 0 ? 'no differences' : `${failed} failures`}`);
process.exitCode = failed === 0 ? 0 : 1;
