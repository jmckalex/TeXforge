/**
 * Importing other editors' snippets (docs/18 §10) into a TeXforge snippet file: VS Code's JSON
 * (`.json`, `.code-snippets`), UltiSnips' `.snippets`, HyperSnips' `.hsnips`. What maps is
 * written as TeXforge's syntax; what does not (Python, Vimscript, shell, unknown variables) is
 * left out and said, snippet by snippet. Pure.
 */

import { VARIABLES } from './body.ts';
import { parseSnippetFile } from './file.ts';

export type ImportFormat = 'vscode' | 'ultisnips' | 'hypersnips';

export interface ImportReport {
  format: ImportFormat;
  /** Snippets written. */
  imported: number;
  /** What was left out or changed, for people: ““sum”: Python code (`!p) does not map”. */
  notes: string[];
}

export interface ImportResult {
  /** The snippet file to save. */
  text: string;
  report: ImportReport;
}

/** Which format a file is, by its name and then its text. */
export function formatOf(name: string, text: string): ImportFormat | null {
  if (/\.(json|code-snippets)$/i.test(name)) return 'vscode';
  if (/\.hsnips$/i.test(name)) return 'hypersnips';
  if (/\.snippets$/i.test(name)) return 'ultisnips';
  const t = text.trimStart();
  if (t.startsWith('{')) return 'vscode';
  if (/^snippet\s/m.test(text)) return /``/.test(text) ? 'hypersnips' : 'ultisnips';
  return null;
}

export function importSnippets(name: string, text: string): ImportResult {
  const format = formatOf(name, text);
  if (!format) return { text: '', report: { format: 'ultisnips', imported: 0, notes: [`${name}: not a snippet file TeXforge can read (VS Code JSON, UltiSnips or HyperSnips)`] } };
  const r = format === 'vscode' ? fromVSCode(text) : format === 'ultisnips' ? fromUltiSnips(text) : fromHyperSnips(text);
  const header = `# Imported from ${name} (${FORMAT_NAMES[format]}) by TeXforge.\n${r.notes.length ? `# Left out or changed: see the notes when it was imported.\n` : ''}\n`;
  const out = header + r.blocks.join('\n');
  // the result must read: anything that does not is dropped and said
  const parsed = parseSnippetFile(out, name);
  const errors = parsed.problems.filter((p) => p.severity === 'error');
  for (const p of errors) r.notes.push(`line ${p.line} of the result: ${p.message}`);
  return { text: out, report: { format, imported: parsed.snippets.length, notes: r.notes } };
}

const FORMAT_NAMES: Record<ImportFormat, string> = { vscode: 'VS Code', ultisnips: 'UltiSnips', hypersnips: 'HyperSnips' };

interface Converted {
  blocks: string[];
  notes: string[];
}

/** A trigger as a header writes it: quoted when it has spaces or a quote at both ends. */
function headerTrigger(trigger: string, regex: boolean): string {
  const needs = regex || /\s/.test(trigger) || (trigger.length > 1 && trigger[0] === trigger.at(-1) && !/[\w\\]/.test(trigger[0]!));
  if (!needs) return trigger;
  for (const q of ['"', '|', '!', '%', '~', '#']) if (!trigger.includes(q)) return `${q}${trigger}${q}`;
  return `"${trigger}"`;
}

