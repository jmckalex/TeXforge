// The dvips route's benchmark: made-up documents (documents.ts) through TeXforge's session, timed
// (session.ts, a fresh process per document), then each page's conversion split into its steps
// (split.ts). See README.md.
//
//   TEXFORGE_DATA_DIR=<scratch> MPTIKZ_DIR=<mp-tikz-wasm> \
//     node --no-warnings scripts/dvips-bench/bench.ts [--work <dir>] [--only a,b] [--runs 3] [--json out.json] [--no-split] [--no-session]
//       [--shell-escape restricted|off|full]
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DOCUMENTS, writeDocuments } from './documents.ts';

const argv = process.argv.slice(2);
const flag = (k: string) => argv.includes(`--${k}`);
const opt = (k: string, d: string) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1]! : d;
};
const data = process.env.TEXFORGE_DATA_DIR;
if (!data) {
  console.error('bench.ts: set TEXFORGE_DATA_DIR to a scratch folder (never the application\'s own)');
  process.exit(2);
}
if (!process.env.MPTIKZ_DIR) console.error('bench.ts: MPTIKZ_DIR is not set; the development resources will look beside the repository');
const here = import.meta.dirname;
const work = path.resolve(opt('work', path.join(os.tmpdir(), 'dvips-bench')));
const only = flag('only') ? opt('only', '').split(',') : undefined;
const runs = opt('runs', '3');
const shellEscape = ['--shell-escape', opt('shell-escape', 'restricted')];
const docs = writeDocuments(path.join(work, 'docs'), only);
const node = (script: string, args: string[]) => {
  const r = spawnSync(process.execPath, ['--no-warnings', path.join(here, script), ...args], { encoding: 'utf8', maxBuffer: 64 << 20, env: process.env });
  const line = r.stdout.split('\n').find((l) => l.startsWith('RESULT '));
  if (!line) {
    console.error(`${script} ${args.join(' ')} gave no result:\n${r.stdout.slice(-2000)}\n${r.stderr.slice(-2000)}`);
    return null;
  }
  return JSON.parse(line.slice(7)) as Record<string, any>;
};

// The format (latex.fmt) and the trees' caches are made once, untimed.
{
  const prime = writeDocuments(path.join(work, 'prime'), ['one-picture']).get('one-picture')!;
  node('session.ts', [prime, '--no-warm', '--no-export', ...shellEscape]);
}

const results: Record<string, any> = {};
for (const [name, root] of docs) {
  const dvi = path.join(work, 'dvi', name);
  fs.rmSync(dvi, { recursive: true, force: true });
  const r: Record<string, any> = {};
  if (!flag('no-session')) r.session = node('session.ts', [root, '--dvi', dvi, ...shellEscape]);
  if (!flag('no-split') && fs.existsSync(dvi)) r.split = node('split.ts', [dvi, root, '--runs', runs]);
  results[name] = r;
  report(name, r);
}
const out = opt('json', '');
if (out) fs.writeFileSync(out, JSON.stringify({ when: new Date().toISOString(), host: os.cpus()[0]?.model, results }, null, 1));

function report(name: string, r: Record<string, any>): void {
  const s = r.session;
  const f = (x: number | null | undefined) => (x === null || x === undefined ? '-' : String(Math.round(x)));
  const what = DOCUMENTS.find((d) => d.name === name)?.what ?? '';
  console.log(`\n${name}: ${what}`);
  if (s) {
    console.log(`  load ${s.load.join(' ')}; shell escape ${s.shellEscape}; pages ${s.cold?.pages}; RSS ${s.rssMiB} MiB (max ${s.maxRssMiB})`);
    console.log(`  open cold: first page ${f(s.cold?.firstPageMs)} ms, settled ${f(s.cold?.settleMs)} ms`);
    console.log(`  open warm: first page ${f(s.warm?.firstPageMs)} ms, settled ${f(s.warm?.settleMs)} ms`);
    console.log(`  edit page 1: shown ${f(s.editFirst?.pageMs)} ms, settled ${f(s.editFirst?.settleMs)} ms`);
    console.log(`  edit last page: shown ${f(s.editLast?.pageMs)} ms, settled ${f(s.editLast?.settleMs)} ms`);
    console.log(`  export: ${f(s.export?.ms)} ms (${s.export?.ok ? 'ok' : 'failed'})`);
    const cs: any[] = s.conversions?.cold ?? [];
    if (cs.length) {
      const med = (k: string) => {
        const v = cs.map((c) => c[k] as number).sort((a, b) => a - b);
        return v[Math.floor(v.length / 2)];
      };
      console.log(`  conversions (cold open, median of ${cs.length}): dvips ${med('dvips')}, Ghostscript ${med('pdf')}, handover ${med('handover')}, waiting ${med('queued')} ms`);
    }
  }
  const sp = r.split;
  if (sp) {
    const x = sp.fixed;
    const fresh = x.dvipsSnapshot ? ` (from its snapshot; a fresh dvips's ${x.dvipsStartFresh})` : '';
    console.log(`  per page: dvips instance ${x.dvipsInstance}, dvips start-up ${x.dvipsStart}${fresh}, Ghostscript start-up ${x.pdfStart} ms`);
    if (sp.memory) console.log(`  Ghostscript's memory ${sp.memory.ghostscriptMiB} MiB, its snapshot ${sp.memory.snapshotMiB} MiB${sp.memory.dvipsMiB ? `; dvips's ${sp.memory.dvipsMiB} MiB, its snapshot ${sp.memory.dvipsSnapshotMiB} MiB` : ''}`);
    const ps: any[] = sp.pages;
    const sum = (k: string) => Math.round(ps.reduce((n, p) => n + p[k], 0));
    const med = (k: string) => {
      const v = ps.map((p) => p[k] as number).sort((a, b) => a - b);
      return v[Math.floor(v.length / 2)];
    };
    console.log(`  per page, median (sum over ${ps.length}): dvips work ${med('dvipsWork')} (${sum('dvipsWork')}), Ghostscript work ${med('pdfWork')} (${sum('pdfWork')}), drawing ${med('draw')} (${sum('draw')}) ms; PDF ${med('bytes')} bytes`);
  }
}
