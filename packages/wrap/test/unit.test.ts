// Examples for each rule of docs/09-editor.md, one small case at a time. The properties
// (properties.test.ts) and the golden files cover the same ground at scale.

import { describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  applyChanges, displayWidth, formatParagraph, formatRange, formatText, indentationFor, parseEditorconfig,
  parseWrapToml, resolveSettings, rewrapAfterEdit, scan, settingsFromEditorconfig, settingsFromWrapTable, tokenDifference,
  WrapIndex, type WrapSettings,
} from '../src/index.ts';
import { loadSettings } from '../src/node/settings.ts';

const fmt = (t: string, s: Partial<WrapSettings> = {}): string => formatText(t, s);

/** Type `ins` at the `|` in `text` (the cursor ends after it); return the text after the wrapper's changes. */
function typeAt(text: string, ins: string, s: Partial<WrapSettings>): string {
  const at = text.indexOf('|');
  const y = text.slice(0, at) + ins + text.slice(at + 1);
  const changes = rewrapAfterEdit(y, { ranges: [{ from: at, to: at + ins.length }], kind: 'type' }, s);
  const out = applyChanges(y, changes);
  expect(tokenDifference(y, out, s)).toBeNull();
  return out;
}

describe('settings', () => {
  it('reads the [wrap] table', () => {
    const r = parseWrapToml(`
title = "x"
[wrap]
mode = "sentence"   # a comment
column = 72
indent = 0
overflow = 'keep'
protect = ["mytable",
  "other"]
abbreviations = ["approx."]
bogus = 1
[other]
mode = "fill"
`);
    expect(r.settings).toEqual({ mode: 'sentence', column: 72, indent: 0, overflow: 'keep', protect: ['mytable', 'other'], abbreviations: ['approx.'] });
    expect(r.warnings.join()).toMatch(/bogus/);
  });

  it('warns about bad values and keeps the defaults', () => {
    const r = parseWrapToml('[wrap]\nmode = "wide"\ncolumn = "80"\n');
    expect(r.settings).toEqual({});
    expect(r.warnings).toHaveLength(2);
  });

  it('reads a [wrap] table already parsed (by the app) as it reads the TOML text', () => {
    const table = { mode: 'sentence', column: 72, indent: 0, overflow: 'keep', protect: ['mytable'], abbreviations: ['approx.'], bogus: 1 };
    const fromText = parseWrapToml('[wrap]\nmode = "sentence"\ncolumn = 72\nindent = 0\noverflow = "keep"\nprotect = ["mytable"]\nabbreviations = ["approx."]\nbogus = 1\n');
    expect(settingsFromWrapTable(table)).toEqual(fromText);
    expect(settingsFromWrapTable({ mode: 'wide', column: '80', protect: [1] }).warnings).toHaveLength(3);
    expect(settingsFromWrapTable({}).settings).toEqual({});
  });

  it('reads .editorconfig sections that match', () => {
    const ec = `root = true
[*]
indent_style = space
indent_size = 4
[*.{tex,sty}]
max_line_length = 100
[docs/**.md]
indent_size = 8
`;
    const r = parseEditorconfig(ec, 'chapters/a.tex');
    expect(r.root).toBe(true);
    expect(settingsFromEditorconfig(r.props)).toEqual({ indentStyle: 'space', indent: 4, column: 100 });
    expect(settingsFromEditorconfig({ indent_style: 'tab', tab_width: '4' })).toEqual({ indentStyle: 'tab', indent: 1, tabWidth: 4 });
  });

  it('clamps nonsense', () => {
    expect(resolveSettings({ column: -3, indent: -1, mode: 'x' as 'fill' })).toMatchObject({ column: 80, indent: 2, mode: 'fill' });
  });

  it('loads from disk: flags over .texforge.toml over .editorconfig over defaults', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wrap-'));
    mkdirSync(join(dir, 'sub'));
    writeFileSync(join(dir, '.texforge.toml'), '[wrap]\ncolumn = 60\n');
    writeFileSync(join(dir, '.editorconfig'), 'root = true\n[*.tex]\nindent_size = 3\nmax_line_length = 99\n');
    const f = join(dir, 'sub', 'a.tex');
    expect(loadSettings(f).settings).toMatchObject({ column: 60, indent: 3, mode: 'fill' });
    expect(loadSettings(f, { column: 50, mode: 'sentence' }).settings).toMatchObject({ column: 50, indent: 3, mode: 'sentence' });
  });
});

