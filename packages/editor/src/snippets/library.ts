/**
 * The snippets in force (docs/18 §3.1): TeXforge's own, the user's and the project's files, in
 * that order of rising precedence, with `clearsnippets` applied, indexed for a keystroke. Pure.
 */

import { parseSnippetFile, type CommandDef, type FileProblem, type SnippetDef, type SnippetFile, type SourceKind } from './file.ts';

export interface Snippet extends SnippetDef {
  source: SourceKind;
  /** Unique in the library: `<source>:<file>:<line>`. */
  key: string;
  /** Why it cannot run (its code needs the project to be allowed), or null. */
  inert: string | null;
  /** The compiled trigger of a regular-expression snippet (anchored at the end). */
  re: RegExp | null;
  /** Definition order across the library (later wins a tie). */
  order: number;
}

export interface Command {
  /** `user.ID`, `project.ID` or `builtin.ID`. */
  id: string;
  title: string;
  source: SourceKind;
  key: string | null;
  menu: string | null;
  file: string;
  line: number;
  /** JavaScript, or a snippet the command inserts. */
  code: string | null;
  snippet: Snippet | null;
  inert: string | null;
  /** The `global js` blocks of its file. */
  globals: GlobalCode[];
}

/** A `global js` block: its code and the file's line it starts on. */
export interface GlobalCode {
  source: string;
  line: number;
}

export interface LibraryFile {
  source: SourceKind;
  /** A name for people: `latex.snippets`, `~/…/snippets/mine.snippets`, `.texforge/snippets/x.snippets`. */
  file: string;
  text: string;
}

export interface LibraryOptions {
  /** The user turned a project's scripts off (setting `snippets.project`): its files are not read. */
  projectOff?: boolean;
}

/**
 * The rule for a project's files (docs/18 §8; the owner's decision, 2026-12-18): their snippets
 * and their code run without asking, like the user's own, inside the same sandbox; regular
 * expressions that could hang are refused (parse option `untrusted`); a setting turns a project's
 * scripts off, and the window says, once, when a project brings its own. Kept here, in one place,
 * so that the rule can change here alone: `'ask'` makes a kind inert until allowed.
 */
export const PROJECT_RULE = {
  declarative: 'run' as 'run' | 'ask',
  code: 'run' as 'run' | 'ask',
  inertReason: 'this project’s scripts are not allowed to run',
};

export function mayRun(source: SourceKind, hasCode: boolean, o: LibraryOptions & { projectAllowed?: boolean }): string | null {
  if (source !== 'project') return null;
  const rule = hasCode ? PROJECT_RULE.code : PROJECT_RULE.declarative;
  return rule === 'run' || o.projectAllowed ? null : PROJECT_RULE.inertReason;
}

const RANK: Record<SourceKind, number> = { builtin: 0, user: 1, project: 2 };
const TAIL = 400;

export interface Match {
  snippet: Snippet;
  /** Where the trigger starts in the document. */
  from: number;
  /** The trigger's match: [whole, groups…] (a plain trigger: [trigger]). */
  captures: string[];
}

const isWordChar = (c: string | undefined): boolean => c !== undefined && /[\p{L}\p{N}_]/u.test(c);

/** Does `s` (a plain or a matched trigger at `start` of `before`) start where its boundary allows? */
export function boundaryOk(s: Snippet, before: string, start: number, first: string): boolean {
  switch (s.boundary) {
    case 'inword':
      return true;
    case 'line':
      return before.slice(0, start).trim() === '';
    case 'space':
      return start === 0 || /\s/.test(before[start - 1]!);
    case 'word':
      // a letter after a backslash is part of a command's name: `\cdot` is not `c` and `dot`
      if (start > 0 && before[start - 1] === '\\' && /[A-Za-z@]/.test(first)) return false;
      return start === 0 || isWordChar(before[start - 1]) !== isWordChar(first);
  }
}

export class SnippetLibrary {
  readonly snippets: Snippet[] = [];
  readonly commands: Command[] = [];
  readonly problems: FileProblem[] = [];
  readonly files: SnippetFile[] = [];
  /** Plain triggers by their last character; regular-expression snippets apart. */
  readonly #byLast = new Map<string, Snippet[]>();
  readonly #regex: Snippet[] = [];
  readonly #visual: Snippet[] = [];

  static empty(): SnippetLibrary {
    return new SnippetLibrary([]);
  }

