// Wrap settings: the `[wrap]` table of `.texforge.toml` (docs/09-editor.md §2), with
// defaults, plus pure parsers for that table and for `.editorconfig`. Reading the files
// from disk is in `node/settings.ts`, so that this module stays usable in a browser.

/**
 * fill and sentence are hard wrap: line breaks put into the file. soft puts none in (the editor
 * wraps long lines on screen). `"off"`, the earlier name of soft, is read as soft wherever a mode
 * is read (`resolveSettings`, `[wrap] mode`).
 */
export type WrapMode = 'fill' | 'sentence' | 'soft';

/** Where an `\item` line sits: one level inside its list (`nested`), or at the list's own level (`hanging`). */
export type ItemIndent = 'nested' | 'hanging';

export interface WrapSettings {
  /** fill: greedy fill to `column`; sentence: one sentence per line; soft: never change anything (no line breaks put in). */
  mode: WrapMode;
  /** Fill: the limit, in display cells, counting the indentation. Sentence: lines longer than this may be broken. */
  column: number;
  /** Spaces per nesting level; 0 means: keep existing indentation, continuation lines copy the block's first line. */
  indent: number;
  /** One level of indentation is `indent` spaces, or one tab. From `.editorconfig` only. */
  indentStyle: 'space' | 'tab';
  /** Display width of a tab stop (tabs advance to the next multiple). */
  tabWidth: number;
  /** Sentence mode, a sentence longer than `column`: break (fill it, continuation lines one level deeper) or keep. */
  overflow: 'break' | 'keep';
  /** Extra environments never touched (treated like verbatim). */
  protect: readonly string[];
  /** Extra abbreviations whose full stop never ends a sentence, written with their stops: `"approx."`. */
  abbreviations: readonly string[];
  /**
   * Brace indentation (docs/09 §4.1): a line of a block that begins inside braces opened earlier in
   * the block is indented one level more for each, and closing braces at its start take it back
   * out by as many. Nothing with `indent = 0`.
   */
  braceIndent: boolean;
  /**
   * `hanging`, the default (AUCTeX's layout; the owner's decision, 2026-12-19): the `\item` line is
   * at the list's own level, the rest one level inside. `nested`: an `\item` line is one level
   * inside its list, its continuation lines and what follows it two.
   */
  itemIndent: ItemIndent;
  /**
   * A line of a block that ends with a tab (`KEPT_BREAK`) is hard at its end: the break after it
   * is kept, as one the user made (docs/09 §3.2). TeX ignores a tab at the end of a line. From
   * the editor's settings, not from `.texforge.toml`.
   */
  keepMarkedBreaks: boolean;
}

/** What ends a line whose break is kept (`keepMarkedBreaks`): a tab, which TeX drops or reads as a space there. */
export const KEPT_BREAK = '\t';

export const DEFAULT_SETTINGS: Readonly<WrapSettings> = Object.freeze({
  mode: 'fill',
  column: 80,
  indent: 2,
  indentStyle: 'space',
  tabWidth: 8,
  overflow: 'break',
  protect: [],
  abbreviations: [],
  braceIndent: true,
  itemIndent: 'hanging',
  keepMarkedBreaks: false,
});

export function resolveSettings(partial?: Partial<WrapSettings>): WrapSettings {
  const s: WrapSettings = { ...DEFAULT_SETTINGS, ...(partial ?? {}) };
  if (!Number.isFinite(s.column) || s.column < 1) s.column = DEFAULT_SETTINGS.column;
  s.column = Math.floor(s.column);
  if (!Number.isFinite(s.indent) || s.indent < 0) s.indent = DEFAULT_SETTINGS.indent;
  s.indent = Math.floor(s.indent);
  if (!Number.isFinite(s.tabWidth) || s.tabWidth < 1) s.tabWidth = DEFAULT_SETTINGS.tabWidth;
  if ((s.mode as string) === 'off') s.mode = 'soft';
  if (s.mode !== 'fill' && s.mode !== 'sentence' && s.mode !== 'soft') s.mode = DEFAULT_SETTINGS.mode;
  if (s.overflow !== 'break' && s.overflow !== 'keep') s.overflow = DEFAULT_SETTINGS.overflow;
  if (s.indentStyle !== 'space' && s.indentStyle !== 'tab') s.indentStyle = 'space';
  s.braceIndent = s.braceIndent !== false;
  if (s.itemIndent !== 'nested' && s.itemIndent !== 'hanging') s.itemIndent = DEFAULT_SETTINGS.itemIndent;
  s.keepMarkedBreaks = s.keepMarkedBreaks === true;
  return s;
}

