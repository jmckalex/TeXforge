/**
 * Where the user's cursor and selection and the held places are after the side bar changes a file,
 * for what the measure in ai-changes.test.ts leaves out. What is right is known from how each
 * sample is made, never taken from the comparison. A document is made of atoms with numbers
 * (words, commands, marks, blanks), grouped into sentences, table rows and BibTeX fields, and it
 * is changed by operations on the atoms. A place in front of a word that stays is in front of it
 * afterwards; one behind a word or a sentence stays behind it, in front of what is added there,
 * but goes behind a footnote added by itself (with more added behind the footnote, either is
 * right; a word that gets an ending and a footnote at once may keep the cursor before both); a
 * selection keeps its atoms. Each sample is changed
 * by edit_buffer, and by replace_selection on a selection and insert_at_cursor at a cursor, on the
 * real editor pane, some in files with CRLF line ends or a byte order mark. (As in
 * ai-changes.test.ts, Node has no document, so the view is stood in for.)
 */

import { undo } from '@codemirror/commands';
import { EditorSelection } from '@codemirror/state';
import type { FilesChanged, View } from '@texforge/protocol';
import { describe, expect, it, vi } from 'vitest';

import { applyByteEdits } from '../../editor/src/adapter.ts';
import { encodeText, type TextFormat } from '../../editor/src/bytes.ts';
import { TexEditorPane } from '../../editor/src/pane.ts';
import { insertPlace, ownRequest, type OwnHost, type OwnRequest } from '../src/renderer/ai/own-edits.ts';
import type { LiveOp } from '../src/shared/assistant-api.ts';

vi.mock('@codemirror/view', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@codemirror/view')>();
  type State = import('@codemirror/state').EditorState;
  type Tr = import('@codemirror/state').Transaction;
  type Spec = import('@codemirror/state').TransactionSpec;
  function FakeView(config: { state: State; dispatchTransactions(trs: readonly Tr[], view: unknown): void }) {
    const part = () => ({ dataset: {}, setAttribute() {} });
    const view = {
      state: config.state,
      contentDOM: part(),
      dom: part(),
      scrollDOM: { getBoundingClientRect: () => ({ top: 0 }) },
      documentTop: 0,
      root: { activeElement: null },
      update(trs: readonly Tr[]) {
        view.state = trs.at(-1)?.state ?? view.state;
      },
      setState(state: State) {
        view.state = state;
      },
      dispatch(...specs: Array<Tr | Spec>) {
        const made = specs.length === 1 && 'startState' in specs[0]! ? [specs[0] as Tr] : [view.state.update(...(specs as Spec[]))];
        config.dispatchTransactions(made, view);
      },
      lineBlockAtHeight: () => ({ from: 0, top: 0 }),
      scrollSnapshot: () => actual.EditorView.scrollIntoView(0),
      focus() {},
      destroy() {},
    };
    return view;
  }
  Object.setPrototypeOf(FakeView, actual.EditorView);
  return { ...actual, EditorView: FakeView };
});

function element(): HTMLElement {
  const doc = { createElement: () => element(), activeElement: null, defaultView: null };
  return {
    ownerDocument: doc, className: '', textContent: '', title: '', hidden: false, value: '', tabIndex: 0, id: '', label: '', dataset: {},
    offsetLeft: 0, offsetWidth: 0, scrollLeft: 0, scrollWidth: 0, clientWidth: 0,
    append() {}, replaceChildren() {}, setAttribute() {}, removeAttribute() {}, addEventListener() {}, contains: () => false, focus() {}, remove() {},
    attachShadow: () => element(),
  } as unknown as HTMLElement;
}

// ---------------------------------------------------------------- the documents

/** A fixed sequence of numbers below `n` (Park and Miller). */
function numbers(seed: number): (n: number) => number {
  let s = seed;
  return (n) => (s = (s * 48271) % 2147483647) % n;
}

interface Atom {
  id: number;
  text: string;
  /** A word that stands nowhere else: places are looked at beside it. */
  own?: boolean;
  /** The sentence, table row or BibTeX field it is part of. */
  unit?: number;
}
type Kind = 'paragraph' | 'list' | 'table' | 'math' | 'entry';
interface Block {
  kind: Kind;
  atoms: Atom[];
}
type Doc = Block[];
type Language = 'en' | 'ko';

/** Words as real prose has them: some again and again. */
const WORDS: Record<Language, { common: string[]; content: string[]; openings: string[][] }> = {
  en: {
    common: 'the of and a in to we that is was with for'.split(' '),
    content: 'trust apology study breach donor model effect'.split(' '),
    openings: [['We'], ['We', 'measured'], ['The', 'results'], ['This', 'study'], []],
  },
  ko: {
    common: '또한 그리고 이를 통해 더 잘'.split(' '),
    content: '신뢰 사과 연구 결과 척도 효과'.split(' '),
    openings: [['우리는'], ['본', '연구는'], ['또한'], ['우리는', '또한'], []],
  },
};
/** The particles a Korean word takes. */
const PARTICLES = '은 는 이 가 을 를 에 의 도'.split(' ');