describe('display width', () => {
  it('counts wide characters twice, combining marks not at all, tabs to the next stop', () => {
    expect(displayWidth('漢字')).toBe(4);
    expect(displayWidth('e\u0301')).toBe(1);
    expect(displayWidth('\tx')).toBe(9);
    expect(displayWidth('ab\tx', 4)).toBe(5);
    expect(displayWidth('😀')).toBe(2);
  });
});

describe('the scanner', () => {
  const reason = (t: string): string | undefined => scan(t, resolveSettings({})).reason;
  it('refuses what it cannot model', () => {
    expect(reason('\\catcode`\\|=13\n')).toMatch(/catcode/);
    expect(reason('\\starttext\nx\n\\stoptext\n')).toBe('ConTeXt');
    expect(reason('Hello.\n\\bye\n')).toBe('plain TeX');
    expect(reason('a\r\nb\n')).toMatch(/carriage/);
    expect(reason('{\\def\\x{\\MakeShortVerb}\\x}\n')).toMatch(/short verbatim/);
    for (const ch of ['}', '\\\\', '%', '#']) expect(reason(`\\lstMakeShortInline[a]${ch}\n`)).toMatch(/short verbatim/);
    expect(reason('\\MakeShortVerb{\\|}\n')).toBeUndefined();
    expect(reason('\\makeatletter\\catcode`\\@=11\n')).toBeUndefined();
  });

  it('never moves the \\end of a verbatim environment (TeX would see the blanks)', () => {
    const t = '\\begin{itemize}\n\\item x\n\\begin{verbatim}\n a\n\\end{verbatim}\n\\end{itemize}\n';
    expect(fmt(t)).toBe('\\begin{itemize}\n  \\item x\n    \\begin{verbatim}\n a\n\\end{verbatim}\n\\end{itemize}\n');
  });

  it('takes protected environments from settings and from the file', () => {
    const t = '\\lstnewenvironment{mycode}{}{}\n\\begin{document}\n\\begin{mycode}\na   b\n\\end{mycode}\n\\begin{mytable}\nc   d\n\\end{mytable}\n';
    expect(fmt(t, { protect: ['mytable'] })).toBe(t);
  });

  it('honours texforge: off and on', () => {
    const t = '% texforge: off\nkeep   this\nline\n% texforge: on\njoin\nthis\n';
    expect(fmt(t)).toBe('% texforge: off\nkeep   this\nline\n% texforge: on\njoin this\n');
  });

  it('gives up on an unbalanced block and leaves it as it is', () => {
    const t = 'an {unbalanced\nblock\n\nbalanced\nblock\n';
    expect(fmt(t)).toBe('an {unbalanced\nblock\n\nbalanced block\n');
  });

  it('agrees with the oracle where a blank line ends mathematics (not under \\obeylines; for good)', () => {
    for (const t of [
      '$\\text{a\n\nb} c$ $d$$e$\n\n  f\n',
      '{\\obeylines $x\n\ny}\n$a$$b$\n\n  z\n',
      '{\\obeyspaces $x\n\ny}\n$a$$b$\n\n  z\n',
      '{\\obeylines\\restorecr $x\n\ny}\n$a$$b$\n\n  z\n',
    ]) {
      expect(tokenDifference(t, fmt(t))).toBeNull();
    }
    // under \obeylines the blank line is no \par: $$ then opens a display, kept to the end
    expect(fmt('{\\obeylines $x\n\ny}\n$a$$b$\n\n  z\n')).toBe('{\\obeylines $x\n\ny}\n$a$$b$\n\n  z\n');
  });

  it('does nothing in mode off', () => {
    expect(fmt('a\nb\n', { mode: 'off' })).toBe('a\nb\n');
  });

  it('reads a comment line holding a Unicode line or paragraph separator (an editor keeps them in the line)', () => {
    const t = '% a\u2028b c\n% d\u2029e\n';
    expect(fmt(t, { column: 6 })).toBe('% a\u2028b\n% c\n% d\u2029e\n');
    expect(tokenDifference(t, fmt(t, { column: 6 }))).toBeNull();
  });
});

describe('fill', () => {
  it('is greedy and counts the indentation', () => {
    expect(fmt('\\begin{quote}\naaa bbb ccc ddd\n\\end{quote}\n', { column: 9 })).toBe('\\begin{quote}\n  aaa bbb\n  ccc ddd\n\\end{quote}\n');
  });

  it('puts a word longer than the column on a line of its own', () => {
    expect(fmt('a verylongword b\n', { column: 5 })).toBe('a\nverylongword\nb\n');
  });

  it('squeezes a run of blanks to one space rather than break, if that makes the next word fit', () => {
    expect(fmt('aaa  bbb\n', { column: 7 })).toBe('aaa bbb\n');
    expect(fmt('aaa  bbb\n', { column: 80 })).toBe('aaa  bbb\n');
  });

  it('removes trailing blanks where it breaks, except after a backslash', () => {
    expect(fmt('aaa \nbbb ccc\n', { column: 7 })).toBe('aaa bbb\nccc\n');
    expect(fmt('aaa\\ \nbbb\n', { column: 80 })).toBe('aaa\\ \nbbb\n');
  });
});

