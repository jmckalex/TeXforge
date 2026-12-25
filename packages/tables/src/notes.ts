/**
 * Table notes with threeparttable (docs/25 §4 "Table notes"; stage 8).
 *
 * threeparttable sets a table's caption and its notes to the tabular's width: a caption (before or
 * after the tabular), the tabular (`tabular`, `tabular*` or `tabularx`: the three it hooks), then
 * `tablenotes`, a list of `\item[a] text`; `\tnote{a}` puts the marker in a cell. An empty
 * `tablenotes` is an error, and so is `\tnote` outside a threeparttable.
 *
 * - `notesOf`: the threeparttable round the table, its notes (label, text, span) and the markers in
 *   the table and its caption, in reading order (a marker in `\rlap{…}` with its `\rlap`).
 * - `addNote`: a marker at the end of a cell's text and its note. In a cell of an `S` or `D` column
 *   (not a `\multicolumn`) the marker is written `\rlap{\tnote{a}}`, after the number: threeparttable
 *   overlaps `\tnote` in `tabular` but not in `tabular*` or `tabularx`, where the marker's width
 *   would move the column's decimal markers; siunitx and dcolumn take it as text after the number,
 *   and so does the numbers model (stage 6). The first note wraps the table in
 *   `threeparttable` (with a caption directly above it, which then takes the table's width) and adds
 *   `tablenotes` after the tabular, each on a line of its own. Labels follow the markers' reading
 *   order, letters (a, b, …) or numbers as the table has them: a note put between others takes its
 *   place, and those after it are relabelled, their markers with them. A cell may point to an
 *   existing note (`label`), and then only the marker is added.
 * - `removeNote`: the note and its markers; the others relabelled; with the last note, the
 *   threeparttable round the table is taken away again (`keepWrap` keeps it). Add then remove gives
 *   the text back.
 * - `renumberNotes`: the labels made to follow reading order again.
 * - `setNoteText`: a note's text.
 *
 * Refused: a longtable (threeparttablex's `ThreePartTable` is another construction), a table type
 * threeparttable does not hook, a table inside a box command (threeparttable measures the tabular
 * itself), a cell of siunitx's `s` (unit) column unless braced.
 */
import type { Span } from './scan.ts';
import { argAt, beginAt, envEnd, skipSpaces } from './scan.ts';
import type { EditResult, Replacement } from './edit.ts';
import { ok, refuse, withPackages } from './edit.ts';
import { cellOver } from './grid.ts';
import { columnKindOf } from './forms.ts';
import { lineEnd, lineStart } from './manner.ts';
import type { Place } from './around.ts';
import { blankComments, containersOut, endsLine, indentAt, startsLine } from './around.ts';
import { captionOf } from './caption.ts';

/** The tables threeparttable hooks (its notes take their width). */
export const NOTE_TABLES: ReadonlySet<string> = new Set(['tabular', 'tabular*', 'tabularx']);
const WRAPS: ReadonlySet<string> = new Set(['threeparttable', 'measuredfigure']);

export interface TableNote {
  label: string;
  /** `\item[label]` to the next item or the list's end (place offsets). */
  span: Span;
  labelSpan: Span;
  /** The note's text, blanks at the end left out. */
  text: Span;
}

export interface NoteMarker {
  label: string;
  span: Span;
  labelSpan: Span;
  /** The cell (logical row and first slot) holding it; null in the caption. */
  cell: { row: number; col: number } | null;
}

export interface Notes {
  /** The threeparttable environment round the table (`\begin` to `\end{…}`), or null. */
  wrap: Span | null;
  /** The `tablenotes` environment, or null. */
  list: Span | null;
  /** Where the list's items start (after `\begin{tablenotes}` and its options or size command). */
  itemsFrom: number | null;
  notes: TableNote[];
  markers: NoteMarker[];
  /** How the labels are written: letters, numbers, or other marks (not relabelled). */
  style: 'letters' | 'numbers' | 'other';
}

/** `\rlap{…}` right round a marker (`b` with comments blanked, the marker at [from, to)): the span with it, or null. */
function rlapRound(b: string, from: number, to: number): Span | null {
  let i = from;
  while (i > 0 && /\s/.test(b[i - 1]!)) i--;
  if (b[i - 1] !== '{') return null;
  i--;
  while (i > 0 && /\s/.test(b[i - 1]!)) i--;
  if (!b.slice(0, i).endsWith('\\rlap')) return null;
  // a control word, not `\\` and the letters
  let bs = 0;
  for (let k = i - 6; k >= 0 && b[k] === '\\'; k--) bs++;
  if (bs % 2) return null;
  const k = skipSpaces(b, to);
  return b[k] === '}' ? { from: i - 5, to: k + 1 } : null;
}

