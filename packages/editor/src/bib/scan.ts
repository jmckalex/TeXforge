/**
 * A position-aware scanner for `.bib` files (docs/09 §7, "Bibliography files"). It reads the
 * file as BibTeX and biber read it and keeps where everything is: each entry's type, key and
 * fields (name, `=`, value parts with their delimiters, the comma after), the `@string`,
 * `@preamble` and `@comment` blocks, the text between entries (which BibTeX ignores: comments),
 * and the syntax errors, each with a range and a message in plain words. It recovers: an entry
 * that cannot be read ends where the next line starting with `@type{` begins, so one mistake
 * does not spoil the rest of the file.
 *
 * Nothing is lost or normalised: every position is an offset in the text given (UTF-16 code
 * units, as CodeMirror counts), names are kept as written (`Title`, `@ARTICLE`), and a value's
 * raw text is the file's. biblatex's fields (`date`, `journaltitle`, …) and types are fields and
 * types like any other.
 *
 * Conventions, where BibTeX and biber differ:
 * - outside entries, `%` starts a comment to the end of the line (biber's reading), so an `@` in
 *   it starts nothing; text outside entries that is not a comment is also ignored, as BibTeX
 *   ignores it (a `text` block);
 * - inside an entry, a line whose first character is `%`, where a field could begin, is a comment
 *   (`comments`), as hand-written files use it to put a field aside;
 * - braces are counted as BibTeX counts them: `\{` counts too.
 *
 * The file is read block by block (`scanBlock`); each block depends only on the text from where
 * it starts to `readTo`, which is how the editor reparses only what an edit touched
 * (bib/language.ts). Pure: no DOM, no CodeMirror, no Node.
 */

// ---------------------------------------------------------------- the result

export interface Span {
  from: number;
  to: number;
}

export type BibErrorCode =
  | 'missing-key'
  | 'missing-comma'
  | 'missing-equals'
  | 'missing-value'
  | 'missing-field-name'
  | 'unbalanced-brace'
  | 'unterminated-quote'
  | 'unclosed-entry'
  | 'bad-number'
  | 'bad-entry'
  | 'stray-text';

/** A syntax error: where, a code for programs, and what is wrong in plain words. */
export interface BibError extends Span {
  code: BibErrorCode;
  message: string;
}

/**
 * One part of a value: `{…}` braced, `"…"` quoted, a bare number, or the name of an `@string`
 * (`jan`, `jtitle`). `from`/`to` include the delimiters; `inner` is the text between them (for a
 * number or a name, the word itself), raw.
 */
export interface BibValuePart extends Span {
  kind: 'braced' | 'quoted' | 'number' | 'macro';
  inner: string;
}

/** A field's value: its parts joined with `#`. `raw` is the text from the first part to the last, as written. */
export interface BibValue extends Span {
  parts: BibValuePart[];
  raw: string;
}

/** `name = value`, and the comma after it. */
export interface BibField extends Span {
  /** As written (`Title`); compare with `.toLowerCase()`. */
  name: string;
  nameFrom: number;
  nameTo: number;
  /** Where the `=` is; -1 when it is missing. */
  eq: number;
  /** Null when there is none (an error says so). */
  value: BibValue | null;
  /** Where the comma after the field is; -1 when none follows (the last field, or a missing comma). */
  comma: number;
}

interface BlockBase extends Span {
  /** This block's syntax errors, in order. */
  errors: BibError[];
}

/** What `@type{` or `@type(` opens. */
interface Delimited {
  /** The type as written, without `@` (`article`, `Article`, `STRING`). */
  type: string;
  typeFrom: number;
  typeTo: number;
  open: '{' | '(';
  openAt: number;
  /** Where the closing `}` or `)` is; -1 when the block is not closed (an error says so). */
  closeAt: number;
}

/** A bibliography entry: `@article{key, field = value, …}`. `from` is its `@`, `to` the end of its closing delimiter. */
export interface BibEntry extends BlockBase, Delimited {
  kind: 'entry';
  /** '' when it is missing (an error says so); `keyFrom === keyTo` then. */
  key: string;
  keyFrom: number;
  keyTo: number;
  /** The comma after the key; -1 when none. */
  keyComma: number;
  fields: BibField[];
  /** `%` lines inside the entry. */
  comments: Span[];
}

/** `@string{name = value}`: usually one field, whose name is the macro's. */
export interface BibStringDef extends BlockBase, Delimited {
  kind: 'string';
  fields: BibField[];
  comments: Span[];
}