function maker(random: (n: number) => number, language: Language) {
  let last = 0;
  const pick = <T>(list: readonly T[]): T => list[random(list.length)]!;
  const atom = (text: string, more: Partial<Atom> = {}): Atom => ({ id: ++last, text, ...more });
  const words = WORDS[language];
  const own = (unit?: number): Atom => atom(`${pick(words.content)}${last}${language === 'ko' ? pick(PARTICLES) : ''}`, { own: true, unit });

  /** A sentence: it ends in a word of its own, so that no two end alike. */
  function sentence(unit = ++last): Atom[] {
    const parts = pick(words.openings).map((text) => atom(text, { unit }));
    for (let n = 1 + random(6); n > 0; n--) {
      const roll = random(16);
      if (roll === 0) parts.push(atom(`\\cite{k${last}}`, { own: true, unit }));
      else if (roll === 1) parts.push(atom(`$x_{${last}}$`, { own: true, unit }));
      else if (roll === 2) parts.push(atom(`\\textbf{w${last}}`, { own: true, unit }));
      else if (roll < 8) parts.push(atom(pick(words.common), { unit }));
      else if (roll < 11) parts.push(atom(pick(words.content), { unit }));
      else parts.push(own(unit));
    }
    parts.push(own(unit));
    // (an English sentence begins with a capital)
    if (language === 'en') parts[0] = { ...parts[0]!, text: parts[0]!.text.replace(/^[a-z]/, (c) => c.toUpperCase()) };
    const out: Atom[] = [];
    for (const [i, part] of parts.entries()) out.push(...(i ? [atom(random(12) === 0 ? ', ' : random(14) === 0 ? '\n' : ' ', { unit })] : []), part);
    return [...out, atom(random(12) === 0 ? '?' : '.', { unit })];
  }
  const item = (): Atom[] => [atom('  '), atom('\\item'), atom(' '), ...sentence(), atom('\n')];
  const row = (): Atom[] => {
    const unit = ++last;
    const cell = (text: string, more: Partial<Atom> = {}): Atom => atom(text, { unit, ...more });
    return [own(unit), cell(' & '), cell(pick(['0.00', '1.25', '.041'])), cell(' & '), cell(`${random(9)}.${last}`, { own: true }), cell(' '), cell('\\\\'), atom('\n')];
  };
  const field = (name: string, value: (unit: number) => Atom[]): Atom[] => {
    const unit = ++last;
    return [atom('  '), atom(name, { unit }), atom(' = {', { unit }), ...value(unit), atom('},', { unit }), atom('\n')];
  };
  const names = (unit: number): Atom[] => [own(unit), atom(' and ', { unit }), own(unit)];
  const title = (unit: number): Atom[] => [own(unit), atom(' ', { unit }), atom(pick(words.common), { unit }), atom(' ', { unit }), own(unit)];

  function block(kind: Kind): Block {
    if (kind === 'paragraph') {
      const gap = random(3) === 0 ? '\n' : ' ';
      return { kind, atoms: Array.from({ length: 1 + random(4) }, () => sentence()).flatMap((s, i) => (i ? [atom(gap), ...s] : s)) };
    }
    if (kind === 'list') return { kind, atoms: [atom('\\begin{itemize}'), atom('\n'), ...Array.from({ length: 2 + random(3) }, item).flat(), atom('\\end{itemize}')] };
    if (kind === 'table') return { kind, atoms: [atom('\\begin{tabular}{lcc}'), atom('\n'), atom('\\toprule'), atom('\n'), ...Array.from({ length: 2 + random(4) }, row).flat(), atom('\\bottomrule'), atom('\n'), atom('\\end{tabular}')] };
    if (kind === 'math') return { kind, atoms: [atom('\\begin{equation}'), atom('\n'), atom('  '), atom(`y_{${last}}`, { own: true }), atom(' = '), atom('\\beta_0'), atom(' + '), atom('\\beta_1'), atom(' '), atom(`x_{${last}}`, { own: true }), atom('\n'), atom('\\end{equation}')] };
    return { kind, atoms: [atom('@article{'), atom(`key${last}`, { own: true }), atom(','), atom('\n'), ...field('author', names), ...field('title', title), ...field('year', (unit) => [atom(pick(['2019', '2020', '2021']), { unit })]), atom('}')] };
  }
  const next = (): number => ++last;
  return { atom, own, sentence, item, row, field, title, block, pick, next };
}

// ---------------------------------------------------------------- what a model does to them

/** Where the sentences of a block are, as ranges of its atoms. */
function units(b: Block): Array<{ unit: number; from: number; to: number }> {
  const out: Array<{ unit: number; from: number; to: number }> = [];
  b.atoms.forEach((a, i) => {
    if (a.unit === undefined) return;
    const last = out[out.length - 1];
    if (last?.unit === a.unit) last.to = i + 1;
    else out.push({ unit: a.unit, from: i, to: i + 1 });
  });
  return out;
}
const isWord = (a: Atom): boolean => /^[\p{L}\p{N}\\$]/u.test(a.text) && !a.text.startsWith('\\\\') && !a.text.startsWith('\\item') && !a.text.startsWith('\\footnote');

