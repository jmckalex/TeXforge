/**
 * Completion and hover from the names the engine has defined after the preamble (docs/09 §7,
 * "Assistance"; the session's `names` message and `definition` request, docs/03 "Defined names").
 *
 * Commands after a backslash (with Ctrl-Space, as before): the shipped table merged with the
 * engine's names and the commands the project defines; each with its arguments as fields to fill
 * in (the pills of insert.ts), from its definition when the engine knows them (`\newcommand`'s
 * count and optional first argument, ltcmd's specification), else from the table. Ranked: the
 * project's own commands first, then those the packages loaded define, then by how often the
 * project writes them; LaTeX's internal names (`@`, expl3's `_` and `:`) only when what is typed
 * has one of those characters. Without the engine's names (before the first typeset, a preamble
 * that does not typeset), the table and the project's commands, as before.
 *
 * Hover: the pointer resting on a command shows what it means now (the session's `\meaning`,
 * shortened, with its arguments and the macro that does the work), in the same tooltip style as
 * a reference's preview and with the same setting.
 */

import { type Completion, type CompletionContext, type CompletionResult, type CompletionSource } from '@codemirror/autocomplete';
import { EditorSelection, Facet, type EditorState, type Extension, type Text, type Transaction } from '@codemirror/state';
import { EditorView, hoverTooltip, type Tooltip } from '@codemirror/view';
import type { DefinedName, Definition, Names } from '@texforge/protocol';
import { COMMANDS } from '../completions-data.ts';
import { constructSpec } from '../insert.ts';
import { referenceAt } from '../ref-preview.ts';

/** What the project's sources say of commands (project-index.ts `commands`). */
export interface ProjectCommands {
  defined: ReadonlySet<string>;
  counts: ReadonlyMap<string, number>;
}

// ---------------------------------------------------------------- arguments

/** One argument in xparse's letters, as the protocol carries them (`O{x} m`). */
export interface ArgSpec {
  type: string;
  open?: string;
  close?: string;
  default?: string;
}

/** Read an argument list in xparse's letters (as names/meaning.ts `specOf` writes it). */
export function parseArgs(spec: string): ArgSpec[] | null {
  const out: ArgSpec[] = [];
  let i = 0;
  const group = (): string | null => {
    if (spec[i] !== '{') return null;
    let depth = 0;
    for (let k = i; k < spec.length; k++) {
      if (spec[k] === '{') depth++;
      else if (spec[k] === '}' && --depth === 0) {
        const g = spec.slice(i + 1, k);
        i = k + 1;
        return g;
      }
    }
    return null;
  };
  while (i < spec.length) {
    const c = spec[i]!;
    i++;
    if (c === ' ') continue;
    if ('mvbos'.includes(c)) out.push(c === 'o' ? { type: 'o', open: '[', close: ']' } : { type: c });
    else if (c === 'O') {
      const d = group();
      if (d === null) return null;
      out.push({ type: 'O', open: '[', close: ']', default: d });
    } else if (c === 't') {
      out.push({ type: 't', open: spec[i++] ?? '' });
    } else if (c === 'r' || c === 'd' || c === 'R' || c === 'D') {
      const open = spec[i++] ?? '';
      const close = spec[i++] ?? '';
      const a: ArgSpec = { type: c, open, close };
      if (c === 'R' || c === 'D') {
        const d = group();
        if (d === null) return null;
        a.default = d;
      }
      out.push(a);
    } else if (c === 'e') {
      const g = group();
      if (g === null) return null;
      out.push({ type: 'e', open: g });
    } else if (c === 'E') {
      const open = spec[i] === '{' ? group() : spec[i++] ?? '';
      const d = group();
      if (open === null || d === null) return null;
      out.push({ type: 'E', open, default: d });
    } else return null;
  }
  return out;
}

