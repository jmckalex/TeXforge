/**
 * The facts a snippet's context is tested against (docs/18 §3.4), from what the editor knows of
 * the document: the LaTeX tokeniser's state at the position (mathematics, verbatim, comments, as
 * the editor colours them) and its tokens (environments, braces), so that a comment or verbatim
 * text never counts. Each fact is computed only when a condition asks for it.
 */

import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';
import type { Tree } from '@lezer/common';
import { texStateAt, type TexPosition } from '../latex.ts';
import type { ContextFacts } from './condition.ts';

/** Commands whose braced argument is text even inside mathematics. */
const TEXT_IN_MATH = /^(?:text|textrm|textit|textbf|textsf|texttt|textup|textnormal|emph|mbox|hbox|intertext|shortintertext|tag|label|ref|eqref)$/;

function treeTo(state: EditorState, pos: number): Tree {
  return ensureSyntaxTree(state, pos, 30) ?? syntaxTree(state);
}

/** Environments open at `pos`, innermost first, from the tokeniser's `\begin`/`\end` names. */
export function environmentsAt(state: EditorState, pos: number): string[] {
  const stack: string[] = [];
  treeTo(state, pos).iterate({
    from: 0,
    to: pos,
    enter(node) {
      if (node.name !== 'envName' || node.to > pos) return;
      const kind = /\\(begin|end)\s*\{\s*$/.exec(state.doc.sliceString(Math.max(0, node.from - 24), node.from));
      if (!kind) return;
      const name = state.doc.sliceString(node.from, node.to).trim();
      if (kind[1] === 'begin') stack.push(name);
      else {
        const i = stack.lastIndexOf(name);
        if (i >= 0) stack.length = i;
      }
    },
  });
  return stack.reverse();
}

/** Where the document's `\begin{document}` is (its tokens; a text search beyond the parse), or -1. */
export function documentStart(state: EditorState): number {
  let at = -1;
  const doc = state.doc;
  syntaxTree(state).iterate({
    enter(node) {
      if (at >= 0) return false;
      if (node.name !== 'envName') return;
      if (doc.sliceString(node.from, node.to).trim() !== 'document') return;
      if (/\\begin\s*\{\s*$/.test(doc.sliceString(Math.max(0, node.from - 24), node.from))) at = node.from;
    },
  });
  if (at >= 0) return at;
  const parsed = syntaxTree(state).length;
  const rest = doc.sliceString(parsed);
  const m = /^[^%\n]*?\\begin\s*\{document\}/m.exec(rest);
  return m ? parsed + m.index : -1;
}

/**
 * The command whose braced argument holds `pos` (`ref` in `\ref{a|}`, `begin` in `\begin{|}`),
 * from the tokeniser's braces within 4,000 characters before it; null when there is none.
 */
export function argumentAt(state: EditorState, pos: number): { name: string; brace: number } | null {
  const braces: Array<{ at: number; open: boolean }> = [];
  const from = Math.max(0, pos - 4000);
  treeTo(state, pos).iterate({
    from,
    to: pos,
    enter(node) {
      if (node.name !== 'brace' || node.from >= pos) return;
      // one token may be a run of braces (`{}`, `}}`, `{}{`): each of them before `pos`
      const run = state.doc.sliceString(node.from, Math.min(node.to, pos));
      for (let k = 0; k < run.length; k++) if (run[k] === '{' || run[k] === '}') braces.push({ at: node.from + k, open: run[k] === '{' });
    },
  });
  let depth = 0;
  for (let i = braces.length - 1; i >= 0; i--) {
    const b = braces[i]!;
    if (!b.open) depth++;
    else if (depth > 0) depth--;
    else {
      const before = state.doc.sliceString(Math.max(0, b.at - 120), b.at);
      const m = /\\([A-Za-z@]+)\*?\s*(?:\[[^\][]*\]\s*)?(?:\{[^{}]*\}\s*)?$/.exec(before);
      return m ? { name: m[1]!, brace: b.at } : { name: '', brace: b.at };
    }
  }
  return null;
}

/** The facts at `pos`, with `triggerStart` where a trigger begins (for `start`). Lazy. */
export function contextFactsAt(state: EditorState, pos: number, triggerStart = pos): ContextFacts {
  let tex: TexPosition | null = null;
  let arg: { name: string; brace: number } | null | undefined;
  let envs: string[] | null = null;
  let preamble: boolean | null = null;
  const texAt = (): TexPosition => (tex ??= texStateAt(state, pos));
  const argAt = (): { name: string; brace: number } | null => (arg === undefined ? (arg = argumentAt(state, pos)) : arg);
  return {
    get math() {
      const m = texAt().math;
      if (m === '') return null;
      if (texAt().token === 'comment') return null;
      // `\text{…}` inside mathematics is text
      const a = argAt();
      if (a && TEXT_IN_MATH.test(a.name)) return null;
      return m === '$' || m === '\\(' || m === 'env:math' ? 'inline' : 'display';
    },
    get comment() {
      return texAt().token === 'comment';
    },
    get verbatim() {
      return texAt().verbatim;
    },
    get preamble() {
      if (preamble === null) {
        const d = documentStart(state);
        preamble = d >= 0 && pos <= d;
      }
      return preamble;
    },
    get envs() {
      return (envs ??= environmentsAt(state, pos));
    },
    get begin() {
      return argAt()?.name === 'begin';
    },
    get arg() {
      return argAt()?.name || null;
    },
    get start() {
      const line = state.doc.lineAt(triggerStart);
      return state.doc.sliceString(line.from, triggerStart).trim() === '';
    },
  };
}