describe('fill, as you type', () => {
  const s = { column: 20 };
  it('moves a word that no longer fits to the next line, re-breaking below', () => {
    expect(typeAt('aaaa bbbb cccc dddd|\neeee ffff\n', ' gggg', s)).toBe('aaaa bbbb cccc dddd\ngggg eeee ffff\n');
  });

  it('pulls words up after a deletion, starting one line above', () => {
    const y = 'aaaa bbbb cccc\nd eeee ffff\n';
    const at = y.indexOf('d ');
    const z = y.slice(0, at) + y.slice(at + 2); // delete "d "
    const out = applyChanges(z, rewrapAfterEdit(z, { ranges: [{ from: at, to: at }], kind: 'delete' }, s));
    expect(out).toBe('aaaa bbbb cccc eeee\nffff\n');
  });

  it('stops at the first break that falls where a break already is', () => {
    // the third line was never filled; typing on the first line does not reach it
    expect(typeAt('aaaa| bbbb\ncccc\ndd\nee\n', 'x', s)).toBe('aaaax bbbb cccc dd\nee\n'.replace('dd\nee', 'dd\nee'));
  });

  it('keeps a blank just typed at the end of a line (the cursor rule)', () => {
    expect(typeAt('aaaa|\nbbbb\n', ' ', s)).toBe('aaaa \nbbbb\n');
  });

  it('does nothing when the user types a line break', () => {
    expect(typeAt('aaaa bbbb|cccc\n', '\n', s)).toBe('aaaa bbbb\ncccc\n');
  });

  it('does nothing in an unbalanced block', () => {
    expect(typeAt('aaaa bbbb cccc dddd|\n', ' {eeee', s)).toBe('aaaa bbbb cccc dddd {eeee\n');
  });
});

describe('kept breaks: a line of a block that ends with a tab (keepMarkedBreaks)', () => {
  const k = { column: 20, keepMarkedBreaks: true };
  it('keeps the break after the tab, keeps the tab, and fills the rest', () => {
    expect(fmt('aaaa bbbb\ncccc\t\ndddd eeee ffff gggg hhhh\n', k)).toBe('aaaa bbbb cccc\t\ndddd eeee ffff gggg\nhhhh\n');
    expect(fmt('aaaa bbbb cccc\t\ndddd eeee ffff gggg\nhhhh\n', k)).toBe('aaaa bbbb cccc\t\ndddd eeee ffff gggg\nhhhh\n');
  });

  it('is off unless asked: the tab is a trailing blank like any other', () => {
    expect(fmt('aaaa bbbb\ncccc\t\ndddd eeee ffff gggg hhhh\n', { column: 20 })).toBe('aaaa bbbb cccc dddd\neeee ffff gggg hhhh\n');
  });

  it('keeps one in a comment block and in an item', () => {
    expect(fmt('% aaaa bbbb\t\n% cccc dddd\n', k)).toBe('% aaaa bbbb\t\n% cccc dddd\n');
    expect(fmt('% aaaa bbbb\n% cccc dddd\n', k)).toBe('% aaaa bbbb cccc\n% dddd\n');
    expect(fmt('\\begin{itemize}\n\\item aaaa\t\n  bbbb cccc\n\\end{itemize}\n', k)).toBe('\\begin{itemize}\n  \\item aaaa\t\n    bbbb cccc\n\\end{itemize}\n');
  });

  it('as you type: words go before the mark, a line that grows is broken before it, the next line is not pulled up', () => {
    expect(typeAt('aaaa bbbb|\t\ncccc\n', ' xx', k)).toBe('aaaa bbbb xx\t\ncccc\n');
    expect(typeAt('aaaa bbbb cccc|\t\ndddd\n', ' eeeeee', k)).toBe('aaaa bbbb cccc\neeeeee\t\ndddd\n');
    const y = 'aaaa bbbb cccc\t\ndddd\n';
    const at = y.indexOf(' cccc');
    const z = y.slice(0, at) + y.slice(at + 5);
    expect(applyChanges(z, rewrapAfterEdit(z, { ranges: [{ from: at, to: at }], kind: 'delete' }, k))).toBe('aaaa bbbb\t\ndddd\n');
  });

  it('tells the editor which lines are of a block', () => {
    const t = '\\section{A}\naaa bbb\n\\begin{itemize}\n\\item ccc\n\\end{itemize}\n% ddd\n\n';
    const idx = WrapIndex.build(t, k);
    expect(['\\section', 'bbb', '\\item', '\\end', 'ddd'].map((n) => idx.blockKindAt(t.indexOf(n)))).toEqual([null, 'text', 'item', null, 'comment']);
    expect(WrapIndex.build(t, { ...k, mode: 'off' }).blockKindAt(t.indexOf('bbb'))).toBeNull();
  });
});