/** The arguments as people write them: `[x]{}{}`, `*[]{}`, `(){}`. */
export function argsDisplay(args: readonly ArgSpec[]): string {
  return args
    .map((a) => {
      switch (a.type) {
        case 'm':
        case 'v':
          return '{}';
        case 'o':
          return '[]';
        case 'O':
          return `[${a.default ?? ''}]`;
        case 's':
          return '*';
        case 't':
          return a.open ?? '';
        case 'r':
        case 'R':
        case 'd':
        case 'D':
          return `${a.open ?? ''}${a.close ?? ''}`;
        default:
          return '';
      }
    })
    .join('');
}

/**
 * The insertion of a command with its arguments (insert.ts template): a field for each argument
 * that must be given (`{}`, and `r`'s delimiters); optional ones are left out, as the shipped
 * table leaves them. Null when there is nothing to fill in.
 */
export function commandTemplate(name: string, args: readonly ArgSpec[]): string | null {
  let k = 1;
  let t = '\\' + name;
  for (const a of args) {
    if (a.type === 'm' || a.type === 'v') t += `{\${${k++}}}`;
    else if (a.type === 'r' || a.type === 'R') t += `${a.open ?? ''}\${${k++}}${a.close ?? ''}`;
  }
  return k === 1 ? null : t + '${0}';
}

/** The shipped table's arguments (`{}{}`, `[]{}`) in xparse's letters. */
function tableArgs(args: string): ArgSpec[] {
  const out: ArgSpec[] = [];
  for (const m of args.matchAll(/\{\}|\[\]/g)) out.push(m[0] === '{}' ? { type: 'm' } : { type: 'o', open: '[', close: ']' });
  return out;
}

// ---------------------------------------------------------------- completion

/** `template` over `from`–`to`, its arguments live fields (insert.ts), in one undo step; or the plain name. */
export function commandTransaction(state: EditorState, label: string, template: string | null, from: number, to: number): Transaction {
  if (template === null) return state.update({ changes: { from, to, insert: label }, selection: EditorSelection.cursor(from + label.length), userEvent: 'input.complete' });
  const first = { changes: { from, to }, selection: EditorSelection.cursor(from) };
  const cleared = state.update(first).state;
  return state.update(first, { ...constructSpec(cleared, { template }), sequential: true });
}

/** Boosts (CodeMirror adds them to the match's score, -99 to 99). */
const BOOST = { document: 60, package: 30, table: 15, used: 20 } as const;

/** Whether a name is one of LaTeX's internal ones. */
const internalName = (name: string): boolean => /[@_:]/.test(name);

export interface CommandSourceData {
  engine(): Names | null;
  commands?(): ProjectCommands | Promise<ProjectCommands>;
}

interface Built {
  engine: Names | null;
  project: ProjectCommands | null;
  user: Completion[];
  internal: Completion[];
}

/** The completion options for commands, from the table, the engine's names and the project's. */
export function commandOptions(engine: Names | null, project: ProjectCommands | null): { user: Completion[]; internal: Completion[] } {
  const byName = new Map<string, { args: ArgSpec[] | null; table: boolean; origin: DefinedName['origin'] | null; how?: DefinedName['how'] }>();
  // ConTeXt's names come alone: the shipped table is LaTeX's
  if (engine?.engine !== 'luametatex') for (const c of COMMANDS) byName.set(c.name, { args: c.args === '' ? [] : tableArgs(c.args), table: true, origin: null });
  const env = new Set<string>();
  if (engine) {
    for (const n of engine.names) {
      if (n.kind === 'environment') {
        env.add(n.name);
        continue;
      }
      const known = byName.get(n.name);
      const args = n.args !== undefined ? parseArgs(n.args) : null;
      byName.set(n.name, { args: args ?? known?.args ?? null, table: known?.table ?? false, origin: n.origin, how: n.how });
    }
  }
  for (const c of project?.defined ?? []) if (!byName.has(c)) byName.set(c, { args: null, table: false, origin: 'preamble' });
  const user: Completion[] = [];
  for (const [name, x] of byName) {
    if (internalName(name)) continue;
    // an environment's command (`\theorem`) is offered after `\begin{`, not here, unless the table has it
    if (env.has(name) && !x.table) continue;
    const label = '\\' + name;
    const own = project?.defined.has(name) ?? false;
    const count = project?.counts.get(name) ?? 0;
    const boost = (own ? BOOST.document : x.origin === 'preamble' ? BOOST.package : 0) + (x.table ? BOOST.table : 0) + Math.min(BOOST.used, count);
    const template = x.args ? commandTemplate(name, x.args) : null;
    const display = x.args ? argsDisplay(x.args) : '';
    const extra = own ? 'this document' : x.origin === 'preamble' ? 'package' : '';
    user.push({
      label,
      type: template ? 'function' : 'keyword',
      ...(display ? { detail: display } : {}),
      boost: Math.min(99, boost),
      apply: (view, _c, from, to) => view.dispatch(commandTransaction(view.state, label, template, from, to)),
      ...(extra ? ({ tfExtra: extra } as object) : {}),
    });
  }
  const internal: Completion[] = (engine?.internal ?? []).map((name) => ({ label: '\\' + name, type: 'keyword', boost: -10 }));
  return { user, internal };
}