/** The threeparttable round the table (only box-free: the nearest container), or null. */
function wrapOf(p: Place): Span | null {
  const c = containersOut(p.found)[0];
  return c && WRAPS.has(c.name) ? { from: c.from, to: c.to } : null;
}

/** The notes and markers of a table. */
export function notesOf(p: Place): Notes {
  const s = p.text;
  const b = blankComments(s);
  const wrap = wrapOf(p);
  let list: Span | null = null;
  let itemsFrom: number | null = null;
  const notes: TableNote[] = [];
  if (wrap) {
    const re = /\\begin\s*\{tablenotes\}/g;
    re.lastIndex = p.found.to;
    const m = re.exec(b);
    if (m && m.index < wrap.to) {
      const e = envEnd(s, 'tablenotes', m.index + m[0].length, wrap.to);
      if (e >= 0) {
        list = { from: m.index, to: e + '\\end{tablenotes}'.length };
        let k = m.index + m[0].length;
        const opt = skipSpaces(s, k);
        if (s[opt] === '[') k = argAt(s, opt)?.span.to ?? k;
        itemsFrom = k;
        const items: number[] = [];
        const ri = /\\item(?![A-Za-z@])/g;
        ri.lastIndex = k;
        for (let x = ri.exec(b); x && x.index < e; x = ri.exec(b)) items.push(x.index);
        items.forEach((at, n) => {
          const end = n + 1 < items.length ? items[n + 1]! : e;
          let j = skipSpaces(s, at + 5);
          if (s[j] !== '[') return;
          const a = argAt(s, j);
          if (!a) return;
          j = a.span.to;
          let to = end;
          while (to > j && /\s/.test(s[to - 1]!)) to--;
          const from = skipSpaces(s, j);
          notes.push({ label: s.slice(a.inner.from, a.inner.to), span: { from: at, to }, labelSpan: a.inner, text: { from: Math.min(from, to), to } });
        });
      }
    }
  }
  const markers: NoteMarker[] = [];
  const g = p.grid;
  const scanFrom = wrap ? wrap.from : p.found.from;
  const scanTo = list ? list.from : p.found.to;
  const rt = /\\tnote(?![A-Za-z@])/g;
  rt.lastIndex = scanFrom;
  for (let m = rt.exec(b); m && m.index < scanTo; m = rt.exec(b)) {
    const k = skipSpaces(s, m.index + 6);
    if (s[k] !== '{') continue;
    const a = argAt(s, k);
    if (!a) continue;
    let cell: NoteMarker['cell'] = null;
    if (m.index >= p.found.from && m.index < p.found.to) {
      const at = m.index - p.found.from;
      outer: for (const [r, gr] of g.rows.entries())
        for (const c of gr.cells)
          if (c.cell.span.from <= at && at < c.cell.span.to + (c.cell.amp ? 0 : 1)) {
            cell = { row: r, col: c.col };
            break outer;
          }
    }
    const span = rlapRound(b, m.index, a.span.to) ?? { from: m.index, to: a.span.to };
    markers.push({ label: s.slice(a.inner.from, a.inner.to), span, labelSpan: a.inner, cell });
  }
  const labels = [...notes.map((n) => n.label), ...markers.map((m) => m.label)];
  const style = labels.every((l) => /^[a-z]$/.test(l)) ? 'letters' : labels.every((l) => /^\d+$/.test(l)) ? 'numbers' : 'other';
  return { wrap, list, itemsFrom, notes, markers, style };
}

const labelFor = (style: Notes['style'], n: number): string => (style === 'numbers' ? String(n + 1) : n < 26 ? String.fromCharCode(97 + n) : `a${n - 25}`);

/** Why notes may not be added to the table, or null. */
function noteRefusal(p: Place): string | null {
  const env = p.found.env;
  if (env === 'longtable' || env === 'longtable*' || env === 'xltabular') return "a longtable's notes need threeparttablex's ThreePartTable: add them by hand";
  if (!NOTE_TABLES.has(env)) return `threeparttable sets notes for tabular, tabular* and tabularx, not ${env}${env === 'tblr' || env === 'longtblr' || env === 'talltblr' ? " (tabularray's notes are talltblr's and longtblr's note keys: a later stage)" : ''}`;
  const out = containersOut(p.found);
  const box = out.findIndex((c) => c.name.startsWith('\\') || c.name === 'adjustbox');
  const wrap = out.findIndex((c) => WRAPS.has(c.name));
  if (box >= 0 && (wrap < 0 || box < wrap)) return 'the table is inside a box command: threeparttable measures the tabular itself (put the box round the threeparttable)';
  return null;
}

