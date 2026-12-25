/**
 * A table's caption and label (docs/25 §4 "Caption and label"; stage 8): read, set, moved above or
 * below the table, and what the project's Rename Label needs.
 *
 * - **Where**: the float's `\caption[short]{text}` outside the table (the one nearest it, when a
 *   float holds several), and the label that goes with it: a `\label` in its argument, or the first
 *   one after it, or any in the float outside the table. In a longtable, the caption row
 *   (`\caption{text}\label{key}\\`) of the first head, or of the body's start.
 * - **Set** (`setCaption`): the text changed in place; or added above the table (the default, the
 *   usual place for a table's caption) or below it, on a line of its own. Above, it goes inside a
 *   `threeparttable` (which sets the caption to the table's width) and outside box commands and
 *   `adjustbox`; below, after all of them. A longtable gets a caption row at its top. Refused: a
 *   table in no float (a caption needs `table`, or `\captionof` by hand).
 * - **Removed** (`removeCaption`): the command (its line, when it has it alone), with a `\label` in
 *   it; a label of its own stays (its uses would break) unless `label: 'remove'`.
 * - **Label** (`setLabel`): the key changed, or a `\label{key}` added right after the caption
 *   (`\caption{…}\label{key}`; in a longtable before the row end), or taken away. Only the
 *   definition changes: to change a key and its uses, the window gives `labelRename`'s answer to the
 *   project's Rename (`RenameKey.offer('label', key, to)`).
 * - **Moved** (`moveCaption`): the caption, with a label on its line or the next, moved to the other
 *   side; moved back, the text is as it was. Not in a longtable (its caption is a row of the head or
 *   the foot).
 */
import type { Span } from './scan.ts';
import { argAt, commentEnd, csAt, csEnd, skipSpaces } from './scan.ts';
import type { EditResult, Replacement } from './edit.ts';
import { ok, refuse } from './edit.ts';
import { lineEnd, lineStart, mannerOf, rowStop } from './manner.ts';
import type { Place } from './around.ts';
import { blankComments, containersOut, endsLine, indentAt, lineAfter, lineBefore, removeSpan, startsLine } from './around.ts';
import { LONG_TABLES } from './longtable.ts';

export interface CaptionCommand {
  /** From `\caption` to its argument's end (place offsets). */
  span: Span;
  star: boolean;
  short: Span | null;
  /** The text inside the braces. */
  text: Span;
}

export interface LabelCommand {
  span: Span;
  key: string;
  /** The key's span. */
  keySpan: Span;
}

export interface CaptionInfo {
  /** `float`: a float's caption; `longtable`: its caption row; `none`: the table is in no float. */
  kind: 'float' | 'longtable' | 'none';
  caption: CaptionCommand | null;
  label: LabelCommand | null;
  position: 'above' | 'below' | null;
}

/** A `\caption` command at i, or null. */
export function captionAt(s: string, i: number, to = s.length): CaptionCommand | null {
  if (csAt(s, i) !== 'caption') return null;
  let k = csEnd(i, 'caption');
  const star = s[k] === '*';
  if (star) k++;
  k = skipSpaces(s, k, to);
  let short: Span | null = null;
  if (s[k] === '[') {
    const a = argAt(s, k, to);
    if (!a) return null;
    short = a.inner;
    k = skipSpaces(s, a.span.to, to);
  }
  if (s[k] !== '{') return null;
  const a = argAt(s, k, to);
  if (!a) return null;
  return { span: { from: i, to: a.span.to }, star, short, text: a.inner };
}

/** A `\label{key}` at i, or null. */
export function labelAt(s: string, i: number, to = s.length): LabelCommand | null {
  if (csAt(s, i) !== 'label') return null;
  const k = skipSpaces(s, csEnd(i, 'label'), to);
  if (s[k] !== '{') return null;
  const a = argAt(s, k, to);
  return a ? { span: { from: i, to: a.span.to }, key: s.slice(a.inner.from, a.inner.to), keySpan: a.inner } : null;
}

