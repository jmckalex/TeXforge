/** For tests only: the corpus of made-up tables (corpus/tables), and its tables whose structure may be edited. */
import fs from 'node:fs';
import path from 'node:path';
import { columnTypesIn, gridOf, parseTable, rowMakersIn, tablesIn } from '../src/index.ts';
import type { GridOptions, ParseOptions } from '../src/index.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
export const CORPUS = path.resolve(here, '../../../corpus/tables');

export interface Case {
  name: string;
  text: string;
  o: ParseOptions & GridOptions;
}

/** Every closed table environment of the corpus outside a definition. */
export function corpusTables(): Case[] {
  const out: Case[] = [];
  for (const f of fs.readdirSync(CORPUS).filter((x) => x.endsWith('.tex')).sort()) {
    const paper = fs.readFileSync(path.join(CORPUS, f), 'utf8');
    const o = { types: columnTypesIn(paper), rowMakers: rowMakersIn(paper) };
    tablesIn(paper).forEach((t, i) => {
      if (t.kind !== 'environment' || t.inDefinition || !t.closed) return;
      out.push({ name: `${f} table ${i + 1} (line ${t.line})`, text: paper.slice(t.from, t.to), o });
    });
  }
  return out;
}

export { gridOf, parseTable };
