/**
 * What a model writes, read as Markdown as far as the AI side bar shows it
 * (docs/24-ai-side-bar.md): paragraphs, headings, numbered and bulleted lists, bold, italics,
 * inline code and code blocks. Everything else stays as it was written, LaTeX above all: there
 * are no backslash escapes to take away; math, commands and \verb are not looked into; ^ and _ at
 * a brace are super- and subscripts; an underscore inside a word is no emphasis; ``quoted'' is no
 * code. Lines keep their breaks. There is no HTML and there are no links: all of that is text.
 *
 * An answer arrives in pieces, and what is above its end must stay where it is. So a code block
 * that is not closed yet is one already, a list looks the same with and without blank lines
 * between its items, and no line changes what an earlier one was (no === headings, no tables).
 */

export type Inline = { kind: 'text'; text: string } | { kind: 'code'; text: string } | { kind: 'strong' | 'em'; children: Inline[] };

export interface ListItem {
  /** The number as written; null in a bulleted list. */
  number: number | null;
  blocks: Block[];
}

export type Block =
  | { kind: 'paragraph'; children: Inline[] }
  | { kind: 'heading'; level: number; children: Inline[] }
  | { kind: 'list'; ordered: boolean; items: ListItem[] }
  | { kind: 'code'; language: string; text: string };

// ---------------------------------------------------------------------------- blocks

/** Lists in lists, at most: a line of thousands of marks must not run out of stack. */
const MAX_DEPTH = 8;