/** The `\caption`s and `\label`s of [from, to) of s outside `skip`, comments left out. */
function commandsIn(s: string, from: number, to: number, skip: Span): { captions: CaptionCommand[]; labels: LabelCommand[] } {
  const b = blankComments(s);
  const captions: CaptionCommand[] = [];
  const labels: LabelCommand[] = [];
  const re = /\\(caption|label)(?![A-Za-z@])/g;
  re.lastIndex = from;
  for (let m = re.exec(b); m && m.index < to; m = re.exec(b)) {
    if (m.index >= skip.from && m.index < skip.to) {
      re.lastIndex = skip.to;
      continue;
    }
    if (m.index > 0 && b[m.index - 1] === '\\') continue;
    if (m[1] === 'caption') {
      const c = captionAt(s, m.index, to);
      if (c) captions.push(c);
    } else {
      const l = labelAt(s, m.index, to);
      if (l) labels.push(l);
    }
  }
  return { captions, labels };
}

/** The table's caption and label. */
export function captionOf(p: Place): CaptionInfo {
  const s = p.text;
  const f = p.found;
  const g = p.grid;
  if (LONG_TABLES.has(f.env)) {
    const row = g.rows.find((r) => r.cells.some((c) => c.whole === 'caption') && (r.section === 'firsthead' || r.section === 'body' || r.section === 'head'))
      ?? g.rows.find((r) => r.cells.some((c) => c.whole === 'caption'));
    if (!row) return { kind: 'longtable', caption: null, label: null, position: null };
    const c = row.row.cells[0]!;
    const at = f.from + c.content.from;
    const cap = captionAt(s, at, f.from + c.content.to);
    const inRow = commandsIn(s, at, f.from + rowStop(row.row), { from: -1, to: -1 }).labels[0] ?? null;
    return { kind: 'longtable', caption: cap, label: inRow, position: row.section === 'foot' || row.section === 'lastfoot' ? 'below' : 'above' };
  }
  if (!f.float) return { kind: 'none', caption: null, label: null, position: null };
  const fl = f.float;
  const { captions, labels } = commandsIn(s, fl.from + 1, fl.to, { from: f.from, to: f.to });
  if (!captions.length) return { kind: 'float', caption: null, label: labels[0] ?? null, position: null };
  const dist = (c: CaptionCommand): number => (c.span.to <= f.from ? f.from - c.span.to : c.span.from - f.to);
  const cap = [...captions].sort((a, b) => dist(a) - dist(b))[0]!;
  const label = labels.find((l) => l.span.from >= cap.text.from && l.span.to <= cap.text.to) ?? labels.find((l) => l.span.from >= cap.span.to && (l.span.from < f.from || cap.span.from > f.to)) ?? labels[0] ?? null;
  return { kind: 'float', caption: cap, label, position: cap.span.to <= f.from ? 'above' : 'below' };
}

/** What a caption above or below the table is put next to: the table, out of box commands and adjustbox (above, also out of nothing else; below, out of a threeparttable too). */
function anchorOf(p: Place, side: 'above' | 'below'): Span {
  let a: Span = { from: p.found.from, to: p.found.to };
  for (const c of containersOut(p.found)) {
    if (p.found.float && c.from <= p.found.float.from) break;
    const box = c.name.startsWith('\\') || c.name === 'adjustbox';
    const tpt = c.name === 'threeparttable' || c.name === 'threeparttablex';
    if (box || (tpt && side === 'below')) a = { from: c.from, to: c.to };
    else break;
  }
  return a;
}

export interface SetCaptionOptions {
  /** Where a new caption goes; default above. */
  position?: 'above' | 'below';
  /** The short caption for the list of tables (`[…]`); null takes one away. */
  short?: string | null;
}

