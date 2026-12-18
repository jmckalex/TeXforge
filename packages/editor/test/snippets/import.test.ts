/**
 * Importing other editors' snippets (src/snippets/import.ts, docs/18 §10): VS Code's JSON,
 * UltiSnips and HyperSnips files become TeXforge snippet files that read without a problem and
 * expand as they did there; what does not map is left out and said.
 */

import { describe, expect, it } from 'vitest';

import { expandBody } from '../../src/snippets/expand.ts';
import { formatOf, importSnippets } from '../../src/snippets/import.ts';
import { SnippetLibrary } from '../../src/snippets/library.ts';

const lib = (text: string) => new SnippetLibrary([{ source: 'user', file: 'imported.snippets', text }]);
const env = { unit: '  ', indent: '' };

describe('importing', () => {
  it('knows the formats', () => {
    expect(formatOf('latex.json', '{}')).toBe('vscode');
    expect(formatOf('tex.code-snippets', '{}')).toBe('vscode');
    expect(formatOf('tex.snippets', 'snippet a')).toBe('ultisnips');
    expect(formatOf('latex.hsnips', '')).toBe('hypersnips');
    expect(formatOf('notes.txt', 'hello')).toBeNull();
  });

  it('reads VS Code’s JSON, its escapes, several prefixes, and leaves other languages out', () => {
    const json = JSON.stringify({
      Fraction: { prefix: ['frac', 'ff'], body: ['\\\\frac{${1:a}}{${2:b}}$0'], description: 'a fraction' },
      Matrix: { prefix: 'mat', body: ['\\\\begin{${1|pmatrix,bmatrix|}}', '\t$0', '\\\\end{$1}'], scope: 'latex' },
      Price: { prefix: 'usd', body: 'costs \\$5 and \\\\\\\\ a break' },
      Python: { prefix: 'def', body: 'def ${1}():', scope: 'python' },
      Clip: { prefix: 'clip', body: '$WORKSPACE_FOLDER' },
    });
    const r = importSnippets('latex.json', json);
    expect(r.report.format).toBe('vscode');
    expect(r.report.imported).toBe(5);
    expect(r.report.notes.join('\n')).toMatch(/“Python”: for python/);
    expect(r.report.notes.join('\n')).toMatch(/WORKSPACE_FOLDER is not known/);
    const l = lib(r.text);
    expect(l.problems.filter((p) => p.severity === 'error')).toEqual([]);
    const frac = l.snippets.find((s) => s.trigger === 'ff')!;
    // VS Code expands the word before the cursor: `$ff` too
    expect(frac.boundary).toBe('word');
    expect(expandBody(frac.nodes, env).text).toBe('\\frac{a}{b}');
    const mat = l.snippets.find((s) => s.trigger === 'mat')!;
    expect(expandBody(mat.nodes, env).text).toBe('\\begin{pmatrix}\n  \n\\end{pmatrix}');
    const usd = l.snippets.find((s) => s.trigger === 'usd')!;
    expect(expandBody(usd.nodes, env).text).toBe('costs $5 and \\\\ a break');
  });

  it('reads UltiSnips, its escapes and contexts, match groups; leaves Python out and says so', () => {
    const src = [
      'priority 10',
      '',
      'context "math()"',
      'snippet "(\\w)hat" "hat" riA',
      '\\hat{`!p snip.rv = match.group(1)`}',
      'endsnippet',
      '',
      'snippet nl "newline" w',
      'a \\\\\\\\ b and \\$1 costs',
      'endsnippet',
      '',
      'snippet date "today"',
      '`!p snip.rv = datetime.now()`',
      'endsnippet',
      '',
      'global !p',
      'def math(): return True',
      'endglobal',
      '',
      'context "in_custom_thing()"',
      'snippet zz "custom"',
      'z',
      'endsnippet',
    ].join('\n');
    const r = importSnippets('tex.snippets', src);
    expect(r.report.imported).toBe(2);
    const notes = r.report.notes.join('\n');
    expect(notes).toMatch(/“date” .*Python code/);
    expect(notes).toMatch(/global !p block/);
    expect(notes).toMatch(/“zz” .*context “"in_custom_thing\(\)"”/);
    const l = lib(r.text);
    const hat = l.snippets.find((s) => s.regex)!;
    expect(hat.priority).toBe(10);
    expect(hat.context).toEqual({ k: 'fact', name: 'math' });
    expect(expandBody(hat.nodes, { ...env, captures: ['xhat', 'x'] }).text).toBe('\\hat{x}');
    const nl = l.snippets.find((s) => s.trigger === 'nl')!;
    expect(expandBody(nl.nodes, env).text).toBe('a \\\\ b and $1 costs');
  });

  it('reads HyperSnips: its code is JavaScript already', () => {
    const src = [
      'context math(context)',
      'snippet `(\\d)/` "fraction" A',
      '\\frac{``rv = m[1]``}{$1}$0',
      'endsnippet',
      '',
      'snippet dbl "double"',
      '``rv = String(2 * 21)``',
      'endsnippet',
    ].join('\n');
    const r = importSnippets('latex.hsnips', src);
    expect(r.report.imported).toBe(2);
    const l = lib(r.text);
    expect(l.problems.filter((p) => p.severity === 'error')).toEqual([]);
    const frac = l.snippets.find((s) => s.regex)!;
    expect(frac.auto).toBe(true);
    expect(frac.context).toEqual({ k: 'fact', name: 'math' });
    expect(frac.code).toBe(true);
  });

  it('says when a file is nothing it can read', () => {
    expect(importSnippets('x.txt', 'hello').report.notes[0]).toMatch(/not a snippet file/);
    expect(importSnippets('x.json', '{oops').report.notes[0]).toMatch(/not JSON/);
  });
});
