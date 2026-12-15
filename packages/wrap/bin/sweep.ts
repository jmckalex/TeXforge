// The real-world sweep (docs/12-testing.md §4): format every .tex file under a directory
// in both modes and check token equivalence and idempotence; then make a few random edits
// to the formatted text and check that the incremental re-wrap keeps the tokens too. One
// process, files one at a time; the tree is only read. Files that are not UTF-8 are read
// as Latin-1 (TeX reads bytes; the command line refuses them) and counted apart.
//
//   node packages/wrap/bin/sweep.ts [--out report.json] [--limit N] [--only substring]
//                                   [--edits N] [dir]
//
// The default directory is /usr/local/texlive/2025/texmf-dist/doc; --edits defaults to 2.

import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  applyChanges, formatChanges, formatText, rewrapAfterEdit, scan, resolveSettings, tokenDifference, type EditInfo,
} from '../src/index.ts';

interface Violation {
  file: string;
  mode: string;
  kind: 'tokens' | 'idempotence' | 'incremental' | 'crash';
  detail: string;
}

const args = process.argv.slice(2);
let out: string | null = null;
let limit = Infinity;
let only: string | null = null;
let edits = 2;
let root = '/usr/local/texlive/2025/texmf-dist/doc';
for (let i = 0; i < args.length; i++) {
  const a = args[i]!;
  if (a === '--out') out = args[++i]!;
  else if (a === '--limit') limit = Number(args[++i]);
  else if (a === '--only') only = args[++i]!;
  else if (a === '--edits') edits = Number(args[++i]);
  else root = a;
}

function* texFiles(dir: string): Generator<string> {
  let entries: string[];
  try {
    entries = readdirSync(dir).sort();
  } catch {
    return;
  }
  for (const e of entries) {
    const p = join(dir, e);
    let st;
    try {
      st = statSync(p);
    } catch {
      continue;
    }
    if (st.isDirectory()) yield* texFiles(p);
    else if (st.isFile() && e.endsWith('.tex')) yield p;
  }
}

const decoder = new TextDecoder('utf-8', { fatal: true });
const skipped = new Map<string, string[]>();
const violations: Violation[] = [];
let seen = 0;
let accepted = 0;
let bytes = 0;
let changed = { fill: 0, sentence: 0 };
const slow: Array<[string, number]> = [];
const latin1 = new TextDecoder('latin1');
let acceptedLatin1 = 0;
let editsRun = 0;

const SNIPPETS = ['x', ' word', 'Longer words here. And', '. Then', ' ', '  ', '{', '}', '$', '%', '\\\\', 'e.g. ', '\\emph{a b}', '漢字'];

/** A seeded random edit of `text`: insert a snippet, or delete a few characters. Null if the re-wrap keeps the tokens. */
function randomEdit(text: string, settings: { mode: 'fill' | 'sentence' }, seed: number): string | null {
  let x = (seed >>> 0) || 1;
  const rnd = (n: number): number => {
    x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0;
    return x % n;
  };
  const pos = rnd(text.length + 1);
  let y: string;
  let edit: EditInfo;
  if (rnd(3) === 0 && pos < text.length) {
    const n = 1 + rnd(Math.min(12, text.length - pos));
    y = text.slice(0, pos) + text.slice(pos + n);
    edit = { ranges: [{ from: pos, to: pos }], kind: 'delete' };
  } else {
    const ins = SNIPPETS[rnd(SNIPPETS.length)]!;
    y = text.slice(0, pos) + ins + text.slice(pos);
    edit = { ranges: [{ from: pos, to: pos + ins.length }], kind: rnd(4) === 0 ? 'paste' : 'type' };
  }
  const after = applyChanges(y, rewrapAfterEdit(y, edit, settings));
  const d = tokenDifference(y, after, settings);
  return d ? `${edit.kind} at ${context(y, pos)}\n  ${d.context}` : null;
}
const t0 = Date.now();

function skip(reason: string, file: string): void {
  let l = skipped.get(reason);
  if (l === undefined) skipped.set(reason, (l = []));
  l.push(file);
}