  constructor(files: readonly LibraryFile[], o: LibraryOptions = {}) {
    const sorted = [...files].filter((f) => !(o.projectOff && f.source === 'project')).sort((a, b) => RANK[a.source] - RANK[b.source]);
    let order = 0;
    const commandIds = new Set<string>();
    for (const f of sorted) {
      const parsed = parseSnippetFile(f.text, f.file, { untrusted: f.source === 'project' });
      this.files.push(parsed);
      this.problems.push(...parsed.problems);
      // clearsnippets: lower sources' snippets go
      if (parsed.clearAll || parsed.clear.length) {
        const clear = new Set(parsed.clear);
        for (let i = this.snippets.length - 1; i >= 0; i--) {
          const s = this.snippets[i]!;
          if (RANK[s.source] < RANK[f.source] && (parsed.clearAll || clear.has(s.trigger))) this.snippets.splice(i, 1);
        }
      }
      const globals = parsed.globals.map((g) => ({ source: g.source, line: g.line + 1 }));
      for (const d of parsed.snippets) {
        const s: Snippet = {
          ...d,
          source: f.source,
          key: `${f.source}:${f.file}:${d.line}`,
          inert: mayRun(f.source, d.code, o),
          re: d.regex ? new RegExp(`(?:${d.trigger})$`) : null,
          order: order++,
        };
        if (d.regex && !s.re) continue;
        this.snippets.push(s);
        if (d.key || d.menu) {
          const id = commandId(f.source, d.trigger && /^[\w.-]+$/.test(d.trigger) && !d.regex ? d.trigger : d.description || `line-${d.line}`);
          if (commandIds.has(id)) this.problems.push({ file: f.file, line: d.line, message: `a command “${id}” is already defined`, severity: 'error' });
          else {
            commandIds.add(id);
            this.commands.push({ id, title: d.description || d.trigger, source: f.source, key: d.key, menu: d.menu, file: f.file, line: d.line, code: null, snippet: s, inert: s.inert, globals });
          }
        }
      }
      for (const c of parsed.commands) {
        const id = commandId(f.source, c.id);
        if (commandIds.has(id)) {
          this.problems.push({ file: f.file, line: c.line, message: `a command “${id}” is already defined`, severity: 'error' });
          continue;
        }
        commandIds.add(id);
        this.commands.push(commandOf(f.source, id, c, globals, mayRun(f.source, true, o)));
      }
    }
    for (const s of this.snippets) {
      if (!s.trigger) continue;
      if (s.visual) this.#visual.push(s);
      if (s.re) this.#regex.push(s);
      else {
        const last = s.trigger[s.trigger.length - 1]!;
        const list = this.#byLast.get(last) ?? [];
        list.push(s);
        this.#byLast.set(last, list);
      }
    }
  }

  /**
   * The snippets whose trigger ends `before` (the line up to the cursor, `lineFrom` its position
   * in the document) and may start there; best first (priority, source, longer match, later).
   * `auto`: only those that expand without Tab, else only those that wait for it. Visual
   * snippets (`v`) expand only over a selection (`visualFor`).
   */
  candidates(before: string, lineFrom: number, auto: boolean): Match[] {
    const out: Match[] = [];
    if (before === '') return out;
    const last = before[before.length - 1]!;
    for (const s of this.#byLast.get(last) ?? []) {
      if (s.visual || auto !== s.auto) continue;
      if (!before.endsWith(s.trigger)) continue;
      const start = before.length - s.trigger.length;
      if (!boundaryOk(s, before, start, s.trigger[0]!)) continue;
      out.push({ snippet: s, from: lineFrom + start, captures: [s.trigger] });
    }
    if (this.#regex.length) {
      const tailFrom = before.length > TAIL ? before.length - TAIL : 0;
      const tail = before.slice(tailFrom);
      for (const s of this.#regex) {
        if (s.visual || auto !== s.auto) continue;
        const m = s.re!.exec(tail);
        if (!m || m[0] === '') continue;
        const start = tailFrom + m.index;
        if (!boundaryOk(s, before, start, m[0][0]!)) continue;
        out.push({ snippet: s, from: lineFrom + start, captures: [...m].map((x) => x ?? '') });
      }
    }
    return sortMatches(out);
  }

  /** Visual snippets whose trigger is exactly `typed` (typed over a selection). */
  visualFor(typed: string): Snippet[] {
    return this.#visual.filter((s) => (s.re ? s.re.test(typed) : s.trigger === typed)).sort(bySnippet);
  }

  /** Snippets with a trigger, for Insert Snippet… (best of each trigger first). */
  listed(): Snippet[] {
    return [...this.snippets].sort((a, b) => a.trigger.localeCompare(b.trigger) || bySnippet(a, b));
  }

  /** The command `id`, if any. */
  command(id: string): Command | undefined {
    return this.commands.find((c) => c.id === id);
  }

  /** The `global js` blocks of a snippet's file. */
  globalsOf(s: Snippet): GlobalCode[] {
    return this.files.find((f) => f.file === s.file)?.globals.map((g) => ({ source: g.source, line: g.line + 1 })) ?? [];
  }
}

function bySnippet(a: Snippet, b: Snippet): number {
  return b.priority - a.priority || RANK[b.source] - RANK[a.source] || b.order - a.order;
}

function sortMatches(ms: Match[]): Match[] {
  return ms.sort((a, b) => b.snippet.priority - a.snippet.priority || RANK[b.snippet.source] - RANK[a.snippet.source] || b.captures[0]!.length - a.captures[0]!.length || b.snippet.order - a.snippet.order);
}

/**
 * A command's id: `script.<source>.<name>`, a namespace of its own (the registry's ids are
 * `project.…`, `edit.…`; a snippet file's command must never take one of theirs).
 */
function commandId(source: SourceKind, name: string): string {
  const slug = name.trim().replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 100) || 'command';
  return `script.${source}.${slug}`;
}

/** The ids of snippet files' commands (`script.user.wrap`). */
export const SCRIPT_COMMAND_ID = /^script\.(user|project|builtin)\.[\w.-]{1,100}$/;

function commandOf(source: SourceKind, id: string, c: CommandDef, globals: GlobalCode[], inert: string | null): Command {
  return { id, title: c.title, source, key: c.key, menu: c.menu, file: c.file, line: c.line, code: c.source, snippet: null, inert, globals };
}
