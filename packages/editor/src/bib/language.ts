/**
 * The BibTeX language for `.bib` files (docs/09 §7, "Bibliography files"): a parser for
 * CodeMirror whose syntax tree is made from the scanner's blocks (bib/scan.ts), so that the
 * colours, the folding and everything after them read the file as the scanner does.
 *
 * It is incremental by block. A block depends only on the text from where its scan started to
 * how far it read (`BlockScan.readTo`); after an edit, a block whose text is in a fragment the
 * edit left alone is taken from the previous tree as it is (subtrees are position-free), so a
 * keystroke scans the entry it is in and little more, whatever the size of the file. The parse
 * works in slices and stops where CodeMirror asks (the viewport first, the rest when idle).
 *
 * The tree: `BibFile` holds blocks (`Entry`, `StringDef`, `Preamble`, `CommentBlock`, and
 * `Comment` for text between entries), grouped in anonymous chunks of 32. An entry holds
 * `EntryType` (with its `@`), `Brace`/`Paren`, `Key`, `Comma`, `Field`s (`FieldName` or, in
 * `@string`, `StringName`; `Equals`; `Value` or, for fields of running text, `ProseValue`) and
 * `Comment`s (`%` lines). A value holds `Brace`, `Quote`, `Number`, `MacroRef`, `Concat` (`#`),
 * and inside braces or quotes `TexCommand` and `Math`.
 */

import { defineLanguageFacet, foldNodeProp, Language, languageDataProp } from '@codemirror/language';
import { NodeSet, NodeType, Parser, Tree, type Input, type PartialParse, type TreeFragment } from '@lezer/common';
import { styleTags, Tag, tags as t } from '@lezer/highlight';
import { scanBlock, type BibBlock, type BibField, type BibValue, type Span } from './scan.ts';

// ---------------------------------------------------------------- node types

const NAMES = [
  'BibFile', 'Entry', 'StringDef', 'Preamble', 'CommentBlock', 'Comment', 'EntryType', 'Key', 'Field', 'FieldName', 'StringName',
  'Value', 'ProseValue', 'Brace', 'Paren', 'Quote', 'Number', 'MacroRef', 'Concat', 'Equals', 'Comma', 'TexCommand', 'Math',
] as const;
type NodeName = (typeof NAMES)[number];
const ID = Object.fromEntries(NAMES.map((n, i) => [n, i + 1])) as Record<NodeName, number>;

/** Tags of their own, for the stable classes tests and the help pictures read (`bibClasses`). */
export const bibTags = {
  value: Tag.define(),
  math: Tag.define(t.string),
};

const BLOCK_FOLD = (node: { from: number; to: number }): { from: number; to: number } => ({ from: node.from, to: node.to });

/** Fields whose value is running text, checked for spelling; the rest (names, keys, numbers, addresses) are not. */
export const PROSE_FIELDS: ReadonlySet<string> = new Set([
  'title', 'subtitle', 'titleaddon', 'booktitle', 'booksubtitle', 'maintitle', 'mainsubtitle', 'journal', 'journaltitle', 'journalsubtitle',
  'eventtitle', 'origtitle', 'series', 'abstract', 'note', 'annote', 'annotation', 'addendum', 'howpublished', 'publisher', 'organization',
  'institution', 'school', 'type', 'edition', 'chapter',
]);

/**
 * The language's data, on the top node as CodeMirror looks for it: `%` comments (Toggle
 * Comment); `{`, `[`, `$` close themselves as in LaTeX, and `"`, a value's other delimiter.
 */
const languageData = defineLanguageFacet({ commentTokens: { line: '%' }, closeBrackets: { brackets: ['{', '[', '$', '"'] } });

const nodeTypes = [
  NodeType.none,
  ...NAMES.map((name, i) => NodeType.define({ id: i + 1, name, top: name === 'BibFile', props: name === 'BibFile' ? [[languageDataProp, languageData]] : [] })),
];

const highlighting = styleTags({
  EntryType: t.keyword,
  Key: t.labelName,
  FieldName: t.propertyName,
  StringName: t.definition(t.variableName),
  MacroRef: t.variableName,
  Number: t.number,
  'Value ProseValue': bibTags.value,
  Brace: t.brace,
  Paren: t.paren,
  Quote: t.punctuation,
  Concat: t.operator,
  Equals: t.definitionOperator,
  Comma: t.separator,
  Comment: t.lineComment,
  CommentBlock: t.blockComment,
  TexCommand: t.escape,
  Math: bibTags.math,
});

export const bibNodeSet = new NodeSet(nodeTypes).extend(highlighting, foldNodeProp.add({
  Entry: BLOCK_FOLD, StringDef: BLOCK_FOLD, Preamble: BLOCK_FOLD, CommentBlock: BLOCK_FOLD,
}));
const types = bibNodeSet.types;

// ---------------------------------------------------------------- a block as a tree

