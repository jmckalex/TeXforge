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
          sheetNo = intAt(bytes, p + 1, e);
          forms = 0;
        } else if (startsWith(bytes, p, 'Input:')) {
          const colon = indexOfByte(bytes, 0x3a, p + 6, e);
          if (colon > 0) this.inputs.push([intAt(bytes, p + 6, colon), this.#input(latin1(bytes, colon + 1, e))]);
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
        break;
      }
      if (startsWith(bytes, p, 'Input:')) {
        const colon = indexOfByte(bytes, 0x3a, p + 6, e);
        if (colon > 0) this.inputs.push([intAt(bytes, p + 6, colon), this.#input(latin1(bytes, colon + 1, e))]);
      } else if (forms > 0) {
        // a record of a form shipped inside the page's sheet
      } else if (c === 0x28 /* ( */ || c === 0x5b /* [ */) {
        const b = parseRecord(bytes, p + 1, e, c, true);
        if (c === 0x28) {
          const top = stack[stack.length - 1];
          if (top) top.points.push({ ...b, kind: 0 }); // a boundary in the parent hbox
          stack.push({ box: b, points: [] });
        } else stack.push(null);
      } else if (c === 0x29 /* ) */ || c === 0x5d /* ] */) {
        const top = stack.pop();
        if (top) closeHbox(top.box, top.points, sheet!);
      } else if (c === 0x68 /* h */ || c === 0x76 /* v */) {
        const b = parseRecord(bytes, p + 1, e, c, true);
        sheet!.push(b);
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
 * it has no point records of its own (its lines are then its cells).
 */
function closeHbox(box: RawBox, points: RawBox[], out: RawBox[]): void {
  if (!points.some((p) => p.kind !== 0)) {
    out.push(box);
    return;
  }
  const sorted = points.slice().sort((a, b) => a.x - b.x);
  let prev = box.x;
  for (const pt of sorted) {
    if (pt.kind === 0) {
      prev = Math.max(prev, pt.x + pt.w); // a nested box: a boundary, recorded on its own
      continue;
    }
    const x0 = Math.min(prev, pt.x);
    out.push({ ...pt, x: x0, y: box.y, w: pt.x - x0, h: box.h, d: box.d });
    prev = Math.max(prev, pt.x);
  }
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
