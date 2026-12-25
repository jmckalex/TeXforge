/**
 * What the readers give and the writers take (docs/25 §4 "Import and export", stage 9): a plain
 * grid of cell text with its merged cells, header rows, the alignment a source states, and each
 * column's kind; results as values, never thrown; and the limits every reader keeps.
 *
 * Every reader here reads untrusted bytes (a file from anywhere, the clipboard). Each is bounded in
 * bytes, rows, columns, cells, cell length, nesting and time, uses no path found inside what it
 * reads, evaluates nothing, and returns its errors as values (`{ ok: false, why }`).
 */

/** A merged cell: its top-left slot and how many rows and columns it covers (each ≥ 1). */
export interface DataSpan {
  row: number;
  col: number;
  rows: number;
  cols: number;
}

/** A column's kind, from its cells below the header: all numbers, all dates, text, or nothing at all. */
export type ColumnKind = 'number' | 'date' | 'text' | 'empty';

export type Align = 'l' | 'c' | 'r';

export interface DataGrid {
  /** Rows of cell text, every row `columns` long. A slot inside a span (not its top-left) is ''. */
  rows: string[][];
  columns: number;
  /** Merged cells, none for delimited text. */
  spans: DataSpan[];
  /** Header rows at the top: known from the source (`<th>`, Markdown's header, a csvsimple head) or guessed. */
  header: number;
  /** Each column's alignment where the source states one (Markdown's delimiter row, HTML's `align`), else null. */
  align: Array<Align | null>;
  /** Each column's kind below the header. */
  kinds: ColumnKind[];
  /** Whole cells the source makes bold or italic: 'b', 'i' or 'bi' ('' for none); absent when no cell is. */
  emphasis?: string[][];
}

/** A reader's or writer's answer: the value with what the caller should be told, or why there is none. */
export type IoResult<T> = { ok: true; value: T; notices: string[] } | { ok: false; why: string };

export const done = <T>(value: T, notices: string[] = []): IoResult<T> => ({ ok: true, value, notices });
export const fail = <T = never>(why: string): IoResult<T> => ({ ok: false, why });

/** The limits shared by the readers of tabular data. */
export interface ReadLimits {
  /** Bytes (or characters, for text given as a string) of the input. */
  maxBytes: number;
  maxRows: number;
  maxColumns: number;
  /** rows × columns. */
  maxCells: number;
  /** Characters in one cell (Excel's own limit is 32,767). */
  maxCellLength: number;
  /** Wall-clock time a read may take before it gives up. */
  timeLimitMs: number;
}

export const DEFAULT_LIMITS: Readonly<ReadLimits> = {
  maxBytes: 16 * 1024 * 1024,
  maxRows: 100_000,
  maxColumns: 1_000,
  maxCells: 1_000_000,
  maxCellLength: 32_767,
  timeLimitMs: 5_000,
};

export const limitsWith = (o: Partial<ReadLimits> | undefined): ReadLimits => ({ ...DEFAULT_LIMITS, ...o });

/** A deadline, checked at coarse points of a read (every so many rows, tokens or entries). */
export interface Deadline {
  over(): boolean;
}

const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export function deadline(ms: number): Deadline {
  const end = now() + ms;
  return { over: () => now() > end };
}

/** A grid's rows made rectangular (short rows padded with ''), at least one column wide when there is a row. */
export function rectangular(rows: string[][]): { rows: string[][]; columns: number } {
  const columns = rows.reduce((w, r) => Math.max(w, r.length), 0);
  return { rows: rows.map((r) => (r.length === columns ? r : [...r, ...Array.from({ length: columns - r.length }, () => '')])), columns };
}

/** The span whose top-left slot is (row, col), or null. */
export function spanAt(g: DataGrid, row: number, col: number): DataSpan | null {
  return g.spans.find((s) => s.row === row && s.col === col) ?? null;
}

/** For each slot, the span covering it other than at its top-left (null elsewhere). */
export function coveredSlots(g: DataGrid): Array<Array<DataSpan | null>> {
  const out = g.rows.map((r) => r.map((): DataSpan | null => null));
  for (const s of g.spans)
    for (let r = s.row; r < s.row + s.rows && r < g.rows.length; r++)
      for (let c = s.col; c < s.col + s.cols && c < g.columns; c++) if (r !== s.row || c !== s.col) out[r]![c] = s;
  return out;
}
