/**
 * Scripted editing sessions for the gate tests: a random TeX document and a random sequence
 * of user actions on it (typing, backspacing, deleting, pasting, splitting and joining lines,
 * moving the cursor, replacing a selection), each as the transaction CodeMirror's input
 * handling would make. Seeded: a failure names its seed and step.
 */

import { EditorSelection, EditorState, findClusterBreak, type TransactionSpec } from '@codemirror/state';
import type { EditInfo, WrapSettings } from '@texforge/wrap';
import { newlineSpec } from '../src/wrap.ts';

export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Rand {
  readonly next: () => number;
  constructor(seed: number) {
    this.next = rng(seed);
  }
  int(n: number): number {
    return Math.floor(this.next() * n);
  }
  pick<T>(xs: readonly T[]): T {
    return xs[this.int(xs.length)]!;
  }
  chance(p: number): boolean {
    return this.next() < p;
  }
}

const ASCII_WORDS = ['the', 'a', 'proof', 'of', 'lemma', 'is', 'clear', 'when', 'we', 'take', 'any', 'set', 'and', 'map', 'it', 'onto', 'its', 'image', 'so', 'that', 'everything', 'holds', 'trivially', 'e.g.', 'cf.', 'Fig.', 'one.', 'Two!', 'three?', 'end.'];
const WIDE_WORDS = ['naïve', 'café', 'Gödel', 'Ærø', 'façade', 'déjà', 'Œuvre', '½', 'über', '©'];
const NON_LATIN = ['日本語', 'Ελλάδα', 'Добро', '😀', '𝔸', 'e\u0301', 'n\u0303o', '🇬🇧', 'ﬁ', '\u2028', '—'];
const TEX_BITS = ['\\emph{word}', '$x^2$', '$a+b=c$', '\\cite{key}', '\\ref{sec:a}', '~\\cite{x}', '\\textbf{bold text}', '\\\\', '{\\it group}', '\\verb|a  b|', '--', '``quoted\'\'', '\\%', '50\\%', '\\footnote{a note here}', '\\(y\\)'];

export interface Alphabet {
  latin1Only: boolean;
}

function word(r: Rand, a: Alphabet): string {
  const x = r.next();
  if (x < 0.7) return r.pick(ASCII_WORDS);
  if (x < 0.82) return r.pick(TEX_BITS);
  if (x < 0.92 || a.latin1Only) return r.pick(WIDE_WORDS);
  return r.pick(NON_LATIN);
}

function paragraph(r: Rand, a: Alphabet, indent = ''): string {
  const lines: string[] = [];
  const n = 1 + r.int(5);
  for (let i = 0; i < n; i++) {
    const words: string[] = [];
    const m = 1 + r.int(r.chance(0.2) ? 30 : 12);
    for (let k = 0; k < m; k++) words.push(word(r, a));
    let line = indent + words.join(' ');
    if (r.chance(0.1)) line += ' % ' + word(r, a) + ' ' + word(r, a);
    lines.push(line);
  }
  return lines.join('\n');
}

function block(r: Rand, a: Alphabet): string {
  const x = r.next();
  if (x < 0.55) return paragraph(r, a);
  if (x < 0.62) return '% ' + paragraph(r, a).replace(/\n/g, '\n% ');
  if (x < 0.7) return '\\begin{itemize}\n  \\item ' + paragraph(r, a, '') + '\n  \\item ' + paragraph(r, a, '  ') + '\n\\end{itemize}';
  if (x < 0.76) return '\\begin{equation}\n  x = y + z \\label{eq:a}\n\\end{equation}';
  if (x < 0.8) return '\\begin{verbatim}\n  keep   this   as is\n\\end{verbatim}';
  if (x < 0.86) return '\\section{' + r.pick(ASCII_WORDS) + ' ' + r.pick(ASCII_WORDS) + '}\\label{sec:' + r.int(9) + '}';
  if (x < 0.9) return '\\begin{quote}\n  ' + paragraph(r, a, '  ') + '\n\\end{quote}';
  if (x < 0.93) return '\\begin{tabular}{ll}\n  a & b \\\\\n  c & d\n\\end{tabular}';
  if (x < 0.96) return '\\begin{theorem}[' + r.pick(ASCII_WORDS) + ']\n' + paragraph(r, a) + '\n\\end{theorem}';
  return paragraph(r, a, '\t');
}

export function document(r: Rand, a: Alphabet): string {
  const parts: string[] = [];
  const latex = r.chance(0.6);
  if (latex) parts.push('\\documentclass{article}\n\\usepackage{amsmath}\n\\begin{document}');
  const n = 1 + r.int(7);
  for (let i = 0; i < n; i++) parts.push(block(r, a));
  if (latex && r.chance(0.8)) parts.push('\\end{document}');
  return parts.join(r.chance(0.8) ? '\n\n' : '\n') + (r.chance(0.8) ? '\n' : '');
}

