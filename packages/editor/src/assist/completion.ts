/**
 * Completion where it helps and nowhere else (docs/09 §7, "Assistance"):
 *
 * - in `\ref{`, `\eqref{`, `\cref{` and their relatives: the labels of every file of the project,
 *   scanned from the sources (so a label typed a moment ago is there), with what each labels and,
 *   after a typeset, its number and page from the session;
 * - in `\cite{` and every natbib and biblatex citation command, after a comma too: the keys of the
 *   bibliographies the document names, wherever they are, matched by key, author, year or title;
 * - after `\begin{`: the environments of LaTeX, of the packages loaded and of the document;
 *   accepting one writes its `\end{…}` with the cursor between, indented as the project says;
 *   after `\end{`: the open environments, innermost first;
 * - file names in `\input{`, `\include{`, `\includegraphics{` and the like;
 * - commands after a backslash, with Ctrl-Space: the shipped table, the names the engine defined
 *   after the preamble and the project's own commands, with their arguments (engine-names.ts).
 *
 * The list opens by itself only in the places above it; commands come with Ctrl-Space. Escape
 * closes it.
 */

import { autocompletion, type Completion, type CompletionContext, type CompletionResult, type CompletionSource } from '@codemirror/autocomplete';
import { EditorSelection, type EditorState, type Extension, type Transaction } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { commandSource, fileSource, type CompletionData } from '../completion.ts';
import { environmentToClose, newlineSpec } from '../wrap.ts';
import { bestHits, fold, queryWords, rowOf, searchStep, type BibHit, type PackedBib, type SearchState } from './bib.ts';
import { LATEX_ENVIRONMENTS, PACKAGE_ENVIRONMENTS } from './project-scan.ts';
import type { Names } from '@texforge/protocol';
import { engineCommandSource, engineEnvironments, type ProjectCommands } from './engine-names.ts';
import { bibCompletionSource } from '../bib/write.ts';

export interface LabelOption {
  key: string;
  /** What it labels: `Figure: caption`, `§ Section title`. */
  context?: string;
  /** From the session after a typeset: the number and the page. */
  number?: string;
  page?: string;
  kind?: string;
}

export interface BibSource {
  /** The bibliographies known now (possibly a moment old while a fresh copy comes). */
  current(): readonly PackedBib[];
  /** Bring them up to date if they may not be; null when they are. */
  refresh(): Promise<void> | null;
}

export interface AssistData {
  labels(): readonly LabelOption[] | Promise<readonly LabelOption[]>;
  bibs: BibSource;
  /** Packages loaded and environments defined or used, across the project. */
  environments(): { packages: readonly string[]; defined: readonly string[]; used: readonly string[] } | Promise<{ packages: readonly string[]; defined: readonly string[]; used: readonly string[] }>;
  /** The commands the project defines, and how often it writes each (engine-names.ts). */
  commands?(): ProjectCommands | Promise<ProjectCommands>;
  /** The names the engine defined after the preamble, from the session; null before (engine-names.ts). */
  engine?(): Names | null;
}

export const REF_COMMANDS =
  /\\(?:ref|eqref|pageref|autoref|nameref|vref|vpageref|cref|Cref|cpageref|Cpageref|namecref|nameCref|lcnamecref|labelcref|crefrange|Crefrange|cpagerefrange|Cpagerefrange|zcref|subref|hyperref\[|Vref|fref|Fref|tabref|figref|secref)\*?$/;
/** natbib, biblatex and plain citation commands, with up to two optional arguments (biblatex's `\cites` takes more). */
export const CITE_COMMANDS = /\\(?:[a-zA-Z]*cite[a-zA-Z]*|nocite|bibentry|footfullcite|citeauthor|citeyear|citetitle)\*?(?:\[[^\]]*\]|\([^)]*\)){0,2}(?:\{[^{}]*\}(?:\[[^\]]*\]){0,2})*$/;

/** Where the key being typed starts, inside a comma-separated argument of a matching command; or null. */
export function keyArgument(state: EditorState, pos: number, command: RegExp): { from: number } | null {
  const line = state.doc.lineAt(pos);
  const before = line.text.slice(0, pos - line.from);
  const open = before.lastIndexOf('{');
  if (open < 0 || before.indexOf('}', open) >= 0) return null;
  const head = before.slice(0, open);
  if (!command.test(head)) return null;
  if (/(^|[^\\])(\\\\)*%/.test(head)) return null; // in a comment
  const comma = before.lastIndexOf(',');
  const start = Math.max(open, comma) + 1;
  const ws = /^\s*/.exec(before.slice(start))![0].length;
  return { from: line.from + start + ws };
}

