/**
 * The snippet language (docs/18 §3): bodies (TeX written as it is, fields, escapes, code),
 * formats and transformations, contexts' conditions, the file format and its problems, the
 * library's order, `clearsnippets` and the guard on a project's regular expressions.
 */

import { describe, expect, it } from 'vitest';

import { codeEnd, parseBody, type BodyNode } from '../../src/snippets/body.ts';
import { ConditionError, parseCondition, testCondition, type ContextFacts } from '../../src/snippets/condition.ts';
import { expandBody } from '../../src/snippets/expand.ts';
import { parseSnippetFile, riskyRegex, splitHeader } from '../../src/snippets/file.ts';
import { applyTransform, formatMatch } from '../../src/snippets/format.ts';
import { SnippetLibrary } from '../../src/snippets/library.ts';

const text = (nodes: BodyNode[]): string => nodes.map((n) => (n.kind === 'text' ? n.text : `<${n.kind}>`)).join('');
const exp = (body: string, o: Parameters<typeof expandBody>[1] = { unit: '  ', indent: '' }) => expandBody(parseBody(body, { captures: true }).nodes, o);
/** The expansion with stops marked: `[1:text]`, mirrors too, `|` where $0 is. */
const marked = (body: string, o?: Parameters<typeof expandBody>[1]): string => {
  const e = exp(body, o);
  const marks: Array<{ at: number; s: string; rank: number }> = [];
  for (const st of e.stops) {
    for (const [a, b] of st.n === 0 ? st.ranges.slice(0, 1) : st.ranges) {
      if (st.n === 0 && a === b) marks.push({ at: a, s: '|', rank: 1 });
      else if (a === b) marks.push({ at: a, s: `[${st.n}:]`, rank: 1 });
      else {
        marks.push({ at: a, s: `[${st.n}:`, rank: 2 });
        marks.push({ at: b, s: ']', rank: 0 });
      }
    }
  }
  let out = '';
  let k = 0;
  const sorted = marks.map((m, i) => ({ ...m, i })).sort((x, y) => x.at - y.at || x.rank - y.rank || x.i - y.i);
  for (const m of sorted) {
    out += e.text.slice(k, m.at) + m.s;
    k = m.at;
  }
  return out + e.text.slice(k);
};