/** `@preamble{"…" # "…"}`. */
export interface BibPreamble extends BlockBase, Delimited {
  kind: 'preamble';
  value: BibValue | null;
}

/** `@comment{…}` (JabRef's and BibDesk's settings live in these). */
export interface BibCommentBlock extends BlockBase, Delimited {
  kind: 'comment';
}

/** Text between entries: `%` lines and anything else BibTeX ignores. Trimmed of the blank space around it. */
export interface BibText extends BlockBase {
  kind: 'text';
}

export type BibBlock = BibEntry | BibStringDef | BibPreamble | BibCommentBlock | BibText;

export interface BibScan {
  /** Every block in file order; blank space between blocks belongs to none. */
  blocks: BibBlock[];
  /** The `entry` blocks alone, in file order. */
  entries: BibEntry[];
  /** Every block's errors, in file order. */
  errors: BibError[];
}

/** One block read by `scanBlock`, and how far the scan looked. */
export interface BlockScan {
  /** Null when only blank space was left. */
  block: BibBlock | null;
  /** Where the next block's scan starts (the blank space after this block is the next one's). */
  end: number;
  /** One past the furthest character the scan read: the block is the same while the text before this is. */
  readTo: number;
}

// ---------------------------------------------------------------- characters

const BRACE_OPEN = 123;
const BRACE_CLOSE = 125;
const PAREN_OPEN = 40;
const PAREN_CLOSE = 41;
const QUOTE = 34;
const COMMA = 44;
const EQUALS = 61;
const HASH = 35;
const PERCENT = 37;
const AT = 64;
const NEWLINE = 10;

function isSpace(c: number): boolean {
  return c === 32 || c === 9 || c === 10 || c === 13 || c === 12;
}

/** A character of a type, field or macro name: anything printable but `"#%'(),={}`, as BibTeX has it. */
export function isNameChar(c: number): boolean {
  return c > 32 && c !== 127 && c !== QUOTE && c !== HASH && c !== PERCENT && c !== 39 && c !== PAREN_OPEN && c !== PAREN_CLOSE && c !== COMMA && c !== EQUALS && c !== BRACE_OPEN && c !== BRACE_CLOSE;
}

function isLetter(c: number): boolean {
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
}

function isDigit(c: number): boolean {
  return c >= 48 && c <= 57;
}

/** A character of a key: anything but blank space and `,{}()="#%`. */
function isKeyChar(c: number): boolean {
  return c > 32 && c !== 127 && c !== COMMA && c !== BRACE_OPEN && c !== BRACE_CLOSE && c !== PAREN_OPEN && c !== PAREN_CLOSE && c !== EQUALS && c !== QUOTE && c !== HASH && c !== PERCENT;
}

// ---------------------------------------------------------------- the scanner

/** Read one block, starting at `pos` (outside any entry). Positions in the result are offsets in `text` plus `base`. */
export function scanBlock(text: string, pos: number, base = 0): BlockScan {
  return new Scanner(text, base).block(pos);
}

/** Read a whole `.bib` file. */
export function scanBib(text: string): BibScan {
  const blocks: BibBlock[] = [];
  const s = new Scanner(text, 0);
  let pos = 0;
  let prev: BibBlock | null = null;
  while (pos < text.length) {
    const r = s.block(pos);
    if (r.block) {
      if (prev && r.block.kind === 'text' && prev.kind !== 'text') strayAfter(text, prev, r.block);
      blocks.push(r.block);
      prev = r.block;
    }
    if (r.end <= pos) break;
    pos = r.end;
  }
  return scanOf(blocks);
}

/** A scan made of blocks (in order). */
export function scanOf(blocks: BibBlock[]): BibScan {
  const entries: BibEntry[] = [];
  const errors: BibError[] = [];
  for (const b of blocks) {
    if (b.kind === 'entry') entries.push(b);
    for (const e of b.errors) errors.push(e);
  }
  return { blocks, entries, errors };
}

/**
 * Text right after an entry's end, on the same line, that is not a comment: the entry was closed
 * too early (one `}` too many), and what follows is read as text.
 */