/** One operation on `doc`; its name, or null if the document offers no place for it. */
function change(doc: Doc, m: ReturnType<typeof maker>, random: (n: number) => number, language: Language): string | null {
  const { atom, own, pick } = m;
  if (doc.every((b) => b.kind === 'entry')) return changeEntries(doc, m, random);
  const prose = doc.filter((b) => b.kind === 'paragraph' || b.kind === 'list');
  const paragraphs = doc.filter((b) => b.kind === 'paragraph' && units(b).length > 0);
  const what = random(20);
  if (what <= 5) {
    // the words of a sentence
    const b = prose.length ? pick(prose) : undefined;
    const found = b?.atoms.map((a, i) => (a.own && a.unit !== undefined ? i : -1)).filter((i) => i >= 0) ?? [];
    if (!b || found.length === 0) return null;
    const i = pick(found);
    const { text, unit } = b.atoms[i]!;
    if (what === 0) {
      b.atoms.splice(i, 0, own(unit), atom(' ', { unit }));
      return 'word added';
    }
    if (what === 1) {
      b.atoms.splice(i + 1, 0, atom(' ', { unit }), atom(pick(WORDS[language].common), { unit }), atom(' ', { unit }), own(unit));
      return 'phrase added behind a word';
    }
    if (what === 2) {
      // (not a sentence's first or last word, which tell it from the others)
      const s = units(b).find((u) => u.unit === unit)!;
      if (i === s.from || i >= s.to - 2 || !/^[\s,]+$/.test(b.atoms[i - 1]!.text)) return null;
      b.atoms.splice(i - 1, 2);
      return 'word removed';
    }
    if (what === 3) {
      b.atoms[i] = own(unit);
      return 'word replaced';
    }
    if (/^[\\$]/.test(text)) {
      if (!text.startsWith('\\cite{')) return null;
      b.atoms[i] = { ...b.atoms[i]!, text: text.replace('\\cite{', '\\citep{') };
      return 'citation command changed';
    }
    const changed = language === 'ko' ? text.slice(0, -1) + pick(PARTICLES.filter((p) => p !== text.slice(-1))) : what === 4 ? `${text}${pick(['s', 'ed'])}` : text[0]! + text[2]! + text[1]! + text.slice(3);
    b.atoms[i] = { ...b.atoms[i]!, text: changed };
    return language === 'ko' ? 'particle changed' : 'word changed in place';
  }
  const b = paragraphs.length ? pick(paragraphs) : undefined;
  const found = b ? units(b) : [];
  const s = found.length ? found[random(found.length)]! : undefined;
  if (what <= 10) {
    if (!b || !s) return null;
    const gap = b.atoms.find((a) => a.unit === undefined && a.text.trim() === '')?.text ?? ' ';
    if (what === 6) {
      if (random(2)) b.atoms.splice(s.to, 0, atom(gap), ...m.sentence());
      else b.atoms.splice(s.from, 0, ...m.sentence(), atom(gap));
      return 'sentence added';
    }
    if (what === 7) {
      if (found.length < 2) return null;
      const k = found.indexOf(s);
      if (k === 0) b.atoms.splice(s.from, found[1]!.from - s.from);
      else b.atoms.splice(found[k - 1]!.to, s.to - found[k - 1]!.to);
      return 'sentence removed';
    }
    if (what === 8) {
      b.atoms.splice(s.from, s.to - s.from, ...m.sentence());
      return 'sentence written anew';
    }
    // a word of a sentence changed, and a sentence added beside it
    const words = b.atoms.slice(s.from, s.to).map((a, i) => (a.own && !/^[\\$]/.test(a.text) ? s.from + i : -1)).filter((i) => i >= 0);
    if (words.length === 0) return null;
    const i = what === 9 ? words[words.length - 1]! : pick(words);
    const { text, unit } = b.atoms[i]!;
    b.atoms[i] = random(2) ? own(unit) : { ...b.atoms[i]!, text: language === 'ko' ? text.slice(0, -1) + pick(PARTICLES.filter((p) => p !== text.slice(-1))) : `${text}s` };
    if (what === 9 || random(2)) b.atoms.splice(s.to, 0, atom(gap), ...m.sentence());
    else b.atoms.splice(s.from, 0, ...m.sentence(), atom(gap));
    return 'word changed beside an added sentence';
  }
  if (what === 11) {
    // behind a sentence, or behind a word of it
    if (!b || !s) return null;
    const words = b.atoms.slice(s.from, s.to).map((a, i) => (a.own ? s.from + i + 1 : -1)).filter((i) => i >= 0);
    const at = random(2) || words.length === 0 ? s.to : pick(words);
    b.atoms.splice(at, 0, atom(`\\footnote{Note ${m.next()}.}`, at < s.to ? { unit: s.unit } : {}));
    return 'footnote added';
  }
  if (what === 12) {
    // a sentence that begins its line
    if (!b || !s || (s.from > 0 && !b.atoms[s.from - 1]!.text.endsWith('\n'))) return null;
    if (b.atoms.slice(s.from, s.to).some((a) => a.text.includes('\n'))) return null;
    if (random(2)) b.atoms.splice(s.from, 0, atom('% '));
    else b.atoms.splice(s.from, 0, atom(`% todo ${m.next()}`), atom('\n'));
    return 'comment';
  }
  if (what === 13) {
    doc.splice(random(doc.length + 1), 0, m.block('paragraph'));
    return 'paragraph added';
  }
  if (what === 14) {
    if (!b || found.length < 2) return null;
    const k = 1 + random(found.length - 1);
    const tail = b.atoms.splice(found[k]!.from);
    b.atoms.pop();
    doc.splice(doc.indexOf(b) + 1, 0, { kind: 'paragraph', atoms: tail });
    return 'paragraph split';
  }
  if (what === 15) {
    const i = doc.findIndex((x, i) => x.kind === 'paragraph' && doc[i + 1]?.kind === 'paragraph');
    if (i < 0) return null;
    doc[i] = { kind: 'paragraph', atoms: [...doc[i]!.atoms, atom(' '), ...doc[i + 1]!.atoms] };
    doc.splice(i + 1, 1);
    return 'paragraphs joined';
  }
  if (what === 16) {
    if (!b || b.atoms[0]!.text.startsWith('\\begin')) return null;
    const name = pick(['quote', 'abstract', 'center']);
    b.atoms.unshift(atom(`\\begin{${name}}`), atom('\n'));
    b.atoms.push(atom('\n'), atom(`\\end{${name}}`));
    return 'put into an environment';
  }
  if (what === 17) {
    const list = doc.find((x) => x.kind === 'list');
    if (!list) return null;
    const starts = list.atoms.map((a, i) => (a.text === '\\item' ? i - 1 : -1)).filter((i) => i >= 0);
    const k = random(starts.length);
    const end = starts[k + 1] ?? list.atoms.length - 1;
    if (random(2) || starts.length < 2) {
      list.atoms.splice(random(2) ? starts[k]! : end, 0, ...m.item());
      return 'item added';
    }
    list.atoms.splice(starts[k]!, end - starts[k]!);
    return 'item removed';
  }
  if (what === 18) {
    const table = doc.find((x) => x.kind === 'table');
    if (!table) return null;
    const rows = units(table);
    const r = pick(rows);
    const roll = random(3);
    if (roll === 0) {
      table.atoms.splice(random(2) ? r.from : r.to + 1, 0, ...m.row());
      return 'row added';
    }
    if (roll === 1) {
      if (rows.length < 2) return null;
      table.atoms.splice(r.from, r.to - r.from + 1);
      return 'row removed';
    }
    const k = r.from + (random(2) ? 2 : 4);
    table.atoms[k] = { id: m.next(), text: k === r.from + 4 ? `3.${m.next()}` : pick(['3.10', '0.12', '.999']), own: k === r.from + 4, unit: r.unit };
    return 'cell changed';
  }
  const math = doc.find((x) => x.kind === 'math');
  if (!math) {
    doc.splice(random(doc.length + 1), 0, m.block('math'));
    return 'equation added';
  }
  const end = math.atoms.findIndex((a) => a.text === '\\end{equation}');
  if (random(2)) {
    math.atoms.splice(end - 1, 0, atom(' + '), atom('\\beta_2'), atom(' '), own());
    return 'term added';
  }
  const symbols = math.atoms.map((a, i) => (a.own ? i : -1)).filter((i) => i >= 0);
  math.atoms[pick(symbols)] = atom(`z_{${m.next()}}`, { own: true });
  return 'symbol replaced';
}

