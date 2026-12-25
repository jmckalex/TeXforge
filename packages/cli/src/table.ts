// tf table report <file>: how the table editor reads each table of a file (docs/25 §2, §9 stage 1):
// per table, its rows and columns, how many cells are editable or shown and why, its spans, rules
// and longtable sections, and the manner in which its rows are written. The reading is the parse's
// alone (no TeX run): the column types (\newcolumntype) and the commands that write cells or rows
// are taken from the file and from the main file, when another is given. Files are only read.
import fs from 'node:fs';
import path from 'node:path';
import { columnTypesIn, formatReport, reportTables, rowMakersIn, tablesIn } from '@texforge/tables';
import type { TableReport } from '@texforge/tables';
import { parseArgs } from './args.ts';

const USAGE =
  'usage: tf table report <file> [--main <main.tex>] [--rows] [--json]\n' +
  '  <file>: the file with the tables; --main: the document whose preamble defines column types and macros\n' +
  '  --rows: each row, its line and whether it is editable; --json: the reports as JSON\n' +
  '  The files are only read. Tables made from data (\\csvreader, \\pgfplotstabletypeset), tables inside a\n' +
  '  definition and tabularray tables are reported as blocks.';

/** A file's text: UTF-8 when it is, else Latin-1 (offsets are only used within the file). */
function readText(file: string): string {
  const bytes = fs.readFileSync(file);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return bytes.toString('latin1');
  }
}

/** The reports of every table of `file`, with definitions read from it and from `main`. */
export function reportTablesOf(file: string, main = file): TableReport[] {
  const text = readText(file);
  const defs = main === file ? text : `${readText(main)}\n${text}`;
  return reportTables(text, tablesIn(text), { types: columnTypesIn(defs), rowMakers: rowMakersIn(defs) });
}

export async function table(argv: string[]): Promise<number> {
  const [sub, ...rest] = argv;
  const a = parseArgs(rest, ['rows', 'json']);
  const target = a.positional[0];
  if (sub !== 'report' || !target) {
    console.error(USAGE);
    return 2;
  }
  const file = path.resolve(target);
  const mainFile = path.resolve(a.str('main', file));
  for (const f of [file, mainFile])
    if (!fs.existsSync(f)) {
      console.error(`tf table report: ${f} not found`);
      return 2;
    }
  const reports = reportTablesOf(file, mainFile);
  if (a.has('json')) console.log(JSON.stringify(reports, null, 2));
  else {
    console.log(`${path.relative(process.cwd(), file) || file}`);
    console.log(formatReport(reports, { rows: a.has('rows') }).trimEnd());
  }
  return 0;
}
