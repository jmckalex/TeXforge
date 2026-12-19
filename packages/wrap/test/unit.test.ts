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
  unwrap, unwrapText, WrapIndex, type WrapSettings,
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
brace-indent = false
item-indent = "hanging"
bogus = 1
[other]
mode = "fill"
`);
    expect(r.settings).toEqual({
      mode: 'sentence', column: 72, indent: 0, overflow: 'keep', protect: ['mytable', 'other'], abbreviations: ['approx.'],
      braceIndent: false, itemIndent: 'hanging',
    });
    expect(r.warnings.join()).toMatch(/bogus/);
  });

  it('warns about bad values and keeps the defaults', () => {
    const r = parseWrapToml('[wrap]\nmode = "wide"\ncolumn = "80"\nbrace-indent = "yes"\nitem-indent = "flush"\n');
    expect(r.settings).toEqual({});
    expect(r.warnings).toHaveLength(4);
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
    expect(resolveSettings({ itemIndent: 'x' as 'nested' })).toMatchObject({ braceIndent: true, itemIndent: 'hanging' });
  });

  it('loads from disk: flags over .texforge.toml over .editorconfig over defaults', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wrap-'));
    mkdirSync(join(dir, 'sub'));
    writeFileSync(join(dir, '.texforge.toml'), '[wrap]\ncolumn = 60\nbrace-indent = false\n');
    writeFileSync(join(dir, '.editorconfig'), 'root = true\n[*.tex]\nindent_size = 3\nmax_line_length = 99\n');
    const f = join(dir, 'sub', 'a.tex');
    expect(loadSettings(f).settings).toMatchObject({ column: 60, indent: 3, mode: 'fill', braceIndent: false, itemIndent: 'hanging' });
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
    expect(fmt(t)).toBe('\\begin{itemize}\n\\item x\n  \\begin{verbatim}\n a\n\\end{verbatim}\n\\end{itemize}\n');
    expect(fmt(t, { itemIndent: 'nested' })).toBe('\\begin{itemize}\n  \\item x\n    \\begin{verbatim}\n a\n\\end{verbatim}\n\\end{itemize}\n');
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

  it('does nothing in soft mode; "off", its earlier name, is read as soft', () => {
    expect(fmt('a\nb\n', { mode: 'soft' })).toBe('a\nb\n');
    expect(resolveSettings({ mode: 'off' as never }).mode).toBe('soft');
    expect(fmt('a\nb\n', { mode: 'off' as never })).toBe('a\nb\n');
    expect(parseWrapToml('[wrap]\nmode = "off"\n')).toEqual({ settings: { mode: 'soft' }, warnings: [] });
    expect(settingsFromWrapTable({ mode: 'soft' })).toEqual({ settings: { mode: 'soft' }, warnings: [] });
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
    expect(fmt('\\begin{itemize}\n  \\item aaaa\t\nbbbb cccc\n\\end{itemize}\n', k)).toBe('\\begin{itemize}\n\\item aaaa\t\n  bbbb cccc\n\\end{itemize}\n');
    expect(fmt('\\begin{itemize}\n\\item aaaa\t\n  bbbb cccc\n\\end{itemize}\n', { ...k, itemIndent: 'nested' })).toBe('\\begin{itemize}\n  \\item aaaa\t\n    bbbb cccc\n\\end{itemize}\n');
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
    expect(WrapIndex.build(t, { ...k, mode: 'soft' }).blockKindAt(t.indexOf('bbb'))).toBeNull();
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

describe('brace indentation (docs/09 §4.1)', () => {
  const s = { column: 30 };
  it('indents the lines that begin inside a brace group, one level per brace; the text after it returns', () => {
    expect(fmt('Text.\\footnote{A long footnote that the wrapper breaks across lines.} More text continues here.\n', s))
      .toBe('Text.\\footnote{A long footnote\n  that the wrapper breaks\n  across lines.} More text\ncontinues here.\n');
    expect(fmt('Some text\\footnote{A note with \\emph{an emphasised phrase that is long} and more.} End.\n', s))
      .toBe('Some text\\footnote{A note with\n  \\emph{an emphasised phrase\n    that is long} and more.}\nEnd.\n');
  });

  it('takes a line that begins with closing braces back out by as many', () => {
    expect(fmt('\\textbf{Bold text%\n} and then the rest of the paragraph.\n', s)).toBe('\\textbf{Bold text%\n} and then the rest of the\nparagraph.\n');
    expect(fmt('\\textbf{Bold \\emph{text%\n}} and then the rest of the paragraph.\n', s)).toBe('\\textbf{Bold \\emph{text%\n}} and then the rest of the\nparagraph.\n');
    expect(fmt('\\textbf{Bold \\emph{text%\n} more} and then the rest.\n', s)).toBe('\\textbf{Bold \\emph{text%\n  } more} and then the rest.\n');
  });

  it('adds to an item’s continuation and to a sentence’s', () => {
    expect(fmt('\\begin{itemize}\n\\item An item\\footnote{With a note long enough to wrap.} and text.\n\\end{itemize}\n', { ...s, itemIndent: 'nested' }))
      .toBe('\\begin{itemize}\n  \\item An item\\footnote{With\n      a note long enough to\n      wrap.} and text.\n\\end{itemize}\n');
    expect(fmt('Text.\\footnote{The note has two sentences. This is the second one, which is long.} Then more.\n', { ...s, mode: 'sentence' }))
      .toBe('Text.\\footnote{The note has\n    two sentences.\n  This is the second one,\n    which is long.}\nThen more.\n');
  });

  it('counts only braces: not \\{ or \\}, not in \\verb, a comment or an inline verbatim argument', () => {
    expect(fmt('Text with \\verb|{| and \\{ and a comment % {\nthat goes on long enough to wrap.\n', { column: 20 }))
      .toBe('Text with \\verb|{|\nand \\{ and a\ncomment % {\nthat goes on long\nenough to wrap.\n');
    // fancyvrb's \Verb, also with its star, options and fvextra's braces (the owner's decision, 2026-12-19)
    expect(fmt('Text with \\Verb|{| and \\Verb*[x=y]|}| and \\Verb{a  {b}} and words enough to wrap.\n', { column: 20 }))
      .toBe('Text with \\Verb|{|\nand \\Verb*[x=y]|}|\nand \\Verb{a  {b}}\nand words enough to\nwrap.\n');
    expect(scan('A \\Verb |{| b.\n', resolveSettings({})).lexemes.filter((l) => l.k === 'verb').map((l) => l.name)).toEqual(['Verb']);
    expect(fmt('See \\url{http://a.b/{x}} and \\href{http://x/y}{a link text that is long} too.\n', { column: 20 }))
      .toBe('See\n\\url{http://a.b/{x}}\nand\n\\href{http://x/y}{a\n  link text that is\n  long} too.\n');
  });

  it('is one tab per brace with tabs, `indent` spaces otherwise; nothing with indent = 0 or when off', () => {
    const t = 'Text.\\footnote{A long footnote that the wrapper breaks across lines.} More.\n';
    expect(fmt(t, { ...s, indentStyle: 'tab', indent: 1 })).toBe('Text.\\footnote{A long footnote\n\tthat the wrapper\n\tbreaks across lines.}\nMore.\n');
    expect(fmt(t, { ...s, indent: 4 })).toBe('Text.\\footnote{A long footnote\n    that the wrapper breaks\n    across lines.} More.\n');
    expect(fmt('  ' + t, { ...s, indent: 0 })).toBe('  Text.\\footnote{A long\n  footnote that the wrapper\n  breaks across lines.} More.\n');
    expect(fmt(t, { ...s, braceIndent: false })).toBe('Text.\\footnote{A long footnote\nthat the wrapper breaks across\nlines.} More.\n');
  });

  it('leaves a block whose braces do not balance alone, and frozen lines as they are', () => {
    const t = 'Text.\\footnote{A long footnote that runs\n\nover a blank line.} More.\n';
    expect(fmt(t, s)).toBe(t);
    const u = '\\newcommand{\\x}{%\nsome text%\n}\n';
    expect(fmt(u, s)).toBe(u);
  });

  it('as you type, and for Return', () => {
    expect(typeAt('Text.\\footnote{A long footnote that| goes} on.\n', ' really', s)).toBe('Text.\\footnote{A long footnote\n  that really goes} on.\n');
    const u = 'Text.\\footnote{A long footnote\nthat goes on.} More.\n';
    expect(indentationFor(u, u.indexOf('that'))).toBe('  ');
    const v = 'Text.\\footnote{A long footnote\n}\n';
    expect(indentationFor(v, v.indexOf('}\n'))).toBe('');
    // a new blank line after a line that leaves a brace open (Return at its end)
    const w = 'Text.\\footnote{A long footnote\n\n';
    expect(indentationFor(w, w.indexOf('\n\n') + 1)).toBe('  ');
    expect(indentationFor(w, w.indexOf('\n\n') + 1, { braceIndent: false })).toBe('');
  });
});

describe('captions (docs/09 §3.2): a block of their own, filled like text', () => {
  const s = { column: 30 };
  const fig = (body: string): string => `\\begin{figure}\n${body}\n\\end{figure}\n`;

  it('fills a caption, brace-indents its continuation, and never joins it with the lines around it', () => {
    expect(fmt(fig('Before the caption.\n\\caption{A caption long enough to need a break.}\n\\label{fig:a}'), s))
      .toBe(fig('  Before the caption.\n  \\caption{A caption long\n    enough to need a break.}\n  \\label{fig:a}'));
    // a caption broken by hand is filled again; a short one is left as it is
    expect(fmt(fig('\\caption{A\nshort\ncaption.}\nText after.'), s)).toBe(fig('  \\caption{A short caption.}\n  Text after.'));
    expect(fmt(fig('\\caption{A caption long enough to wrap.}'), { ...s, braceIndent: false }))
      .toBe(fig('  \\caption{A caption long\n  enough to wrap.}'));
  });

  it('takes the short form, the star, \\captionof, \\subcaption and the others', () => {
    expect(fmt(fig('\\caption[Short]{The long form of it, which wraps.}'), s)).toBe(fig('  \\caption[Short]{The long\n    form of it, which wraps.}'));
    expect(fmt(fig('\\caption*{A starred caption that wraps.}'), s)).toBe(fig('  \\caption*{A starred caption\n    that wraps.}'));
    expect(fmt(fig('\\captionof{figure}{A caption made with captionof.}'), s))
      .toBe(fig('  \\captionof{figure}{A caption\n    made with captionof.}'));
    expect(fmt(fig('\\subcaption{A subcaption long enough to wrap.}'), s)).toBe(fig('  \\subcaption{A subcaption\n    long enough to wrap.}'));
  });

  it('breaks nothing between the command and its arguments, nor after them', () => {
    // the text after the caption stays on its closing line, so the block keeps its last line
    expect(fmt(fig('\\caption{A short one.} \\label{fig:a-long-label-name}'), s)).toBe(fig('  \\caption{A short\n    one.} \\label{fig:a-long-label-name}'));
    expect(fmt(fig('\\caption [Short form] {The long form, which wraps.}'), s))
      .toBe(fig('  \\caption [Short form] {The\n    long form, which wraps.}'));
  });

  it('splits its sentences in sentence mode', () => {
    expect(fmt(fig('\\caption{The first sentence. The second one.}'), { ...s, mode: 'sentence' }))
      .toBe(fig('  \\caption{The first sentence.\n    The second one.}'));
  });

  it('stays structural when its brace is not closed, a comment line comes first, or it is protected', () => {
    const open = fig('\\caption{A caption being typed that is long\n\\label{fig:a}');
    expect(fmt(open, s)).toBe(open.replace('\\caption', '  \\caption'));
    const comment = fig('\\caption{A caption with a comment line in it\n% here\nand more.}');
    expect(fmt(comment, s)).toBe(comment.replace('\\caption', '  \\caption'));
    const table = '\\begin{tabular}{l}\n\\caption{A caption inside a protected region.}\\\\\n\\end{tabular}\n';
    expect(fmt(table, s)).toBe(table);
  });

  it('as you type, for Return, and in the incremental index', () => {
    expect(typeAt(fig('  \\caption{A caption that| wraps.}'), ' really', s)).toBe(fig('  \\caption{A caption that\n    really wraps.}'));
    const t = fig('  \\caption{A caption\nthat wraps.}\n  Text.');
    expect(indentationFor(t, t.indexOf('that'))).toBe('    ');
    expect(WrapIndex.build(t, {}).indentationFor(t.indexOf('that'))).toBe('    ');
    expect(WrapIndex.build(t, {}).blockKindAt(t.indexOf('that'))).toBe('text');
    expect(scan(t, resolveSettings({})).blocks.map((b) => [b.first, b.last])).toEqual([[1, 2], [3, 3]]);
  });
});

describe('items: hanging (the default, AUCTeX\'s) or nested', () => {
  it('puts \\item at its list’s level, and its text and what follows it one level inside', () => {
    expect(fmt('\\begin{itemize}\n\\item An item\\footnote{With a note long enough to wrap.} and text.\n\\begin{enumerate}\n\\item Inner item with text that wraps.\n\\end{enumerate}\n\\end{itemize}\n', { column: 30, itemIndent: 'hanging' }))
      .toBe('\\begin{itemize}\n\\item An item\\footnote{With a\n    note long enough to wrap.}\n  and text.\n  \\begin{enumerate}\n  \\item Inner item with text\n    that wraps.\n  \\end{enumerate}\n\\end{itemize}\n');
    const u = '\\begin{itemize}\n\\item a\n\n\\end{itemize}\n';
    expect(indentationFor(u, u.indexOf('\n\n') + 1, { itemIndent: 'hanging' })).toBe('  ');
    expect(indentationFor(u, u.indexOf('\\item'), { itemIndent: 'hanging' })).toBe('');
  });

  it('follows the setting in the incremental index', () => {
    const t = '\\begin{itemize}\n\\item a\nb\n\\end{itemize}\n';
    const idx = WrapIndex.build(t, {});
    expect(idx.indentationFor(t.indexOf('b\n'))).toBe('  ');
    const nested = idx.withSettings({ itemIndent: 'nested' });
    expect(nested.indentationFor(t.indexOf('b\n'))).toBe('    ');
    expect(nested.withSettings({ itemIndent: 'hanging' }).indentationFor(t.indexOf('b\n'))).toBe('  ');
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
    expect(indentationFor(u, u.indexOf('b\n'))).toBe('  ');
    expect(indentationFor(u, u.indexOf('\\item'))).toBe('');
    expect(indentationFor(u, u.indexOf('b\n'), { itemIndent: 'nested' })).toBe('    ');
    expect(indentationFor(u, u.indexOf('\\item'), { itemIndent: 'nested' })).toBe('  ');
    // a new blank line after Enter
    const v = '\\begin{itemize}\n\\item a\n\n\\end{itemize}\n';
    expect(indentationFor(v, v.indexOf('\n\n') + 1)).toBe('  ');
    expect(indentationFor('\\begin{verbatim}\n\n\\end{verbatim}\n', 17)).toBeNull();
  });
});

describe('unwrapping (Unwrap Paragraphs, docs/09 §4.2)', () => {
  const un = (t: string, s: Partial<WrapSettings> = {}): string => unwrapText(t, s);

  it('joins a paragraph into one line, keeping its first line’s indentation and dropping the continuation indentation', () => {
    const t = 'One two\nthree four.\\footnote{A note\n  over two lines.} Five\nsix.\n\nNext paragraph\nhere.\n';
    expect(un(t)).toBe('One two three four.\\footnote{A note over two lines.} Five six.\n\nNext paragraph here.\n');
    // in an environment: the body keeps its level, the \begin and \end lines stay
    const e = '\\begin{quote}\n  Quoted text\n  over lines.\n\\end{quote}\n';
    expect(un(e)).toBe('\\begin{quote}\n  Quoted text over lines.\n\\end{quote}\n');
    const r = unwrap(t, null);
    expect(r).toMatchObject({ joined: 4, paragraphs: 2 });
    expect(r.refused).toBeUndefined();
  });

  it('keeps the breaks a fill keeps: after a comment, \\\\ and a control space; blank lines; \\item lines', () => {
    expect(un('a % note\nb\nc\n')).toBe('a % note\nb c\n');
    expect(un('a\\\\\nb\nc\n')).toBe('a\\\\\nb c\n');
    expect(un('a\\\\[2pt]\nb\n')).toBe('a\\\\[2pt]\nb\n');
    expect(un('a\\ \nb\n')).toBe('a\\ \nb\n');
    const list = '\\begin{itemize}\n\\item First item,\n  on two lines.\n\\item Second,\n  also.\n  \\begin{enumerate}\n  \\item Nested\n    item.\n  \\end{enumerate}\n\\end{itemize}\n';
    expect(un(list)).toBe('\\begin{itemize}\n\\item First item, on two lines.\n\\item Second, also.\n  \\begin{enumerate}\n  \\item Nested item.\n  \\end{enumerate}\n\\end{itemize}\n');
  });

  it('keeps a kept break (↵, a tab ending the line) when kept breaks are on', () => {
    const t = 'Roses are red,\t\nviolets\nare blue.\n';
    expect(un(t, { keepMarkedBreaks: true })).toBe('Roses are red,\t\nviolets are blue.\n');
    expect(un(t, { keepMarkedBreaks: false })).toBe('Roses are red, violets are blue.\n');
  });

  it('leaves verbatim alone and joins around inline verbatim', () => {
    const t = 'Text with \\verb|a  b|\ninline.\n\\begin{verbatim}\nkeep\n  these\n\\end{verbatim}\n';
    expect(un(t)).toBe('Text with \\verb|a  b| inline.\n\\begin{verbatim}\nkeep\n  these\n\\end{verbatim}\n');
    // a \verb delimited by a blank keeps its line break (joining would change its text)
    expect(un('x \\verb a\nb\n')).toBe('x \\verb a\nb\n');
  });

  it('joins whatever the mode says: in sentence and soft settings too', () => {
    expect(un('a\nb\n', { mode: 'sentence' })).toBe('a b\n');
    expect(un('a\nb\n', { mode: 'soft' })).toBe('a b\n');
  });

  it('acts on the paragraph at a cursor, or on the lines a selection touches', () => {
    const t = 'aaa\nbbb\n\nccc\nddd\neee\n\nfff\nggg\n';
    expect(applyChanges(t, unwrap(t, [{ from: t.indexOf('ddd'), to: t.indexOf('ddd') }]).changes)).toBe('aaa\nbbb\n\nccc ddd eee\n\nfff\nggg\n');
    // ddd and eee only; a selection ending at a line's start leaves that line out
    expect(applyChanges(t, unwrap(t, [{ from: t.indexOf('ddd'), to: t.indexOf('eee') + 1 }]).changes)).toBe('aaa\nbbb\n\nccc\nddd eee\n\nfff\nggg\n');
    expect(applyChanges(t, unwrap(t, [{ from: t.indexOf('ccc'), to: t.indexOf('eee') }]).changes)).toBe('aaa\nbbb\n\nccc ddd\neee\n\nfff\nggg\n');
    // several cursors, two of them in one paragraph
    const many = [t.indexOf('aaa'), t.indexOf('ccc'), t.indexOf('eee'), t.indexOf('ggg')].map((p) => ({ from: p, to: p }));
    expect(applyChanges(t, unwrap(t, many).changes)).toBe('aaa bbb\n\nccc ddd eee\n\nfff ggg\n');
  });

  it('leaves alone a file hard wrap leaves alone, and says why', () => {
    const r = unwrap('\\catcode`\\|=13\na\nb\n', null);
    expect(r.changes).toEqual([]);
    expect(r.refused).toMatchObject({ kind: 'file' });
  });

  it('throws away a result the oracle finds would change what TeX reads', () => {
    // A known disagreement between the scanner and the oracle (docs/09 §5; next-session.md): `[`
    // declared a short-verb character, read around \item[…]. If it is ever mended, this test needs
    // another case where they disagree.
    const t = '\\documentclass{article}\n\\usepackage{shortvrb}\n\\MakeShortVerb{\\[}\n\\begin{document}\n\\item[a\nb] c\nd\n\\end{document}\n';
    const r = unwrap(t, null);
    expect(r.changes).toEqual([]);
    expect(r.refused?.kind).toBe('oracle');
    expect(unwrapText(t)).toBe(t);
  });

  it('is idempotent and changes nothing in an unwrapped text', () => {
    const t = 'One two\nthree.\n\n\\begin{itemize}\n\\item a\n  b\n\\end{itemize}\n';
    const once = un(t);
    expect(unwrap(once, null)).toEqual({ changes: [], joined: 0, paragraphs: 0 });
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

  it('indents inside braces unless told not to; items nested or hanging', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tf-fmt-'));
    const a = join(dir, 'a.tex');
    const t = 'Text.\\footnote{A long footnote that the wrapper breaks across lines.} More.\n';
    writeFileSync(a, t);
    run('--column', '30', a);
    expect(readFileSync(a, 'utf8')).toBe('Text.\\footnote{A long footnote\n  that the wrapper breaks\n  across lines.} More.\n');
    writeFileSync(join(dir, '.texforge.toml'), '[wrap]\nbrace-indent = false\n');
    run('--column', '30', a);
    expect(readFileSync(a, 'utf8')).toBe('Text.\\footnote{A long footnote\nthat the wrapper breaks across\nlines.} More.\n');
    run('--column', '30', '--brace-indent', a);
    expect(readFileSync(a, 'utf8')).toBe('Text.\\footnote{A long footnote\n  that the wrapper breaks\n  across lines.} More.\n');
    writeFileSync(a, '\\begin{itemize}\n\\item One.\n\\end{itemize}\n');
    run('--item-indent', 'hanging', a);
    expect(readFileSync(a, 'utf8')).toBe('\\begin{itemize}\n\\item One.\n\\end{itemize}\n');
    run('--item-indent=nested', a);
    expect(readFileSync(a, 'utf8')).toBe('\\begin{itemize}\n  \\item One.\n\\end{itemize}\n');
    expect(run('--item-indent', 'flat', a).status).toBe(2);
  });

  it('unwraps with --unwrap, whatever the mode, and reads --mode soft (and off) as no hard wrap', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tf-fmt-'));
    const a = join(dir, 'a.tex');
    const t = 'One\ntwo % c\nthree\nfour\n\n\\begin{itemize}\n\\item a\n  b\n\\end{itemize}\n';
    writeFileSync(a, t);
    expect(run('--mode', 'soft', a).status).toBe(0);
    expect(run('--mode', 'off', a).status).toBe(0);
    expect(readFileSync(a, 'utf8')).toBe(t);
    expect(run('--check', '--unwrap', a).status).toBe(1);
    writeFileSync(join(dir, '.texforge.toml'), '[wrap]\nmode = "soft"\n');
    expect(run('--unwrap', a).status).toBe(0);
    expect(readFileSync(a, 'utf8')).toBe('One two % c\nthree four\n\n\\begin{itemize}\n\\item a b\n\\end{itemize}\n');
    expect(run('--check', '--unwrap', a).status).toBe(0);
  });
});