function changeEntries(doc: Doc, m: ReturnType<typeof maker>, random: (n: number) => number): string | null {
  const { atom, own, pick } = m;
  const k = random(doc.length);
  const b = doc[k]!;
  const what = random(7);
  if (what === 0) {
    b.atoms.splice(b.atoms.length - 1, 0, ...m.field(pick(['doi', 'journal', 'volume']), (unit) => [own(unit)]));
    return 'field added';
  }
  if (what === 1 || what === 2) {
    doc.splice(what === 1 ? k : k + 1, 0, m.block('entry'));
    return 'entry added';
  }
  if (what === 3) {
    if (doc.length < 2) return null;
    doc.splice(k, 1);
    return 'entry removed';
  }
  if (what === 4) {
    const year = b.atoms.findIndex((a) => /^20\d\d$/.test(a.text));
    b.atoms[year] = atom(pick(['2022', '2023']), { unit: b.atoms[year]!.unit });
    return 'year changed';
  }
  const words = b.atoms.map((a, i) => (a.own && a.unit !== undefined ? i : -1)).filter((i) => i >= 0);
  const i = pick(words);
  b.atoms[i] = what === 5 ? own(b.atoms[i]!.unit) : { ...b.atoms[i]!, text: `${b.atoms[i]!.text}s` };
  return 'word of a field changed';
}

// ---------------------------------------------------------------- what is right

/** A place in the old text: a cursor, or a selection, with every [anchor, head] that is right afterwards. */
interface Place {
  what: 'before a word' | 'behind a word' | 'behind a sentence' | 'word selected' | 'sentence selected';
  anchor: number;
  head: number;
  right: string[];
}

interface Sample {
  was: string;
  now: string;
  /** What edit_file replaces, where, and by what. */
  at: number;
  oldText: string;
  newText: string;
  done: string[];
  places: Place[];
}

/** The text of a document, and where each of its atoms stands. */
function render(doc: Doc) {
  let text = '';
  const at = new Map<number, { from: number; to: number; atom: Atom }>();
  for (const [i, b] of doc.entries()) {
    if (i) text += '\n\n';
    for (const atom of b.atoms) {
      at.set(atom.id, { from: text.length, to: text.length + atom.text.length, atom });
      text += atom.text;
    }
  }
  return { text: `${text}\n`, at };
}

/** The pieces of a document as they are compared here: its atoms, and the breaks between blocks. */
const pieces = (doc: Doc): Array<[string, string]> => doc.flatMap((b, i) => [...(i ? [[`break ${b.atoms[0]!.id}`, '\n\n'] as [string, string]] : []), ...b.atoms.map((a): [string, string] => [String(a.id), a.text])]);