function block(trigger: string, description: string, options: string, body: string, context?: string, regex = false): string {
  const desc = description.replace(/"/g, '\\"');
  return `${context ? `context ${context}\n` : ''}snippet ${headerTrigger(trigger, regex)} "${desc}"${options ? ` ${options}` : ''}\n${body}\nendsnippet\n`;
}

// ---------------------------------------------------------------- VS Code

/** A VS Code body (TextMate syntax: `\` escapes `$`, `}` and `\`) as TeXforge's (TeX as it is). */
export function vscodeBody(src: string, notes: string[], label: string): string {
  let out = '';
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (c === '\\' && i + 1 < src.length && '$}\\'.includes(src[i + 1]!)) {
      const d = src[++i]!;
      // a `$` that TeXforge would read as a field keeps its escape
      out += d === '$' && /[\d{]/.test(src[i + 1] ?? '') ? '\\$' : d;
      continue;
    }
    if (c === '$') {
      const m = /^\$\{?([A-Z_][A-Z_0-9]*)/.exec(src.slice(i));
      if (m && !VARIABLES.has(m[1]!) && !m[1]!.startsWith('TM_')) notes.push(`“${label}”: the variable ${m[1]} is not known here; it gives nothing`);
    }
    out += c;
  }
  return out;
}

function fromVSCode(text: string): Converted {
  const notes: string[] = [];
  const blocks: string[] = [];
  let data: unknown;
  try {
    data = JSON.parse(text.replace(/^\s*\/\/.*$/gm, ''));
  } catch (err) {
    return { blocks, notes: [`not JSON: ${(err as Error).message}`] };
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return { blocks, notes: ['not an object of snippets'] };
  for (const [label, v] of Object.entries(data as Record<string, unknown>)) {
    const s = v as { prefix?: unknown; body?: unknown; description?: unknown; scope?: unknown; isFileTemplate?: unknown };
    if (typeof s !== 'object' || s === null) continue;
    if (typeof s.scope === 'string' && s.scope.trim() && !/(^|,)\s*(latex|tex|bibtex|plaintex|context|markdown_latex_combined)\s*(,|$)/i.test(s.scope)) {
      notes.push(`“${label}”: for ${s.scope}, not LaTeX; left out`);
      continue;
    }
    const prefixes = (Array.isArray(s.prefix) ? s.prefix : [s.prefix]).filter((p): p is string => typeof p === 'string' && p.trim() !== '');
    if (!prefixes.length) {
      notes.push(`“${label}”: no prefix; left out`);
      continue;
    }
    const body = Array.isArray(s.body) ? s.body.map(String).join('\n') : typeof s.body === 'string' ? s.body : null;
    if (body === null) {
      notes.push(`“${label}”: no body; left out`);
      continue;
    }
    if (s.isFileTemplate) notes.push(`“${label}”: a file template in VS Code; here an ordinary snippet`);
    const desc = typeof s.description === 'string' ? s.description : Array.isArray(s.description) ? s.description.join(' ') : label;
    const converted = vscodeBody(body, notes, label);
    // VS Code expands a prefix that is the word before the cursor: option w (`$vec` expands; `\vec` does not)
    for (const p of prefixes) blocks.push(block(p.trim(), desc, 'w', converted));
  }
  return { blocks, notes };
}

// ---------------------------------------------------------------- UltiSnips

/** An UltiSnips body (`\` escapes `` $ ` { } \ ``; `` `!p snip.rv = match.group(1)` ``) as TeXforge's; null when it cannot map. */
export function ultisnipsBody(src: string, why: string[]): string | null {
  let out = '';
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (c === '\\' && i + 1 < src.length && '$`{}\\'.includes(src[i + 1]!)) {
      const d = src[++i]!;
      out += d === '$' && /[\d{]/.test(src[i + 1] ?? '') ? '\\$' : d;
      continue;
    }
    if (c === '`') {
      const end = src.indexOf('`', i + 1);
      if (end < 0) {
        why.push('a backtick without its partner');
        return null;
      }
      const code = src.slice(i + 1, end);
      const group = /^!p\s*(?:snip\.rv\s*=\s*)?match\.group\((\d)\)\s*$/.exec(code);
      if (group) out += `\\${group[1]}`;
      else if (/^!p/.test(code)) {
        why.push('Python code (`!p) does not map; write it as `!js');
        return null;
      } else if (/^!v/.test(code)) {
        why.push('Vimscript (`!v) does not map');
        return null;
      } else {
        why.push('a shell command in backticks does not map');
        return null;
      }
      i = end;
      continue;
    }
    out += c;
  }
  return out;
}

function fromUltiSnips(text: string): Converted {
  const notes: string[] = [];
  const blocks: string[] = [];
  const lines = text.split(/\r?\n/);
  let context: string | null = null;
  let priority: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const head = /^(\S+)\s*(.*)$/.exec(line.trimEnd());
    if (!head || line.startsWith('#')) continue;
    const [, word, rest] = head;
    if (word === 'priority') {
      priority = rest!.trim();
      blocks.push(`priority ${priority}\n`);
      continue;
    }
    if (word === 'clearsnippets') {
      blocks.push(`${line.trim()}\n`);
      continue;
    }
    if (word === 'extends') {
      notes.push(`extends ${rest}: other files are not read; import them too`);
      continue;
    }
    if (word === 'context') {
      context = rest!.trim();
      continue;
    }
    if (word === 'pre_expand' || word === 'post_expand' || word === 'post_jump') {
      notes.push(`line ${i + 1}: ${word} actions (Python) do not map; the snippet after it is imported without it`);
      continue;
    }
    if (word === 'global') {
      const end = lines.findIndex((l, k) => k > i && l.trim() === 'endglobal');
      notes.push(`line ${i + 1}: a global ${rest!.trim()} block (Python) does not map`);
      if (end > 0) i = end;
      continue;
    }
    if (word !== 'snippet') continue;
    const end = lines.findIndex((l, k) => k > i && l.trimEnd() === 'endsnippet');
    if (end < 0) {
      notes.push(`line ${i + 1}: a snippet without endsnippet`);
      break;
    }
    const header = rest!;
    const body = lines.slice(i + 1, end).join('\n');
    const label = header.split(/\s+/)[0] ?? '';
    const why: string[] = [];
    const converted = ultisnipsBody(body, why);
    let ctx = context;
    context = null;
    if (ctx) {
      const known = /^"?\s*(not\s+)?(math|in_mathzone|in_math|text|comment|in_comment|env\([^)]*\)|in_env\([^)]*\))(\(\))?\s*"?$/.exec(ctx);
      if (!known && !/^(math|text|comment|inline|display|preamble|begin|start|verbatim|env\s|not\s)/.test(ctx)) {
        why.push(`its context “${ctx}” (Python) does not map`);
      } else ctx = ctx.replace(/^"|"$/g, '');
    }
    i = end;
    if (converted === null || why.length) {
      notes.push(`“${label}” (line ${i + 1}): ${why.join('; ')}; left out`);
      continue;
    }
    // option e: a custom context in Python
    const opts = /"\s+(\S+)\s*$/.exec(header)?.[1] ?? '';
    if (opts.includes('e')) {
      notes.push(`“${label}”: option e (a Python context) does not map; left out`);
      continue;
    }
    blocks.push(`${ctx ? `context ${ctx}\n` : ''}snippet ${header}\n${converted}\nendsnippet\n`);
  }
  void priority;
  return { blocks, notes };
}

// ---------------------------------------------------------------- HyperSnips

function fromHyperSnips(text: string): Converted {
  const notes: string[] = [];
  const blocks: string[] = [];
  const lines = text.split(/\r?\n/);
  let context: string | null = null;
  let priority: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trimEnd();
    if (!line || line.startsWith('#')) continue;
    const head = /^(\S+)\s*(.*)$/.exec(line)!;
    const [, word, rest] = head;
    if (word === 'priority') {
      priority = rest!.trim();
      blocks.push(`priority ${priority}\n`);
      continue;
    }
    if (word === 'context') {
      const c = rest!.trim();
      context = /^math\(context\)$/.test(c) ? 'math' : /^!math\(context\)$/.test(c) ? 'not math' : null;
      if (context === null) notes.push(`line ${i + 1}: context “${c}” does not map; the next snippet is imported without it`);
      continue;
    }
    if (word === 'global') {
      const end = lines.findIndex((l, k) => k > i && l.trim() === 'endglobal');
      if (end < 0) break;
      blocks.push(`global js\n${lines.slice(i + 1, end).join('\n')}\nendglobal\n`);
      i = end;
      continue;
    }
    if (word !== 'snippet') continue;
    const end = lines.findIndex((l, k) => k > i && l.trimEnd() === 'endsnippet');
    if (end < 0) break;
    let body = lines.slice(i + 1, end).join('\n');
    // ``rv = EXPR`` and blocks that set rv: JavaScript either way; `m` is the match
    body = body.replace(/``([\s\S]*?)``/g, (_all, code: string) => {
      const simple = /^\s*rv\s*=\s*([\s\S]*?);?\s*$/.exec(code);
      const js = simple && !/\n/.test(simple[1]!) ? simple[1]! : `\n(() => { let rv = ''; const m = match;\n${code}\nreturn rv; })()\n`;
      return js.startsWith('\n') ? `\`!js${js.replace(/\n$/, '')}\n\`` : `\`!js (${js.replace(/\bm\[/g, 'match[')})\``;
    });
    // a regular-expression trigger is written between backticks
    const rx = /^`([^`]+)`\s+("(?:[^"\\]|\\.)*")\s*(\S*)$/.exec(rest!.trim());
    const header = rx ? `${headerTrigger(rx[1]!, true)} ${rx[2]} ${rx[3]!.includes('r') ? rx[3] : `r${rx[3]}`}` : rest;
    blocks.push(`${context ? `context ${context}\n` : ''}snippet ${header}\n${body}\nendsnippet\n`);
    context = null;
    i = end;
  }
  return { blocks, notes };
}
