/**
 * SyncTeX by page (docs/08-preview.md §6): the engine writes SyncTeX uncompressed (-synctex=-1) to
 * an overlay stream; at each page hook the splitter reads what has been added since the last page
 * and turns the page's sheet (`{N` … `}N`) into flat records, eight numbers each, as `Sync`
 * carries them (docs/03, protocol `Sync`):
 *
 *   x, y, width, height, depth, fileRef, line, column
 *
 * Units: PDF points (big points), from the top-left corner of the page, y downward; y is the
 * baseline, height goes up from it and depth down. `column` is always -1 (SyncTeX has no columns).
 *
 * Which records: every point record inside an hbox (`x` current point, `k` kern, `g` glue, `$`
 * math) as a *cell*, with the hbox's baseline, height and depth. SyncTeX writes a point where its
 * item ends, so a cell runs from the previous point (or nested box, or the hbox's left edge) to
 * its own x: the cells of a line tile it. Void boxes (`h`, `v`) are records as they are, and so
 * is an hbox that has no point records of its own. Vboxes, and hboxes that have cells, are left
 * out: they span many lines or many sources and carry the line where they began or ended. Within
 * a page, records are in sheet order, an hbox's cells sorted by x.
 *
 * No Node APIs.
 */

export interface SyncPage {
  index: number;
  /** Eight numbers per record (see above). */
  records: Float32Array;
  /** `fileRef` indexes this: the paths of SyncTeX's Input lines, as the engine named them. */
  files: string[];
}

export interface SyncMark {
  offset: number;
  inputs: number;
  pages: number;
}

export const RECORD = 8;

interface Header {
  unit: number;
  mag: number;
  xOffset: number;
  yOffset: number;
}

/** One sheet's records, before conversion to points. */
interface RawBox {
  kind: number; // char code of the record type
  tag: number;
  line: number;
  x: number;
  y: number;
  w: number;
  h: number;
  d: number;
}

/** What `SyncSplitter.save` records (opaque). */
export interface SyncSave {
  readonly offset: number;
  readonly inputs: Array<[number, string]>;
  readonly pages: SyncPage[];
  readonly header: Header;
}

export class SyncSplitter {
  private readonly read: () => Uint8Array;
  /** Bytes consumed: everything before this is parsed. */
  private offset = 0;
  /** Input tags, in the order their lines appeared. */
  private readonly inputs: Array<[number, string]> = [];
  private readonly pages: SyncPage[] = [];
  private header: Header = { unit: 1, mag: 1000, xOffset: 0, yOffset: 0 };

  /**
   * `root`: the project folder's host path when the engine runs there (files outside the project,
   * vfs/outside.ts): SyncTeX's names under it are /p's.
   */
  constructor(options: { read: () => Uint8Array; root?: string }) {
    this.read = options.read;
    this.#root = options.root ?? null;
  }

  readonly #root: string | null;