/** The relabelling that makes labels follow the markers' reading order (old label → new); notes without a marker after them. */
function relabelling(markers: readonly { label: string }[], style: Notes['style'], notes: readonly { label: string }[] = []): Map<string, string> {
  const order: string[] = [];
  for (const m of [...markers, ...notes]) if (!order.includes(m.label)) order.push(m.label);
  return new Map(order.map((l, n) => [l, labelFor(style, n)]));
}

export interface AddNoteOptions {
  /** Point the cell to an existing note instead of adding one. */
  label?: string;
}

/** Add a note marker to a cell, and its note (wrapping the table in threeparttable for the first). */
export function addNote(p: Place, row: number, col: number, text: string, o: AddNoteOptions = {}): EditResult {
  const why = noteRefusal(p);
  if (why) return refuse(why);
  const s = p.text;
  const g = p.grid;
  const c = cellOver(g, row, col);
  if (!c) return refuse('no cell there');
  if (c.whole) return refuse('a note in a caption row: add it to the caption');
  // the column's kind: in S and D columns the marker takes no width
  const spec = c.cell.multicolumn || g.uncounted ? null : (g.table.columns[c.col] ?? null);
  const kind = columnKindOf(g.table, spec, p.options.types).kind;
  const t = s.slice(p.found.from + c.text.from, p.found.from + c.text.to).trim();
  const braced = t.startsWith('{') && t.endsWith('}');
  if (spec?.entry.letter === 's' && kind === 'text' && !braced) return refuse('an s column reads the cell as a unit: put the marker in a braced cell or another column');
  const n = notesOf(p);
  if (o.label !== undefined && !n.notes.some((x) => x.label === o.label)) return refuse(`no note ${o.label}`);
  if (n.style === 'other' && o.label === undefined && n.notes.length) return refuse('the notes are labelled by hand: give the label of a new note');
  if (n.wrap && (!n.list || n.itemsFrom === null)) return refuse('the threeparttable has no tablenotes: add the list by hand');
  // the marker: at the end of the cell's text (inside the braces of an S or s column's braced cell)
  let at = p.found.from + c.text.to;
  while (at > p.found.from + c.text.from && /\s/.test(s[at - 1]!)) at--;
  if (braced && (kind === 'S' || spec?.entry.letter === 's')) at--;
  const NEW = '\u0000';
  const markers = [...n.markers.map((m) => ({ label: m.label, at: m.span.from })), { label: o.label ?? NEW, at }].sort((x, y) => x.at - y.at);
  const style = n.style === 'other' ? 'letters' : n.style;
  const map = n.style === 'other' ? new Map([...n.markers.map((m) => [m.label, m.label] as [string, string]), [NEW, labelFor('letters', n.notes.length)]]) : relabelling(markers, style, n.notes);
  const label = map.get(o.label ?? NEW)!;
  const marker = kind === 'S' || kind === 'D' ? `\\rlap{\\tnote{${label}}}` : `\\tnote{${label}}`;
  const reps: Replacement[] = [{ from: at, to: at, insert: marker }];
  for (const m of n.markers) if (map.get(m.label) !== m.label) reps.push({ from: m.labelSpan.from, to: m.labelSpan.to, insert: map.get(m.label)! });
  for (const x of n.notes) if (map.has(x.label) && map.get(x.label) !== x.label) reps.push({ from: x.labelSpan.from, to: x.labelSpan.to, insert: map.get(x.label)! });
  if (o.label !== undefined) return ok(s, reps);
  const item = `\\item[${label}] ${text}`;
  if (!n.wrap || !n.list || n.itemsFrom === null) {
    // wrap the table (and a caption directly above it) in threeparttable, the notes after it
    const f = p.found;
    if (!startsLine(s, f.from) || !endsLine(s, f.to)) return refuse('the table shares its lines: wrap it in threeparttable by hand');
    const ind = indentAt(s, f.from);
    const info = captionOf(p);
    let from = lineStart(s, f.from);
    if (info.caption && info.position === 'above' && !n.wrap) {
      const lead = info.caption.span.from;
      const between = s.slice(info.caption.span.to, f.from).replace(/\\label\s*\{[^{}]*\}/g, '').replace(/%[^\n]*/g, '');
      if (startsLine(s, lead) && /^\s*$/.test(between)) from = lineStart(s, lead);
    }
    const to = Math.min(s.length, lineEnd(s, f.to) + 1);
    const nl = s[to - 1] === '\n' ? '' : '\n';
    reps.push({ from, to: from, insert: `${ind}\\begin{threeparttable}\n` });
    reps.push({ from: to, to, insert: `${nl}${ind}\\begin{tablenotes}\n${ind}\\item[${label}] ${text}\n${ind}\\end{tablenotes}\n${ind}\\end{threeparttable}\n` });
    return withPackages(ok(s, reps), ['threeparttable']);
  }
  // into the list, before the first note labelled after it
  const order = (l: string): number => [...map.values()].indexOf(l);
  const next = n.notes.filter((x) => order(map.get(x.label) ?? x.label) > order(label)).sort((x, y) => x.span.from - y.span.from)[0];
  if (next) {
    const ls = lineStart(s, next.span.from);
    if (startsLine(s, next.span.from)) reps.push({ from: ls, to: ls, insert: `${indentAt(s, next.span.from)}${item}\n` });
    else reps.push({ from: next.span.from, to: next.span.from, insert: `${item} ` });
  } else {
    const last = n.notes[n.notes.length - 1];
    if (last) {
      if (endsLine(s, last.span.to)) reps.push({ from: lineEnd(s, last.span.to), to: lineEnd(s, last.span.to), insert: `\n${indentAt(s, last.span.from)}${item}` });
      else reps.push({ from: last.span.to, to: last.span.to, insert: ` ${item}` });
    } else reps.push({ from: n.itemsFrom, to: n.itemsFrom, insert: `\n${indentAt(s, n.list.from)}${item}` });
  }
  return ok(s, reps);
}

