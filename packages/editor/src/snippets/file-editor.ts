/**
 * Editing a snippet file in the app (docs/18 §3, the Snippets page): its syntax coloured
 * (directives, triggers and descriptions, fields, code, comments), and its problems marked as
 * they are typed, from the same parser the library uses.
 */

import { HighlightStyle, StreamLanguage, syntaxHighlighting, type StringStream } from '@codemirror/language';
import { linter, lintGutter, type Diagnostic } from '@codemirror/lint';
import type { Extension } from '@codemirror/state';
import { tags as t } from '@lezer/highlight';

import { parseSnippetFile } from './file.ts';
import { SnippetLibrary } from './library.ts';
import type { SourceKind } from './file.ts';
import { syn } from '../theme-colors.ts';

interface State {
  /** Inside a snippet's body, a command's or a global block's code, or neither. */
  block: 'none' | 'body' | 'code';
  /** Inside `` `!js `` in a body. */
  js: boolean;
}

const DIRECTIVE = /^(priority|context|key|menu|clearsnippets|extends|post_jump|pre_expand|post_expand)\b/;

const snippetLanguage = StreamLanguage.define<State>({
  name: 'snippets',
  startState: () => ({ block: 'none', js: false }),
  token(stream: StringStream, state: State): string | null {
    if (state.block === 'none') {
      if (stream.sol() && stream.match(/^#.*/)) return 'comment';
      if (stream.sol() && stream.match(/^snippet\b/)) {
        state.block = 'body';
        return 'keyword';
      }
      if (stream.sol() && stream.match(/^(command|global)\b/)) {
        state.block = 'code';
        return 'keyword';
      }
      if (stream.sol() && stream.match(DIRECTIVE)) return 'keyword';
      if (stream.match(/^"(?:[^"\\]|\\.)*"/)) return 'string';
      if (stream.match(/^\S+/)) return 'variableName';
      stream.next();
      return null;
    }
    if (stream.sol() && stream.match(/^end(snippet|command|global)\s*$/)) {
      state.block = 'none';
      state.js = false;
      return 'keyword';
    }
    if (state.block === 'code') {
      stream.skipToEnd();
      return 'meta';
    }
    // a body: fields, code, escapes; TeX as text
    if (state.js) {
      if (stream.skipTo('`')) {
        stream.next();
        state.js = false;
      } else stream.skipToEnd();
      return 'meta';
    }
    if (stream.match(/^`!js\b/)) {
      state.js = true;
      return 'meta';
    }
    if (stream.match(/^\$\{\d+(?=[:|/}])/) || stream.match(/^\$\d+/) || stream.match(/^\$\{[A-Z_]+/) || stream.match(/^\$[A-Z_]{2,}/)) return 'atom';
    if (stream.match(/^\\\d/)) return 'atom';
    if (stream.match(/^\\[A-Za-z@]+/)) return 'typeName';
    if (stream.match(/^[{}]/)) return 'bracket';
    stream.next();
    return null;
  },
  languageData: { commentTokens: { line: '#' } },
});

const snippetHighlight = HighlightStyle.define([
  { tag: t.keyword, ...syn('keyword', 'var(--accent, #2f6fde)', { weight: '600' }) },
  { tag: t.comment, ...syn('comment', 'var(--muted, #6b6b70)', { style: 'italic' }) },
  { tag: t.string, ...syn('string', '#2e7d32') },
  { tag: t.atom, ...syn('constant', '#8a6d00', { weight: '600' }) },
  { tag: t.meta, ...syn('embedded', '#7b3fb0') },
  { tag: t.typeName, ...syn('command', '#a0522d') },
  { tag: t.variableName, ...syn('variable', 'var(--fg, #1c1c1e)', { weight: '600' }) },
], { themeType: 'light' });

/** The same in the dark appearance (the page's editor follows it, appearance.ts), in the TeX colours' dark tones. */
const snippetHighlightDark = HighlightStyle.define([
  { tag: t.keyword, ...syn('keyword', 'var(--accent, #6ea0ff)', { weight: '600' }) },
  { tag: t.comment, ...syn('comment', 'var(--muted, #9a9aa0)', { style: 'italic' }) },
  { tag: t.string, ...syn('string', '#7ee787') },
  { tag: t.atom, ...syn('constant', '#e3b341', { weight: '600' }) },
  { tag: t.meta, ...syn('embedded', '#d2a8ff') },
  { tag: t.typeName, ...syn('command', '#ffa657') },
  { tag: t.variableName, ...syn('variable', 'var(--fg, #e6e6e6)', { weight: '600' }) },
], { themeType: 'dark' });

/** The problems of a snippet file as the editor marks them. */
export function snippetDiagnostics(text: string, file: string, source: SourceKind): Diagnostic[] {
  const lines = text.split('\n');
  const starts: number[] = [];
  let at = 0;
  for (const l of lines) {
    starts.push(at);
    at += l.length + 1;
  }
  const problems = [...parseSnippetFile(text, file, { untrusted: source === 'project' }).problems];
  // what only the library sees: two commands with one id
  for (const p of new SnippetLibrary([{ source, file, text }]).problems) if (!problems.some((q) => q.line === p.line && q.message === p.message)) problems.push(p);
  return problems.map((p) => {
    const i = Math.max(0, Math.min(lines.length - 1, p.line - 1));
    return { from: starts[i]!, to: starts[i]! + lines[i]!.length, severity: p.severity === 'warning' ? 'warning' : 'error', message: p.message };
  });
}

/** Colours and live problem marks for a snippet file of `source`. */
export function snippetFileEditing(file: () => string, source: () => SourceKind): Extension {
  return [snippetLanguage, syntaxHighlighting(snippetHighlight), syntaxHighlighting(snippetHighlightDark), lintGutter(), linter((view) => snippetDiagnostics(view.state.doc.toString(), file(), source()), { delay: 300 })];
}