describe('bodies', () => {
  it('leaves TeX as it is', () => {
    for (const t of ['\\\\', '$x$', '$\\alpha$', '${n \\choose k}$', '$$', '\\{x\\}', '``quoted\'\'', '\\frac{a}{b}', '$N$', '50\\%']) {
      const p = parseBody(t);
      expect(p.problems).toEqual([]);
      expect(text(p.nodes), t).toBe(t);
    }
  });

  it('reads stops, defaults, nesting, choices, transformations, variables', () => {
    expect(marked('\\frac{$1}{$2}$0')).toBe('\\frac{[1:]}{[2:]}|');
    expect(marked('${1:\\frac{${2:a}}{${3:b}}}')).toBe('[1:\\frac{[2:a]}{[3:b]}]|');
    expect(marked('\\begin{$1}\n\t$0\n\\end{$1}')).toBe('\\begin{[1:]}\n  |\n\\end{[1:]}');
    expect(marked('${1|left,right|}')).toBe('[1:left]|');
    expect(exp('${1:abc} ${1/(.)/\\u$1/}').text).toBe('abc Abc');
    expect(exp('x${VISUAL}y', { unit: '', indent: '', visual: 'SEL' }).text).toBe('xSELy');
    expect(exp('${VISUAL:none}', { unit: '', indent: '' }).text).toBe('none');
    expect(exp('$CURRENT_YEAR').text).toMatch(/^\d{4}$/);
  });

  it('takes a backslash before a field as TeX, and `\\$` before a digit as a dollar', () => {
    expect(marked('\\newcommand{\\${1:name}}{$2}')).toBe('\\newcommand{\\[1:name]}{[2:]}|');
    expect(marked('a & b \\\\$1')).toBe('a & b \\\\[1:]|');
    expect(exp('costs \\$5').text).toBe('costs $5');
    expect(exp('\\${}5').text).toBe('\\${}5');
  });

  it('reads captures only in regular-expression snippets', () => {
    expect(exp('\\hat{\\1}', { unit: '', indent: '', captures: ['xhat', 'x'] }).text).toBe('\\hat{x}');
    expect(text(parseBody('\\1', { captures: false }).nodes)).toBe('\\1');
    // a backslash before a group: `\\2{\\1}` makes a command of the second group
    expect(exp('\\\\2{\\1}', { unit: '', indent: '', captures: ['xhat', 'x', 'hat'] }).text).toBe('\\hat{x}');
  });

  it('finds the end of code past JavaScript strings, templates, regular expressions and comments', () => {
    const src = "`!js (tex`\\frac{${'`'}}`) + /`/.source // `\n + '`' + \"`\" /* ` */` after";
    const end = codeEnd(src, 4);
    expect(src.slice(end)).toBe('` after');
    const p = parseBody(src);
    expect(p.nodes[0]).toMatchObject({ kind: 'code', live: false });
    expect(text(p.nodes)).toBe('<code> after');
    expect(parseBody('`!js t[1].toUpperCase()`').nodes[0]).toMatchObject({ kind: 'code', live: true });
    expect(parseBody('`!js unclosed').problems[0]!.message).toMatch(/closing backtick/);
    // the block form: until a line holding only a backtick; template literals at the top level
    const block = parseBody('A`!js\nconst x = tex`\\a`;\nreturn x;\n`\nB');
    expect(block.nodes.map((n) => n.kind)).toEqual(['text', 'code', 'text']);
    expect(block.nodes[1]).toMatchObject({ source: 'const x = tex`\\a`;\nreturn x;' });
  });

  it('splices code results in as snippet text (fields allowed) and indents lines', () => {
    const e = expandBody(parseBody('A`!js x`B').nodes, { unit: '  ', indent: '    ', code: ['${1:one}\n\t$2'] });
    expect(e.text).toBe('Aone\n      B');
    expect(e.stops.map((s) => s.n)).toEqual([1, 2, 0]);
  });

  it('puts a selection into the first stop when the body has no ${VISUAL}', () => {
    expect(marked('\\textbf{$1}$0', { unit: '', indent: '', visual: 'w', visualIntoFirst: true })).toBe('\\textbf{w}|');
    expect(marked('\\emph{${VISUAL}}$1', { unit: '', indent: '', visual: 'w', visualIntoFirst: true })).toBe('\\emph{w}[1:]|');
  });

  it('indents a multi-line selection at its field', () => {
    expect(exp('\\begin{x}\n\t${VISUAL}\n\\end{x}', { unit: '  ', indent: '', visual: 'a\nb' }).text).toBe('\\begin{x}\n  a\n  b\n\\end{x}');
  });
});

describe('formats', () => {
  const m = ['abc_def', 'abc', 'def', undefined];
  it('case, conditionals and groups', () => {
    expect(formatMatch('$1-${2:/upcase}', m)).toBe('abc-DEF');
    expect(formatMatch('${1:/capitalize}${2:/pascalcase}', m)).toBe('AbcDef');
    expect(formatMatch('${3:+yes}|${3:-no}|${1:?Y:N}|${3:?Y:N}', m)).toBe('|no|Y|N');
    expect(formatMatch('\\U$1\\E $2 \\u$2', m)).toBe('ABC def Def');
    expect(formatMatch('(?3:has:none) (?1:has:none)', m)).toBe('none has');
  });
  it('transformations replace what matches, all of it with g', () => {
    expect(applyTransform('a b c', { re: ' ', format: '_', flags: '' })).toBe('a_b c');
    expect(applyTransform('a b c', { re: ' ', format: '_', flags: 'g' })).toBe('a_b_c');
    expect(applyTransform('Section Title', { re: '\\W+', format: '-', flags: 'g' })).toBe('Section-Title');
    expect(applyTransform('x', { re: '(', format: '', flags: '' })).toBe('x');
  });
});