export interface RemoveNoteOptions {
  /** Keep the threeparttable when the last note goes (default: taken away, with an empty list). */
  keepWrap?: boolean;
}

/** Take a note and its markers away, relabelling the rest. */
export function removeNote(p: Place, label: string, o: RemoveNoteOptions = {}): EditResult {
  const s = p.text;
  const n = notesOf(p);
  const note = n.notes.find((x) => x.label === label);
  const mine = n.markers.filter((m) => m.label === label);
  if (!note && !mine.length) return refuse(`no note ${label}`);
  const reps: Replacement[] = mine.map((m) => ({ from: m.span.from, to: m.span.to, insert: '' }));
  const rest = n.markers.filter((m) => m.label !== label);
  if (n.style !== 'other') {
    const map = relabelling(rest, n.style, n.notes.filter((x) => x.label !== label));
    for (const m of rest) if (map.get(m.label) !== m.label) reps.push({ from: m.labelSpan.from, to: m.labelSpan.to, insert: map.get(m.label)! });
    for (const x of n.notes) if (x.label !== label && map.has(x.label) && map.get(x.label) !== x.label) reps.push({ from: x.labelSpan.from, to: x.labelSpan.to, insert: map.get(x.label)! });
  }
  const last = n.notes.length <= (note ? 1 : 0) && !rest.length;
  if (last && n.wrap && n.list && !o.keepWrap) {
    const w = n.wrap;
    const b = beginAt(s, w.from);
    if (!b || !startsLine(s, w.from) || !endsLine(s, b.after) || !startsLine(s, n.list.from) || !endsLine(s, w.to)) return refuse('the threeparttable shares its lines: take it away by hand');
    const endAt = w.to - `\\end{${b.name}}`.length;
    if (s.slice(n.list.to, endAt).trim() !== '') return refuse('the threeparttable holds more after its notes: take it away by hand');
    reps.push({ from: lineStart(s, w.from), to: Math.min(s.length, lineEnd(s, b.after) + 1), insert: '' });
    reps.push({ from: lineStart(s, n.list.from), to: Math.min(s.length, lineEnd(s, w.to) + 1), insert: '' });
    return ok(s, reps);
  }
  if (note) {
    if (n.notes.length === 1) return refuse('the last note: an empty tablenotes is an error (take the threeparttable away)');
    if (startsLine(s, note.span.from) && endsLine(s, note.span.to)) reps.push({ from: lineStart(s, note.span.from), to: Math.min(s.length, lineEnd(s, note.span.to) + 1), insert: '' });
    else reps.push({ from: note.span.from, to: note.span.to, insert: '' });
  }
  return ok(s, reps);
}

/** Relabel the notes so that the labels follow the markers' reading order. */
export function renumberNotes(p: Place): EditResult {
  const s = p.text;
  const n = notesOf(p);
  if (n.style === 'other') return refuse('the notes are labelled by hand (not letters or numbers)');
  const map = relabelling(n.markers, n.style, n.notes);
  const reps: Replacement[] = [];
  for (const m of n.markers) if (map.get(m.label) !== m.label) reps.push({ from: m.labelSpan.from, to: m.labelSpan.to, insert: map.get(m.label)! });
  for (const x of n.notes) if (map.has(x.label) && map.get(x.label) !== x.label) reps.push({ from: x.labelSpan.from, to: x.labelSpan.to, insert: map.get(x.label)! });
  return ok(s, reps);
}

/** Set a note's text. */
export function setNoteText(p: Place, label: string, text: string): EditResult {
  const n = notesOf(p);
  const note = n.notes.find((x) => x.label === label);
  if (!note) return refuse(`no note ${label}`);
  return ok(p.text, [{ from: note.text.from, to: note.text.to, insert: text }]);
}
