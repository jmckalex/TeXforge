/**
 * Completion (docs/09 §7): commands and environments from a shipped table; `\ref` and `\cite`
 * keys from the session's `Structure` message, with their text and page; file names of the
 * project for `\input`, `\include`, `\includegraphics` and the bibliography commands.
 */

import {
  autocompletion, snippetCompletion, type Completion, type CompletionContext, type CompletionResult, type CompletionSource,
} from '@codemirror/autocomplete';
import type { EditorState, Extension } from '@codemirror/state';
import { COMMANDS, ENVIRONMENTS } from './completions-data.ts';
import { choiceCompletionSource } from './insert.ts';
import { relative } from './fixes/plan.ts';

export interface Label {
  key: string;
  text: string;
  page: string;
  kind?: string;
}

export interface Citation {
  key: string;
  label?: string;
}

/** What completion knows of the project; the pane fills it from the session and the shell. */
export interface CompletionData {
  labels(): readonly Label[];
  citations(): readonly Citation[];
  /** Project files (project-relative paths), possibly after a round trip. */
  files(): readonly string[] | Promise<readonly string[]>;
  /** The file being edited (project-relative), to offer paths relative to it as well. */
  current(): string | null;
  /** The folder of the document typeset ('' or absent: the project's): file names are written from it. */
  folder?(): string;
}

const REF_COMMANDS = /\\(?:ref|eqref|pageref|autoref|nameref|vref|vpageref|cref|Cref|cpageref|Cpageref|labelcref|crefrange|Crefrange|zcref|hyperref\[)\*?$/;
const CITE_COMMANDS = /\\(?:[a-zA-Z]*cite[a-zA-Z]*|nocite|bibentry)\*?(?:\[[^\]]*\]){0,2}$/;
const FILE_COMMANDS = /\\(input|include|includeonly|subfile|includegraphics|includepdf|includesvg|bibliography|addbibresource|lstinputlisting|inputminted|import|subimport)\*?(?:\[[^\]]*\])?(?:\{[^}]*\})?$/;

const IMAGE = /\.(pdf|png|jpe?g|eps|svg|gif|bmp|tiff?)$/i;

function commandCompletions(): Completion[] {
  return COMMANDS.map((c) => {
    const label = '\\' + c.name;
    if (c.args === '') return { label, type: 'keyword' };
    let k = 1;
    const tpl = label + c.args.replace(/\{\}/g, () => `{\${${k++}}}`).replace(/\[\]/g, '');
    return snippetCompletion(tpl + '${}', { label, type: 'function', detail: c.args });
  });
}

let commandList: Completion[] | null = null;

/** Commands after a backslash. */
export const commandSource: CompletionSource = (ctx) => {
  const m = ctx.matchBefore(/\\[a-zA-Z@]*\*?/);
  if (m === null) return null;
  if (m.from > 0 && ctx.state.sliceDoc(m.from - 1, m.from) === '\\') return null; // \\ is a line break
  commandList ??= commandCompletions();
  return { from: m.from, options: commandList, validFor: /^\\[a-zA-Z@]*\*?$/ };
};

/** The environment names of the open `\begin`s before `pos`, innermost first. */
function openEnvironments(state: EditorState, pos: number): string[] {
  const out: string[] = [];
  const first = Math.max(1, state.doc.lineAt(pos).number - 2000);
  const stack: string[] = [];
  for (let n = first; n <= state.doc.lineAt(pos).number; n++) {
    const line = state.doc.line(n);
    const text = line.text.slice(0, Math.min(line.length, pos - line.from)).replace(/(^|[^\\])((?:\\\\)*)%.*$/, '$1$2');
    const re = /\\(begin|end)\s*\{([^{}\\%]*)\}/g;
    for (let m = re.exec(text); m !== null; m = re.exec(text)) {
      if (m[1] === 'begin') stack.push(m[2]!);
      else {
        const i = stack.lastIndexOf(m[2]!);
        if (i >= 0) stack.length = i;
      }
    }
  }
  for (let i = stack.length - 1; i >= 0; i--) if (!out.includes(stack[i]!)) out.push(stack[i]!);
  return out;
}