describe('sentence mode, as you type', () => {
  const s = { mode: 'sentence' as const, column: 40 };
  it('breaks before the first letter of a new sentence', () => {
    expect(typeAt('One sentence. |\n', 'T', s)).toBe('One sentence.\nT\n');
  });

  it('does not break after an abbreviation or before a lower-case letter', () => {
    expect(typeAt('See Fig. |\n', 'T', s)).toBe('See Fig. T\n');
    expect(typeAt('One sentence. |\n', 't', s)).toBe('One sentence. t\n');
  });

  it('never re-splits the rest of the text', () => {
    expect(typeAt('One. Two. |\n', 'T', s)).toBe('One. Two.\nT\n');
  });

  it('breaks a line that grew past the column, and only that line', () => {
    expect(typeAt('aaaa bbbb cccc dddd eeee ffff gggg hhhh|\nnext line. Not joined.\n', ' iiii', s))
      .toBe('aaaa bbbb cccc dddd eeee ffff gggg hhhh\n  iiii\nnext line. Not joined.\n');
  });

  it('keeps an over-long line with overflow = keep', () => {
    expect(typeAt('aaaa bbbb cccc dddd eeee ffff gggg hhhh|\n', ' iiii', { ...s, overflow: 'keep' }))
      .toBe('aaaa bbbb cccc dddd eeee ffff gggg hhhh iiii\n');
  });
});

describe('formatting on command', () => {
  const t = 'aaa\nbbb\n\nccc\nddd\n\neee\nfff\n';
  it('formats the paragraph at the cursor', () => {
    expect(applyChanges(t, formatParagraph(t, t.indexOf('ddd')))).toBe('aaa\nbbb\n\nccc ddd\n\neee\nfff\n');
  });

  it('formats only the lines of the selection', () => {
    const from = t.indexOf('bbb');
    const to = t.indexOf('ccc') + 1;
    expect(applyChanges(t, formatRange(t, from, to))).toBe('aaa\nbbb\n\nccc\nddd\n\neee\nfff\n'.replace('aaa\nbbb', 'aaa\nbbb'));
    const all = applyChanges(t, formatRange(t, 0, t.length));
    expect(all).toBe('aaa bbb\n\nccc ddd\n\neee fff\n');
  });

  it('tells the editor the indentation of a line', () => {
    const u = '\\begin{itemize}\n\\item a\nb\n\\end{itemize}\n';
    expect(indentationFor(u, u.indexOf('b\n'))).toBe('    ');
    expect(indentationFor(u, u.indexOf('\\item'))).toBe('  ');
    // a new blank line after Enter
    const v = '\\begin{itemize}\n\\item a\n\n\\end{itemize}\n';
    expect(indentationFor(v, v.indexOf('\n\n') + 1)).toBe('    ');
    expect(indentationFor('\\begin{verbatim}\n\n\\end{verbatim}\n', 17)).toBeNull();
  });
});

describe('tf-fmt', () => {
  const bin = join(import.meta.dirname, '..', 'bin', 'tf-fmt.ts');
  const run = (...args: string[]): { status: number | null; stdout: string; stderr: string } => {
    const r = spawnSync(process.execPath, ['--no-warnings', bin, ...args], { encoding: 'utf8' });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  it('checks, formats, keeps CRLF, refuses what the scanner refuses', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tf-fmt-'));
    const a = join(dir, 'a.tex');
    const b = join(dir, 'b.tex');
    writeFileSync(a, 'one\r\ntwo\r\n');
    writeFileSync(b, '\\catcode`\\|=13\nx\ny\n');
    let r = run('--check', a, b);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('a.tex');
    expect(r.stderr).toMatch(/b\.tex: left alone/);
    r = run(a);
    expect(r.status).toBe(0);
    expect(readFileSync(a, 'utf8')).toBe('one two\r\n');
    expect(run('--check', a).status).toBe(0);
    expect(run('--column', 'x', a).status).toBe(2);
  });
});
