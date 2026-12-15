// End-to-end check on a sample (docs/09-editor.md §5): typeset documents before and after
// formatting, in both modes, and compare the PDFs. Slow; one document at a time.
//
//   node packages/wrap/bin/typeset-check.ts [--count N] [--seed S] [--timeout SEC] [dir]
//
// Picks UTF-8 LaTeX documents under `dir` (default: TeX Live's doc tree) that the scanner
// accepts and formatting changes, copies each one's directory to a temporary place three
// times, runs pdflatex once on each copy with a fixed date, and compares the PDFs (bytes,
// then, if they differ, qpdf's normalised form without /ID). A document whose original does
// not compile on its own is skipped. As a control, one document is also typeset with a
// paragraph break removed, which must be reported as different. The source tree is only read.

import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { formatText, scan, resolveSettings } from '../src/index.ts';

const args = process.argv.slice(2);
let count = 20;
let seed = 1;
let timeout = 60;
let root = '/usr/local/texlive/2025/texmf-dist/doc/latex';
for (let i = 0; i < args.length; i++) {
  const a = args[i]!;
  if (a === '--count') count = Number(args[++i]);
  else if (a === '--seed') seed = Number(args[++i]);
  else if (a === '--timeout') timeout = Number(args[++i]);
  else root = a;
}

function* walk(dir: string): Generator<string> {
  let entries: string[] = [];
  try { entries = readdirSync(dir).sort(); } catch { return; }
  for (const e of entries) {
    const p = join(dir, e);
    let st;
    try { st = statSync(p); } catch { continue; }
    if (st.isDirectory()) yield* walk(p);
    else if (e.endsWith('.tex') && st.size < 150_000) yield p;
  }
}

function dirSize(dir: string, limit: number): number {
  let total = 0;
  const stack = [dir];
  while (stack.length > 0 && total <= limit) {
    const d = stack.pop()!;
    for (const e of readdirSync(d)) {
      const p = join(d, e);
      const st = statSync(p);
      if (st.isDirectory()) stack.push(p);
      else total += st.size;
    }
  }
  return total;
}

const decoder = new TextDecoder('utf-8', { fatal: true });
const candidates: string[] = [];
for (const f of walk(root)) {
  let t: string;
  try { t = decoder.decode(readFileSync(f)); } catch { continue; }
  if (t.includes('\r') || !/\\documentclass/.test(t) || !t.includes('\\begin{document}')) continue;
  if (!scan(t, resolveSettings({})).accepted) continue;
  candidates.push(f);
}
// a seeded shuffle
let x = seed >>> 0 || 1;
const rnd = (n: number): number => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n; };
for (let i = candidates.length - 1; i > 0; i--) {
  const j = rnd(i + 1);
  [candidates[i], candidates[j]] = [candidates[j]!, candidates[i]!];
}

const env = { ...process.env, SOURCE_DATE_EPOCH: '1700000000', FORCE_SOURCE_DATE: '1' };

function typeset(dir: string, file: string): Buffer | null {
  const r = spawnSync('pdflatex', ['-interaction=batchmode', '-halt-on-error', '-no-shell-escape', file], {
    cwd: dir, env, timeout: timeout * 1000, stdio: 'ignore',
  });
  const pdf = join(dir, file.replace(/\.tex$/, '.pdf'));
  if (r.status !== 0 || !existsSync(pdf)) return null;
  return readFileSync(pdf);
}

function normalised(pdf: Buffer, dir: string, name: string): string {
  const a = join(dir, name + '.in.pdf');
  const b = join(dir, name + '.qdf');
  writeFileSync(a, pdf);
  spawnSync('qpdf', ['--qdf', '--object-streams=disable', a, b], { stdio: 'ignore' });
  // a failure to normalise must not compare equal to another failure
  return existsSync(b) ? readFileSync(b, 'latin1').split('\n').filter((l) => !/\/ID\s*\[/.test(l)).join('\n') : `failed ${dir}`;
}

/** The text with its first paragraph break after \begin{document} removed: must typeset differently. */
function mutated(text: string): string | null {
  const start = text.indexOf('\\begin{document}');
  const m = /\n[ \t]*\n(?=[ \t]*[A-Za-z])/g;
  m.lastIndex = start;
  const r = m.exec(text);
  return r === null ? null : text.slice(0, r.index) + '\n' + text.slice(r.index + r[0].length);
}

const results = { compared: 0, identical: 0, differ: [] as string[], skipped: 0, unchanged: 0, control: 'not run' };
const work = mkdtempSync(join(tmpdir(), 'typeset-check-'));
try {
  for (const f of candidates) {
    if (results.compared >= count) break;
    const text = readFileSync(f, 'utf8');
    const variants = (['fill', 'sentence'] as const).map((mode) => ({ mode, text: formatText(text, { mode }) }));
    if (variants.every((v) => v.text === text)) { results.unchanged++; continue; }
    const srcDir = dirname(f);
    if (dirSize(srcDir, 30e6) > 30e6) { results.skipped++; continue; }
    const name = basename(f);
    const orig = join(work, 'orig');
    rmSync(orig, { recursive: true, force: true });
    cpSync(srcDir, orig, { recursive: true });
    const ref = typeset(orig, name);
    if (ref === null) { results.skipped++; continue; }
    results.compared++;
    let same = true;
    for (const v of variants) {
      if (v.text === text) continue;
      const d = join(work, v.mode);
      rmSync(d, { recursive: true, force: true });
      cpSync(srcDir, d, { recursive: true });
      writeFileSync(join(d, name), v.text);
      const out = typeset(d, name);
      let ok = out !== null && out.equals(ref);
      if (!ok && out !== null) ok = normalised(out, d, 'v') === normalised(ref, orig, 'r');
      if (!ok) {
        same = false;
        results.differ.push(`${v.mode} ${relative(root, f)}${out === null ? ' (did not compile)' : ''}`);
      }
    }
    if (same) results.identical++;
    // the control: a change that does alter the document must be seen as one
    if (results.control !== 'detected') {
      const bad = mutated(text);
      if (bad !== null) {
        const d = join(work, 'control');
        rmSync(d, { recursive: true, force: true });
        cpSync(srcDir, d, { recursive: true });
        writeFileSync(join(d, name), bad);
        const out = typeset(d, name);
        if (out !== null) {
          const differs = !out.equals(ref) && normalised(out, d, 'c') !== normalised(ref, orig, 'r');
          results.control = differs ? 'detected' : `NOT DETECTED in ${relative(root, f)}`;
        }
      }
    }
    process.stderr.write(`${results.compared}/${count} ${same ? 'same' : 'DIFFERENT'} ${relative(root, f)}\n`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
console.log(JSON.stringify({ root, candidates: candidates.length, ...results }, null, 2));
process.exitCode = results.differ.length > 0 || results.control !== 'detected' ? 1 : 0;