// ---------------------------------------------------------------- labels

const EQUATIONS = /^(equation|align|alignat|gather|multline|flalign|eqnarray|subequations)\*?$/;

export function labelSource(data: CompletionData, assist?: AssistData): CompletionSource {
  return async (ctx) => {
    const at = keyArgument(ctx.state, ctx.pos, REF_COMMANDS);
    if (at === null) return null;
    const cmd = /\\([a-zA-Z]+)\*?\{[^{}]*$/.exec(ctx.state.doc.lineAt(ctx.pos).text.slice(0, ctx.pos - ctx.state.doc.lineAt(ctx.pos).from))?.[1] ?? '';
    const scanned = assist ? await assist.labels() : [];
    if (ctx.aborted) return null;
    const session = new Map(data.labels().map((l) => [l.key, l]));
    const seen = new Set<string>();
    const options: Completion[] = [];
    const add = (l: LabelOption): void => {
      if (seen.has(l.key)) return;
      seen.add(l.key);
      const s = session.get(l.key);
      const number = l.number ?? s?.text;
      const page = l.page ?? s?.page;
      const kind = l.kind ?? s?.kind ?? '';
      const detail = [number ? (EQUATIONS.test(kind) ? `(${number})` : number) : '', page ? `p. ${page}` : ''].filter(Boolean).join(' · ');
      options.push({
        label: l.key,
        type: 'variable',
        ...(detail ? { detail } : {}),
        boost: cmd === 'eqref' && (EQUATIONS.test(kind) || l.key.startsWith('eq')) ? 10 : 0,
        ...({ tfExtra: l.context ?? '' } as object),
      });
    };
    for (const l of scanned) add(l);
    for (const l of data.labels()) add({ key: l.key, number: l.text, page: l.page, ...(l.kind ? { kind: l.kind } : {}) });
    return { from: at.from, options, validFor: /^[^,{}\s]*$/ };
  };
}

// ---------------------------------------------------------------- citations

/** Hand the thread back between slices of a long search, so a keystroke is never kept waiting. */
function yieldToInput(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof MessageChannel === 'undefined') return void setTimeout(resolve, 0);
    const ch = new MessageChannel();
    ch.port1.onmessage = () => {
      ch.port1.close();
      resolve();
    };
    ch.port2.postMessage(null);
  });
}

/** About a millisecond of `indexOf` on this machine. */
const SLICE = 1 << 20;
const CAP = 2000;
const SHOWN = 200;

function citeOption(h: BibHit): Completion {
  const r = rowOf(h.bib, h.index);
  const detail = [r.authors, r.year].filter(Boolean).join(' ');
  return { label: r.key, type: 'constant', ...(detail ? { detail } : {}), ...({ tfExtra: r.title } as object) };
}

/** The search row of a hit, for refiltering. */
function hitRow(h: BibHit): string {
  return h.bib.search.slice(h.bib.sStarts[h.index]!, h.bib.sStarts[h.index + 1]!);
}

function citeResult(from: number, query: string, st: SearchState, fallback: readonly Completion[]): CompletionResult {
  const options = st.hits.length > 0 || fallback.length === 0 ? bestHits(st, SHOWN).map(citeOption) : fallback.filter((o) => o.label.toLowerCase().startsWith(query.toLowerCase()));
  return {
    from,
    options,
    filter: false,
    // typing more narrows the hits already found, at once; anything else asks again
    update: (current, f, to, ctx) => {
      if (f !== from) return null;
      const q = ctx.state.sliceDoc(f, to);
      if (!q.startsWith(query) || /[,{}\s]/.test(q.slice(query.length)) || !st.done || st.hits.length >= CAP) return null;
      const words = queryWords(q).map((w) => ' ' + w);
      const whole = ' ' + fold(q).trim();
      const hits = st.hits
        .filter((h) => {
          const row = hitRow(h);
          return words.every((w) => row.includes(w));
        })
        .map((h) => {
          const row = hitRow(h);
          const names = row.indexOf('\x02');
          const rest = row.indexOf('\x03');
          const at = row.indexOf(words[0]!);
          return { ...h, score: row.startsWith(whole) ? 4 : at < names ? 3 : at < rest ? 2 : 1 };
        });
      void current;
      return citeResult(from, q, { bib: 0, from: 0, hits, done: true }, fallback);
    },
  };
}