function strayAfter(text: string, prev: BibBlock, t: BibText): void {
  if (text.charCodeAt(t.from) === PERCENT) return;
  if (text.slice(prev.to, t.from).includes('\n')) return;
  const nl = text.indexOf('\n', t.from);
  const to = Math.min(nl < 0 ? t.to : nl, t.to);
  t.errors.unshift({ from: t.from, to: Math.max(to, t.from + 1), code: 'stray-text', message: 'Text after the end of the entry, which BibTeX ignores: is there one } too many before it?' });
}

class Scanner {
  readonly t: string;
  readonly n: number;
  readonly base: number;
  /** One past the furthest index read in the current block. */
  far = 0;
  errors: BibError[] = [];
  /** Set when a value could not be closed: the block ends here and the next one starts at it. */
  cut = -1;

  constructor(text: string, base: number) {
    this.t = text;
    this.n = text.length;
    this.base = base;
  }

  #touch(i: number): void {
    if (i > this.far) this.far = i;
  }

  #err(from: number, to: number, code: BibErrorCode, message: string): void {
    this.errors.push({ from: from + this.base, to: Math.max(to, from + 1) + this.base, code, message });
  }

  #ws(i: number): number {
    const t = this.t;
    while (i < this.n && isSpace(t.charCodeAt(i))) i++;
    this.#touch(i + 1);
    return i;
  }

  /** The end of the blank space before `i`: one past the last character that is not blank. */
  #trimEnd(i: number, floor: number): number {
    while (i > floor && isSpace(this.t.charCodeAt(i - 1))) i--;
    return i;
  }

  /** Whether `i` has only spaces and tabs before it on its line. */
  #atLineStart(i: number): boolean {
    for (let k = i - 1; k >= 0; k--) {
      const c = this.t.charCodeAt(k);
      if (c === NEWLINE) return true;
      if (c !== 32 && c !== 9 && c !== 13) return false;
    }
    return true;
  }

  /** `@`, a type, then `{` or `(` (blank space allowed between): the start of a block. */
  isEntryStart(i: number): boolean {
    const t = this.t;
    if (t.charCodeAt(i) !== AT) return false;
    let k = i + 1;
    while (k < this.n && (t.charCodeAt(k) === 32 || t.charCodeAt(k) === 9)) k++;
    if (!isLetter(t.charCodeAt(k))) return false;
    while (k < this.n && isNameChar(t.charCodeAt(k))) k++;
    while (k < this.n && isSpace(t.charCodeAt(k))) k++;
    this.#touch(k + 1);
    const c = t.charCodeAt(k);
    return c === BRACE_OPEN || c === PAREN_OPEN;
  }

  /** The next line, at or after `i`, that starts with `@type{`: where reading resumes after a block that cannot be closed. */
  #nextEntryLine(i: number): number {
    const t = this.t;
    let k = i;
    for (;;) {
      const at = t.indexOf('@', k);
      if (at < 0) {
        this.#touch(this.n);
        return this.n;
      }
      if (this.#atLineStart(at) && this.isEntryStart(at)) {
        this.#touch(at + 1);
        return at;
      }
      k = at + 1;
    }
  }

  block(pos: number): BlockScan {
    this.far = pos;
    this.errors = [];
    this.cut = -1;
    const i = this.#ws(pos);
    if (i >= this.n) return { block: null, end: this.n, readTo: this.n };
    const r = this.isEntryStart(i) ? this.#delimited(i) : this.#text(i);
    return { block: r.block, end: r.end + this.base, readTo: Math.min(this.n, this.far + 1) + this.base };
  }

  // ---------------------------------------------------------------- text between entries

  #text(start: number): { block: BibText; end: number } {
    const t = this.t;
    let k = start;
    let pct = -2;
    while (k < this.n) {
      if (pct !== -1 && pct < k) pct = t.indexOf('%', k);
      const at = t.indexOf('@', k);
      if (pct >= 0 && (at < 0 || pct < at)) {
        const nl = t.indexOf('\n', pct);
        k = nl < 0 ? this.n : nl + 1;
        continue;
      }
      if (at < 0) {
        k = this.n;
        break;
      }
      if (at > start && this.isEntryStart(at)) {
        k = at;
        break;
      }
      if (this.#atLineStart(at) && isLetter(t.charCodeAt(at + 1))) {
        let e = at + 1;
        while (e < this.n && isNameChar(t.charCodeAt(e))) e++;
        this.#err(at, e, 'bad-entry', `“${t.slice(at, e)}” is not followed by { or (, so the entry cannot be read`);
      }
      k = at + 1;
    }
    this.#touch(k + 1);
    const to = this.#trimEnd(k, start);
    return { block: { kind: 'text', from: start + this.base, to: to + this.base, errors: this.errors }, end: k };
  }

  // ---------------------------------------------------------------- @type{…}

  #delimited(at: number): { block: BibBlock; end: number } {
    const t = this.t;
    let k = at + 1;
    while (t.charCodeAt(k) === 32 || t.charCodeAt(k) === 9) k++;
    const typeFrom = k;
    while (k < this.n && isNameChar(t.charCodeAt(k))) k++;
    const typeTo = k;
    const type = t.slice(typeFrom, typeTo);
    k = this.#ws(k);
    const open = t.charCodeAt(k) === BRACE_OPEN ? '{' : '(';
    const openAt = k;
    const close = open === '{' ? BRACE_CLOSE : PAREN_CLOSE;
    const d: Delimited = { type, typeFrom: typeFrom + this.base, typeTo: typeTo + this.base, open, openAt: openAt + this.base, closeAt: -1 };
    const lower = type.toLowerCase();
    let j = openAt + 1;
    let closeAt = -1;
    let block: Exclude<BibBlock, BibText>;
    if (lower === 'comment') {
      let e: number;
      if (open === '{') e = this.#matchBrace(openAt);
      else {
        e = this.#scanTo(openAt + 1, PAREN_CLOSE);
        if (e >= 0) e++;
      }
      if (e < 0) {
        this.#err(at, openAt + 1, 'unbalanced-brace', `This @${type} is never closed: its ${open} has no matching ${open === '{' ? '}' : ')'}`);
        this.cut = this.#nextEntryLine(openAt + 1);
      } else closeAt = e - 1;
      block = { kind: 'comment', ...d, from: at + this.base, to: 0, errors: this.errors };
    } else if (lower === 'preamble') {
      j = this.#ws(j);
      const value = this.#value(j, close, 'the preamble');
      j = value ? value.to - this.base : j;
      if (this.cut < 0) {
        j = this.#ws(j);
        if (t.charCodeAt(j) === close) closeAt = j;
        else this.#unclosed(at, openAt, type);
      }
      block = { kind: 'preamble', ...d, value, from: at + this.base, to: 0, errors: this.errors };
    } else {
      const fields: BibField[] = [];
      const comments: Span[] = [];
      let key = '';
      let keyFrom = j;
      let keyTo = j;
      let keyComma = -1;
      if (lower !== 'string') {
        j = this.#ws(j);
        keyFrom = j;
        while (j < this.n && isKeyChar(t.charCodeAt(j))) j++;
        keyTo = j;
        key = t.slice(keyFrom, keyTo);
        const k2 = this.#ws(j);
        const c = t.charCodeAt(k2);
        if (key === '') {
          this.#err(openAt, k2 < this.n && c !== close ? k2 + 1 : openAt + 1, 'missing-key', `The entry has no key: write one after “@${type}${open}”, then a comma`);
          if (c === COMMA) {
            keyComma = k2;
            j = k2 + 1;
          } else j = k2;
        } else if (c === EQUALS) {
          // `@article{title = …`: what looked like the key is the first field's name
          this.#err(openAt, keyTo, 'missing-key', `The entry has no key: write one after “@${type}${open}”, then a comma`);
          key = '';
          keyTo = keyFrom;
          j = keyFrom;
        } else if (c === COMMA) {
          keyComma = k2;
          j = k2 + 1;
        } else if (c === close || k2 >= this.n) {
          j = k2;
        } else if (isNameChar(c) && !this.#entryLine(k2)) {
          this.#err(keyTo, keyTo + 1, 'missing-comma', `A comma is missing after the key “${key}”`);
          j = k2;
        } else j = k2;
      }
      closeAt = this.#fields(j, close, at, openAt, type, fields, comments);
      block = lower === 'string'
        ? { kind: 'string', ...d, fields, comments, from: at + this.base, to: 0, errors: this.errors }
        : { kind: 'entry', ...d, key, keyFrom: keyFrom + this.base, keyTo: keyTo + this.base, keyComma: keyComma < 0 ? -1 : keyComma + this.base, fields, comments, from: at + this.base, to: 0, errors: this.errors };
    }
    let end: number;
    if (closeAt >= 0) {
      block.closeAt = closeAt + this.base;
      end = closeAt + 1;
      block.to = end + this.base;
    } else {
      end = this.cut >= 0 ? this.cut : this.n;
      block.to = this.#trimEnd(end, at + 1) + this.base;
    }
    this.#touch(end + 1);
    return { block, end };
  }

  /** `@` at the start of a line opening a block: an entry left unclosed has ended. */
  #entryLine(i: number): boolean {
    return this.t.charCodeAt(i) === AT && this.#atLineStart(i) && this.isEntryStart(i);
  }

  #unclosed(at: number, openAt: number, type: string): void {
    const want = this.t.charCodeAt(openAt) === PAREN_OPEN ? ')' : '}';
    this.#err(at, openAt + 1, 'unclosed-entry', `This @${type} is not closed: a ${want} is missing at its end`);
  }

  /** The fields up to the closing delimiter; returns its index, or -1 (and sets `cut` or reaches the end). */
  #fields(j: number, close: number, at: number, openAt: number, type: string, fields: BibField[], comments: Span[]): number {
    const t = this.t;
    for (;;) {
      if (this.cut >= 0) {
        this.#unclosed(at, openAt, type);
        this.#lateBrace(fields);
        return -1;
      }
      j = this.#ws(j);
      if (j >= this.n) {
        this.#unclosed(at, openAt, type);
        this.#lateBrace(fields);
        return -1;
      }
      const c = t.charCodeAt(j);
      if (c === close) return j;
      if (c === COMMA) {
        j++;
        continue;
      }
      if (c === PERCENT && this.#atLineStart(j)) {
        const nl = t.indexOf('\n', j);
        const e = nl < 0 ? this.n : nl;
        comments.push({ from: j + this.base, to: this.#trimEnd(e, j) + this.base });
        this.#touch(e + 1);
        j = e;
        continue;
      }
      if (c === AT && this.#entryLine(j)) {
        this.cut = j;
        continue;
      }
      if (!isNameChar(c)) {
        const e = this.#skipItem(j, close);
        this.#err(j, j + 1, 'missing-field-name', `A field name was expected here, not “${t[j]}”`);
        j = e;
        continue;
      }
      // name
      const nameFrom = j;
      while (j < this.n && isNameChar(t.charCodeAt(j))) j++;
      const nameTo = j;
      const name = t.slice(nameFrom, nameTo);
      j = this.#ws(j);
      let eq = -1;
      let value: BibValue | null = null;
      if (t.charCodeAt(j) === EQUALS) {
        eq = j;
        j = this.#ws(j + 1);
        value = this.#value(j, close, `“${name}”`);
        if (value) j = value.to - this.base;
      } else {
        const d = t.charCodeAt(j);
        this.#err(nameFrom, nameTo, 'missing-equals', `“=” is missing after the field name “${name}”`);
        if (d === BRACE_OPEN || d === QUOTE || isDigit(d)) {
          value = this.#value(j, close, `“${name}”`);
          if (value) j = value.to - this.base;
        } else if (d !== COMMA && d !== close) {
          j = this.#skipItem(j, close);
        }
      }
      const field: BibField = {
        name, nameFrom: nameFrom + this.base, nameTo: nameTo + this.base, eq: eq < 0 ? -1 : eq + this.base, value, comma: -1,
        from: nameFrom + this.base, to: (value ? value.to - this.base : nameTo) + this.base,
      };
      fields.push(field);
      if (this.cut >= 0) continue;
      // after the value: a comma, the end, or a missing comma before the next field
      const k = this.#ws(j);
      const d = t.charCodeAt(k);
      if (d === COMMA) {
        field.comma = k + this.base;
        j = k + 1;
      } else if (d === close || k >= this.n || this.#entryLine(k) || (d === PERCENT && this.#atLineStart(k))) {
        j = k;
      } else if (isNameChar(d)) {
        let e = k;
        while (e < this.n && isNameChar(t.charCodeAt(e))) e++;
        const after = this.#ws(e);
        if (t.charCodeAt(after) === EQUALS) {
          const from = value ? value.to - this.base : nameTo;
          this.#err(from - 1, from, 'missing-comma', `A comma is missing after this value, before “${t.slice(k, e)}”`);
          j = k;
        } else {
          this.#err(k, e, 'missing-comma', `“${t.slice(k, e)}” cannot follow the value of “${name}”: is a comma or a # missing?`);
          j = this.#skipItem(k, close);
        }
      } else {
        this.#err(k, k + 1, 'missing-comma', `“${t[k]}” cannot follow the value of “${name}”`);
        j = this.#skipItem(k, close);
      }
    }
  }

  /**
   * An entry left unclosed whose braces balanced only later: the value whose `{` was closed too
   * late is the one that runs into a line like the start of another field.
   */
  #lateBrace(fields: BibField[]): void {
    if (this.errors.some((e) => e.code === 'unbalanced-brace' || e.code === 'unterminated-quote')) return;
    for (const f of fields) {
      const part = f.value?.parts.find((p) => p.kind === 'braced');
      if (part && /\n[ \t]*[A-Za-z][\w-]*[ \t]*=/.test(part.inner)) {
        this.#err(part.from - this.base, part.from - this.base + 1, 'unbalanced-brace', `The { of “${f.name}” is closed too late: its value runs into the next field`);
        return;
      }
    }
  }

  /** Past one bad item: to the next comma or the closing delimiter outside braces, or an `@type{` line. */
  #skipItem(j: number, close: number): number {
    const t = this.t;
    let depth = 0;
    let k = j;
    for (; k < this.n; k++) {
      const c = t.charCodeAt(k);
      if (c === BRACE_OPEN) depth++;
      else if (c === BRACE_CLOSE && depth > 0) depth--;
      else if (depth === 0 && (c === COMMA || c === close)) break;
      else if (c === AT && this.#entryLine(k)) {
        this.cut = k;
        break;
      }
    }
    this.#touch(k + 1);
    return k;
  }

  /** The index after the `}` matching the `{` at `i`, or -1. */
  #matchBrace(i: number): number {
    const t = this.t;
    let depth = 0;
    for (let k = i; k < this.n; k++) {
      const c = t.charCodeAt(k);
      if (c === BRACE_OPEN) depth++;
      else if (c === BRACE_CLOSE && --depth === 0) {
        this.#touch(k + 1);
        return k + 1;
      }
    }
    this.#touch(this.n);
    return -1;
  }

  /** The index of `ch` at brace depth 0 from `i`, or -1. */
  #scanTo(i: number, ch: number): number {
    const t = this.t;
    let depth = 0;
    for (let k = i; k < this.n; k++) {
      const c = t.charCodeAt(k);
      if (c === BRACE_OPEN) depth++;
      else if (c === BRACE_CLOSE) depth = Math.max(0, depth - 1);
      else if (c === ch && depth === 0) {
        this.#touch(k + 1);
        return k;
      }
    }
    this.#touch(this.n);
    return -1;
  }

  /** A value at `j`: parts joined by `#`. Null (and an error) when there is none. */
  #value(j: number, close: number, what: string): BibValue | null {
    const t = this.t;
    const parts: BibValuePart[] = [];
    let k = j;
    // a `#` with nothing after it is still part of the value as written
    let dangling = -1;
    for (;;) {
      const c = t.charCodeAt(k);
      let part: BibValuePart | null = null;
      if (c === BRACE_OPEN) {
        let e = this.#matchBrace(k);
        // a braced value that runs past an `@type{` line was never closed where it should have been
        // (BibTeX would read on; stopping there keeps one mistake from taking the entries after it)
        if (e >= 0 && this.#entryLineBetween(k + 1, e) >= 0) e = -1;
        if (e < 0) {
          this.#err(k, k + 1, 'unbalanced-brace', `This { is never closed: the value of ${what} has more { than }`);
          this.cut = this.#nextEntryLine(k + 1);
          const end = this.#trimEnd(this.cut, k + 1);
          part = { kind: 'braced', from: k + this.base, to: end + this.base, inner: t.slice(k + 1, end) };
        } else part = { kind: 'braced', from: k + this.base, to: e + this.base, inner: t.slice(k + 1, e - 1) };
      } else if (c === QUOTE) {
        const e = this.#scanTo(k + 1, QUOTE);
        // a quoted value that runs past an `@type{` line was never closed
        const limit = e < 0 ? -1 : this.#entryLineBetween(k + 1, e);
        if (e < 0 || limit >= 0) {
          this.#err(k, k + 1, 'unterminated-quote', `This " is never closed: the value of ${what} needs a closing "`);
          this.cut = limit >= 0 ? limit : this.#nextEntryLine(k + 1);
          const end = this.#trimEnd(this.cut, k + 1);
          part = { kind: 'quoted', from: k + this.base, to: end + this.base, inner: t.slice(k + 1, end) };
        } else part = { kind: 'quoted', from: k + this.base, to: e + 1 + this.base, inner: t.slice(k + 1, e) };
      } else if (isNameChar(c)) {
        let e = k;
        while (e < this.n && isNameChar(t.charCodeAt(e))) e++;
        const word = t.slice(k, e);
        if (isDigit(c)) {
          if (!/^\d+$/.test(word)) this.#err(k, e, 'bad-number', `“${word}” is not a number: put it in braces, {${word}}`);
          part = { kind: 'number', from: k + this.base, to: e + this.base, inner: word };
        } else part = { kind: 'macro', from: k + this.base, to: e + this.base, inner: word };
      }
      if (part === null) {
        if (parts.length === 0) {
          this.#err(Math.max(j - 1, 0), j, 'missing-value', `${what[0]!.toUpperCase()}${what.slice(1)} has no value`);
          return null;
        }
        this.#err(k - 1, k, 'missing-value', `A value is missing after # in ${what}`);
        dangling = this.#trimEnd(k, j);
        break;
      }
      parts.push(part);
      if (this.cut >= 0) break;
      const after = this.#ws(part.to - this.base);
      if (t.charCodeAt(after) !== HASH) break;
      k = this.#ws(after + 1);
      if (k >= this.n || t.charCodeAt(k) === close) {
        this.#err(after, after + 1, 'missing-value', `A value is missing after # in ${what}`);
        dangling = after + 1;
        break;
      }
    }
    const from = parts[0]!.from;
    const to = dangling >= 0 ? dangling + this.base : parts[parts.length - 1]!.to;
    return { from, to, parts, raw: t.slice(from - this.base, to - this.base) };
  }

  /** The first `@type{` line start in [from, to), or -1. */
  #entryLineBetween(from: number, to: number): number {
    let k = from;
    for (;;) {
      const at = this.t.indexOf('\n@', k);
      if (at < 0 || at >= to) return -1;
      if (this.isEntryStart(at + 1)) return at + 1;
      k = at + 1;
    }
  }
}