describe('conditions', () => {
  const facts = (f: Partial<ContextFacts>): (() => ContextFacts) => () => ({ math: null, comment: false, verbatim: false, preamble: false, envs: [], begin: false, arg: null, start: false, ...f });
  it('reads names, environments, arguments and combinations', () => {
    expect(testCondition(parseCondition('math'), facts({ math: 'inline' }))).toBe(true);
    expect(testCondition(parseCondition('display'), facts({ math: 'inline' }))).toBe(false);
    expect(testCondition(parseCondition('text'), facts({}))).toBe(true);
    expect(testCondition(parseCondition('text'), facts({ comment: true }))).toBe(false);
    expect(testCondition(parseCondition('env itemize enumerate'), facts({ envs: ['enumerate', 'document'] }))).toBe(true);
    expect(testCondition(parseCondition('env document'), facts({ envs: ['enumerate', 'document'] }))).toBe(false);
    expect(testCondition(parseCondition('env* document'), facts({ envs: ['enumerate', 'document'] }))).toBe(true);
    expect(testCondition(parseCondition('math and not env tikzpicture'), facts({ math: 'display', envs: ['tikzpicture'] }))).toBe(false);
    expect(testCondition(parseCondition('arg ref eqref'), facts({ arg: 'eqref' }))).toBe(true);
    expect(testCondition(parseCondition('(math or comment) and start'), facts({ comment: true, start: true }))).toBe(true);
  });
  it("reads UltiSnips' habits", () => {
    expect(parseCondition('"math()"')).toEqual({ k: 'fact', name: 'math' });
    expect(parseCondition('"not math()"')).toEqual({ k: 'not', c: { k: 'fact', name: 'math' } });
    expect(parseCondition("env('itemize')")).toEqual({ k: 'env', names: ['itemize'], anyDepth: false });
    expect(parseCondition('js: tf.context.env === "x"')).toEqual({ k: 'js', source: 'tf.context.env === "x"' });
  });
  it('explains what it cannot read', () => {
    expect(() => parseCondition('maths')).toThrow(ConditionError);
    expect(() => parseCondition('env')).toThrow(/needs the name/);
    expect(() => parseCondition('(math')).toThrow(/not closed/);
  });
});

describe('files', () => {
  it("splits headers as UltiSnips does", () => {
    expect(splitHeader('mk "inline math" wA')).toEqual({ trigger: 'mk', description: 'inline math', options: 'wA' });
    expect(splitHeader('"(\\w)hat" "hat" rA')).toEqual({ trigger: '(\\w)hat', description: 'hat', options: 'rA' });
    expect(splitHeader('"two words" "desc"')).toEqual({ trigger: 'two words', description: 'desc', options: '' });
    expect(splitHeader('//')).toEqual({ trigger: '//', description: '', options: '' });
    expect(splitHeader('beg')).toEqual({ trigger: 'beg', description: '', options: '' });
    // AUCTeX's keys: a backtick is part of the trigger
    expect(splitHeader('`a "\\alpha" iA')).toEqual({ trigger: '`a', description: '\\alpha', options: 'iA' });
    expect(splitHeader('`ve "\\varepsilon" iA')).toEqual({ trigger: '`ve', description: '\\varepsilon', options: 'iA' });
  });

  it('reads blocks and directives, with problems by line', () => {
    const f = parseSnippetFile(
      [
        '# comment',
        'priority 5',
        'context math',
        'snippet // "fraction" iA',
        '\\frac{$1}{$2}$0',
        'endsnippet',
        '',
        'key Mod-Alt-t',
        'menu Environments',
        'snippet thm "Theorem" b',
        '\\begin{theorem}',
        '\t$0',
        '\\end{theorem}',
        'endsnippet',
        'global js',
        'function f() { return 1; }',
        'endglobal',
        'command number "Number"',
        'tf.insert("1");',
        'endcommand',
        'context maths',
        'snippet bad "bad context"',
        'x',
        'endsnippet',
        'snippet x "unclosed"',
        '${1:abc',
        'endsnippet',
        'bogus line',
        'clearsnippets mk',
      ].join('\n'),
      'test.snippets',
    );
    expect(f.snippets.map((s) => [s.trigger, s.priority, s.auto, s.boundary])).toEqual([
      ['//', 5, true, 'inword'],
      ['thm', 5, false, 'line'],
      ['bad', 5, false, 'space'],
      ['x', 5, false, 'space'],
    ]);
    expect(f.snippets[0]!.context).toEqual({ k: 'fact', name: 'math' });
    expect(f.snippets[1]).toMatchObject({ key: 'Mod-Alt-t', menu: 'Environments', line: 10 });
    expect(f.globals).toHaveLength(1);
    expect(f.commands[0]).toMatchObject({ id: 'number', title: 'Number', source: 'tf.insert("1");', line: 18 });
    expect(f.clear).toEqual(['mk']);
    expect(f.problems.map((p) => [p.line, p.message.slice(0, 24)])).toEqual([
      [21, 'context: “maths” is not '],
      [26, 'field ${1: is not closed'],
      [28, '“bogus” is not a snippet'],
    ]);
    // a context that cannot be read never holds: the snippet does not expand everywhere
    expect(testCondition(f.snippets[2]!.context!, () => ({ math: null, comment: false, verbatim: false, preamble: false, envs: [], begin: false, arg: null, start: true }))).toBe(false);
  });

  it('refuses a missing end, and a bad regular expression', () => {
    expect(parseSnippetFile('snippet a\nbody', 'f').problems[0]).toMatchObject({ line: 1, message: 'snippet has no endsnippet' });
    expect(parseSnippetFile('snippet "(" "x" r\nbody\nendsnippet', 'f').problems[0]!.message).toMatch(/not a regular expression/);
  });

  it("refuses a project's regular expressions that could hang, not the user's", () => {
    expect(riskyRegex('(a+)+')).toBe(true);
    expect(riskyRegex('(?:\\w*x?)*$')).toBe(true);
    expect(riskyRegex('((a+)b)+')).toBe(true);
    expect(riskyRegex('(\\w)hat')).toBe(false);
    expect(riskyRegex('([A-Za-z])(\\d)')).toBe(false);
    expect(riskyRegex('(\\d+)x(\\d+)')).toBe(false);
    const src = 'snippet "(a+)+b" "x" rA\nx\nendsnippet\n';
    expect(parseSnippetFile(src, 'p', { untrusted: true }).snippets).toHaveLength(0);
    expect(parseSnippetFile(src, 'p', { untrusted: true }).problems[0]!.message).toMatch(/hang/);
    expect(parseSnippetFile(src, 'u').snippets).toHaveLength(1);
  });
});