// ---------------------------------------------------------------------------------------
// A minimal TOML reader, enough for the [wrap] table: bare and quoted keys, basic and
// literal strings, integers, booleans, arrays (possibly over several lines), comments.

export interface TomlResult {
  settings: Partial<WrapSettings>;
  /** Problems found; the offending key is ignored. */
  warnings: string[];
}

type TomlValue = string | number | boolean | TomlValue[];

class TomlError extends Error {}

function parseTomlValue(src: string, pos: { i: number }): TomlValue {
  const skip = (): void => {
    for (;;) {
      while (pos.i < src.length && /[ \t\r\n]/.test(src[pos.i]!)) pos.i++;
      if (src[pos.i] === '#') {
        while (pos.i < src.length && src[pos.i] !== '\n') pos.i++;
        continue;
      }
      return;
    }
  };
  skip();
  const c = src[pos.i];
  if (c === '"') {
    pos.i++;
    let out = '';
    while (pos.i < src.length && src[pos.i] !== '"') {
      const ch = src[pos.i]!;
      if (ch === '\n') throw new TomlError('newline in string');
      if (ch === '\\') {
        const e = src[pos.i + 1];
        const map: Record<string, string> = { n: '\n', t: '\t', r: '\r', '"': '"', '\\': '\\', b: '\b', f: '\f' };
        if (e !== undefined && e in map) { out += map[e]; pos.i += 2; continue; }
        if (e === 'u' || e === 'U') {
          const n = e === 'u' ? 4 : 8;
          const hex = src.slice(pos.i + 2, pos.i + 2 + n);
          if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length !== n) throw new TomlError('bad escape');
          out += String.fromCodePoint(parseInt(hex, 16));
          pos.i += 2 + n;
          continue;
        }
        throw new TomlError('bad escape');
      }
      out += ch;
      pos.i++;
    }
    if (src[pos.i] !== '"') throw new TomlError('unterminated string');
    pos.i++;
    return out;
  }
  if (c === "'") {
    const end = src.indexOf("'", pos.i + 1);
    if (end < 0 || src.slice(pos.i + 1, end).includes('\n')) throw new TomlError('unterminated string');
    const v = src.slice(pos.i + 1, end);
    pos.i = end + 1;
    return v;
  }
  if (c === '[') {
    pos.i++;
    const arr: TomlValue[] = [];
    for (;;) {
      skip();
      if (src[pos.i] === ']') { pos.i++; return arr; }
      arr.push(parseTomlValue(src, pos));
      skip();
      if (src[pos.i] === ',') { pos.i++; continue; }
      if (src[pos.i] === ']') { pos.i++; return arr; }
      throw new TomlError('bad array');
    }
  }
  const m = /^(true|false|[+-]?\d[\d_]*)/.exec(src.slice(pos.i));
  if (m) {
    pos.i += m[0].length;
    if (m[0] === 'true') return true;
    if (m[0] === 'false') return false;
    return parseInt(m[0].replace(/_/g, ''), 10);
  }
  throw new TomlError('unsupported value');
}