// ---------------------------------------------------------------- reading a scan

/** The block holding `pos` (from ≤ pos ≤ to), or null. */
export function blockAt(scan: BibScan, pos: number): BibBlock | null {
  const b = scan.blocks;
  let lo = 0;
  let hi = b.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const x = b[mid]!;
    if (x.to < pos) lo = mid + 1;
    else if (x.from > pos) hi = mid - 1;
    else return x;
  }
  return null;
}

/** The entry holding `pos`, or null. */
export function entryAt(scan: BibScan, pos: number): BibEntry | null {
  const b = blockAt(scan, pos);
  return b && b.kind === 'entry' ? b : null;
}

/** An entry's first field of this name (any case), or undefined. */
export function fieldOf(entry: Pick<BibEntry, 'fields'>, name: string): BibField | undefined {
  const want = name.toLowerCase();
  return entry.fields.find((f) => f.name.toLowerCase() === want);
}

const MONTH_NAMES: Record<string, string> = {
  jan: 'January', feb: 'February', mar: 'March', apr: 'April', may: 'May', jun: 'June',
  jul: 'July', aug: 'August', sep: 'September', oct: 'October', nov: 'November', dec: 'December',
};

/**
 * The `@string` macros a scan defines, by lower-case name, expanded (BibTeX's month names
 * first), each from the definitions before it, as BibTeX reads them.
 */
export function stringMacros(scan: Pick<BibScan, 'blocks'>): Map<string, string> {
  const out = new Map(Object.entries(MONTH_NAMES));
  for (const b of scan.blocks) {
    if (b.kind !== 'string') continue;
    for (const f of b.fields) if (f.value) out.set(f.name.toLowerCase(), valueText(f.value, out));
  }
  return out;
}

/** A value's text: its parts' insides joined, `@string` names expanded from `macros` (a name not there is kept). */
export function valueText(value: BibValue | null | undefined, macros?: ReadonlyMap<string, string>): string {
  if (!value) return '';
  let s = '';
  for (const p of value.parts) s += p.kind === 'macro' ? (macros?.get(p.inner.toLowerCase()) ?? p.inner) : p.inner;
  return s;
}

/** The text of an entry's field (macros expanded as `valueText` does), or ''. */
export function fieldText(entry: Pick<BibEntry, 'fields'>, name: string, macros?: ReadonlyMap<string, string>): string {
  return valueText(fieldOf(entry, name)?.value, macros);
}
