/**
 * A snippet file (docs/18 §3.2): UltiSnips' block format with TeXforge's directives. Pure.
 *
 *   # comment
 *   priority N                          the blocks after it
 *   context CONDITION                   \
 *   key KEY                              } the next snippet or command
 *   menu NAME                           /
 *   snippet TRIGGER ["DESCRIPTION" [OPTIONS]] … endsnippet
 *   command ID "TITLE" … endcommand     JavaScript
 *   global js … endglobal               JavaScript run once for the file's code
 *   clearsnippets [TRIGGER …]
 *
 * Nothing stops at a problem: each is reported with its line, and the rest of the file is read.
 */

import { hasCode, parseBody, type BodyNode } from './body.ts';
import { ConditionError, conditionHasCode, parseCondition, type Condition } from './condition.ts';

export type SourceKind = 'builtin' | 'user' | 'project';

export interface FileProblem {
  file: string;
  /** From 1. */
  line: number;
  message: string;
  severity: 'error' | 'warning';
}

export interface SnippetDef {
  /** The trigger as written (a regular expression's source with `r`); '' for none. */
  trigger: string;
  description: string;
  /** The option letters as written. */
  options: string;
  regex: boolean;
  auto: boolean;
  visual: boolean;
  /** Where the trigger may start: after a space or at the line's start (default), at a word boundary, anywhere, only first on its line. */
  boundary: 'space' | 'word' | 'inword' | 'line';
  /** A tab in the body is a tab (`t`); trailing spaces removed (`m`). */
  literalTabs: boolean;
  trimTrailing: boolean;
  body: string;
  nodes: BodyNode[];
  context: Condition | null;
  priority: number;
  key: string | null;
  menu: string | null;
  /** The body or the context holds code. */
  code: boolean;
  file: string;
  /** The `snippet` line, from 1; the body starts on the next. */
  line: number;
}

export interface CommandDef {
  id: string;
  title: string;
  source: string;
  key: string | null;
  menu: string | null;
  file: string;
  line: number;
}

export interface GlobalDef {
  source: string;
  file: string;
  line: number;
}

export interface SnippetFile {
  file: string;
  snippets: SnippetDef[];
  commands: CommandDef[];
  globals: GlobalDef[];
  /** `clearsnippets`: all (true) or these triggers, of lower sources. */
  clearAll: boolean;
  clear: string[];
  problems: FileProblem[];
}

const OPTION_LETTERS = 'wibrAvtmesM';

/** Split `snippet …`'s rest into trigger, description and options (UltiSnips' rules). */
export function splitHeader(rest: string): { trigger: string; description: string; options: string } {
  const r = rest.trim();
  const m = /^(.*\S)\s+"((?:[^"\\]|\\.)*)"(?:\s+(\S*))?\s*$/.exec(r);
  let trigger: string;
  let description = '';
  let options = '';
  if (m) {
    trigger = m[1]!;
    description = m[2]!.replace(/\\"/g, '"');
    options = m[3] ?? '';
  } else trigger = r;
  const regex = options.includes('r');
  if (trigger.length >= 2 && trigger[0] === trigger[trigger.length - 1] && !/[\w\\]/.test(trigger[0]!)) {
    const inner = trigger.slice(1, -1);
    if (regex || (trigger.length > 2 && (/\s/.test(inner) || trigger[0] === '"'))) trigger = inner;
  }
  return { trigger, description, options };
}

/**
 * Could the regular expression backtrack without end? A repeated group that itself holds an
 * unbounded repetition (`(a+)+`, `(\w*)*`, `(?:x+y?)+`). Not a proof; the common traps.
 */
export function riskyRegex(src: string): boolean {
  const stack: boolean[] = []; // per open group: does it hold an unbounded repetition?
  let held = false; // the last closed group held one (for the quantifier after it)
  let lastWasGroup = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (c === '\\') {
      i++;
      lastWasGroup = false;
      continue;
    }
    if (c === '[') {
      // a class: skip to its end
      i++;
      if (src[i] === '^') i++;
      if (src[i] === ']') i++;
      while (i < src.length && src[i] !== ']') i += src[i] === '\\' ? 2 : 1;
      lastWasGroup = false;
      continue;
    }
    if (c === '(') {
      stack.push(false);
      lastWasGroup = false;
      continue;
    }
    if (c === ')') {
      held = stack.pop() ?? false;
      if (held && stack.length > 0) stack[stack.length - 1] = true;
      lastWasGroup = true;
      continue;
    }
    const unbounded = c === '*' || c === '+' || (c === '{' && /^\{\d*,\}/.test(src.slice(i)));
    if (unbounded) {
      if (lastWasGroup && held) return true;
      if (stack.length > 0) stack[stack.length - 1] = true;
    }
    lastWasGroup = false;
  }
  return false;
}