/** Parse the `[wrap]` table of a `.texforge.toml`. Other tables are skipped. */
export function parseWrapToml(text: string): TomlResult {
  const warnings: string[] = [];
  const raw: Record<string, TomlValue> = {};
  let inWrap = false;
  const src = text.replace(/\r\n?/g, '\n');
  const pos = { i: 0 };
  let lineNo = 1;
  while (pos.i < src.length) {
    const lineEnd = src.indexOf('\n', pos.i) < 0 ? src.length : src.indexOf('\n', pos.i);
    const line = src.slice(pos.i, lineEnd);
    const t = line.trim();
    if (t === '' || t.startsWith('#')) { pos.i = lineEnd + 1; lineNo++; continue; }
    const header = /^\[\s*([^\]]+?)\s*\]\s*(#.*)?$/.exec(t);
    if (header && !t.startsWith('[[')) {
      inWrap = header[1] === 'wrap';
      pos.i = lineEnd + 1; lineNo++;
      continue;
    }
    if (t.startsWith('[[')) { inWrap = false; pos.i = lineEnd + 1; lineNo++; continue; }
    const km = /^\s*("([^"]*)"|'([^']*)'|[A-Za-z0-9_-]+)\s*=/.exec(line);
    if (!km) {
      if (inWrap) warnings.push(`line ${lineNo}: cannot read`);
      pos.i = lineEnd + 1; lineNo++;
      continue;
    }
    const key = km[2] ?? km[3] ?? km[1]!;
    pos.i += km[0].length;
    const startLine = lineNo;
    try {
      const v = parseTomlValue(src, pos);
      // the rest of the line may hold only a comment
      const restEnd = src.indexOf('\n', pos.i) < 0 ? src.length : src.indexOf('\n', pos.i);
      const rest = src.slice(pos.i, restEnd).trim();
      if (rest !== '' && !rest.startsWith('#')) throw new TomlError('unexpected text after value');
      lineNo += src.slice(0, restEnd).split('\n').length - src.slice(0, lineEnd).split('\n').length;
      pos.i = restEnd + 1;
      lineNo++;
      if (inWrap) raw[key] = v;
    } catch (e) {
      if (inWrap) warnings.push(`line ${startLine}: ${key}: ${(e as Error).message}`);
      pos.i = lineEnd + 1;
      lineNo = startLine + 1;
    }
  }
  const fromTable = settingsFromWrapTable(raw);
  return { settings: fromTable.settings, warnings: [...warnings, ...fromTable.warnings] };
}

/**
 * The settings of a `[wrap]` table already parsed (as the app's TOML reader gives it to the
 * editor): the same keys, values and warnings as `parseWrapToml`.
 */
export function settingsFromWrapTable(raw: Readonly<Record<string, unknown>>): TomlResult {
  const warnings: string[] = [];
  const settings: Partial<WrapSettings> = {};
  for (const [key, v] of Object.entries(raw)) {
    switch (key) {
      case 'mode':
        // "off", the earlier name of soft, is read as soft, without a warning
        if (v === 'fill' || v === 'sentence' || v === 'soft') settings.mode = v;
        else if (v === 'off') settings.mode = 'soft';
        else warnings.push(`mode: expected "fill", "sentence" or "soft"`);
        break;
      case 'column':
        if (typeof v === 'number' && v >= 1) settings.column = v;
        else warnings.push('column: expected a positive integer');
        break;
      case 'indent':
        if (typeof v === 'number' && v >= 0) settings.indent = v;
        else warnings.push('indent: expected an integer ≥ 0');
        break;
      case 'overflow':
        if (v === 'break' || v === 'keep') settings.overflow = v;
        else warnings.push('overflow: expected "break" or "keep"');
        break;
      case 'protect':
      case 'abbreviations':
        if (Array.isArray(v) && v.every((x: unknown) => typeof x === 'string')) settings[key] = v as string[];
        else warnings.push(`${key}: expected an array of strings`);
        break;
      case 'brace-indent':
        if (typeof v === 'boolean') settings.braceIndent = v;
        else warnings.push('brace-indent: expected true or false');
        break;
      case 'item-indent':
        if (v === 'nested' || v === 'hanging') settings.itemIndent = v;
        else warnings.push('item-indent: expected "nested" or "hanging"');
        break;
      default:
        warnings.push(`unknown key ${key}`);
    }
  }
  return { settings, warnings };
}