describe('the library', () => {
  const lib = new SnippetLibrary([
    { source: 'builtin', file: 'latex.snippets', text: 'snippet mk "math" wA\n$$1$\nendsnippet\nsnippet sec "section" b\n\\section{$1}\nendsnippet\nsnippet "([A-Za-z])(\\d)" "subscript" rA\n\\1_\\2\nendsnippet\n' },
    { source: 'user', file: 'mine.snippets', text: 'snippet sec "my section" b\n\\section*{$1}\nendsnippet\nsnippet ff "frac" i\n\\frac{$1}{$2}\nendsnippet\nclearsnippets mk\n' },
    { source: 'project', file: '.texforge/snippets/p.snippets', text: 'key Mod-Alt-p\nsnippet pp "project thing"\nP\nendsnippet\ncommand go "Go"\ntf.insert("x")\nendcommand\n' },
  ]);
  it('orders by source and applies clearsnippets', () => {
    expect(lib.candidates('sec', 0, false).map((m) => m.snippet.description)).toEqual(['my section', 'section']);
    expect(lib.candidates('$ mk', 0, true)).toEqual([]);
    expect(lib.candidates('x2', 0, true).map((m) => m.captures)).toEqual([['x2', 'x', '2']]);
  });
  it('honours boundaries', () => {
    expect(lib.candidates('a sec', 0, false)).toEqual([]);
    expect(lib.candidates('  sec', 0, false)).toHaveLength(2);
    expect(lib.candidates('xff', 0, false)).toHaveLength(1);
  });
  it('makes commands of keyed snippets and command blocks, with ids by source', () => {
    expect(lib.commands.map((c) => [c.id, c.title, c.key])).toEqual([
      ['script.project.pp', 'project thing', 'Mod-Alt-p'],
      ['script.project.go', 'Go', null],
    ]);
    expect(lib.commands.every((c) => c.inert === null)).toBe(true);
  });
  it("leaves a project's files out when projects' scripts are off", () => {
    const off = new SnippetLibrary([{ source: 'project', file: 'p', text: 'snippet pp\nP\nendsnippet\n' }], { projectOff: true });
    expect(off.snippets).toHaveLength(0);
  });
});