export function citationSource(data: CompletionData, assist?: AssistData): CompletionSource {
  return async (ctx) => {
    const at = keyArgument(ctx.state, ctx.pos, CITE_COMMANDS);
    if (at === null) return null;
    const pending = assist?.bibs.refresh();
    if (pending) await pending.catch(() => undefined);
    if (ctx.aborted) return null;
    const query = ctx.state.sliceDoc(at.from, ctx.pos);
    const bibs = assist?.bibs.current() ?? [];
    const st: SearchState = { bib: 0, from: 0, hits: [], done: false };
    for (;;) {
      searchStep(bibs, query, st, SLICE, CAP);
      if (st.done) break;
      await yieldToInput();
      if (ctx.aborted) return null;
    }
    // without a bibliography read: the keys the session knows from the last typeset
    const fallback: Completion[] = bibs.length > 0 ? [] : data.citations().map((c) => ({ label: c.key, type: 'constant', ...(c.label ? { detail: c.label } : {}) }));
    return citeResult(at.from, query, st, fallback);
  };
}

// ---------------------------------------------------------------- environments

/** The names of the `\begin`s still open at `pos`, innermost first. */
export function openEnvironments(state: EditorState, pos: number): string[] {
  const stack: string[] = [];
  const last = state.doc.lineAt(pos).number;
  const first = Math.max(1, last - 3000);
  for (let n = first; n <= last; n++) {
    const line = state.doc.line(n);
    const text = line.text.slice(0, Math.min(line.length, pos - line.from)).replace(/(^|[^\\])((?:\\\\)*)%.*$/, '$1$2');
    const re = /\\(begin|end)\s*\{([^{}\\%]*)\}/g;
    for (let m = re.exec(text); m !== null; m = re.exec(text)) {
      if (m[1] === 'begin') stack.push(m[2]!.trim());
      else {
        const i = stack.lastIndexOf(m[2]!.trim());
        if (i >= 0) stack.length = i;
      }
    }
  }
  return [...new Set(stack.reverse())];
}

/**
 * Accept an environment after `\begin{`: its name, the closing brace if missing, and when nothing
 * follows on the line and the environment is not closed already, a line for the cursor and the
 * `\end{…}` below it, indented by the project's settings (the same as Return there). One undo step.
 */
export function environmentTransaction(state: EditorState, name: string, from: number, to: number): Transaction {
  // replace the whole name being typed, also what follows the cursor up to the brace
  const rest = /^[^{}\\%\s]*/.exec(state.sliceDoc(to, to + 100))![0];
  const end = to + rest.length;
  const closed = state.sliceDoc(end, end + 1) === '}';
  const first = { changes: { from, to: end, insert: closed ? name : name + '}' }, selection: EditorSelection.cursor(from + name.length + 1), userEvent: 'input.complete' };
  const mid = state.update(first).state;
  if (environmentToClose(mid, from + name.length + 1) === null) return state.update(first);
  return state.update(first, { ...newlineSpec(mid), sequential: true, userEvent: 'input.complete' });
}

export function applyEnvironment(view: EditorView, name: string, from: number, to: number): void {
  view.dispatch(environmentTransaction(view.state, name, from, to));
}