function context(text: string, at: number): string {
  const s = text.lastIndexOf('\n', Math.max(0, at - 1));
  const lineNo = text.slice(0, at).split('\n').length;
  return `line ${lineNo}: ${JSON.stringify(text.slice(s + 1, s + 1 + 160))}`;
}

for (const file of texFiles(root)) {
  if (only !== null && !file.includes(only)) continue;
  if (seen >= limit) break;
  seen++;
  const rel = relative(root, file);
  let text: string;
  let isLatin1 = false;
  const raw = readFileSync(file);
  try {
    text = decoder.decode(raw);
  } catch {
    text = latin1.decode(raw);
    isLatin1 = true;
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  text = text.replace(/\r\n/g, '\n');
  bytes += text.length;
  const sc = scan(text, resolveSettings({}));
  if (!sc.accepted) {
    skip(sc.reason ?? 'refused', rel);
    continue;
  }
  accepted++;
  if (isLatin1) acceptedLatin1++;
  const t1 = Date.now();
  for (const mode of ['fill', 'sentence'] as const) {
    const settings = { mode };
    try {
      const once = formatText(text, settings);
      if (once !== text) changed[mode]++;
      const d = tokenDifference(text, once, settings);
      if (d) {
        // the first change that breaks equivalence, by bisection over the changes
        const cs = formatChanges(text, settings);
        let lo = 0;
        let hi = cs.length;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (tokenDifference(text, applyChanges(text, cs.slice(0, mid + 1)), settings)) hi = mid;
          else lo = mid + 1;
        }
        const c = cs[Math.min(lo, cs.length - 1)];
        const where = c ? `${context(text, c.from)}\n  change ${JSON.stringify(text.slice(c.from, c.to))} -> ${JSON.stringify(c.insert)}` : '';
        violations.push({ file: rel, mode, kind: 'tokens', detail: `${d.context}\n  ${where}` });
        continue;
      }
      const twice = formatText(once, settings);
      if (twice !== once) {
        let i = 0;
        while (i < once.length && once[i] === twice[i]) i++;
        violations.push({ file: rel, mode, kind: 'idempotence', detail: `once  ${context(once, i)}\n  twice ${context(twice, i)}` });
        continue;
      }
      for (let e = 0; e < edits; e++) {
        const v = randomEdit(once, settings, seen * 7919 + e * 104729 + (mode === 'fill' ? 0 : 1));
        if (v !== null) {
          violations.push({ file: rel, mode, kind: 'incremental', detail: v });
          break;
        }
        editsRun++;
      }
    } catch (e) {
      violations.push({ file: rel, mode, kind: 'crash', detail: String((e as Error).stack ?? e).slice(0, 600) });
    }
  }
  const dt = Date.now() - t1;
  if (dt > 2000) slow.push([rel, dt]);
  if (seen % 500 === 0) {
    process.stderr.write(`${seen} files, ${accepted} accepted, ${violations.length} violations, ${((Date.now() - t0) / 1000).toFixed(0)} s\n`);
  }
}

const report = {
  root,
  files: seen,
  accepted,
  acceptedLatin1,
  edits: editsRun,
  megabytes: +(bytes / 1e6).toFixed(1),
  changed,
  seconds: +((Date.now() - t0) / 1000).toFixed(1),
  skipped: Object.fromEntries([...skipped].sort((a, b) => b[1].length - a[1].length).map(([r, fs]) => [r, { count: fs.length, examples: fs.slice(0, 5) }])),
  violations: violations.length,
  byKind: violations.reduce<Record<string, number>>((m, v) => ((m[`${v.mode} ${v.kind}`] = (m[`${v.mode} ${v.kind}`] ?? 0) + 1), m), {}),
  slow,
};
console.log(JSON.stringify(report, null, 2));
for (const v of violations.slice(0, 60)) console.log(`\n${v.mode} ${v.kind} ${v.file}\n  ${v.detail}`);
if (out !== null) writeFileSync(out, JSON.stringify({ ...report, list: violations, skippedFiles: Object.fromEntries(skipped) }, null, 2));
process.exitCode = violations.length > 0 ? 1 : 0;