  /** An `Input:` name as the engine path of the file: under the project folder, /p's. */
  #input(name: string): string {
    const r = this.#root;
    return r !== null && (name === r || name.startsWith(r + '/')) ? '/p' + name.slice(r.length) : name;
  }

  /** At the page hook for page `index`: parse the sheet just written. */
  page(index: number): SyncPage {
    if (index !== this.pages.length) throw new Error(`SyncSplitter: page ${index} shipped, expected ${this.pages.length}`);
    const bytes = this.read();
    let sheet: RawBox[] | null = null;
    let open = false;
    let sheetNo = 0;
    let forms = 0; // depth of form sheets inside the sheet (LuaTeX, see below)
    let stack: Array<{ box: RawBox; points: RawBox[] } | null> = [];
    // For attributing records (strayCells, pageFurniture): the boxes open (indices into `boxes`,
    // outermost first), the boxes holding each record of `sheet`, and the shipped box.
    let inBoxes: number[] = [];
    let paths: number[][] = [];
    let boxes: RawBox[] = [];
    let ship: RawBox | null = null;
    let paragraphs = new Map<number, Paragraph>();
    let p = this.offset;
    let consumed = this.offset;
    while (p < bytes.length) {
      let e = p;
      while (e < bytes.length && bytes[e] !== 0x0a) e++;
      if (e >= bytes.length) break; // an incomplete line: leave it for later
      const c = bytes[p]!;
      const next = e + 1;
      if (!open) {
        if (c === 0x7b /* { */) {
          open = true;
          sheet = [];
          stack = [];
          inBoxes = [];
          paths = [];
          boxes = [];
          ship = null;
          paragraphs = new Map();
          sheetNo = intAt(bytes, p + 1, e);
          forms = 0;
        } else if (startsWith(bytes, p, 'Input:')) {
          const colon = indexOfByte(bytes, 0x3a, p + 6, e);
          if (colon > 0) this.inputs.push([intAt(bytes, p + 6, colon), this.#input(inputName(bytes, colon + 1, e))]);
        } else if (startsWith(bytes, p, 'Magnification:')) this.header.mag = intAt(bytes, p + 14, e);
        else if (startsWith(bytes, p, 'Unit:')) this.header.unit = intAt(bytes, p + 5, e);
        else if (startsWith(bytes, p, 'X Offset:')) this.header.xOffset = intAt(bytes, p + 9, e);
        else if (startsWith(bytes, p, 'Y Offset:')) this.header.yOffset = intAt(bytes, p + 9, e);
        p = consumed = next;
        continue;
      }
      // Inside a sheet. LuaTeX writes a sheet for every form XObject it ships, not only for pages
      // (pdfTeX writes none): `{N … }N-1` when the form is shipped between pages (the page count
      // has not moved), nested in the page's sheet when the page ships it. Neither is a page: a
      // form's records are in the form's coordinates. Skip them.
      if (c === 0x7b /* { */) {
        forms++;
        p = next;
        continue;
      }
      if (c === 0x7d /* } */) {
        if (forms > 0) {
          forms--;
          p = next;
          continue;
        }
        const closing = intAt(bytes, p + 1, e);
        p = consumed = next;
        open = false;
        if (closing < sheetNo) {
          sheet = null;
          continue;
        }
        if (ship) pageFurniture(sheet!, paths, boxes, ship);
        break;
      }
      if (startsWith(bytes, p, 'Input:')) {
        const colon = indexOfByte(bytes, 0x3a, p + 6, e);
        if (colon > 0) this.inputs.push([intAt(bytes, p + 6, colon), this.#input(inputName(bytes, colon + 1, e))]);
      } else if (forms > 0) {
        // a record of a form shipped inside the page's sheet
      } else if (c === 0x28 /* ( */ || c === 0x5b /* [ */) {
        const b = parseRecord(bytes, p + 1, e, c, true);
        ship ??= b;
        if (c === 0x28) {
          const top = stack[stack.length - 1];
          if (top) top.points.push({ ...b, kind: 0 }); // a boundary in the parent hbox
          stack.push({ box: b, points: [] });
        } else stack.push(null);
        inBoxes.push(boxes.length);
        boxes.push(b);
      } else if (c === 0x29 /* ) */ || c === 0x5d /* ] */) {
        const top = stack.pop();
        const inside = inBoxes.slice();
        inBoxes.pop();
        if (top) {
          const from = sheet!.length;
          closeHbox(top.box, top.points, sheet!, ship, paragraphs, inBoxes.at(-1) ?? -1, !stack[stack.length - 1]);
          // Its cells are inside it; the box itself, when it is the record, is inside its parents.
          const at = sheet!.length === from + 1 && sheet![from] === top.box ? inBoxes.slice() : inside;
          for (let k = from; k < sheet!.length; k++) paths.push(at);
        }
      } else if (c === 0x68 /* h */ || c === 0x76 /* v */) {
        const b = parseRecord(bytes, p + 1, e, c, true);
        sheet!.push(b);
        paths.push(inBoxes.slice());
        const top = stack[stack.length - 1];
        if (top) top.points.push({ ...b, kind: 0 });
      } else if (c === 0x78 /* x */ || c === 0x6b /* k */ || c === 0x67 /* g */ || c === 0x24 /* $ */) {
        const top = stack[stack.length - 1];
        if (top) top.points.push(parseRecord(bytes, p + 1, e, c, false));
      }
      p = next;
    }
    if (open || sheet === null) throw new Error(`SyncSplitter: page ${index}: no complete sheet in the SyncTeX stream`);
    this.offset = consumed;
    const page = this.toPage(index, sheet);
    this.pages.push(page);
    return page;
  }

  mark(): SyncMark {
    return { offset: this.offset, inputs: this.inputs.length, pages: this.pages.length };
  }

  rollback(m: SyncMark): void {
    this.offset = m.offset;
    this.inputs.length = m.inputs;
    this.pages.length = m.pages;
  }

  /** Everything held now, for `restore` after a run on another timeline (pages are never changed). */
  save(): SyncSave {
    return { offset: this.offset, inputs: this.inputs.slice(), pages: this.pages.slice(), header: this.header };
  }

  restore(s: SyncSave): void {
    this.offset = s.offset;
    this.inputs.length = 0;
    for (const x of s.inputs) this.inputs.push(x);
    this.pages.length = 0;
    for (const x of s.pages) this.pages.push(x);
    this.header = s.header;
  }

  get pageCount(): number {
    return this.pages.length;
  }

  pageSync(index: number): SyncPage | undefined {
    return this.pages[index];
  }

  private toPage(index: number, sheet: RawBox[]): SyncPage {
    const tags = new Map<number, string>(this.inputs);
    const files: string[] = [];
    const refOf = new Map<number, number>();
    const f = (this.header.unit * this.header.mag) / 1000 / 65536 * (72 / 72.27);
    const records = new Float32Array(sheet.length * RECORD);
    let k = 0;
    for (const b of sheet) {
      let ref = refOf.get(b.tag);
      if (ref === undefined) {
        ref = files.length;
        files.push(normalizePath(tags.get(b.tag) ?? `?${b.tag}`));
        refOf.set(b.tag, ref);
      }
      records[k++] = (b.x + this.header.xOffset) * f;
      records[k++] = (b.y + this.header.yOffset) * f;
      records[k++] = b.w * f;
      records[k++] = b.h * f;
      records[k++] = b.d * f;
      records[k++] = ref;
      records[k++] = b.line;
      records[k++] = -1;
    }
    return { index, records, files };
  }
}

/**
 * An hbox's cells, sorted by x. SyncTeX writes a point record where the item ends (a kern at x
 * with width w spans x - w to x), so a cell runs from the previous point, or the end of the
 * previous nested box, or the hbox's left edge, to its own x. The hbox itself is a record only if
 * it has no point records of its own (its lines are then its cells). Cells the engine gave a line
 * that did not write them take the line of the text around them (`strayCells`).
 */
function closeHbox(box: RawBox, points: RawBox[], out: RawBox[], ship: RawBox | null, paragraphs: Map<number, Paragraph>, parent: number, inVbox: boolean): void {
  if (!points.some((p) => p.kind !== 0)) {
    out.push(box);
    return;
  }
  const sorted = points.slice().sort((a, b) => a.x - b.x);
  const cells: RawBox[] = [];
  let prev = box.x;
  for (const pt of sorted) {
    if (pt.kind === 0) {
      prev = Math.max(prev, pt.x + pt.w); // a nested box: a boundary, recorded on its own
      continue;
    }
    let x0 = Math.min(prev, pt.x);
    // XeTeX ends a paragraph's last line with its \parfillskip as a kern of the hbox's line, and
    // no record between it and the words before: the words are a cell of their own.
    if (pt.kind === 0x6b && pt.w > 0 && sameSource(pt, box) && pt.x - pt.w > x0) {
      cells.push({ ...pt, kind: 0x78, x: x0, y: box.y, w: pt.x - pt.w - x0, h: box.h, d: box.d });
      x0 = pt.x - pt.w;
    }
    cells.push({ ...pt, x: x0, y: box.y, w: pt.x - x0, h: box.h, d: box.d });
    prev = Math.max(prev, pt.x);
  }
  strayCells(cells, box, ship, paragraphs, parent, inVbox, sorted[0]!.kind !== 0);
  for (const c of cells) out.push(c);
}

const sameSource = (a: RawBox, b: RawBox) => a.tag === b.tag && a.line === b.line;

/** The last hbox closed in a box (by its index): its line, and the last cell of its text of another line. */
interface Paragraph {
  box: RawBox;
  last: RawBox | null;
}

/**
 * Lines given cells of text they did not write, in pdfTeX, LuaTeX and XeTeX alike:
 *
 *  - the line where a paragraph ended (where its `\par` was read; also the line of the hbox of
 *    each typeset line, which the line breaker made then) has the first cell or cells of each
 *    typeset line but the paragraph's first (the run from the box's left edge), and the fill at
 *    the end of each. So the line of the next `\item`, or of `\end{…}` or `\section` after a
 *    paragraph, had the start of every typeset line of the paragraph before it. The first cells
 *    take the line of the text after them; the fill (the line's empty cells at the end, and its
 *    last glue or kern before them if it runs to the box's right edge: the `\parfillskip`) gets
 *    line 0. Not on a paragraph's first line (a box before the first cell: an indent, an item's
 *    label), nor in a box inside a typeset line (a display's maths has the line where it ended,
 *    an item's label the item's). The line's other cells are its own text (`…more words \[`), but
 *    a run of them between two cells of one other line;
 *  - the line being read when the page was shipped (the shipped box's line): LuaTeX gives it the
 *    font kerns of the page's text and the `x` records after them, which take the line of the
 *    cell after them (a kern runs to the end of its word, whose space follows), at the end of the
 *    line the line of the cell before; in a box of one line's text only (a table's cell, a
 *    footnote's line), that line. When it is also the paragraph's line, a run from an empty kern
 *    of it inside a typeset line does the same;
 *  - the line read after a box inside a line was closed (an alignment's last cell, closed by `\\`
 *    once TeX has read on for what follows): the box's glue and kerns at its end, after its text,
 *    which take the text's line (following a row showed the end of the row before);
 *  - the line before a source line, in pdfTeX: the first piece of the line's first word inside a
 *    typeset line, an `x` after a font kern of the word's line recorded where the space before it
 *    ends (no width); in LuaTeX the kern is the shipped line's. It takes the word's line.
 *
 * A typeset line with no other cells (the short last line of a paragraph) takes the line an
 * earlier typeset line of the same paragraph (the box just before it in the same box, with the
 * same hbox line: a longtable's row and a footnote under it share a box) ended with, but its fill
 * line 0; without one it is left as it is (it is the page's furniture, say: `pageFurniture`).
 * `line`: the box is in a vbox; `bare`: no box before its first cell.
 */
function strayCells(cells: RawBox[], box: RawBox, ship: RawBox | null, paragraphs: Map<number, Paragraph>, parent: number, line: boolean, bare: boolean): void {
  const own = (c: RawBox) => sameSource(c, box);
  const shipped = (c: RawBox) => ship !== null && sameSource(c, ship) && !own(c);
  const retag = (k: number, to: RawBox | null) => {
    const c = cells[k]!;
    cells[k] = to ? { ...c, tag: to.tag, line: to.line } : { ...c, line: 0 };
  };
  for (let i = 1; i + 1 < cells.length; i++) {
    const a = cells[i - 1]!, c = cells[i]!;
    if (c.kind === 0x78 && a.kind === 0x6b && a.w === 0 && a.line > 0 && !sameSource(a, c) && sameSource(a, cells[i + 1]!)) retag(i, a);
  }
  // A box inside a line closed once the next line was read (an alignment's last cell, closed by
  // `\\` when TeX has read on for what comes after it): its glue and kerns at the end, after its
  // text, have that later line. They take the text's.
  const tail = cells[cells.length - 1];
  if (!line && parent >= 0 && tail) {
    let k = cells.length;
    while (k > 0 && sameSource(cells[k - 1]!, tail) && (cells[k - 1]!.kind === 0x67 || cells[k - 1]!.kind === 0x6b || cells[k - 1]!.w === 0)) k--;
    const t = cells[k - 1];
    if (t && t.line > 0 && t.tag === tail.tag && t.line < tail.line) for (let m = k; m < cells.length; m++) retag(m, t);
  }
  // The fill: empty cells of the line at the end (the right skip), and before them its last glue
  // or kern if it runs to the box's right edge.
  let fill = cells.length;
  while (line && fill > 0 && own(cells[fill - 1]!) && cells[fill - 1]!.w === 0) fill--;
  const end = cells[fill - 1];
  if (line && end && own(end) && (end.kind === 0x67 /* g */ || end.kind === 0x6b /* k */) && end.x + end.w >= box.x + box.w - 1) fill--;
  // The text around a cell: the first cell after it of neither line, else the last before it.
  const suspect = (c: RawBox) => own(c) || shipped(c);
  const text = (k: number): RawBox | null => {
    for (let n = k + 1; n < cells.length; n++) if (!suspect(cells[n]!)) return cells[n]!;
    for (let n = k - 1; n >= 0; n--) if (!suspect(cells[n]!)) return cells[n]!;
    return null;
  };
  const alone = cells.every(suspect);
  // In a box of its own line's text only (a table's cell, a footnote's one source line): the
  // first of that text after a cell, else the last before it.
  const ownText = (k: number): RawBox | undefined => {
    for (let n = k + 1; n < cells.length; n++) if (own(cells[n]!) && cells[n]!.kind === 0x78) return cells[n]!;
    for (let n = k - 1; n >= 0; n--) if (own(cells[n]!) && cells[n]!.kind === 0x78) return cells[n]!;
    return undefined;
  };
  const prev = paragraphs.get(parent);
  const same = prev !== undefined && sameSource(prev.box, box);
  const earlier = alone && same ? prev.last : null;
  const to: Array<RawBox | null | undefined> = new Array(cells.length); // undefined: unchanged, null: line 0
  let last: RawBox | null = null;
  for (let i = 0; i < cells.length; ) {
    if (!suspect(cells[i]!)) {
      last = cells[i]!;
      i++;
      continue;
    }
    let j = i;
    while (j < cells.length && suspect(cells[j]!)) j++;
    const before = cells[i - 1], after = cells[j];
    // LuaTeX's kerns of the shipped line, when that is the paragraph's line: a run from an empty
    // kern of it inside a typeset line.
    const kerns = line && after !== undefined && ship !== null && cells[i]!.kind === 0x6b && cells[i]!.w === 0 && sameSource(cells[i]!, ship);
    // The run at the start of a typeset line, from its left edge.
    const first = line && bare && i === 0 && cells[0]!.x <= box.x;
    for (let k = i; k < j; k++) {
      const c = cells[k]!;
      if (k >= fill) to[k] = null;
      else if (alone) to[k] = (shipped(c) || first) && earlier ? earlier : shipped(c) ? ownText(k) : undefined;
      else if (shipped(c)) to[k] = after ?? before;
      else if (first) {
        // The paragraph's text is of its line or before: a later line's is a saved box's.
        const t = text(k);
        if (t && !(t.tag === box.tag && t.line > box.line)) to[k] = t;
      } else if (line && before && after && sameSource(before, after)) to[k] = before;
      else if (kerns) to[k] = after;
    }
    i = j;
  }
  for (let k = 0; k < cells.length; k++) if (to[k] !== undefined) retag(k, to[k]!);
  paragraphs.set(parent, { box, last: last ?? (same ? prev.last : null) });
}

/**
 * Page furniture: what the output routine built around the page's text (running heads, the page
 * number) is given the line being read when the page was shipped, often the first line of the
 * next page's text (following the cursor there showed the top of the page before). Those records
 * get line 0 (no source): the records of the shipped box's line outside the box that holds every
 * record of another line (the page's body: LaTeX's \@outputbox or its two columns, plain TeX's
 * \pagebody), if that box is at least half the page's height (not one typeset line: a paragraph
 * of the shipped line around it is its own text).
 *
 * `paths[i]`: the boxes holding record i (indices into `boxes`, outermost first).
 */
function pageFurniture(sheet: RawBox[], paths: number[][], boxes: RawBox[], ship: RawBox): void {
  let body: number[] | null = null;
  for (let i = 0; i < sheet.length; i++) {
    const b = sheet[i]!;
    if (b.line <= 0 || sameSource(b, ship)) continue;
    const path = paths[i]!;
    if (body === null) body = path.slice();
    else {
      let n = 0;
      while (n < body.length && n < path.length && body[n] === path[n]) n++;
      body.length = n;
    }
  }
  if (body === null || body.length === 0) return;
  const holder = boxes[body[body.length - 1]!]!;
  if (holder.h + holder.d < (ship.h + ship.d) / 2) return;
  const n = body.length;
  const within = (path: number[]) => path.length >= n && body!.every((id, k) => path[k] === id);
  for (let i = 0; i < sheet.length; i++) if (sameSource(sheet[i]!, ship) && !within(paths[i]!)) sheet[i] = { ...sheet[i]!, line: 0 };
}

/** "tag,line:x,y:W,H,D" (boxes) or "tag,line:x,y[:W]" (points), from `p` to `e`. */
function parseRecord(bytes: Uint8Array, p: number, e: number, kind: number, box: boolean): RawBox {
  const nums: number[] = [];
  let n = 0, neg = false, any = false;
  for (let i = p; i <= e; i++) {
    const c = i < e ? bytes[i]! : 0x2c;
    if (c >= 0x30 && c <= 0x39) {
      n = n * 10 + (c - 0x30);
      any = true;
    } else if (c === 0x2d) neg = true;
    else {
      if (any) nums.push(neg ? -n : n);
      n = 0;
      neg = false;
      any = false;
    }
  }
  const [tag = 0, line = 0, x = 0, y = 0, w = 0, h = 0, d = 0] = nums;
  return box ? { kind, tag, line, x, y, w, h, d } : { kind, tag, line, x, y, w: kind === 0x6b ? w : 0, h: 0, d: 0 };
}

/** SyncTeX writes the paths the engine opened: `/p/./doc.tex` is `/p/doc.tex`. */
export function normalizePath(p: string): string {
  return p.replace(/\/(\.\/)+/g, '/');
}

function startsWith(bytes: Uint8Array, p: number, s: string): boolean {
  for (let i = 0; i < s.length; i++) if (bytes[p + i] !== s.charCodeAt(i)) return false;
  return true;
}

function indexOfByte(bytes: Uint8Array, b: number, from: number, to: number): number {
  for (let i = from; i < to; i++) if (bytes[i] === b) return i;
  return -1;
}

function intAt(bytes: Uint8Array, from: number, to: number): number {
  let n = 0, neg = false;
  for (let i = from; i < to; i++) {
    const c = bytes[i]!;
    if (c === 0x2d) neg = true;
    else if (c >= 0x30 && c <= 0x39) n = n * 10 + (c - 0x30);
  }
  return neg ? -n : n;
}

function latin1(bytes: Uint8Array, from: number, to: number): string {
  let s = '';
  for (let i = from; i < to; i++) s += String.fromCharCode(bytes[i]!);
  return s;
}

const utf8 = new TextDecoder('utf-8', { fatal: true });

/**
 * An `Input:` line's file name. The engines write the name as they were given it, which is UTF-8:
 * read as Latin-1, a folder or a file with an accent (`Investigación`, `Capítulo.tex`) came back
 * as `InvestigaciÃ³n`, matched neither the project's folder nor any file, and click to source and
 * forward search found nothing. Bytes that are not UTF-8 are read one character each, as before.
 */
function inputName(bytes: Uint8Array, from: number, to: number): string {
  for (let i = from; i < to; i++) {
    if (bytes[i]! >= 0x80) {
      try {
        return utf8.decode(bytes.subarray(from, to));
      } catch {
        return latin1(bytes, from, to);
      }
    }
  }
  return latin1(bytes, from, to);
}

/** Every page of a complete .synctex file (the ordinary run's), for comparison. */
export function splitWholeSynctex(bytes: Uint8Array): SyncPage[] {
  const s = new SyncSplitter({ read: () => bytes });
  const pages: SyncPage[] = [];
  for (;;) {
    try {
      pages.push(s.page(pages.length));
    } catch {
      return pages;
    }
  }
}