export function settings(r: Rand, mode?: WrapSettings['mode']): Partial<WrapSettings> {
  return {
    mode: mode ?? (r.chance(0.5) ? 'fill' : 'sentence'),
    column: r.pick([16, 24, 30, 40, 60, 72, 80]),
    indent: r.pick([2, 4]),
    overflow: r.chance(0.8) ? 'break' : 'keep',
  };
}

export interface Action {
  name: string;
  /** The engine's kind for this action, by the test's own reckoning; null if it is no edit. */
  kind: EditInfo['kind'] | null;
  spec: TransactionSpec;
}

const TYPED = 'abcdefghijklmnopqrstuvwxyzABTW         ...,;!?\\{}$%~-\'`()[]';

/** A random user action on `state`. */
export function action(r: Rand, state: EditorState, a: Alphabet): Action {
  const sel = state.selection.main;
  const doc = state.doc;
  const x = r.next();
  if (x < 0.5) {
    // in a Latin-1 file, now and then a character Latin-1 cannot hold (the buffer must hold the text back)
    const ch = r.chance(0.04) ? r.pick(a.latin1Only && !r.chance(0.15) ? WIDE_WORDS : [...WIDE_WORDS, ...NON_LATIN]) : TYPED[r.int(TYPED.length)]!;
    return { name: `type ${JSON.stringify(ch)}`, kind: 'type', spec: { ...state.replaceSelection(ch), userEvent: 'input.type' } };
  }
  if (x < 0.62) {
    if (!sel.empty) return { name: 'backspace selection', kind: 'delete', spec: { ...state.replaceSelection(''), userEvent: 'delete.backward' } };
    if (sel.head === 0) return move(r, state);
    const line = doc.lineAt(sel.head);
    const from = sel.head === line.from ? sel.head - 1 : line.from + findClusterBreak(line.text, sel.head - line.from, false);
    return { name: 'backspace', kind: 'delete', spec: { changes: { from, to: sel.head }, selection: EditorSelection.cursor(from), userEvent: 'delete.backward' } };
  }
  if (x < 0.66) {
    if (sel.head >= doc.length) return move(r, state);
    const line = doc.lineAt(sel.head);
    const to = sel.head === line.to ? sel.head + 1 : line.from + findClusterBreak(line.text, sel.head - line.from, true);
    return { name: 'delete', kind: 'delete', spec: { changes: { from: sel.head, to }, selection: EditorSelection.cursor(sel.head), userEvent: 'delete.forward' } };
  }
  if (x < 0.71) {
    const parts: string[] = [];
    const n = 1 + r.int(14);
    for (let i = 0; i < n; i++) parts.push(word(r, a));
    let text = parts.join(r.chance(0.2) ? '\n' : ' ');
    if (r.chance(0.3)) text += ' ';
    if (r.chance(0.15)) text = '\n' + block(r, a) + '\n';
    return { name: `paste ${JSON.stringify(text.slice(0, 40))}`, kind: 'paste', spec: { ...state.replaceSelection(text), userEvent: 'input.paste' } };
  }
  if (x < 0.76) return { name: 'enter', kind: 'type', spec: newlineSpec(state) };
  if (x < 0.8) {
    // join this line to the one before: put the cursor at its start and backspace
    const line = doc.lineAt(sel.head);
    if (line.number === 1) return move(r, state);
    return { name: 'join', kind: 'delete', spec: { changes: { from: line.from - 1, to: line.from }, selection: EditorSelection.cursor(line.from - 1), userEvent: 'delete.backward' } };
  }
  if (x < 0.83) {
    const from = r.int(doc.length + 1);
    const to = Math.min(doc.length, from + r.int(30));
    return { name: 'select', kind: null, spec: { selection: EditorSelection.range(from, to), userEvent: 'select' } };
  }
  return move(r, state);
}

function move(r: Rand, state: EditorState): Action {
  const doc = state.doc;
  let pos: number;
  if (r.chance(0.5)) {
    const line = doc.line(1 + r.int(doc.lines));
    pos = r.chance(0.5) ? line.to : line.from + r.int(line.length + 1);
  } else pos = r.int(doc.length + 1);
  // not inside a surrogate pair
  if (pos > 0 && pos < doc.length && /[\udc00-\udfff]/.test(doc.sliceString(pos, pos + 1))) pos--;
  return { name: `move ${pos}`, kind: null, spec: { selection: EditorSelection.cursor(pos), userEvent: 'select' } };
}