const BLANK = /^\s*$/;
const HEADING = /^ {0,3}(#{1,6})[ \t]+(\S.*)$/;
/** Three backticks or tildes; with a further backtick in the line, backticks are inline code. */
const FENCE = /^([ \t]*)(`{3,}(?!`)(?=[^`]*$)|~{3,})(.*)$/;
/** A heading's closing marks. (Not from within a run of blanks: that would take quadratic time.) */
const CLOSING = /(?<![ \t])[ \t]+#+[ \t]*$/;
const ITEM = /^([ \t]*)([-*+]|(\d{1,9})[.)])(?:([ \t]+)(.*))?$/;
/** `---` and `* * *` are shown as written, and are no list. */
const RULE = /^[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
/** A line that begins display math. */
const DISPLAY = /^\s*(\$\$|\\\[)/;
/** A line that opens a LaTeX environment and has nothing else (a sentence that names one does not). */
const BEGIN = /^\s*\\begin\{([^{}]*)\}(?:\[[^\]]*\]|\{[^{}]*\})*\s*(?:%.*)?$/;

interface Fence {
  indent: number;
  marks: string;
  info: string;
}

interface Marker {
  indent: number;
  number: number | null;
  /** Where the item's text begins. */
  column: number;
  rest: string;
}

function fenceAt(line: string): Fence | null {
  const found = FENCE.exec(line);
  return found ? { indent: found[1]!.length, marks: found[2]!, info: found[3]!.trim() } : null;
}

const onlyOf = (text: string, mark: string): boolean => [...text].every((c) => c === mark);

const closes = (line: string, fence: Fence): boolean => line.trim().length >= fence.marks.length && onlyOf(line.trim(), fence.marks[0]!);

function itemAt(line: string): Marker | null {
  const found = ITEM.exec(line);
  if (!found || RULE.test(line)) return null;
  const [, indent = '', mark = '', number, space = ' ', rest = ''] = found;
  return { indent: indent.length, number: number === undefined ? null : Number(number), column: indent.length + mark.length + space.length, rest };
}

/** `line` without up to `n` characters of its indentation. */
function dedent(line: string, n: number): string {
  let i = 0;
  while (i < n && (line[i] === ' ' || line[i] === '\t')) i++;
  return line.slice(i);
}

/**
 * Where the display math or the environment that begins at `start` ends, as the number of the line
 * after it; `start` if none begins there. No Markdown is read in it: a line such as `- c` in an
 * equation is no list item.
 */
function texEnd(lines: string[], start: number): number {
  const first = lines[start]!;
  const display = DISPLAY.exec(first);
  if (display) {
    const close = display[1] === '$$' ? '$$' : '\\]';
    if (first.indexOf(close, display[0].length) >= 0) return start;
    let i = start + 1;
    // display math holds no blank line: one ends it, closed or not
    while (i < lines.length && !BLANK.test(lines[i]!) && !fenceAt(lines[i]!)) if (lines[i++]!.includes(close)) break;
    return i;
  }
  const environment = BEGIN.exec(first)?.[1];
  if (environment === undefined) return start;
  let depth = 0;
  let i = start;
  while (i < lines.length && !fenceAt(lines[i]!)) {
    depth += lines[i]!.split(`\\begin{${environment}}`).length - lines[i]!.split(`\\end{${environment}}`).length;
    i++;
    if (depth <= 0) break;
  }
  return i;
}

export function parseMarkdown(source: string): Block[] {
  return blocksOf(source.replace(/\r\n?/g, '\n').split('\n'), 0);
}

function blocksOf(lines: string[], depth: number): Block[] {
  const out: Block[] = [];
  let paragraph: string[] = [];
  const end = (): void => {
    if (paragraph.length) out.push({ kind: 'paragraph', children: inline(paragraph.join('\n').trimEnd()) });
    paragraph = [];
  };
  for (let i = 0; i < lines.length; ) {
    const line = lines[i]!;
    const fence = fenceAt(line);
    const tex = texEnd(lines, i);
    const heading = HEADING.exec(line);
    const item = depth < MAX_DEPTH ? itemAt(line) : null;
    if (BLANK.test(line)) {
      end();
      i++;
    } else if (fence) {
      end();
      i = codeBlock(lines, i, fence, out);
    } else if (tex > i) {
      end();
      out.push({ kind: 'paragraph', children: [{ kind: 'text', text: lines.slice(i, tex).join('\n').trimEnd() }] });
      i = tex;
    } else if (heading) {
      end();
      out.push({ kind: 'heading', level: heading[1]!.length, children: inline(heading[2]!.replace(CLOSING, '').trimEnd()) });
      i++;
    } else if (item && (!paragraph.length || (item.rest.trim() && (item.number ?? 1) === 1))) {
      // (inside a paragraph, only an item with words starts a list, and a numbered one only with 1)
      end();
      i = list(lines, i, depth, out);
    } else {
      paragraph.push(line);
      i++;
    }
  }
  end();
  return out;
}

/** A fenced code block from `start`, to its closing fence or, while there is none, to the end. */
function codeBlock(lines: string[], start: number, fence: Fence, out: Block[]): number {
  const body: string[] = [];
  let i = start + 1;
  let closed = false;
  for (; i < lines.length && !closed; i++) {
    if (closes(lines[i]!, fence)) closed = true;
    else body.push(dedent(lines[i]!, fence.indent));
  }
  // the end of a line, or the first marks of the closing fence, are not code yet
  if (!closed && body.length && onlyOf(body.at(-1)!.trim(), fence.marks[0]!)) body.pop();
  out.push({ kind: 'code', language: fence.info.split(/\s/)[0]!, text: body.join('\n') });
  return i;
}

/** A list from `start`: each item's lines are read as blocks of their own. */
function list(lines: string[], start: number, depth: number, out: Block[]): number {
  const first = itemAt(lines[start]!)!;
  const ordered = first.number !== null;
  const items: ListItem[] = [];
  let i = start;
  for (let item: Marker | null = first; item && (item.number !== null) === ordered; item = i < lines.length ? itemAt(lines[i]!) : null) {
    const body = [item.rest];
    let fence = fenceAt(item.rest);
    /** Whether the last line is one of text, which a line that is not indented goes on with. */
    let text = !fence && !BLANK.test(item.rest);
    let blank = false;
    for (i++; i < lines.length; i++) {
      const line = lines[i]!;
      if (!fence && BLANK.test(line)) {
        body.push('');
        blank = true;
        continue;
      }
      // what is not further in than the list's marks ends the item, unless it only goes on with its text
      const outdented = line.length - line.trimStart().length <= first.indent;
      if (!fence && outdented && (blank || !text || itemAt(line) || fenceAt(line) || HEADING.test(line) || RULE.test(line) || texEnd(lines, i) > i)) break;
      const inner = dedent(line, item.column);
      body.push(inner);
      if (!fence) {
        fence = fenceAt(inner);
        text = !fence && !HEADING.test(inner);
      } else if (closes(inner, fence)) {
        fence = null;
        text = false;
      }
      blank = false;
    }
    items.push({ number: item.number, blocks: blocksOf(body, depth + 1) });
  }
  out.push({ kind: 'list', ordered, items });
  return i;
}

// ---------------------------------------------------------------------------- inside a line

/** A run of `*` or `_` that may open or close bold or italics. */
interface Marks {
  kind: 'marks';
  mark: string;
  /** How many of the run are not used yet. */
  count: number;
  length: number;
  opens: boolean;
  closes: boolean;
}

type Token = Inline | Marks;

const SPACE = /\s/;
const PUNCTUATION = /[\p{P}\p{S}]/u;
/** Next to a `*` these count as a space does: a particle follows **중요** at once. */
const CJK = /[\p{sc=Hangul}\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]/u;
/** A command's name, with its star: \section*. */
const COMMAND = /[A-Za-z@]+\*?/y;
/** What follows \begin. */
const ENVIRONMENT = /\{([^{}]*)\}/y;
/** A web address, without the punctuation after it: its `_` and `*` are its own, but `**` ends it. */
const ADDRESS = /https?:\/\/(?:(?!\*\*)[^\s<>])*[^\s<>*_.,;:!?)\]}'"`$]/y;
/** The longest inline math looked for. */
const MAX_MATH = 1000;

/** From a backslash: where what it begins ends, all of it text. */
function latex(text: string, at: number): number {
  const next = text[at + 1];
  if (next === '\\') return text[at + 2] === '*' ? at + 3 : at + 2;
  if (next === '[' || next === '(') {
    const end = text.indexOf(next === '[' ? '\\]' : '\\)', at + 2);
    return end < 0 ? at + 2 : end + 2;
  }
  COMMAND.lastIndex = at + 1;
  const name = COMMAND.exec(text)?.[0];
  // an escaped character: it opens and closes nothing
  if (name === undefined) return at + 2;
  const end = at + 1 + name.length;
  if (name === 'begin') {
    ENVIRONMENT.lastIndex = end;
    const environment = ENVIRONMENT.exec(text)?.[1];
    const close = environment === undefined ? -1 : text.indexOf(`\\end{${environment}}`, end);
    if (close >= 0) return close + `\\end{${environment}}`.length;
  }
  const mark = text[end];
  if ((name === 'verb' || name === 'verb*') && mark && !/[A-Za-z\s]/.test(mark)) {
    const close = text.indexOf(mark, end + 1);
    if (close >= 0) return close + 1;
  }
  return end;
}

/** From a `$`: where the math ends. Inline math as pandoc reads it, so "$5 and $10" is none. */
function math(text: string, at: number): number {
  if (text[at + 1] === '$') {
    const end = text.indexOf('$$', at + 2);
    return end < 0 ? at + 2 : end + 2;
  }
  if (SPACE.test(text[at + 1] ?? ' ')) return at + 1;
  for (let i = at + 1; i < Math.min(text.length, at + MAX_MATH); ) {
    if (text[i] === '\\') i += 2;
    // a $ in inline code ends nothing
    else if (text[i] === '`') i = codeAt(text, i).end;
    else if (text[i] === '$' && !SPACE.test(text[i - 1]!) && !/\d/.test(text[i + 1] ?? '')) return i + 1;
    else i++;
  }
  return at + 1;
}

/** LaTeX's quotes, ``like this'' and `this', which would read as inline code. */
function isQuote(backticks: number, body: string): boolean {
  if (backticks === 2) return body.includes("''");
  return backticks === 1 && /'(?=[\s.,;:!?)\]}]|$)/.test(body) && /[\s([{]$/.test(body);
}

/** From a run of backticks: the inline code it opens (null if none), and where that ends. */
function codeAt(text: string, at: number): { code: string | null; end: number } {
  let from = at;
  while (text[from] === '`') from++;
  for (let i = text.indexOf('`', from); i >= 0; ) {
    let end = i;
    while (text[end] === '`') end++;
    if (end - i === from - at) {
      const body = text.slice(from, i).replace(/\n/g, ' ');
      if (isQuote(from - at, body)) break;
      const padded = body.startsWith(' ') && body.endsWith(' ') && body.trim() !== '';
      return { code: padded ? body.slice(1, -1) : body, end };
    }
    i = text.indexOf('`', end);
  }
  return { code: null, end: from };
}

/** What a run of `*` or `_` may do, by CommonMark's rules on what stands next to it. */
function marks(mark: string, length: number, before: string, after: string): Marks {
  // ^*, {*}, _{ and }_ are LaTeX's
  const tex = before === '^' || (before === '{' && after === '}') || (mark === '_' && (after === '{' || before === '}'));
  const star = mark === '*';
  const left = !SPACE.test(after) && (!PUNCTUATION.test(after) || SPACE.test(before) || PUNCTUATION.test(before) || (star && CJK.test(before)));
  const right = !SPACE.test(before) && (!PUNCTUATION.test(before) || SPACE.test(after) || PUNCTUATION.test(after) || (star && CJK.test(after)));
  // an underscore opens and closes only at the edge of a word
  const opens = !tex && left && (star || !right || PUNCTUATION.test(before));
  const closes = !tex && right && (star || !left || PUNCTUATION.test(after));
  return { kind: 'marks', mark, count: length, length, opens, closes };
}

function inline(text: string): Inline[] {
  const tokens: Token[] = [];
  let plain = '';
  const put = (token: Token): void => {
    if (plain) tokens.push({ kind: 'text', text: plain });
    plain = '';
    tokens.push(token);
  };
  for (let i = 0; i < text.length; ) {
    const c = text[i]!;
    let end = i + 1;
    if (c === '`') {
      const found = codeAt(text, i);
      end = found.end;
      if (found.code === null) plain += text.slice(i, end);
      else put({ kind: 'code', text: found.code });
    } else if (c === '*' || c === '_') {
      while (text[end] === c) end++;
      const before = [...text.slice(Math.max(0, i - 2), i)].at(-1) ?? ' ';
      const after = end < text.length ? String.fromCodePoint(text.codePointAt(end)!) : ' ';
      put(marks(c, end - i, before, after));
    } else {
      if (c === '\\') end = latex(text, i);
      else if (c === '$') end = math(text, i);
      else if (c === 'h') {
        ADDRESS.lastIndex = i;
        if (ADDRESS.test(text)) end = ADDRESS.lastIndex;
      }
      plain += text.slice(i, end);
    }
    i = end;
  }
  if (plain) tokens.push({ kind: 'text', text: plain });
  return pair(tokens);
}

function pairs(opener: Token, closer: Marks): boolean {
  if (opener.kind !== 'marks' || opener.mark !== closer.mark || !opener.opens || opener.count === 0) return false;
  // CommonMark's rule of three, for a run that could both open and close
  const either = opener.closes || closer.opens;
  return !(either && (opener.length + closer.length) % 3 === 0 && !(opener.length % 3 === 0 && closer.length % 3 === 0));
}

/** Joins the runs of marks into bold and italics. */
function pair(tokens: Token[]): Inline[] {
  // below these a search has found no opener: a later one of its kind stops there
  const floors = new Map<string, Token>();
  for (let c = 0; c < tokens.length; c++) {
    const closer = tokens[c]!;
    if (closer.kind !== 'marks' || !closer.closes) continue;
    while (closer.count > 0) {
      const kind = `${closer.mark}${closer.opens}${closer.length % 3}`;
      const floor = floors.get(kind);
      let o = c - 1;
      while (o >= 0 && tokens[o] !== floor && !pairs(tokens[o]!, closer)) o--;
      const opener = tokens[o];
      if (opener === undefined || opener === floor || opener.kind !== 'marks') {
        if (c > 0) floors.set(kind, tokens[c - 1]!);
        break;
      }
      const use = opener.count > 1 && closer.count > 1 ? 2 : 1;
      opener.count -= use;
      closer.count -= use;
      tokens.splice(o + 1, c - o - 1, { kind: use === 2 ? 'strong' : 'em', children: flat(tokens.slice(o + 1, c)) });
      c = o + 2;
      if (opener.count === 0) {
        tokens.splice(o, 1);
        c--;
      }
    }
  }
  return flat(tokens);
}

/** The tokens as text and formatting: a mark that paired with nothing is text. */
function flat(tokens: Token[]): Inline[] {
  const out: Inline[] = [];
  for (const token of tokens) {
    const node: Inline = token.kind === 'marks' ? { kind: 'text', text: token.mark.repeat(token.count) } : token;
    const last = out.at(-1);
    if (node.kind !== 'text') out.push(node);
    else if (last?.kind === 'text') last.text += node.text;
    else if (node.text) out.push({ ...node });
  }
  return out;
}

// ---------------------------------------------------------------------------- the words

const words = (nodes: Inline[]): string => nodes.map((n) => ('children' in n ? words(n.children) : n.text)).join('');

/** The words without their marks, for VoiceOver. */
export function plainText(blocks: Block[]): string {
  return blocks
    .map((block) => {
      if (block.kind === 'code') return block.text;
      if (block.kind !== 'list') return words(block.children);
      return block.items.map((item) => `${item.number === null ? '' : `${item.number}. `}${plainText(item.blocks)}`).join('\n');
    })
    .join('\n');
}