/** Set the caption's text (adding the caption when there is none). */
export function setCaption(p: Place, text: string, o: SetCaptionOptions = {}): EditResult {
  const s = p.text;
  const info = captionOf(p);
  if (info.caption) {
    const reps: Replacement[] = [{ from: info.caption.text.from, to: info.caption.text.to, insert: text }];
    if (o.short !== undefined) {
      const c = info.caption;
      if (c.short && o.short === null) reps.push({ from: c.short.from - 1, to: c.short.to + 1, insert: '' });
      else if (c.short && o.short !== null) reps.push({ from: c.short.from, to: c.short.to, insert: o.short });
      else if (o.short !== null) reps.push({ from: c.text.from - 1, to: c.text.from - 1, insert: `[${o.short}]` });
    }
    return ok(s, reps);
  }
  const cmd = `\\caption${o.short ? `[${o.short}]` : ''}{${text}}`;
  if (info.kind === 'longtable') {
    const g = p.grid;
    const m = mannerOf(g);
    const first = g.rows[0];
    if (!first) return refuse('the table has no rows');
    const c = first.row.cells[0]!;
    const lead = first.row.lead.find((x) => x.kind === 'lead');
    const at = p.found.from + (lead ? lead.span.from : c.content.from !== c.content.to ? c.content.from : c.amp ? c.amp.from : c.span.from);
    if (!startsLine(s, at)) return refuse('the first row shares its line with the table’s start');
    return ok(s, [lineBefore(s, at, `${cmd}${m.endSep}${m.rowEnd}`)]);
  }
  if (info.kind === 'none' && (p.found.env === 'longtblr' || p.found.env === 'talltblr')) return refuse(`a ${p.found.env}'s caption and label are keys of its outer spec (caption=, label=): a later stage`);
  if (info.kind === 'none') return refuse('the table is in no float: a caption needs a table environment round it');
  const side = o.position ?? 'above';
  const a = anchorOf(p, side);
  return ok(s, [side === 'above' ? lineBefore(s, a.from, cmd) : lineAfter(s, a.to, cmd, indentAt(s, a.from))]);
}

export interface RemoveCaptionOptions {
  /** A label of its own taken away too, or kept (default: its uses would break). */
  label?: 'remove' | 'keep';
}

/** Take the caption away. */
export function removeCaption(p: Place, o: RemoveCaptionOptions = {}): EditResult & { notes?: string[] } {
  const s = p.text;
  const info = captionOf(p);
  if (!info.caption) return refuse('the table has no caption');
  const c = info.caption;
  const notes: string[] = [];
  if (info.kind === 'longtable') {
    const g = p.grid;
    const row = g.rows.find((r) => r.cells.some((x) => x.whole === 'caption' && p.found.from + x.cell.content.from === c.span.from))!;
    const from = p.found.from + row.row.cells[0]!.content.from;
    const to = p.found.from + rowStop(row.row);
    if (info.label && o.label !== 'remove') return refuse('the caption row holds the label: take the label away with it (label: remove)');
    return ok(s, [removeSpan(s, { from, to })]);
  }
  const reps: Replacement[] = [];
  const own = info.label && !(info.label.span.from >= c.text.from && info.label.span.to <= c.text.to) ? info.label : null;
  if (own && o.label === 'remove' && own.span.from === skipBlanksOnLine(s, c.span.to)) reps.push(removeSpan(s, { from: c.span.from, to: own.span.to }));
  else {
    reps.push(removeSpan(s, c.span));
    if (own && o.label === 'remove') reps.push(removeSpan(s, own.span));
    else if (own) notes.push(`\\label{${own.key}} stays: without the caption it refers to the section`);
  }
  const r = ok(s, reps);
  return notes.length && r.ok ? { ...r, notes } : r;
}

const skipBlanksOnLine = (s: string, i: number): number => {
  while (s[i] === ' ' || s[i] === '\t') i++;
  return i;
};