/** A sample made with `seed`; null if the operations changed nothing that can be asked for. */
function sample(seed: number): Sample | null {
  const random = numbers(seed);
  for (let i = 0; i < 8; i++) random(2);
  const language: Language = random(10) < 3 ? 'ko' : 'en';
  const m = maker(random, language);
  const bib = random(10) === 0;
  const old: Doc = Array.from({ length: (bib ? 1 : 2) + random(3) }, () => m.block(bib ? 'entry' : m.pick(['paragraph', 'paragraph', 'paragraph', 'paragraph', 'list', 'table', 'math'] as const)));
  const doc: Doc = old.map((b) => ({ kind: b.kind, atoms: b.atoms.map((a) => ({ ...a })) }));
  const done: string[] = [];
  for (let n = 1 + random(3); n > 0; n--) {
    const name = change(doc, m, random, language);
    if (name !== null) done.push(name);
  }
  const [a, b] = [render(old), render(doc)];
  const [was, now] = [a.text, b.text];
  if (was === now) return null;

  // old_text: from one atom to another, of the atoms that differ or more: also from inside a
  // sentence, or to inside one
  const [p, q] = [pieces(old), pieces(doc)];
  const same = (x: [string, string], y: [string, string]): boolean => x[0] === y[0] && x[1] === y[1];
  let lead = 0;
  while (lead < p.length && lead < q.length && same(p[lead]!, q[lead]!)) lead++;
  let trail = 0;
  while (trail < Math.min(p.length, q.length) - lead && same(p[p.length - 1 - trail]!, q[q.length - 1 - trail]!)) trail++;
  const length = (list: Array<[string, string]>): number => list.reduce((n, x) => n + x[1].length, 0);
  const head = Math.min(length(p.slice(0, lead)), was.length, now.length);
  const tail = Math.min(trail ? length(p.slice(p.length - trail)) + 1 : 0, was.length - head, now.length - head);
  const bounds = [...new Set([0, ...[...a.at.values()].flatMap((v) => [v.from, v.to]), was.length])].sort((x, y) => x - y);
  let i = bounds.findLastIndex((x) => x <= head);
  let j = bounds.findIndex((x) => x >= was.length - tail);
  i = Math.max(0, i - (random(2) ? random(9) : 0));
  j = Math.min(bounds.length - 1, j + (random(2) ? random(9) : 0));
  let [oldText, newText] = ['', ''];
  for (;;) {
    oldText = was.slice(bounds[i], bounds[j]);
    newText = now.slice(bounds[i], now.length - (was.length - bounds[j]!));
    // what edit_file asks: there once, and no two lines joined
    const once = oldText !== '' && was.indexOf(oldText) === was.lastIndexOf(oldText);
    const front = newText === '' ? oldText.startsWith('\n') && oldText.endsWith('\n') : oldText.startsWith('\n') && !newText.startsWith('\n');
    const back = newText !== '' && oldText.endsWith('\n') && !newText.endsWith('\n');
    if (once && !front && !back) break;
    if (i === 0 && j === bounds.length - 1) return null;
    if (i > 0 && (front || !once)) i--;
    else if (j < bounds.length - 1) j++;
    else i--;
  }
  if (oldText === newText) return null;

  // the atoms that stay, and the places at them
  const places: Place[] = [];
  const place = (what: Place['what'], anchor: number, head: number, ...right: Array<[number, number]>): void => {
    // a selection now and then from its end to its start
    const back = anchor !== head && random(3) === 0;
    places.push({ what, anchor: back ? head : anchor, head: back ? anchor : head, right: right.map(([from, to]) => (back ? `${to}-${from}` : `${from}-${to}`)) });
  };
  const order = [old, doc].map((d) => d.flatMap((x) => x.atoms.map((y) => y.id)));
  /**
   * Where a cursor behind atom `id` belongs: behind the atom; behind a footnote that is put in
   * right there by itself (rule 11); either, where more is put in behind such a footnote.
   */
  const behind = (id: number): number[] => {
    const k = order[1]!.indexOf(id);
    const next = order[1]![k + 1];
    const own = b.at.get(id)!.to;
    if (next === undefined || a.at.has(next) || !b.at.get(next)!.atom.text.startsWith('\\footnote')) return [own];
    const after = order[1]![k + 2];
    return after === order[0]![order[0]!.indexOf(id) + 1] ? [b.at.get(next)!.to] : [own, b.at.get(next)!.to];
  };
  for (const [id, { from, to, atom }] of a.at) {
    const there = b.at.get(id);
    if (!atom.own || !there) continue;
    // (a word that got an ending: the cursor behind it may stay in front of the ending, also with
    // a footnote put in there, since what is put in is then not a footnote alone)
    const ends = there.atom.text === atom.text ? [there.to] : [there.to, Math.min(there.to, there.from + atom.text.length)];
    const note = behind(id);
    place('before a word', from, from, [there.from, there.from]);
    place('behind a word', to, to, ...[...new Set([...note, ...ends.slice(1), ...(note.includes(there.to) ? ends : [])])].map((x): [number, number] => [x, x]));
    place('word selected', from, to, ...ends.map((x): [number, number] => [there.from, x]));
  }
  const whole = (d: Doc) => new Map(d.flatMap((x) => units(x).map((u) => [u.unit, x.atoms.slice(u.from, u.to)] as const)));
  const [before, after] = [whole(old), whole(doc)];
  for (const [unit, atoms] of before) {
    const there = after.get(unit);
    // a sentence that stays: it begins and ends with the same atoms, and keeps a word of its own
    if (!there || there[0]!.id !== atoms[0]!.id || there[there.length - 1]!.id !== atoms[atoms.length - 1]!.id) continue;
    if (!atoms.some((x) => x.own && there.some((y) => y.id === x.id))) continue;
    const [from, to] = [a.at.get(atoms[0]!.id)!.from, a.at.get(atoms[atoms.length - 1]!.id)!.to];
    const [start, end] = [b.at.get(atoms[0]!.id)!.from, b.at.get(atoms[atoms.length - 1]!.id)!.to];
    const note = behind(atoms[atoms.length - 1]!.id);
    place('behind a sentence', to, to, ...note.map((x): [number, number] => [x, x]));
    place('sentence selected', from, to, [start, end]);
  }
  return { was, now, at: bounds[i]!, oldText, newText, done, places };
}