/** A postfix buffer of nodes, positions relative to `base` (Lezer's `Tree.build` format). */
class Buffer {
  readonly data: number[] = [];
  readonly base: number;
  constructor(base: number) {
    this.base = base;
  }
  leaf(type: number, from: number, to: number): void {
    if (to > from) this.data.push(type, from - this.base, to - this.base, 4);
  }
  mark(): number {
    return this.data.length;
  }
  node(type: number, from: number, to: number, mark: number): void {
    this.data.push(type, from - this.base, to - this.base, this.data.length - mark + 4);
  }
}

const INNER = /\\(?:[A-Za-z@]+\*?|[^A-Za-z@\s])|[{}]|\$\$?/g;

/** The inside of a braced or quoted part: TeX commands, braces, mathematics. */
function innerTokens(buf: Buffer, text: string, from: number): void {
  INNER.lastIndex = 0;
  for (let m = INNER.exec(text); m !== null; m = INNER.exec(text)) {
    const s = m[0];
    const at = from + m.index;
    if (s === '{' || s === '}') buf.leaf(ID.Brace, at, at + 1);
    else if (s[0] === '$') {
      const end = text.indexOf(s, m.index + s.length);
      const stop = end < 0 ? text.length : end + s.length;
      buf.leaf(ID.Math, at, from + stop);
      INNER.lastIndex = stop;
    } else buf.leaf(ID.TexCommand, at, at + s.length);
  }
}

function valueNode(buf: Buffer, v: BibValue, prose: boolean, text: string, base: number): void {
  const mark = buf.mark();
  let prev = -1;
  for (const p of v.parts) {
    if (prev >= 0) {
      const hash = text.indexOf('#', prev - base);
      if (hash >= 0 && hash + base < p.from) buf.leaf(ID.Concat, hash + base, hash + base + 1);
    }
    if (p.kind === 'braced' || p.kind === 'quoted') {
      const delim = p.kind === 'braced' ? ID.Brace : ID.Quote;
      buf.leaf(delim, p.from, p.from + 1);
      innerTokens(buf, p.inner, p.from + 1);
      const closed = text.charCodeAt(p.to - 1 - base) === (p.kind === 'braced' ? 125 : 34) && p.to - p.from >= 2;
      if (closed) buf.leaf(delim, p.to - 1, p.to);
    } else buf.leaf(p.kind === 'number' ? ID.Number : ID.MacroRef, p.from, p.to);
    prev = p.to;
  }
  // a dangling `#`
  if (prev >= 0 && v.to > prev) {
    const hash = text.indexOf('#', prev - base);
    if (hash >= 0 && hash + base < v.to) buf.leaf(ID.Concat, hash + base, hash + base + 1);
  }
  buf.node(prose ? ID.ProseValue : ID.Value, v.from, v.to, mark);
}

function fieldNode(buf: Buffer, f: BibField, nameType: number, text: string, base: number): void {
  const mark = buf.mark();
  buf.leaf(nameType, f.nameFrom, f.nameTo);
  if (f.eq >= 0) buf.leaf(ID.Equals, f.eq, f.eq + 1);
  if (f.value) valueNode(buf, f.value, nameType === ID.FieldName && PROSE_FIELDS.has(f.name.toLowerCase()), text, base);
  buf.node(ID.Field, f.from, f.to, mark);
  if (f.comma >= 0) buf.leaf(ID.Comma, f.comma, f.comma + 1);
}

/** A block as a tree of its own, positions from its start. `text` holds the block at offset `base`. */
export function blockTree(block: BibBlock, text: string, base: number): Tree {
  const buf = new Buffer(block.from);
  let top: number;
  if (block.kind === 'text') top = ID.Comment;
  else if (block.kind === 'comment') top = ID.CommentBlock;
  else {
    top = block.kind === 'entry' ? ID.Entry : block.kind === 'string' ? ID.StringDef : ID.Preamble;
    const delim = block.open === '{' ? ID.Brace : ID.Paren;
    buf.leaf(ID.EntryType, block.from, block.typeTo);
    buf.leaf(delim, block.openAt, block.openAt + 1);
    if (block.kind === 'entry') {
      buf.leaf(ID.Key, block.keyFrom, block.keyTo);
      if (block.keyComma >= 0) buf.leaf(ID.Comma, block.keyComma, block.keyComma + 1);
    }
    if (block.kind === 'preamble') {
      if (block.value) valueNode(buf, block.value, false, text, base);
    } else {
      // fields and `%` lines, in order
      const nameType = block.kind === 'string' ? ID.StringName : ID.FieldName;
      const comments: Span[] = block.comments;
      let c = 0;
      for (const f of block.fields) {
        while (c < comments.length && comments[c]!.from < f.from) buf.leaf(ID.Comment, comments[c]!.from, comments[c++]!.to);
        fieldNode(buf, f, nameType, text, base);
      }
      while (c < comments.length) buf.leaf(ID.Comment, comments[c]!.from, comments[c++]!.to);
    }
    if (block.closeAt >= 0) buf.leaf(delim, block.closeAt, block.closeAt + 1);
  }
  return Tree.build({ buffer: buf.data, nodeSet: bibNodeSet, topID: top, length: block.to - block.from, maxBufferLength: 1024 });
}

// ---------------------------------------------------------------- the incremental parser

