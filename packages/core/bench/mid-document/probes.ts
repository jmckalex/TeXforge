// What observes a project source other than by reading its lines, and where (handover/
// perf-mid-document.md): full stats (size and time: LaTeX's `\input`, `\include`, `\IfFileExists`
// read the size through `\pdffilesize`), sizes of open handles, whole reads; and where each
// generated file is first read (a rerun restarts there). An edit that changes what such an entry
// saw invalidates from it, earlier than the edited line.
//
//   node packages/core/bench/mid-document/probes.ts DIR [main.tex] [pdflatex|lualatex] [--anon]
//
// --anon prints file names as file1, file2, … (for a document that must not be quoted).
// Also: where the engine time goes between shipouts (the five slowest pages).
import path from 'node:path';
import { args, openProject } from './open.ts';

const positional = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const root = positional[0]!;
const main = positional[1] ?? 'main.tex';
const engine = (positional[2] ?? 'pdflatex') as 'pdflatex' | 'lualatex';
const anonymous = args().flag('anon');
const { session } = await openProject({ root, main, engine, emit: () => {} });
const h = session.host!;
const j = h.vfs.journal.entries;
const pageAt = (idx: number) => h.pages.filter((p) => p.journalIndex <= idx).length;
const names = new Map<string, string>();
const nameOf = (k: string) => {
  if (!anonymous) return k.replace(/^\w+:\/p\//, '');
  if (!names.has(k)) names.set(k, `${k === `proj:/p/${main}` ? 'main' : `file${names.size + 1}`}${path.extname(k)}`);
  return names.get(k)!;
};
const firstLine = new Map<string, number>();
const lastLine = new Map<string, number>();
for (const e of j) {
  if (e.kind !== 'line') continue;
  if (!firstLine.has(e.file)) firstLine.set(e.file, e.index);
  lastLine.set(e.file, e.index);
}
const kinds = new Map<string, number>();
for (const e of j) {
  let key: string | null = null;
  let what = '';
  if (e.kind === 'stat') {
    key = e.file ?? (e.path.startsWith('/p/') ? `proj:${e.path}` : null);
    what = e.handle >= 0 ? 'size of open handle' : 'full stat';
  } else if (e.kind === 'whole') {
    key = e.file;
    what = 'whole read';
  }
  if (!key || !key.startsWith('proj:') || h.vfs.isGenerated(key.slice(5))) continue;
  kinds.set(what, (kinds.get(what) ?? 0) + 1);
  if (/\.(pdf|png|jpe?g)$/.test(key)) continue;
  const fl = firstLine.get(key);
  console.log(`${String(e.index).padStart(7)} page ${String(pageAt(e.index)).padStart(3)}  ${what.padEnd(20)} ${nameOf(key).padEnd(28)}${fl !== undefined ? ` its lines: entries ${fl}..${lastLine.get(key)}, pages ${pageAt(fl)}..${pageAt(lastLine.get(key)!)}` : ' (no line reads)'}`);
}
console.log('observations of project sources (figures included):', JSON.stringify(Object.fromEntries(kinds)));
const gen = new Map<string, { first: number; n: number }>();
for (const e of j) {
  if (e.kind !== 'line' && e.kind !== 'whole' && e.kind !== 'eof') continue;
  if (!e.file.startsWith('gen:')) continue;
  const g = gen.get(e.file) ?? { first: e.index, n: 0 };
  g.n++;
  gen.set(e.file, g);
}
for (const [f, g] of gen) console.log(`generated ${(anonymous ? path.extname(f) : nameOf(f)).padEnd(24)} first read at entry ${g.first} (page ${pageAt(g.first)}), ${g.n} reads`);

// Engine time between shipouts.
const pg = h.pages;
const gaps = pg.map((p, i) => ({ i, ms: (p.clock - (i ? pg[i - 1]!.clock : 0)) / 1000, from: i ? pg[i - 1]!.journalIndex : 0, to: p.journalIndex }));
const bySize = [...gaps].sort((a, b) => b.ms - a.ms);
console.log(`${anonymous ? 'document' : path.basename(root)}: ${pg.length} pages, journal ${j.length}; engine clock at the end ${(pg.at(-1)?.clock ?? 0) / 1000}k points; median page ${[...gaps].sort((a, b) => a.ms - b.ms)[gaps.length >> 1]?.ms.toFixed(1)}k points`);
for (const g of bySize.slice(0, 5)) {
  const lines: Record<string, number> = {};
  for (const e of j.slice(g.from, g.to)) {
    if (e.kind !== 'line') continue;
    const x = e.file.startsWith('proj:') ? (e.file === `proj:/p/${main}` ? 'main' : `project${path.extname(e.file)}`) : `${e.file.split(':')[0]}${path.extname(e.file)}`;
    lines[x] = (lines[x] ?? 0) + 1;
  }
  console.log(`  page ${g.i + 1}: ${g.ms.toFixed(0)}k points since the previous shipout; line reads ${JSON.stringify(lines)}`);
}
session.dispose();
process.exit(0);
