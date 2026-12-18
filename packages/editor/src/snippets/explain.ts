/**
 * Finding one's way among snippets (docs/18 §5): which can expand at the cursor (Snippets Here…,
 * with what each gives), and why the one just typed did not (Why Didn't It Expand?): every
 * snippet whose trigger ends at the cursor, with what it needs and what was found. Pure, on an
 * editor state and the library in force.
 */

import { indentUnit } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';

import type { Condition, ContextFacts } from './condition.ts';
import { testCondition } from './condition.ts';
import { snippetConfig } from './editor.ts';
import { expandBody } from './expand.ts';
import { boundaryOk, type Snippet } from './library.ts';
import { contextFactsAt } from './tex-context.ts';

/** What a snippet gives, for people: its fields' defaults as they are, code as `…`. */
export function previewOf(s: Snippet, unit = '  '): string {
  try {
    return expandBody(s.nodes, { unit, indent: '', literalTabs: s.literalTabs, visual: '', captures: s.regex ? null : [s.trigger], code: Array(64).fill('…') }).text;
  } catch {
    return s.body;
  }
}

/** A context's condition in words (`mathematics`, `text and not a comment`, `in itemize or enumerate`). */
export function describeCondition(c: Condition): string {
  switch (c.k) {
    case 'fact':
      return FACT_WORDS[c.name] ?? c.name;
    case 'env':
      return `in ${c.names.join(' or ')}${c.anyDepth ? '' : ' (directly)'}`;
    case 'arg':
      return `in the argument of ${c.names.map((n) => `\\${n}`).join(' or ')}`;
    case 'not':
      return `not ${describeCondition(c.c)}`;
    case 'and':
      return `${describeCondition(c.a)} and ${describeCondition(c.b)}`;
    case 'or':
      return `${describeCondition(c.a)} or ${describeCondition(c.b)}`;
    case 'js':
      return 'what its code decides';
  }
}

const FACT_WORDS: Record<string, string> = {
  math: 'mathematics',
  inline: 'inline mathematics',
  display: 'displayed mathematics',
  text: 'text (not mathematics, a comment or verbatim)',
  comment: 'a comment',
  verbatim: 'verbatim',
  preamble: 'the preamble',
  body: 'the document’s body',
  begin: 'the braces of \\begin{…}',
  start: 'the start of a line',
};

/** What was found at a position, in words. */
export function describeFacts(f: ContextFacts): string {
  const parts: string[] = [];
  if (f.verbatim) parts.push('verbatim');
  else if (f.comment) parts.push('a comment');
  else if (f.math) parts.push(f.math === 'inline' ? 'inline mathematics' : 'displayed mathematics');
  else parts.push('text');
  if (f.begin) parts.push('in the braces of \\begin{…}');
  else if (f.arg) parts.push(`in the argument of \\${f.arg}`);
  if (f.envs.length) parts.push(`inside ${f.envs.slice(0, 3).join(' in ')}${f.envs.length > 3 ? ' …' : ''}`);
  if (f.preamble) parts.push('in the preamble');
  return parts.join(', ');
}

/** The snippets whose context holds at the cursor, in the order a person would look for them. */
export function snippetsHere(state: EditorState): Snippet[] {
  const cfg = state.facet(snippetConfig);
  const pos = state.selection.main.head;
  let facts: ContextFacts | null = null;
  const get = () => (facts ??= contextFactsAt(state, pos, pos));
  const seen = new Set<string>();
  const out: Snippet[] = [];
  // the library's own order is rising precedence: walk it backwards so that an overriding snippet hides the one it overrides
  for (let i = cfg.library.snippets.length - 1; i >= 0; i--) {
    const s = cfg.library.snippets[i]!;
    if (s.inert) continue;
    const id = s.regex ? `r:${s.trigger}` : `t:${s.trigger}:${s.context ? JSON.stringify(s.context) : ''}`;
    if (seen.has(id)) continue;
    if (s.context && !testCondition(s.context, get)) continue;
    seen.add(id);
    out.push(s);
  }
  const rank = { project: 0, user: 1, builtin: 2 } as const;
  return out.sort((a, b) => rank[a.source] - rank[b.source] || Number(a.regex) - Number(b.regex) || a.trigger.localeCompare(b.trigger));
}