export function environmentSource(assist?: AssistData): CompletionSource {
  return async (ctx) => {
    const m = ctx.matchBefore(/\\(begin|end)\s*\{[^{}\\%\s]*$/);
    if (m === null) return null;
    const line = ctx.state.doc.lineAt(ctx.pos);
    if (/(^|[^\\])(\\\\)*%/.test(line.text.slice(0, m.from - line.from))) return null;
    const from = m.from + m.text.indexOf('{') + 1;
    const isEnd = m.text.startsWith('\\end');
    const closedAfter = /^[^{}\\%\s]*\}/.test(ctx.state.sliceDoc(ctx.pos, ctx.pos + 100));
    if (isEnd) {
      const open = openEnvironments(ctx.state, m.from);
      if (open.length === 0) return null;
      const options = open.map((name, i): Completion => ({ label: name, type: 'type', boost: 99 - i, apply: closedAfter ? name : name + '}' }));
      return { from, options, validFor: /^[^{}\\%\s]*$/ };
    }
    const names = new Set<string>(LATEX_ENVIRONMENTS);
    const known = assist ? await assist.environments() : { packages: [], defined: [], used: [] };
    if (ctx.aborted) return null;
    for (const p of known.packages) for (const e of PACKAGE_ENVIRONMENTS[p] ?? []) names.add(e);
    for (const e of known.defined) names.add(e);
    // the engine's: every environment defined once the preamble is read, those of packages
    // TeXforge has no list for among them
    const engine = engineEnvironments(assist?.engine?.() ?? null);
    for (const e of engine.keys()) names.add(e);
    // what this file uses (the name being typed is not one: the project's scan of this buffer
    // has it too, so it is left out there unless this file uses it elsewhere)
    const text = ctx.state.sliceDoc(0, Math.min(ctx.state.doc.length, 400_000));
    const here = new Set<string>();
    for (const mm of text.matchAll(/\\begin\s*\{([^{}\\%\s]+)\}/g)) if (mm.index !== m.from) here.add(mm[1]!);
    const typed = ctx.state.sliceDoc(from, ctx.pos) + /^[^{}\\%\s]*/.exec(ctx.state.sliceDoc(ctx.pos, ctx.pos + 100))![0];
    for (const e of here) names.add(e);
    for (const e of known.used) if (e !== typed || here.has(e)) names.add(e);
    const options = [...names].map((name): Completion => {
      const e = engine.get(name);
      const boost = known.defined.includes(name) ? 3 : e?.origin === 'preamble' ? 1 : 0;
      return {
        label: name,
        type: 'type',
        apply: (view, _c, f, t) => applyEnvironment(view, name, f, t),
        ...(e?.display ? { detail: e.display } : {}),
        ...(boost ? { boost } : {}),
      };
    });
    return { from, options, validFor: /^[^{}\\%\s]*$/ };
  };
}

// ---------------------------------------------------------------- the extension

/** Commands after a backslash only when asked for (Ctrl-Space): typing `\item` and Return must make a new line. */
export const explicitCommands: CompletionSource = (ctx: CompletionContext) => (ctx.explicit ? commandSource(ctx) : null);

/** The extra column (title of an entry, what a label labels). */
const extraColumn = {
  render(completion: Completion): Node | null {
    const extra = (completion as Completion & { tfExtra?: string }).tfExtra;
    if (!extra) return null;
    const span = document.createElement('span');
    span.className = 'cm-tf-completion-extra';
    span.textContent = extra;
    span.title = extra;
    return span;
  },
  position: 80,
};

const theme = EditorView.baseTheme({
  '.cm-tooltip.cm-tooltip-autocomplete > ul': { maxWidth: 'min(56em, 90vw)' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li': { display: 'flex', alignItems: 'baseline', gap: '0.6em' },
  '.cm-completionLabel': { flex: '0 0 auto' },
  '.cm-completionDetail': { flex: '0 0 auto', fontStyle: 'normal', opacity: '0.75', marginLeft: '0.2em' },
  '.cm-tf-completion-extra': { flex: '1 1 auto', minWidth: '0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', opacity: '0.6', maxWidth: '30em' },
});

/** The completion sources the language at the cursor gives (`autocomplete` language data): the first that answers. */
function languageSource(cx: CompletionContext): CompletionResult | null | Promise<CompletionResult | null> {
  for (const source of cx.state.languageDataAt<CompletionSource | readonly (string | Completion)[]>('autocomplete', cx.pos)) {
    if (typeof source !== 'function') continue;
    const r = source(cx);
    if (r) return r;
  }
  return null;
}

export function assistCompletion(data: CompletionData, assist?: AssistData): Extension {
  return [
    autocompletion({
      override: [
        assist ? engineCommandSource({ engine: () => assist.engine?.() ?? null, ...(assist.commands ? { commands: () => assist.commands!() } : {}) }) : explicitCommands,
        environmentSource(assist),
        labelSource(data, assist),
        citationSource(data, assist),
        fileSource(data),
        // in a .bib file: entry types, field names, values the project uses (bib/write.ts)
        bibCompletionSource,
        // a language's own (MetaPost's words, metapost/)
        languageSource,
      ],
      activateOnTyping: true,
      icons: false,
      maxRenderedOptions: 200,
      addToOptions: [extraColumn],
    }),
    theme,
  ];
}