const KEY_RE = /^(?:(?:Mod|Cmd|Meta|Ctrl|Control|Alt|Option|Shift)-)*[^\s-]+$|^(?:(?:Mod|Cmd|Meta|Ctrl|Control|Alt|Option|Shift)-)+-$/;

export interface ParseFileOptions {
  /** A project's file: regular expressions that could backtrack without end are refused. */
  untrusted?: boolean;
}

export function parseSnippetFile(text: string, file: string, o: ParseFileOptions = {}): SnippetFile {
  const out: SnippetFile = { file, snippets: [], commands: [], globals: [], clearAll: false, clear: [], problems: [] };
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const problem = (line: number, message: string, severity: 'error' | 'warning' = 'error'): void => {
    out.problems.push({ file, line, message, severity });
  };
  let priority = 0;
  let pending: { context?: { c: Condition; line: number }; key?: string; menu?: string; line: number } | null = null;
  const takePending = (): NonNullable<typeof pending> | null => {
    const p = pending;
    pending = null;
    return p;
  };

  /** Lines from `i` up to the line that is exactly `end`; returns the body and the index of the end line. */
  const block = (i: number, end: string): { body: string[]; endAt: number } | null => {
    const body: string[] = [];
    for (let k = i; k < lines.length; k++) {
      if (lines[k]!.trimEnd() === end) return { body, endAt: k };
      body.push(lines[k]!);
    }
    return null;
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    const lineNo = i + 1;
    const line = raw.trimEnd();
    if (line.trim() === '' || line.startsWith('#')) continue;
    const word = /^(\S+)\s*(.*)$/.exec(line)!;
    const head = word[1]!;
    const rest = word[2]!;
    switch (head) {
      case 'priority': {
        const n = Number(rest.trim());
        if (!/^-?\d+$/.test(rest.trim())) problem(lineNo, `priority needs a whole number, not “${rest.trim()}”`);
        else priority = n;
        continue;
      }
      case 'context': {
        try {
          const c = parseCondition(rest);
          pending = { ...(pending ?? { line: lineNo }), context: { c, line: lineNo } };
        } catch (e) {
          problem(lineNo, `context: ${e instanceof ConditionError ? e.message : String(e)}`);
          // the next snippet must not expand everywhere: it gets a condition that never holds
          pending = { ...(pending ?? { line: lineNo }), context: { c: { k: 'and', a: { k: 'fact', name: 'math' }, b: { k: 'not', c: { k: 'fact', name: 'math' } } }, line: lineNo } };
        }
        continue;
      }
      case 'key': {
        const k = rest.trim();
        if (!KEY_RE.test(k)) problem(lineNo, `key: “${k}” is not a key (write it as Mod-Alt-t, Ctrl-Shift-m)`);
        else pending = { ...(pending ?? { line: lineNo }), key: k };
        continue;
      }
      case 'menu': {
        const m = rest.trim().replace(/^"(.*)"$/, '$1');
        if (!m) problem(lineNo, 'menu needs the name of a submenu');
        else pending = { ...(pending ?? { line: lineNo }), menu: m };
        continue;
      }
      case 'clearsnippets': {
        const ts = rest.trim().split(/\s+/).filter(Boolean);
        if (ts.length === 0) out.clearAll = true;
        else out.clear.push(...ts);
        continue;
      }
      case 'extends':
        problem(lineNo, 'extends is not supported: every file of a folder is read anyway', 'warning');
        continue;
      case 'post_jump':
      case 'pre_expand':
      case 'post_expand':
        problem(lineNo, `${head} is not supported (it is Python in UltiSnips); the next snippet is read without it`, 'warning');
        continue;
      case 'global': {
        const b = block(i + 1, 'endglobal');
        if (!b) {
          problem(lineNo, 'global has no endglobal');
          i = lines.length;
          continue;
        }
        const lang = rest.trim();
        if (lang === 'js' || lang === '!js') out.globals.push({ source: b.body.join('\n'), file, line: lineNo });
        else problem(lineNo, `global ${lang || '…'}: only JavaScript is supported (global js)`, 'warning');
        i = b.endAt;
        continue;
      }
      case 'command': {
        const p = takePending();
        const b = block(i + 1, 'endcommand');
        if (!b) {
          problem(lineNo, 'command has no endcommand');
          i = lines.length;
          continue;
        }
        i = b.endAt;
        const m = /^([A-Za-z0-9][\w.-]*)(?:\s+"((?:[^"\\]|\\.)*)")?\s*$/.exec(rest.trim());
        if (!m) {
          problem(lineNo, 'command needs a name and a title: command my-name "My Title"');
          continue;
        }
        if (p?.context) problem(p.context.line, 'context applies to snippets, not to commands', 'warning');
        out.commands.push({ id: m[1]!, title: (m[2] ?? m[1]!).replace(/\\"/g, '"'), source: b.body.join('\n'), key: p?.key ?? null, menu: p?.menu ?? null, file, line: lineNo });
        continue;
      }
      case 'snippet': {
        const p = takePending();
        const b = block(i + 1, 'endsnippet');
        if (!b) {
          problem(lineNo, 'snippet has no endsnippet');
          i = lines.length;
          continue;
        }
        i = b.endAt;
        const h = splitHeader(rest);
        const bad = [...h.options].filter((c) => !OPTION_LETTERS.includes(c));
        if (bad.length) problem(lineNo, `unknown option${bad.length > 1 ? 's' : ''} ${bad.join('')} (known: w i b r A v t m)`, 'warning');
        if (!h.trigger && !p?.key && !p?.menu) {
          problem(lineNo, 'snippet needs a trigger (or a key or menu line before it)');
          continue;
        }
        const regex = h.options.includes('r');
        if (regex) {
          try {
            new RegExp(`(?:${h.trigger})$`);
          } catch (e) {
            problem(lineNo, `the trigger is not a regular expression: ${(e as Error).message.replace(/^Invalid regular expression: /, '')}`);
            continue;
          }
          if (o.untrusted && riskyRegex(h.trigger)) {
            problem(lineNo, `the trigger /${h.trigger}/ repeats a repetition, which can make typing hang; a project’s snippets may not use it`);
            continue;
          }
        }
        let body = b.body.join('\n');
        const parsed = parseBody(body, { captures: regex });
        for (const bp of parsed.problems) problem(lineNo + 1 + bp.line, bp.message);
        if (o.untrusted) {
          for (const t of transformsOf(parsed.nodes)) if (riskyRegex(t)) problem(lineNo, `the transformation /${t}/ repeats a repetition; a project’s snippets may not use it`);
        }
        if (h.options.includes('m')) body = body.replace(/[ \t]+$/gm, '');
        const context = p?.context?.c ?? null;
        out.snippets.push({
          trigger: h.trigger,
          description: h.description,
          options: h.options,
          regex,
          auto: h.options.includes('A'),
          visual: h.options.includes('v'),
          boundary: h.options.includes('b') ? 'line' : h.options.includes('w') ? 'word' : h.options.includes('i') || regex ? 'inword' : 'space',
          literalTabs: h.options.includes('t'),
          trimTrailing: h.options.includes('m'),
          body,
          nodes: h.options.includes('m') ? parseBody(body, { captures: regex }).nodes : parsed.nodes,
          context,
          priority,
          key: p?.key ?? null,
          menu: p?.menu ?? null,
          code: hasCode(parsed.nodes) || (context !== null && conditionHasCode(context)),
          file,
          line: lineNo,
        });
        continue;
      }
      case 'endsnippet':
      case 'endcommand':
      case 'endglobal':
        problem(lineNo, `${head} without its start`);
        continue;
      default:
        problem(lineNo, `“${head}” is not a snippet file’s line (snippet, command, global, context, key, menu, priority, clearsnippets, # comment)`);
    }
  }
  if (pending) problem((pending as { line: number }).line, 'context, key or menu is not followed by a snippet or command', 'warning');
  return out;
}

function transformsOf(nodes: readonly BodyNode[]): string[] {
  const out: string[] = [];
  const visit = (ns: readonly BodyNode[]): void => {
    for (const n of ns) {
      if (n.kind === 'transform') out.push(n.transform.re);
      if (n.kind === 'variable' && n.transform) out.push(n.transform.re);
      if (n.kind === 'stop' && n.children) visit(n.children);
      if (n.kind === 'variable' && n.fallback) visit(n.fallback);
    }
  };
  visit(nodes);
  return out;
}