/**
 * Commands after a backslash, when asked for (Ctrl-Space: typing `\item` and Return must make a
 * new line). The options are made once for each list of names and each scan of the project.
 */
export function engineCommandSource(data: CommandSourceData): CompletionSource {
  let built: Built | null = null;
  return async (ctx: CompletionContext): Promise<CompletionResult | null> => {
    if (!ctx.explicit) return null;
    const m = ctx.matchBefore(/\\[a-zA-Z@_:]*\*?/);
    if (m === null) return null;
    if (m.from > 0 && ctx.state.sliceDoc(m.from - 1, m.from) === '\\') return null; // \\ is a line break
    const project = data.commands ? await data.commands() : null;
    if (ctx.aborted) return null;
    const engine = data.engine();
    if (!built || built.engine !== engine || built.project !== project) built = { engine, project, ...commandOptions(engine, project) };
    const wantsInternal = internalName(m.text.slice(1));
    const options = wantsInternal ? [...built.user, ...built.internal] : built.user;
    return { from: m.from, options, validFor: (text) => /^\\[a-zA-Z@_:]*\*?$/.test(text) && internalName(text.slice(1)) === wantsInternal };
  };
}

/** Environments the engine knows, for `\begin{`: name → its origin and arguments' display. */
export function engineEnvironments(engine: Names | null): Map<string, { origin: DefinedName['origin']; display: string }> {
  const out = new Map<string, { origin: DefinedName['origin']; display: string }>();
  for (const n of engine?.names ?? []) {
    if (n.kind !== 'environment') continue;
    const args = n.args !== undefined ? parseArgs(n.args) : null;
    out.set(n.name, { origin: n.origin, display: args ? argsDisplay(args) : '' });
  }
  return out;
}

// ---------------------------------------------------------------- hover

/** The command under a position: its name (no backslash) and where it is. */
export function commandAt(doc: Text | string, at: number): { name: string; from: number; to: number } | null {
  const text = typeof doc === 'string' ? doc : doc.sliceString(Math.max(0, at - 120), Math.min(doc.length, at + 120));
  const base = typeof doc === 'string' ? 0 : Math.max(0, at - 120);
  const p = at - base;
  const word = (c: string | undefined): boolean => c !== undefined && /[A-Za-z@_:]/.test(c);
  let s = p;
  while (s > 0 && word(text[s - 1])) s--;
  // the backslash: just before the letters, or the position is on it
  let bs = s - 1;
  if (text[p] === '\\') bs = p;
  if (bs < 0 || text[bs] !== '\\') return null;
  // an escaped backslash (`\\name`) is a line break before a word
  let k = bs - 1;
  let slashes = 0;
  while (k >= 0 && text[k] === '\\') {
    slashes++;
    k--;
  }
  if (slashes % 2 === 1) return null;
  let e = bs + 1;
  while (word(text[e])) e++;
  let name = text.slice(bs + 1, e);
  // expl3's names only when they look like them (`\tl_set:Nn`, `\l_tmpa_tl`); else `_` and `:` are text (`\alpha_1`)
  if (!/:/.test(name) && !/^[lgc]_/.test(name)) {
    const m = /^[A-Za-z@]+/.exec(name);
    if (!m) return null;
    name = m[0];
  }
  if (name === '') return null;
  const to = bs + 1 + name.length;
  if (p > to) return null;
  // in a comment: nothing
  const lineStart = text.lastIndexOf('\n', bs) + 1;
  for (let i = lineStart; i < bs; i++) {
    if (text[i] === '\\') i++;
    else if (text[i] === '%') return null;
  }
  return { name, from: base + bs, to: base + to };
}