// ---------------------------------------------------------------- on the pane

const FORMATS: Array<[string, TextFormat]> = [
  ['LF', { encoding: 'utf-8', bom: false, eol: '\n', mixedEol: false }],
  ['CRLF', { encoding: 'utf-8', bom: false, eol: '\r\n', mixedEol: false }],
  ['BOM', { encoding: 'utf-8', bom: true, eol: '\n', mixedEol: false }],
];

/** A file open in a pane, the session's bytes of it, and the tools' host on them. */
function open(path: string, text: string, format: TextFormat) {
  let bytes: Uint8Array = encodeText(text, format);
  const pane = new TexEditorPane({
    send: (message: FilesChanged | View) => {
      if (message.type !== 'files') return;
      for (const c of message.changes) bytes = c.text !== undefined ? (c.text as Uint8Array) : applyByteEdits(bytes, c.edits!);
    },
    changed: () => undefined,
  });
  pane.mount(element());
  pane.open({ path, text, format, stamp: { mtimeMs: 1, size: text.length }, roundTrips: true }, true);
  const host: OwnHost = {
    files: () => [{ path, size: text.length, kind: path.endsWith('.bib') ? 'bib' : 'tex' }],
    openFiles: () => pane.tabs(),
    front: () => pane.active,
    text: async (file) => pane.textOf(file),
    openText: (file) => pane.textOf(file),
    openQuietly: async () => true,
    buffer: (file) => pane.outsideState(file),
    editor: pane,
    stopped: () => false,
  };
  /** One request of the model's in the answer 'turn': whether it was done, and its words. */
  const ask = async (op: LiveOp): Promise<{ ok: boolean; text: string }> => {
    const a = await ownRequest(host, { ...op, nonce: 'n', review: false, sideBar: { turn: 'turn', own: true } } as OwnRequest, 'turn', () => new Promise(() => {}));
    return a.ok ? { ok: true, text: '' } : { ok: false, text: a.error };
  };
  const view = () => pane.view!;
  return {
    pane,
    text: () => pane.textOf(path)!,
    holds: (expected: string): boolean => Buffer.from(bytes).equals(Buffer.from(encodeText(expected, format))),
    select: (list: ReadonlyArray<{ anchor: number; head: number }>) => view().dispatch({ selection: EditorSelection.create(list.map((r) => EditorSelection.range(r.anchor, r.head))), userEvent: 'select' }),
    ranges: (): string[] => view().state.selection.ranges.map((r) => `${r.anchor}-${r.head}`),
    undo: () => undo({ state: view().state, dispatch: (tr) => view().dispatch(tr) }),
    /** The places held for a message, as the window holds them (dock.ts). */
    hold: (): void => {
      pane.holdPlace('turn');
      pane.holdPlace(insertPlace('turn'), true);
    },
    edit: (old: string, fresh: string) => ask({ op: 'edit', file: path, version: pane.outsideState(path)!.version, edits: [{ old, new: fresh }] }),
    insert: (words: string) => ask({ op: 'insert', text: words }),
    /** The selection held for the message, replaced. */
    replace: (words: string) => ask({ op: 'replace-selection', text: words, expected: pane.heldPlace('turn')!.selected }),
  };
}
type Open = ReturnType<typeof open>;

/** The places that are wrong after `act`, which leaves `expected` and is undone again. */
async function wrongAfter(w: Open, places: readonly Place[], act: () => Promise<{ ok: boolean; text: string }>, expected: string): Promise<Array<[Place, string]>> {
  const run = async (list: readonly Place[]): Promise<string[]> => {
    w.select(list);
    const result = await act();
    expect(result.ok, result.text).toBe(true);
    expect(w.text()).toBe(expected);
    expect(w.holds(expected), 'the bytes').toBe(true);
    const got = w.ranges();
    w.undo();
    return got;
  };
  // all at once, in their order; one by one only where something is off
  const sorted = [...places].sort((x, y) => Math.min(x.anchor, x.head) - Math.min(y.anchor, y.head));
  if (sorted.length === 0) return [];
  const got = await run(sorted);
  if (got.length === sorted.length && sorted.every((p, i) => p.right.includes(got[i]!))) return [];
  const out: Array<[Place, string]> = [];
  for (const p of sorted) {
    const [alone] = await run([p]);
    if (!p.right.includes(alone!)) out.push([p, alone!]);
  }
  return out;
}

/** The places in groups that can be selected at once: the cursors, the words, the sentences. */
const groups = (places: readonly Place[]): Place[][] => [
  places.filter((p) => p.anchor === p.head),
  places.filter((p) => p.what === 'word selected'),
  places.filter((p) => p.what === 'sentence selected'),
];

// ---------------------------------------------------------------- the measure

/**
 * Samples set apart, by their seed: what the measure counts as right there is not what the two
 * texts say.
 */
const SET_APART: Readonly<Record<number, string>> = {
  1341: 'a formula is taken out and another with the same letter put in behind: the letter is taken to have stayed (which of two equal words stayed, the texts do not say), so the word with a new ending between the two is not found again',
};