// ---------------------------------------------------------------------------------------
// .editorconfig: indent_size, indent_style, tab_width and max_line_length for a file.

export interface EditorconfigResult {
  root: boolean;
  /** Properties that apply to the file, later sections overriding earlier ones. */
  props: Record<string, string>;
}

function globToRegExp(glob: string): RegExp {
  let re = '';
  let i = 0;
  while (i < glob.length) {
    const c = glob[i]!;
    if (c === '*') {
      if (glob[i + 1] === '*') { re += '.*'; i += 2; continue; }
      re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '{') {
      const end = glob.indexOf('}', i);
      if (end < 0) { re += '\\{'; }
      else {
        const alts = glob.slice(i + 1, end).split(',').map((a) => globToRegExp(a).source.slice(1, -1));
        re += '(?:' + alts.join('|') + ')';
        i = end + 1;
        continue;
      }
    } else if (c === '[') {
      const end = glob.indexOf(']', i);
      if (end < 0) re += '\\[';
      else {
        let body = glob.slice(i + 1, end);
        if (body.startsWith('!')) body = '^' + body.slice(1);
        re += '[' + body.replace(/\\/g, '\\\\') + ']';
        i = end + 1;
        continue;
      }
    } else re += c.replace(/[.+^$()|\\]/g, '\\$&');
    i++;
  }
  return new RegExp('^' + re + '$');
}

/**
 * Parse one `.editorconfig` and return the properties that apply to `relPath` (the file's
 * path relative to the directory holding the `.editorconfig`, with `/` separators).
 */
export function parseEditorconfig(text: string, relPath: string): EditorconfigResult {
  let root = false;
  const props: Record<string, string> = {};
  let applies = false;
  let inPreamble = true;
  for (const rawLine of text.replace(/\r\n?/g, '\n').split('\n')) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#') || line.startsWith(';')) continue;
    const sec = /^\[(.*)\]$/.exec(line);
    if (sec) {
      inPreamble = false;
      let glob = sec[1]!;
      if (!glob.includes('/')) glob = '**/' + glob;
      else if (glob.startsWith('/')) glob = glob.slice(1);
      const re = globToRegExp(glob);
      applies = re.test(relPath) || (glob.startsWith('**/') && globToRegExp(glob.slice(3)).test(relPath));
      continue;
    }
    const kv = /^([^=:]+?)\s*[=:]\s*(.*)$/.exec(line);
    if (!kv) continue;
    const key = kv[1]!.toLowerCase();
    const value = kv[2]!.replace(/\s[#;].*$/, '').trim();
    if (inPreamble) {
      if (key === 'root') root = value.toLowerCase() === 'true';
      continue;
    }
    if (applies) props[key] = value.toLowerCase();
  }
  return { root, props };
}

/** Map editorconfig properties onto wrap settings (only those it can say). */
export function settingsFromEditorconfig(props: Record<string, string>): Partial<WrapSettings> {
  const out: Partial<WrapSettings> = {};
  const style = props['indent_style'];
  const size = props['indent_size'];
  const tab = props['tab_width'];
  if (style === 'tab') out.indentStyle = 'tab';
  else if (style === 'space') out.indentStyle = 'space';
  if (size !== undefined && /^\d+$/.test(size)) out.indent = parseInt(size, 10);
  if (tab !== undefined && /^\d+$/.test(tab)) out.tabWidth = parseInt(tab, 10);
  else if (style === 'tab' && size !== undefined && /^\d+$/.test(size)) out.tabWidth = parseInt(size, 10);
  if (style === 'tab' && out.indent === undefined) out.indent = 1;
  const max = props['max_line_length'];
  if (max !== undefined && /^\d+$/.test(max)) out.column = parseInt(max, 10);
  return out;
}