export type DefinitionSource = (name: string) => Promise<Definition | null>;

/** The pane's answer to a hover over a command. Without one, nothing is shown. */
export const commandDefinitionSource = Facet.define<DefinitionSource, DefinitionSource | null>({ combine: (v) => v[0] ?? null });

const HOW: Record<Definition['how'], string> = {
  macro: 'macro',
  robust: 'robust command',
  document: 'document command',
  primitive: 'TeX primitive',
  register: 'register',
  char: 'character',
  font: 'font',
  other: '',
};

/** What the tooltip shows of a definition. */
export function renderDefinition(view: EditorView, d: Definition): HTMLElement {
  const doc = view.dom.ownerDocument;
  const el = (tag: string, cls: string, text?: string): HTMLElement => {
    const e = doc.createElement(tag);
    e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const dom = el('div', 'tf-ref-preview tf-definition');
  dom.dataset['testid'] = 'command-definition';
  const head = el('div', 'tf-definition-head');
  const args = d.args !== undefined ? parseArgs(d.args) : null;
  head.append(el('span', 'tf-definition-name', '\\' + d.name + (args ? argsDisplay(args) : '')));
  const what = [HOW[d.how], d.origin === 'format' ? 'defined by LaTeX' : 'defined in the preamble'].filter(Boolean).join(', ');
  head.append(el('span', 'tf-definition-what', what));
  dom.append(head);
  if (d.spec !== undefined && d.how === 'document') dom.append(el('div', 'tf-definition-spec', `Arguments: ${d.spec || 'none'}`));
  // a robust command's or an optional argument's macro is the definition people wrote
  const shown = d.inner && (d.how === 'robust' || d.how === 'macro' || d.how === 'document') ? d.inner.meaning : d.meaning;
  dom.append(el('pre', 'tf-definition-meaning', shown));
  return dom;
}

const theme = EditorView.theme({
  '.tf-definition': { maxWidth: '560px' },
  '.tf-definition-head': { display: 'flex', alignItems: 'baseline', gap: '0.8em' },
  '.tf-definition-name': { fontFamily: 'var(--mono, ui-monospace, monospace)', fontWeight: '600' },
  '.tf-definition-what': { color: 'var(--muted, #6b6b70)', fontSize: '11px' },
  '.tf-definition-spec': { color: 'var(--muted, #6b6b70)', fontSize: '11px', marginTop: '2px' },
  '.tf-definition-meaning': {
    fontFamily: 'var(--mono, ui-monospace, monospace)',
    fontSize: '11px',
    margin: '4px 0 0',
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
    maxHeight: '12em',
    overflow: 'hidden',
  },
});

/** How long the pointer rests on a command before its definition shows (ms), as for references. */
export const DEFINITION_HOVER_MS = 350;

/** Hover definitions of commands, on or off (with reference previews: `editor.referencePreviews`). */
export function commandHovers(on: boolean): Extension {
  if (!on) return [];
  const hover = hoverTooltip(
    async (view, pos, side): Promise<Tooltip | null> => {
      const source = view.state.facet(commandDefinitionSource);
      if (!source) return null;
      const p = side < 0 ? pos - 1 : pos;
      const at = commandAt(view.state.doc, p);
      // a reference's own preview has the place (ref-preview.ts)
      if (!at || referenceAt(view.state.doc, p)) return null;
      const d = await source(at.name).catch(() => null);
      if (!d) return null;
      return { pos: at.from, end: at.to, above: false, create: (v) => ({ dom: renderDefinition(v, d) }) };
    },
    { hoverTime: DEFINITION_HOVER_MS, hideOnChange: true },
  );
  return [hover, theme];
}
