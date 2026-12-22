/**
 * ConTeXt's `.tuc` (the data one pass leaves for the next) as the Outline and labels (protocol
 * `Structure`; docs/20-context.md §5). The file is a Lua chunk of assignments,
 *
 *   utilitydata.structures.lists.collected={ { ["titledata"]={ ["title"]="…" }, … }, … }
 *
 * read here by a parser of Lua's table constructors only: nothing in it is run. List entries
 * share tables through the packed index (`["metadata"]=5` names `utilitydata.job.packed.index[5]`).
 */
import type { FileId, Structure } from '@texforge/protocol';

type Lua = string | number | boolean | null | LuaTable;
interface LuaTable {
  /** The array part, 1-based in Lua, 0-based here. */
  list: Lua[];
  map: Map<string, Lua>;
}

class Reader {
  s: string;
  i = 0;
  constructor(s: string) {
    this.s = s;
  }

  space(): void {
    const s = this.s;
    for (;;) {
      while (this.i < s.length && /\s/.test(s[this.i]!)) this.i++;
      if (s.startsWith('--', this.i)) {
        const long = /^--\[(=*)\[/.exec(s.slice(this.i, this.i + 40));
        if (long) {
          const end = s.indexOf(`]${long[1]}]`, this.i);
          this.i = end < 0 ? s.length : end + long[1]!.length + 2;
        } else {
          const nl = s.indexOf('\n', this.i);
          this.i = nl < 0 ? s.length : nl + 1;
        }
        continue;
      }
      return;
    }
  }

  value(depth = 0): Lua {
    if (depth > 200) throw new Error('too deep');
    this.space();
    const s = this.s;
    const c = s[this.i];
    if (c === '{') return this.table(depth);
    if (c === '"' || c === "'") return this.string();
    if (c === '[' && /^\[=*\[/.test(s.slice(this.i, this.i + 20))) return this.long();
    const m = /^(?:-?0[xX][0-9a-fA-F.]+(?:[pP][-+]?\d+)?|-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/.exec(s.slice(this.i, this.i + 64));
    if (m) {
      this.i += m[0].length;
      return luaNumber(m[0]);
    }
    const w = /^[A-Za-z_][A-Za-z0-9_]*/.exec(s.slice(this.i, this.i + 64));
    if (w) {
      this.i += w[0].length;
      return w[0] === 'true' ? true : w[0] === 'false' ? false : null;
    }
    throw new Error(`unexpected ${JSON.stringify(s.slice(this.i, this.i + 10))}`);
  }

  table(depth: number): LuaTable {
    const t: LuaTable = { list: [], map: new Map() };
    this.i++; // {
    for (;;) {
      this.space();
      const s = this.s;
      if (s[this.i] === '}') {
        this.i++;
        return t;
      }
      if (s[this.i] === '[' && !/^\[=*\[/.test(s.slice(this.i, this.i + 20))) {
        this.i++;
        const k = this.value(depth + 1);
        this.space();
        if (s[this.i] !== ']') throw new Error('] expected');
        this.i++;
        this.space();
        if (s[this.i] !== '=') throw new Error('= expected');
        this.i++;
        const v = this.value(depth + 1);
        if (typeof k === 'number' && Number.isInteger(k) && k >= 1) t.list[k - 1] = v;
        else t.map.set(String(k), v);
      } else {
        const name = /^([A-Za-z_][A-Za-z0-9_]*)\s*=(?!=)/.exec(s.slice(this.i, this.i + 80));
        if (name) {
          this.i += name[0].length;
          t.map.set(name[1]!, this.value(depth + 1));
        } else t.list.push(this.value(depth + 1));
      }
      this.space();
      if (s[this.i] === ',' || s[this.i] === ';') this.i++;
    }
  }

  string(): string {
    const s = this.s;
    const q = s[this.i++];
    let out = '';
    while (this.i < s.length && s[this.i] !== q) {
      const c = s[this.i++]!;
      if (c !== '\\') {
        out += c;
        continue;
      }
      const e = s[this.i++]!;
      const simple: Record<string, string> = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', f: '\f', v: '\v', '\\': '\\', '"': '"', "'": "'", '\n': '\n' };
      if (e in simple) out += simple[e];
      else if (/\d/.test(e)) {
        const d = /^\d{1,3}/.exec(s.slice(this.i - 1, this.i + 2))![0];
        this.i += d.length - 1;
        out += String.fromCharCode(Number(d));
      } else if (e === 'x') {
        out += String.fromCharCode(parseInt(s.slice(this.i, this.i + 2), 16));
        this.i += 2;
      } else if (e === 'z') {
        while (/\s/.test(s[this.i] ?? '')) this.i++;
      } else if (e === 'u') {
        const m = /^\{([0-9a-fA-F]+)\}/.exec(s.slice(this.i, this.i + 12));
        if (m) {
          out += String.fromCodePoint(parseInt(m[1]!, 16));
          this.i += m[0].length;
        }
      } else out += e;
    }
    this.i++;
    // Lua strings are bytes: the file was read as latin1, so UTF-8 is decoded here.
    return utf8(out);
  }

  long(): string {
    const m = /^\[(=*)\[/.exec(this.s.slice(this.i, this.i + 20))!;
    const close = `]${m[1]}]`;
    let from = this.i + m[0].length;
    if (this.s[from] === '\n') from++;
    const end = this.s.indexOf(close, from);
    const out = this.s.slice(from, end < 0 ? this.s.length : end);
    this.i = end < 0 ? this.s.length : end + close.length;
    return utf8(out);
  }
}

function utf8(latin1: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(latin1, (c) => c.charCodeAt(0) & 0xff));
  } catch {
    return latin1;
  }
}

function luaNumber(t: string): number {
  const neg = t.startsWith('-');
  const u = neg ? t.slice(1) : t;
  if (!/^0[xX]/.test(u)) return Number(t);
  const m = /^0[xX]([0-9a-fA-F]*)(?:\.([0-9a-fA-F]*))?(?:[pP]([-+]?\d+))?$/.exec(u);
  if (!m) return NaN;
  let v = parseInt(m[1] || '0', 16);
  const frac = m[2] ?? '';
  for (let k = 0; k < frac.length; k++) v += parseInt(frac[k]!, 16) / 16 ** (k + 1);
  if (m[3]) v *= 2 ** Number(m[3]);
  return neg ? -v : v;
}

/** The `.tuc`'s assignments, by their dotted names (`structures.lists.collected`), each a table. */
export function parseTuc(text: string): Map<string, LuaTable> {
  const out = new Map<string, LuaTable>();
  const re = /^utilitydata\.([A-Za-z0-9_.]+)\s*=\s*\{/gm;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const r = new Reader(text);
    r.i = m.index + m[0].length - 1;
    try {
      const v = r.value();
      if (v && typeof v === 'object') out.set(m[1]!, v);
      re.lastIndex = r.i;
    } catch {
      // a part not understood is left out
    }
  }
  return out;
}

const get = (t: Lua | undefined, k: string): Lua | undefined => (t && typeof t === 'object' ? t.map.get(k) : undefined);

/** A title as plain text: TeX's commands and braces taken out. */
export function plainContextTitle(s: string): string {
  return s
    .replace(/\\(?:[A-Za-z]+|.)\s*/g, (m) => (/^\\[ ,~]/.test(m) ? ' ' : ''))
    .replace(/[{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** ConTeXt's section levels (`\setuphead` level 2 is a chapter): the Outline's, LaTeX's numbering (chapter 0). */
function outlineLevel(level: number): number {
  return level - 2;
}

const HEADS = 'part|chapter|section|subsection|subsubsection|subsubsubsection|title|subject|subsubject|subsubsubject|subsubsubsubject';
const HEAD_RE = new RegExp(`\\\\(?:start(${HEADS})\\s*\\[([^\\]]*)\\]|(${HEADS})\\s*(?:\\[[^\\]]*\\]\\s*)?\\{([^}]*)\\})`, 'g');

/** The headings a project file writes, in order: their titles and lines. */
export function headingsOf(text: string): Array<{ title: string; line: number }> {
  const out: Array<{ title: string; line: number }> = [];
  for (const m of text.matchAll(HEAD_RE)) {
    let title = m[4] ?? '';
    if (m[2] !== undefined) {
      const t = /(?:^|,)\s*title\s*=\s*(?:\{((?:[^{}]|\{[^{}]*\})*)\}|([^,\]]*))/.exec(m[2]);
      title = t ? (t[1] ?? t[2] ?? '') : '';
    }
    let line = 1;
    for (let k = 0; k < m.index!; k++) if (text.charCodeAt(k) === 10) line++;
    out.push({ title: plainContextTitle(title), line });
  }
  return out;
}

/**
 * The Outline and labels of a `.tuc`; `sources` the project files the run read, in order, with
 * their text, to find each heading's line by its title (as structure.ts does LaTeX's).
 */
export function contextStructure(tuc: Uint8Array | null, sources: ReadonlyArray<{ file: FileId; text: string }>, inputs: FileId[]): Structure {
  const outline: Structure['outline'] = [];
  const labels: Structure['labels'] = [];
  const data = tuc ? parseTuc(new TextDecoder('latin1').decode(tuc)) : new Map<string, LuaTable>();
  const lists = data.get('structures.lists.collected');
  const index = get(data.get('job.packed'), 'index') as LuaTable | undefined;
  const shared = (v: Lua | undefined): Lua | undefined => (typeof v === 'number' && index ? index.list[v - 1] : v);
  const headings = sources.flatMap((s) => headingsOf(s.text).map((h) => ({ ...h, file: s.file })));
  let at = 0;
  for (const e of lists?.list ?? []) {
    const meta = shared(get(e, 'metadata'));
    const refs = shared(get(e, 'references'));
    const title = get(shared(get(e, 'titledata')), 'title');
    const page = get(refs, 'realpage');
    const reference = get(refs, 'reference');
    if (typeof reference === 'string' && typeof page === 'number') {
      for (const key of reference.split(',')) if (key.trim()) labels.push({ key: key.trim(), text: typeof title === 'string' ? plainContextTitle(title) : '', page: String(page) });
    }
    if (get(meta, 'kind') !== 'section' || typeof title !== 'string') continue;
    const level = get(meta, 'level');
    const plain = plainContextTitle(title);
    const entry: Structure['outline'][number] = { level: outlineLevel(typeof level === 'number' ? level : 3), title: plain, page: typeof page === 'number' ? page - 1 : 0 };
    for (let k = at; k < headings.length; k++) {
      if (headings[k]!.title === plain) {
        entry.file = headings[k]!.file;
        entry.line = headings[k]!.line;
        at = k + 1;
        break;
      }
    }
    outline.push(entry);
  }
  return { type: 'structure', outline, labels, citations: [], inputs };
}