describe('the measure of places: what a model does to a paper', () => {
  it('keeps every cursor, selection and held place with what it stood at', async () => {
    const random = numbers(20270101);
    const wrong: string[] = [];
    const refused: string[] = [];
    const looked: Record<string, number> = {};
    const count: Record<string, number> = {};
    const apartSeen = new Set<number>();
    const operations = new Set<string>();
    let [seed, edits, selections, cursors] = [1000, 0, 0, 0];
    const started = performance.now();
    while (edits < 800) {
      const made = sample(++seed);
      if (!made) continue;
      edits++;
      const { was, now, at, oldText, newText, done, places } = made;
      for (const name of done) operations.add(name);
      const [formatName, format] = FORMATS[edits % 8 === 3 ? 1 : edits % 8 === 6 ? 2 : 0]!;
      const path = was.startsWith('@article') ? 'refs.bib' : 'main.tex';
      const w = open(path, was, format);
      const note = (tool: string, what: string, from: string, got: string, right: string[]): void => {
        if (seed in SET_APART) {
          apartSeen.add(seed);
          return;
        }
        const key = `${tool}: ${what}`;
        count[key] = (count[key] ?? 0) + 1;
        const show = (t: string, range: string): string => {
          const [x, y] = range.split('-').map(Number).sort((u, v) => u - v) as [number, number];
          return `${JSON.stringify(t.slice(Math.max(0, x - 20), x))}[${JSON.stringify(t.slice(x, y))}]${JSON.stringify(t.slice(y, y + 20))}`;
        };
        wrong.push(`${key}, seed ${seed} (${formatName}; ${done.join(', ')}): was ${show(was, from)}, now ${show(now, got)}, right ${show(now, right[0]!)}; old_text ${JSON.stringify(oldText)} new_text ${JSON.stringify(newText)}`);
      };
      const tally = (tool: string, list: readonly Place[]): void => {
        for (const p of list) looked[`${tool}: ${p.what}`] = (looked[`${tool}: ${p.what}`] ?? 0) + 1;
      };

      // edit_buffer: the user's cursors and selections
      for (const group of groups(places)) {
        tally('edit_buffer', group);
        for (const [p, got] of await wrongAfter(w, group, () => w.edit(oldText, newText), now)) note('edit_buffer', p.what, `${p.anchor}-${p.head}`, got, p.right);
      }
      expect(w.holds(was), 'the bytes after Undo').toBe(true);

      // edit_buffer: held places, some of each kind
      const held = (['before a word', 'behind a word', 'behind a sentence', 'sentence selected', 'word selected'] as const).flatMap((what) => {
        const list = places.filter((p) => p.what === what);
        return list.length ? [list[random(list.length)]!] : [];
      });
      for (const [k, p] of held.entries()) {
        w.select([p]);
        w.pane.holdPlace(`held ${k}`);
      }
      expect((await w.edit(oldText, newText)).ok).toBe(true);
      for (const [k, p] of held.entries()) {
        const there = w.pane.heldPlace(`held ${k}`)!;
        const got = `${there.from}-${there.to}`;
        const right = p.right.map((r) => r.split('-').map(Number).sort((x, y) => x - y).join('-'));
        looked[`held after edit_buffer: ${p.what}`] = (looked[`held after edit_buffer: ${p.what}`] ?? 0) + 1;
        if (!right.includes(got) || (there.from !== there.to && there.selected !== now.slice(there.from, there.to))) note('held after edit_buffer', p.what, `${p.anchor}-${p.head}`, got, right);
      }
      w.undo();

      // replace_selection: the same change, the selection rewritten
      const lead = (s: string): string => s.slice(0, s.length - s.trimStart().length);
      const trail = (s: string): string => s.slice(s.trimEnd().length);
      // (else the white space of the selection is kept, and the text is not new_text as it stands)
      if (newText.trim() !== '' && oldText.trim() !== '' && lead(oldText) === lead(newText) && trail(oldText) === trail(newText)) {
        selections++;
        const [from, to, end] = [at, at + oldText.length, at + newText.length];
        const rewrite = () => {
          const mine = w.ranges();
          w.select([{ anchor: from, head: to }]);
          w.hold();
          w.select(mine.map((r) => ({ anchor: Number(r.split('-')[0]), head: Number(r.split('-')[1]) })));
          return w.replace(newText);
        };
        // a selection that is the replaced one, or encloses it, takes all of the new text
        const enclosing = (p: Place): Place => {
          const [low, high] = [Math.min(p.anchor, p.head), Math.max(p.anchor, p.head)];
          if (low > from || high < to || p.anchor === p.head) return p;
          const right = p.right.map((r) => {
            const [x, y] = r.split('-').map(Number) as [number, number];
            const [a, b] = [Math.min(x, y), Math.max(x, y)];
            const [c, d] = [low === from ? from : a, high === to ? end : b];
            return p.anchor < p.head ? `${c}-${d}` : `${d}-${c}`;
          });
          return { ...p, right };
        };
        for (const group of groups(places)) {
          tally('replace a selection', group);
          for (const [p, got] of await wrongAfter(w, group.map(enclosing), rewrite, now)) note('replace a selection', p.what, `${p.anchor}-${p.head}`, got, p.right);
        }
        // the replaced selection itself, in either direction
        const own: Place = { what: 'sentence selected', anchor: from, head: to, right: [`${from}-${end}`] };
        const reversed: Place = { ...own, anchor: to, head: from, right: [`${end}-${from}`] };
        for (const p of [own, reversed]) for (const [, got] of await wrongAfter(w, [p], rewrite, now)) note('replace a selection', 'the replaced selection', `${from}-${to}`, got, p.right);
        // and the held places are then empty behind the new text
        w.select([{ anchor: from, head: to }]);
        w.hold();
        expect((await w.replace(newText)).ok).toBe(true);
        for (const name of ['turn', insertPlace('turn')]) {
          const there = w.pane.heldPlace(name)!;
          if (there.from !== end || there.to !== end) note('replace a selection', 'the filled place', `${from}-${to}`, `${there.from}-${there.to}`, [`${end}-${end}`]);
        }
        w.undo();
      }

      // insert_at_cursor at a cursor: what a model writes there, twice
      const spots = places.filter((p) => p.anchor === p.head && path === 'main.tex' && /\n(\\item |)[^\n]*$/.test(`\n${was.slice(0, p.anchor)}`));
      const spot = spots.length ? spots[random(spots.length)] : undefined;
      if (spot) {
        const there = spot.anchor;
        const n = seed * 10;
        const ends = /[.?]$/.test(was.slice(0, there));
        const texts: Array<[string, string]> =
          spot.what === 'behind a sentence' && ends
            ? random(3) === 0
              ? [['\n\nWe add ' + `p${n}.`, ' And ' + `q${n}.`]]
              : random(2)
                ? [[`\\footnote{Note ${n}.}`, ` And q${n}.`]]
                : [[` We also saw p${n}.`, ` And q${n}.`]]
            : spot.what === 'before a word'
              ? [[`p${n} `, `q${n} `]]
              : [[` and p${n}`, ` or q${n}`]];
        const [first, second] = texts[0]!;
        const expected = was.slice(0, there) + first + was.slice(there);
        const moved = (x: number): number => (x > there ? x + first.length : x);
        const elsewhere = places.filter((p) => p.anchor !== there && p.head !== there);
        // a cursor at the place goes behind the new text, as if it had been typed there
        const typed: Place = { ...spot, right: [`${there + first.length}-${there + first.length}`] };
        const carried = elsewhere.map((p) => ({ ...p, right: [`${moved(p.anchor)}-${moved(p.head)}`] }));
        const fill = () => {
          const mine = w.ranges();
          w.select([spot]);
          w.hold();
          w.select(mine.map((r) => ({ anchor: Number(r.split('-')[0]), head: Number(r.split('-')[1]) })));
          return w.insert(first);
        };
        const tries = [typed, ...carried.filter((p) => p.anchor === p.head)];
        const result = (w.select([spot]), w.hold(), await w.insert(first));
        if (!result.ok) {
          refused.push(`seed ${seed}: ${JSON.stringify(first)} at ${JSON.stringify(was.slice(Math.max(0, there - 20), there))}: ${result.text}`);
        } else {
          w.undo();
          cursors++;
          tally('insert at a cursor', tries);
          for (const [p, got] of await wrongAfter(w, tries, fill, expected)) note('insert at a cursor', p.what, `${p.anchor}-${p.head}`, got, p.right);
          for (const group of groups(carried).slice(1)) {
            tally('insert at a cursor', group);
            for (const [p, got] of await wrongAfter(w, group, fill, expected)) note('insert at a cursor', p.what, `${p.anchor}-${p.head}`, got, p.right);
          }
          // the place is behind what was put in, and the next text follows it
          w.select([spot]);
          w.hold();
          expect((await w.insert(first)).ok).toBe(true);
          const filled = w.pane.heldPlace(insertPlace('turn'))!;
          if (filled.from !== there + first.length || filled.to !== filled.from) note('insert at a cursor', 'the filled place', `${there}-${there}`, `${filled.from}-${filled.to}`, [typed.right[0]!]);
          w.select([{ anchor: filled.from, head: filled.from }]);
          const again = await w.insert(second);
          if (!again.ok) refused.push(`seed ${seed}: a second text ${JSON.stringify(second)} behind ${JSON.stringify(first)}: ${again.text}`);
          else {
            const both = was.slice(0, there) + first + second + was.slice(there);
            const end = there + first.length + second.length;
            const last = w.pane.heldPlace(insertPlace('turn'))!;
            if (w.text() !== both || !w.holds(both) || last.from !== end || w.ranges()[0] !== `${end}-${end}`) note('insert at a cursor', 'the second text', `${there}-${there}`, w.ranges()[0]!, [`${end}-${end}`]);
          }
          while (w.text() !== was) w.undo();
        }
      }
      expect(w.holds(was), 'the bytes after all Undo').toBe(true);
      w.pane.dispose();
    }
    const sum = (kind: string): number => Object.entries(looked).reduce((n, [key, value]) => n + (key.startsWith(kind) ? value : 0), 0);
    console.log(`the measure of places: ${edits} edits by edit_buffer (seeds up to ${seed}), ${selections} by replace_selection, ${cursors} by insert_at_cursor at a cursor, ${((performance.now() - started) / 1000).toFixed(1)} s`);
    console.log(`places looked at: edit_buffer ${sum('edit_buffer')}, held after it ${sum('held')}, replace a selection ${sum('replace a')}, insert at a cursor ${sum('insert at')}`);
    console.log(`wrong: ${wrong.length} ${JSON.stringify(count)}; set apart: seeds ${[...apartSeen].join(', ')}; refused: ${refused.length}`);
    expect(refused.slice(0, 5)).toEqual([]);
    expect(wrong.slice(0, 8)).toEqual([]);
    // (a sample that comes out right again is not to stay set apart)
    expect([...apartSeen]).toEqual(Object.keys(SET_APART).map(Number));
    // every kind of change was made
    expect([...operations].sort()).toHaveLength(30);
    expect(sum('edit_buffer')).toBeGreaterThan(20_000);
    expect(selections).toBeGreaterThan(300);
    expect(cursors).toBeGreaterThan(200);
  }, 300_000);
});
