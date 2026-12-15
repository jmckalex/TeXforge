/**
 * The four measurement documents of handover/perf-app.md, written to $TEXFORGE_PERF_DIR/docs:
 *
 *   article  corpus/article repeated 15 times (74 pages)
 *   tikz     corpus/tikz repeated 12 times (37 pages)
 *   figures  corpus/pdf-figures repeated 14 times, with its figures (43 pages)
 *   book     corpus book-300: twelve \include'd chapters (300 pages)
 *
 * Labels and references are made unique per copy. `node test/perf/docs.ts` (run.ts and mem.ts
 * call it when a document is missing).
 */

import { existsSync, mkdirSync, readFileSync, rmSync, cpSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { documentFiles, getDocument, writeFiles } from '../../../../corpus/lib/corpus.ts';
import { DOCS_DIR, REPO } from './paths.ts';

function repeat(srcDir: string, name: string, copies: number, extra: string[] = []): void {
  const src = readFileSync(path.join(REPO, 'corpus', srcDir, 'main.tex'), 'utf8');
  const at = src.indexOf('\\begin{document}');
  const head = src.slice(0, at);
  const rest = src.slice(at + '\\begin{document}'.length);
  const end = rest.lastIndexOf('\\end{document}');
  const body = rest.slice(0, end).replace('\\maketitle', '');
  const out = [head, '\\begin{document}\n\\maketitle\n'];
  for (let i = 0; i < copies; i++) {
    out.push(`\n% ---- copy ${i + 1}\n`);
    out.push(body.replace(/\\(label|ref|eqref|pageref|autoref)\{([^}]*)\}/g, (_m, cmd: string, key: string) => `\\${cmd}{${key}-${i}}`));
  }
  out.push('\\end{document}\n');
  const dir = path.join(DOCS_DIR, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  for (const f of extra) cpSync(path.join(REPO, 'corpus', srcDir, f), path.join(dir, f), { recursive: true });
  writeFileSync(path.join(dir, 'main.tex'), out.join(''));
}

export function makeDocument(name: string): string {
  const dir = path.join(DOCS_DIR, name);
  if (name === 'article') repeat('article', 'article', 15);
  else if (name === 'tikz') repeat('tikz', 'tikz', 12);
  else if (name === 'figures') repeat('pdf-figures', 'figures', 14, ['figures']);
  else if (name === 'book') {
    rmSync(dir, { recursive: true, force: true });
    writeFiles(dir, documentFiles(getDocument('book-300')));
  } else throw new Error(`no measurement document called ${name}`);
  return dir;
}

export function ensureDocument(name: string): string {
  const dir = path.join(DOCS_DIR, name);
  return existsSync(dir) ? dir : makeDocument(name);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  for (const name of process.argv.slice(2).length ? process.argv.slice(2) : ['article', 'tikz', 'figures', 'book']) console.log(makeDocument(name));
}