/** One block's scan as the parser keeps it: its tree, its place, and the stretch its scan read. */
interface Tile {
  /** Null for blank space at the end. */
  tree: Tree | null;
  /** Where the block's node starts. */
  from: number;
  /** Where its scan started and where the next one starts. */
  start: number;
  end: number;
  readTo: number;
}

/** The tiles behind each tree this parser made, for reuse after an edit. */
const tilesOf = new WeakMap<Tree, Tile[]>();

const CHUNK = 32;
const TILES_PER_SLICE = 400;
const FIRST_WINDOW = 8192;

/** Children in anonymous groups of `CHUNK`, and groups of groups, so that no node has thousands of children. */
function balanced(trees: Tree[], positions: number[]): { children: Tree[]; positions: number[] } {
  let kids = trees;
  let pos = positions;
  while (kids.length > CHUNK) {
    const nk: Tree[] = [];
    const np: number[] = [];
    for (let i = 0; i < kids.length; i += CHUNK) {
      const from = pos[i]!;
      const last = Math.min(i + CHUNK, kids.length) - 1;
      const to = pos[last]! + kids[last]!.length;
      nk.push(new Tree(NodeType.none, kids.slice(i, last + 1), pos.slice(i, last + 1).map((p) => p - from), to - from));
      np.push(from);
    }
    kids = nk;
    pos = np;
  }
  return { children: kids, positions: pos };
}

class BibParse implements PartialParse {
  #pos = 0;
  #stopped: number | null = null;
  readonly #tiles: Tile[] = [];
  readonly #input: Input;
  readonly #length: number;
  /** Fragments with tiles to reuse, in order; `#frag` the first that may still serve. */
  readonly #fragments: Array<{ f: TreeFragment; tiles: Tile[] }>;
  #frag = 0;

  constructor(input: Input, fragments: readonly TreeFragment[]) {
    this.#input = input;
    this.#length = input.length;
    this.#fragments = fragments.flatMap((f) => {
      const tiles = tilesOf.get(f.tree);
      return tiles ? [{ f, tiles }] : [];
    });
  }

  get parsedPos(): number {
    return this.#pos;
  }

  get stoppedAt(): number | null {
    return this.#stopped;
  }

  stopAt(pos: number): void {
    this.#stopped = pos;
  }

  advance(): Tree | null {
    const end = this.#stopped ?? this.#length;
    for (let n = 0; n < TILES_PER_SLICE; n++) {
      if (this.#pos >= this.#length || this.#pos >= end) return this.#finish();
      const tile = this.#reuse(this.#pos) ?? this.#scan(this.#pos);
      this.#tiles.push(tile);
      this.#pos = tile.end;
    }
    return null;
  }

  /** An old tile that starts here and whose text no edit touched, moved to its new place. */
  #reuse(pos: number): Tile | null {
    while (this.#frag < this.#fragments.length && this.#fragments[this.#frag]!.f.to <= pos) this.#frag++;
    const entry = this.#fragments[this.#frag];
    if (!entry || entry.f.from > pos) return null;
    const { f, tiles } = entry;
    const old = pos + f.offset;
    let lo = 0;
    let hi = tiles.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const s = tiles[mid]!.start;
      if (s < old) lo = mid + 1;
      else if (s > old) hi = mid - 1;
      else {
        const tile = tiles[mid]!;
        if (tile.readTo - f.offset > f.to) return null;
        const d = -f.offset;
        return { tree: tile.tree, from: tile.from + d, start: tile.start + d, end: tile.end + d, readTo: tile.readTo + d };
      }
    }
    return null;
  }

  /** Scan the block at `pos`, reading as much text as it needs. */
  #scan(pos: number): Tile {
    let size = FIRST_WINDOW;
    for (;;) {
      const to = Math.min(this.#length, pos + size);
      const text = this.#input.read(pos, to);
      const r = scanBlock(text, 0, pos);
      if (r.readTo < to || to >= this.#length) {
        return { tree: r.block ? blockTree(r.block, text, pos) : null, from: r.block?.from ?? r.end, start: pos, end: Math.max(r.end, pos + 1), readTo: Math.min(r.readTo, this.#length) };
      }
      size *= 4;
    }
  }

  #finish(): Tree {
    const trees: Tree[] = [];
    const positions: number[] = [];
    for (const tile of this.#tiles) {
      if (tile.tree) {
        trees.push(tile.tree);
        positions.push(tile.from);
      }
    }
    const length = this.#pos >= this.#length ? this.#length : this.#pos;
    const { children, positions: pos } = balanced(trees, positions);
    const tree = new Tree(types[ID.BibFile]!, children, pos, length);
    tilesOf.set(tree, this.#tiles);
    return tree;
  }
}

class BibParser extends Parser {
  createParse(input: Input, fragments: readonly TreeFragment[]): PartialParse {
    return new BibParse(input, fragments);
  }
}

/** The parser alone (tests compare its incremental trees with fresh ones). */
export const bibParser: Parser = new BibParser();

/** The BibTeX language: the scanner's tree, `%` comments. */
export const bibLanguage = new Language(languageData, bibParser, [], 'bibtex');