/** A label key TeX and the Rename accept: no blanks, braces, backslashes, `#`, `%` or commas. */
export const labelKeyProblem = (key: string): string | null => (key === '' ? 'the key is empty' : /[\s{}\\#%,~]/.test(key) ? 'a key without blanks, braces, backslashes, #, % or commas' : null);

/** Set the label's key (adding `\label` after the caption), or with `null` take the label away. */
export function setLabel(p: Place, key: string | null): EditResult {
  const s = p.text;
  if (key !== null) {
    const why = labelKeyProblem(key);
    if (why) return refuse(why);
  }
  const info = captionOf(p);
  if (info.label) {
    if (key === null) return ok(s, [removeSpan(s, info.label.span)]);
    return ok(s, [{ from: info.label.keySpan.from, to: info.label.keySpan.to, insert: key }]);
  }
  if (key === null) return ok(s, []);
  if (!info.caption) return refuse('a label needs a caption to refer to');
  return ok(s, [{ from: info.caption.span.to, to: info.caption.span.to, insert: `\\label{${key}}` }]);
}

/** Move the caption (with a label right after it) above or below the table. */
export function moveCaption(p: Place, side: 'above' | 'below'): EditResult {
  const s = p.text;
  const info = captionOf(p);
  if (info.kind === 'longtable') return refuse('a longtable’s caption is a row of its head or foot');
  if (!info.caption) return refuse('the table has no caption');
  if (info.position === side) return ok(s, []);
  const c = info.caption;
  // the block moved: the caption, and a label right after it (on its line, or alone on the next)
  let to = c.span.to;
  const l = info.label;
  if (l && l.span.from >= c.span.to) {
    const between = s.slice(c.span.to, l.span.from);
    if (/^[ \t]*(?:\n[ \t]*)?$/.test(between)) to = l.span.to;
  }
  if (!startsLine(s, c.span.from) || !endsLine(s, to)) return refuse('the caption shares its line with something else: move it by hand');
  const from = lineStart(s, c.span.from);
  const end = Math.min(s.length, lineEnd(s, to) + 1);
  const block = s.slice(from, end);
  const a = anchorOf(p, side);
  if (side === 'above') {
    if (!startsLine(s, a.from)) return refuse('the table shares its line with what comes before it');
    const at = lineStart(s, a.from);
    const ind = indentAt(s, a.from);
    return ok(s, [{ from, to: end, insert: '' }, { from: at, to: at, insert: reindent(block, ind) }]);
  }
  if (!endsLine(s, a.to)) return refuse('the table shares its line with what comes after it');
  const at = Math.min(s.length, lineEnd(s, a.to) + 1);
  const ind = indentAt(s, a.from);
  const tail = s[at - 1] === '\n' ? '' : '\n';
  return ok(s, [{ from: at, to: at, insert: tail + reindent(block, ind) }, { from, to: end, insert: '' }].sort((x, y) => x.from - y.from));
}

/** Lines given another first-line indentation (the lines after keep theirs relative to it). */
function reindent(block: string, ind: string): string {
  const now = /^[ \t]*/.exec(block)![0];
  if (now === ind) return block;
  return block
    .split('\n')
    .map((line, k, all) => (k === all.length - 1 && line === '' ? line : line.startsWith(now) ? ind + line.slice(now.length) : line))
    .join('\n');
}

/** What the project's Rename needs to rename the table's label and its uses: `RenameKey.offer(kind, key, to)`. */
export function labelRename(p: Place, to: string): { kind: 'label'; key: string; to: string; at: Span } | { why: string } {
  const info = captionOf(p);
  if (!info.label) return { why: 'the table has no label' };
  const why = labelKeyProblem(to);
  if (why) return { why };
  return { kind: 'label', key: info.label.key, to, at: info.label.keySpan };
}

/** The comment-free text of a span (for reading caption texts as the window shows them). */
export function spanText(s: string, sp: Span): string {
  let out = '';
  for (let i = sp.from; i < sp.to; i++) {
    if (s[i] === '\\') {
      out += s.slice(i, i + 2);
      i++;
      continue;
    }
    if (s[i] === '%') {
      i = commentEnd(s, i, sp.to);
      continue;
    }
    out += s[i];
  }
  return out;
}