export interface TraceRow {
  snippet: Snippet;
  /** The text before the cursor its trigger matched. */
  matched: string;
  /** Would expand now (`as-typed` or with `tab`), or not. */
  verdict: 'as-typed' | 'tab' | 'no';
  /** Why, in words, each a sentence's end: "needs mathematics; here: text". */
  reasons: string[];
}

export interface Trace {
  /** The text before the cursor on its line (its end, for a long line). */
  before: string;
  /** What was found at the cursor, in words. */
  here: string;
  rows: TraceRow[];
  /** Snippets are off, or expansion as typed is: said once, above the rows. */
  notes: string[];
}

const BOUNDARY_WORDS = {
  space: 'a space or the start of the line before its trigger',
  word: 'its trigger to start a word (not after a letter, a digit or a backslash)',
  inword: '',
  line: 'only spaces before its trigger on the line',
} as const;

/**
 * Every snippet whose trigger ends at the cursor, the one that would expand first, and for the
 * others what stopped them. Explains the last keystroke when asked right after it.
 */
export function explainAt(state: EditorState): Trace {
  const cfg = state.facet(snippetConfig);
  const head = state.selection.main.head;
  const line = state.doc.lineAt(head);
  const before = state.doc.sliceString(line.from, head);
  const notes: string[] = [];
  if (!cfg.enabled) notes.push('Snippets are switched off in Settings.');
  else if (!cfg.auto) notes.push('Expanding as typed is switched off in Settings: every snippet waits for Tab.');
  if (!state.selection.main.empty) notes.push('There is a selection: only Insert Snippet… and visual snippets use one.');
  const factsAt = new Map<number, ContextFacts>();
  const facts = (at: number) => {
    let f = factsAt.get(at);
    if (!f) factsAt.set(at, (f = contextFactsAt(state, line.from + at, line.from + at)));
    return f;
  };
  const rows: TraceRow[] = [];
  for (const s of cfg.library.snippets) {
    let start = -1;
    let matched = '';
    let captures: string[] = [];
    if (s.regex) {
      const m = s.re?.exec(before.slice(-400));
      if (!m || m[0] === '') continue;
      matched = m[0];
      start = before.length - matched.length;
      captures = [...m].map((x) => x ?? '');
    } else {
      if (!s.trigger || !before.endsWith(s.trigger)) continue;
      matched = s.trigger;
      start = before.length - s.trigger.length;
      captures = [s.trigger];
    }
    void captures;
    const reasons: string[] = [];
    if (s.inert) reasons.push(s.inert);
    if (s.visual) reasons.push('it is a visual snippet: it wraps a selection');
    if (!boundaryOk(s, before, start, matched[0] ?? '')) reasons.push(`needs ${BOUNDARY_WORDS[s.boundary]}; before it here: ${start > 0 ? `“${before[start - 1]}”` : 'nothing'}`);
    if (s.context && !testCondition(s.context, () => facts(start))) reasons.push(`needs ${describeCondition(s.context)}; here: ${describeFacts(facts(start))}`);
    const ok = reasons.length === 0;
    rows.push({ snippet: s, matched, verdict: ok ? (s.auto && cfg.auto ? 'as-typed' : 'tab') : 'no', reasons });
  }
  // precedence as at a keystroke: priority, then the source (project, user, TeXforge's), the longer match, the later
  const rank = { builtin: 0, user: 1, project: 2 } as const;
  rows.sort((a, b) => b.snippet.priority - a.snippet.priority || rank[b.snippet.source] - rank[a.snippet.source] || b.matched.length - a.matched.length || b.snippet.order - a.snippet.order);
  // the first that can expand wins its way of expanding; the others of that way lose to it
  for (const way of ['as-typed', 'tab'] as const) {
    const winner = rows.find((r) => r.verdict === way);
    if (!winner) continue;
    for (const r of rows) {
      if (r === winner || r.verdict !== way) continue;
      r.verdict = 'no';
      r.reasons.push(`“${winner.snippet.trigger}” (${winner.snippet.file}, line ${winner.snippet.line}) comes first`);
    }
  }
  for (const r of rows) if (r.verdict === 'tab' && r.snippet.auto && !cfg.auto) r.reasons.push('expanding as typed is off: Tab expands it');
  return { before: before.length > 80 ? `…${before.slice(-80)}` : before, here: describeFacts(contextFactsAt(state, head, head)), rows, notes };
}

/** One indentation unit of the state (for previews). */
export function unitOf(state: EditorState): string {
  return state.facet(indentUnit);
}