/** Environment names after `\begin{` and `\end{`. */
export const environmentSource: CompletionSource = (ctx) => {
  const m = ctx.matchBefore(/\\(begin|end)\s*\{[^{}\\%\s]*$/);
  if (m === null) return null;
  const from = m.from + m.text.indexOf('{') + 1;
  const isEnd = m.text.startsWith('\\end');
  const closed = ctx.state.sliceDoc(ctx.pos, ctx.pos + 1) === '}' || /^[^{}\\%\s]*\}/.test(ctx.state.sliceDoc(ctx.pos, ctx.pos + 60));
  const names = new Set<string>(ENVIRONMENTS);
  // environments already used in the document
  const text = ctx.state.sliceDoc(0, Math.min(ctx.state.doc.length, 200_000));
  for (const mm of text.matchAll(/\\begin\s*\{([^{}\\%\s]+)\}/g)) names.add(mm[1]!);
  const open = isEnd ? openEnvironments(ctx.state, m.from) : [];
  const options: Completion[] = [];
  for (const [i, name] of open.entries()) options.push({ label: name, type: 'type', boost: 99 - i, apply: closed ? name : name + '}' });
  for (const name of names) if (!open.includes(name)) options.push({ label: name, type: 'type', apply: closed ? name : name + '}' });
  return { from, options, validFor: /^[^{}\\%\s]*$/ };
};

/** The key being typed inside a comma-separated argument after `cmd{`: its start, or null. */
function keyArgument(ctx: CompletionContext, command: RegExp): { from: number } | null {
  const line = ctx.state.doc.lineAt(ctx.pos);
  const before = line.text.slice(0, ctx.pos - line.from);
  const open = before.lastIndexOf('{');
  if (open < 0 || before.indexOf('}', open) >= 0) return null;
  if (!command.test(before.slice(0, open))) return null;
  const comma = before.lastIndexOf(',');
  const start = Math.max(open, comma) + 1;
  const ws = /^\s*/.exec(before.slice(start))![0].length;
  return { from: line.from + start + ws };
}

export function referenceSource(data: CompletionData): CompletionSource {
  return (ctx) => {
    const at = keyArgument(ctx, REF_COMMANDS);
    if (at === null) return null;
    const options: Completion[] = data.labels().map((l) => ({
      label: l.key,
      type: 'variable',
      detail: l.page ? `p. ${l.page}` : undefined,
      info: l.text || undefined,
      section: l.kind,
    }));
    return { from: at.from, options, validFor: /^[^,{}\s]*$/ };
  };
}

export function citationSource(data: CompletionData): CompletionSource {
  return (ctx) => {
    const at = keyArgument(ctx, CITE_COMMANDS);
    if (at === null) return null;
    const options: Completion[] = data.citations().map((c) => ({ label: c.key, type: 'constant', detail: c.label }));
    return { from: at.from, options, validFor: /^[^,{}\s]*$/ };
  };
}

export function fileSource(data: CompletionData): CompletionSource {
  return async (ctx): Promise<CompletionResult | null> => {
    const line = ctx.state.doc.lineAt(ctx.pos);
    const before = line.text.slice(0, ctx.pos - line.from);
    const open = before.lastIndexOf('{');
    if (open < 0 || before.indexOf('}', open) >= 0) return null;
    const m = FILE_COMMANDS.exec(before.slice(0, open));
    if (m === null) return null;
    const cmd = m[1]!;
    const comma = cmd === 'includeonly' || cmd === 'bibliography' ? before.lastIndexOf(',') : -1;
    const from = line.from + Math.max(open, comma) + 1;
    const files = await data.files();
    // names as TeX reads them: from the folder of the document typeset
    const folder = data.folder?.() ?? '';
    const options: Completion[] = [];
    for (const path of files) {
      const f = folder === '' ? path : relative(folder, path);
      let label: string | null = null;
      if (cmd === 'includegraphics' || cmd === 'includesvg') label = IMAGE.test(f) ? f : null;
      else if (cmd === 'includepdf') label = /\.pdf$/i.test(f) ? f : null;
      else if (cmd === 'bibliography') label = /\.bib$/i.test(f) ? f.replace(/\.bib$/i, '') : null;
      else if (cmd === 'addbibresource') label = /\.bib$/i.test(f) ? f : null;
      else if (cmd === 'include' || cmd === 'includeonly') label = /\.tex$/i.test(f) ? f.replace(/\.tex$/i, '') : null;
      else if (cmd === 'input' || cmd === 'subfile' || cmd === 'import' || cmd === 'subimport') label = /\.(tex|ltx|sty|cls|tikz|pgf)$/i.test(f) ? f.replace(/\.tex$/i, '') : null;
      else label = f;
      if (label !== null && path !== data.current()) options.push({ label, type: 'text' });
    }
    return { from, options, validFor: /^[^,{}]*$/ };
  };
}

export function texCompletion(data: CompletionData): Extension {
  return autocompletion({
    // a snippet's choice first: while its field is current, its values are what completion offers
    override: [choiceCompletionSource, commandSource, environmentSource, referenceSource(data), citationSource(data), fileSource(data)],
    activateOnTyping: true,
    icons: false,
  });
}
