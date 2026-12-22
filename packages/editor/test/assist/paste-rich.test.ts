/**
 * Formatted text as LaTeX (src/assist/rich-html.ts, rich-read.ts, rich-write.ts, paste-rich.ts):
 * the clipboard's HTML from Word (Mac and Windows), Google Docs, TextEdit and Pages, LibreOffice
 * and web pages read without a DOM and written as LaTeX (every rule of the runs, the characters,
 * the notes, the blocks), the place deciding what the paste becomes, the paste laid out by hard
 * wrap in one undo step, its notice, Paste as Text, and what the automatic paste leaves alone.
 */

import { history, undo, undoDepth } from '@codemirror/commands';
import { EditorState, Transaction, type TransactionSpec } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';

import type { CompletionData } from '../../src/completion.ts';
import { findAll, MAX_DEPTH, parseHtml, textOf, type HElement } from '../../src/assist/rich-html.ts';
import { linkTarget, readRich } from '../../src/assist/rich-read.ts';
import { latexUrl, plainLatex, richLatex, texify, type RichWriteOptions } from '../../src/assist/rich-write.ts';
import { headingLevelAt, pasteRich, pasteRichAsText, richPaste, richPasting, richPlace, richRecord, type RichHost } from '../../src/assist/paste-rich.ts';
import type { ImageNotice } from '../../src/assist/images.ts';
import { clipboardTable } from '../../src/assist/table-read.ts';
import { editorExtensions } from '../../src/setup.ts';
import * as F from './rich-fixtures.ts';
import { EXCEL } from './table-fixtures.ts';

const NONE: CompletionData = { labels: () => [], citations: () => [], files: () => [], current: () => null };

const OPTIONS: RichWriteOptions = { unit: '  ', itemIndent: 'hanging', inline: false, headingLevel: 1, tables: 'table' };
const latexOf = (html: string, o: Partial<RichWriteOptions> = {}) => richLatex(readRich(html), { ...OPTIONS, ...o });
const tex = (html: string, o: Partial<RichWriteOptions> = {}): string => latexOf(html, o).text;

function stateAt(doc: string, mode: 'fill' | 'sentence' | 'soft' = 'fill', column = 60): EditorState {
  const pos = doc.indexOf('|');
  const sel = doc.indexOf('|', pos + 1);
  const text = doc.replaceAll('|', '');
  return EditorState.create({
    doc: text,
    selection: sel < 0 ? { anchor: pos } : { anchor: pos, head: sel - 1 },
    extensions: [editorExtensions({ wrap: { mode, column }, keymap: 'default', fontSize: 13, completion: NONE }), history(), richPasting(() => null)],
  });
}

/** A view enough for pasteRich and Paste as Text: a state and dispatch (no DOM in these tests). */
function fakeView(state: EditorState): EditorView {
  const v = {
    state,
    dispatch(...specs: Array<Transaction | TransactionSpec>) {
      const tr = specs[0] instanceof Transaction ? specs[0] : v.state.update(...(specs as TransactionSpec[]));
      v.state = tr.state;
    },
    focus() {},
  };
  return v as unknown as EditorView;
}

function host(notices: ImageNotice[], o: Partial<RichHost> = {}): RichHost {
  return { auto: () => true, richAuto: () => true, file: () => 'main.tex', main: () => 'main.tex', notify: (n) => notices.push(n), ...o };
}

const DOC = '\\documentclass{article}\n\\begin{document}\nSome text.\n\n|\n\nMore text.\n\\end{document}\n';
const LINKS = '\\documentclass{article}\n\\usepackage{hyperref}\n\\begin{document}\n|\n\\end{document}\n';

/** The document after pasting `html` at the bar. */
function paste(doc: string, html: string, mode: 'fill' | 'sentence' | 'soft' = 'fill') {
  const state = stateAt(doc, mode);
  const p = richPaste(state, readRich(html), { plain: '' });
  if ('none' in p) throw new Error(`no paste here: ${p.none}`);
  return { ...p, state: p.tr.state, text: p.tr.state.doc.toString() };
}

// ---------------------------------------------------------------- the HTML reader

describe('the HTML reader (rich-html.ts)', () => {
  it('reads attributes quoted or not, and entities', () => {
    const root = parseHtml(`<a href=x title='a &amp; b' data-x="&lt;&#8217;&#x2014;&nbsp;" checked>t&eacute;xt</a>`);
    const a = root.children[0] as HElement;
    expect(a.name).toBe('a');
    expect(a.attrs.get('href')).toBe('x');
    expect(a.attrs.get('title')).toBe('a & b');
    expect(a.attrs.get('data-x')).toBe('<\u2019\u2014\u00a0');
    expect(a.attrs.has('checked')).toBe(true);
    expect(textOf(a)).toBe('téxt');
  });

  it('keeps comments and Word’s conditional regions as comments, and passes the doctype', () => {
    const root = parseHtml('<!DOCTYPE html><!--[if gte mso 9]><xml><o:x>1</o:x></xml><![endif]--><p><![if !supportLists]>·<![endif]>Item</p>');
    expect(root.children[0]).toMatchObject({ kind: 'comment', data: '[if gte mso 9]><xml><o:x>1</o:x></xml><![endif]' });
    const p = root.children[1] as HElement;
    expect(p.children.map((c) => (c.kind === 'comment' ? `<${c.data}>` : c.kind === 'text' ? c.text : c.name))).toEqual(['<[if !supportLists]>', '·', '<[endif]>', 'Item']);
  });

  it('reads a script’s or a style’s text as text, not as tags; a script’s is dropped', () => {
    const root = parseHtml(`<script>if (a<b) document.write('<p>x</p>')</script><style>p { color: red }</style><p>y</p>`);
    expect(findAll(root, (e) => e.name === 'p').map(textOf)).toEqual(['y']);
    expect(findAll(root, (e) => e.name === 'script')[0]!.children).toEqual([]);
    expect(findAll(root, (e) => e.name === 'style')[0]!.children).toEqual([{ kind: 'text', text: 'p { color: red }' }]);
  });

  it('closes what HTML closes by itself: paragraphs, items, cells; stray end tags are passed over', () => {
    const root = parseHtml('<p>a<p>b<ul><li>c<li>d</ul></span><table><tr><td>e<td>f<tr><td>g</table>');
    expect(findAll(root, (e) => e.name === 'p').map(textOf)).toEqual(['a', 'b']);
    expect(findAll(root, (e) => e.name === 'li').map(textOf)).toEqual(['c', 'd']);
    expect(findAll(root, (e) => e.name === 'tr').map(textOf)).toEqual(['ef', 'g']);
  });

  it('nests no deeper than its limit, whatever the input, and walks deep trees without recursion', () => {
    const deep = '<span>'.repeat(20000) + 'deep' + '</span>'.repeat(20000);
    const root = parseHtml(deep);
    let depth = 0;
    for (let e: HElement | undefined = root; e; e = e.children.find((c): c is HElement => c.kind === 'element')) depth++;
    expect(depth).toBeLessThanOrEqual(MAX_DEPTH + 1);
    expect(textOf(root)).toBe('deep');
    expect(tex(deep)).toBe('deep');
  });
});

// ---------------------------------------------------------------- each source

describe('Word', () => {
  it('for the Mac: headings, runs, notes, links, lists, the quotation, the table; comments and the deletion left out', () => {
    const r = latexOf(F.WORD_MAC);
    expect(r.text).toBe(
      [
        '\\section{Introduction}',
        "The ``Draft'' paper's claim --- that conventions are \\emph{arbitrary} -- needs \\textbf{strong} support, \\textbf{\\emph{both}}, an \\emph{underlined} word, \\textsc{Small Caps}, E = mc\\textsuperscript{2} and H\\textsubscript{2}O.\\footnote{A footnote with \\emph{emphasis} and a 50\\% share \\& more.} Costs 5\\% \\& \\$10 \\#1 under\\_score \\{braces\\} \\textasciitilde{}tilde \\textasciicircum{}caret \\textbackslash{}backslash\\ldots{} and 10~km.\\footnote{An endnote.}",
        'See the \\href{https://example.org/a_b?x=1&y=2}{project page} and \\url{https://example.org/raw}.',
        '\\subsection{Method}',
        '\\begin{itemize}\n\\item First item\n\\item Second item with \\emph{emphasis}\n  \\begin{itemize}\n  \\item Nested item\n  \\end{itemize}\n\\end{itemize}',
        '\\begin{enumerate}\n\\item Numbered one\n\\item Numbered two\n\\end{enumerate}',
        '\\begin{quote}\n  A quoted passage set apart.\n\\end{quote}',
        '\\begin{table}[htbp]\n  \\centering\n  \\begin{tabular}{lr}\n    \\toprule\n    \\textbf{Site} & \\textbf{Count} \\\\\n    \\midrule\n    North         & 12             \\\\\n    South         & 7              \\\\\n    \\bottomrule\n  \\end{tabular}\n  \\caption{}\n  \\label{tab:1}\n\\end{table}',
        'Some commented words with inserted text, and x\\textasciicircum{}2+1 here.',
        'Last line.',
      ].join('\n\n'),
    );
    expect(r.packages).toEqual(['booktabs']);
    expect(r.counts).toMatchObject({ footnotes: 2, links: 1, urls: 1, lists: 2, tables: 1, headings: 2, quotes: 1 });
    const doc = readRich(F.WORD_MAC);
    expect(doc.source).toBe('word');
    expect(doc.dropped).toEqual({ images: 0, equations: 0, comments: 1, deletions: 1, insertions: 1 });
    // the comment's script never reaches the text
    expect(r.text).not.toMatch(/msoCommentShow|JE1|A comment/);
  });

  it('for Windows: list paragraphs nested by level, bullets and numbers by the @list rules, the caption, the equation and the picture counted', () => {
    const r = latexOf(F.WORD_WINDOWS);
    expect(r.text).toBe(
      [
        '\\textbf{Harvest report}',
        'Fruit picked this wk:',
        '\\begin{itemize}\n\\item Apples\n  \\begin{itemize}\n  \\item Green \\emph{and} red\n  \\end{itemize}\n\\item Pears\n\\end{itemize}',
        'The yield was per tree.',
        '\\begin{enumerate}\n\\item Weigh the crates.\n\\item Note the total.\n\\end{enumerate}',
        '\\begin{table}[htbp]\n  \\centering\n  \\begin{tabular}{lr}\n    \\toprule\n    \\textbf{Row} & \\textbf{Crates} \\\\\n    \\midrule\n    East         & 14              \\\\\n    West         & 9               \\\\\n    \\bottomrule\n  \\end{tabular}\n  \\caption{Crates by row}\n  \\label{tab:1}\n\\end{table}',
        'Two spaces, a tab and a picture:',
      ].join('\n\n'),
    );
    expect(readRich(F.WORD_WINDOWS).dropped).toMatchObject({ images: 1, equations: 1 });
    // the paste event's HTML, without the CF_HTML header, reads the same
    expect(tex(F.WORD_WINDOWS.slice(F.WORD_WINDOWS.indexOf('<html')))).toBe(r.text);
  });
});

describe('Google Docs', () => {
  it('reads each run’s own look (the wrapper’s <b> is not bold), notes, links (the redirect undone), lists and the table', () => {
    const r = latexOf(F.GOOGLE_DOCS);
    expect(r.text).toBe(
      [
        '\\section{Field notes}',
        "Plain, \\textbf{bold}, \\emph{italic}, \\textbf{\\emph{both}}, \\emph{underlined}, x\\textsuperscript{2} and CO\\textsubscript{2}. ``Quoted'' --- said they\\ldots{} 3--4 times\\footnote{Counted at \\emph{dawn}.}.",
        'See the \\href{https://example.com/survey?id=3&page=2}{survey page} and the \\href{https://example.com/data\\#table}{data}.',
        '\\subsection{Sites}',
        '\\begin{itemize}\n\\item Meadow\n  \\begin{itemize}\n  \\item North \\emph{edge}\n  \\end{itemize}\n\\item Wood\n\\end{itemize}',
        '\\begin{enumerate}\n\\item Count\n\\item Record\n\\end{enumerate}',
        '\\begin{table}[htbp]\n  \\centering\n  \\begin{tabular}{lr}\n    \\toprule\n    \\textbf{Species} & \\textbf{Seen} \\\\\n    \\midrule\n    Wren             & 4             \\\\\n    Robin            & 11            \\\\\n    \\bottomrule\n  \\end{tabular}\n  \\caption{}\n  \\label{tab:1}\n\\end{table}',
      ].join('\n\n'),
    );
    expect(readRich(F.GOOGLE_DOCS).source).toBe('google-docs');
  });
});

describe('Pages and TextEdit (Cocoa’s HTML of RTF)', () => {
  it('reads class rules, Apple’s spaces and the lists nested inside lists', () => {
    expect(tex(F.APPLE_TEXTEDIT)).toBe(
      [
        "The ``Draft'' paper's main claim --- that conventions are \\emph{arbitrary} -- needs \\textbf{strong} support, \\textbf{\\emph{both}}, and \\emph{underlined} words. E = mc\\textsuperscript{2} and H\\textsubscript{2}O. Costs 5\\% \\& \\$10 \\#1 under\\_score braces \\textasciitilde{}tilde \\textasciicircum{}caret \\textbackslash{}backslash\\ldots{}",
        'A second paragraph with a \\href{https://example.org/paper?id=7&x=1}{link} and two spaces\\,here, café naïve -- done.',
        '\\begin{itemize}\n\\item First item\n\\item Second item with \\emph{emphasis}\n  \\begin{itemize}\n  \\item Nested item\n  \\end{itemize}\n\\end{itemize}',
        '\\begin{enumerate}\n\\item Numbered one\n\\item Numbered two\n\\end{enumerate}',
        'Last line.',
      ].join('\n\n'),
    );
    expect(readRich(F.APPLE_TEXTEDIT).source).toBe('apple');
  });

  it('takes the markers Word’s RTF writes into each item away, and a list that starts with a list is one list', () => {
    const t = tex(F.APPLE_FROM_WORD);
    expect(t).toContain('\\begin{itemize}\n\\item First item\n\\item Second item with \\emph{emphasis}\n  \\begin{itemize}\n  \\item Nested item\n  \\end{itemize}\n\\end{itemize}');
    expect(t).toContain('\\begin{enumerate}\n\\item Numbered one\n\\item Numbered two\n\\end{enumerate}');
    expect(t).toContain('\\begin{tabular}{lr}');
    expect(t).not.toMatch(/•|\\item o |\\item 1\./);
  });
});

describe('LibreOffice', () => {
  it('reads its footnotes and endnotes, <font face> as monospaced, small capitals and underlining', () => {
    expect(tex(F.LIBREOFFICE)).toBe(
      [
        '\\section{Notes on \\emph{ink}}',
        'Iron gall ink\\footnote{Oak galls and iron salts.} fades to \\texttt{brown}; \\textsc{soot} ink does not.\\footnote{An endnote.}',
        'Second paragraph, \\emph{underlined} and struck.',
      ].join('\n\n'),
    );
  });
});

describe('web pages', () => {
  it('reads a copied article: the heading’s number off, the note from the page’s list (its heading gone with it), formulas from their TeX, code', () => {
    const r = latexOf(F.WEB_PAGE);
    expect(r.text).toBe(
      [
        '\\section{Background}',
        'Bees \\emph{dance} to show where food is\\footnote{A. Writer, \\emph{On Bees}, 1999.}; the angle~gives the direction and the length~\\textbf{the distance}. See \\href{https://example.net/bees?lang=en\\#dance}{the bee page} or call \\texttt{waggle()}.',
        "\\begin{quote}\n  A line with ``curly'' quotes and a ``short'' one.\n\\end{quote}",
        '\\begin{itemize}\n\\item Pollen\n\\item Nectar\n  \\begin{itemize}\n  \\item Clover\n  \\end{itemize}\n\\end{itemize}',
        'The energy is $E=mc^{2}$ and $a^2+b^2$.',
        'Under the picture.',
        '\\begin{verbatim}\nfor b in bees:\n    b.dance()\n\\end{verbatim}',
      ].join('\n\n'),
    );
    expect(readRich(F.WEB_PAGE).dropped).toMatchObject({ images: 1, equations: 0 });
    expect(r.text).not.toContain('changed');
  });

  it('a phrase is one line; code from an editor is code', () => {
    expect(latexOf(F.WEB_PHRASE)).toMatchObject({ text: "it's 50\\% ``done''", inline: true });
    expect(readRich(F.WEB_PHRASE).code).toBe(false);
    expect(readRich(F.CODE_EDITOR).code).toBe(true);
  });
});

// ---------------------------------------------------------------- the runs

describe('runs of text', () => {
  it('neighbouring runs of one look are one command; blanks stay outside; nothing is opened for nothing', () => {
    expect(tex('<p><i>a</i><i>b</i> <i>c</i></p>')).toBe('\\emph{ab c}');
    expect(tex('<p><i>word </i>next <b> bold</b></p>')).toBe('\\emph{word} next \\textbf{bold}');
    expect(tex('<p>x<i></i><b> </b>y</p>')).toBe('x y');
    expect(tex('<p><b> lead</b> and <i>trail </i></p>')).toBe('\\textbf{lead} and \\emph{trail}');
  });

  it('nests the longer look outside the shorter', () => {
    expect(tex('<p><b>bold <i>both</i> more</b></p>')).toBe('\\textbf{bold \\emph{both} more}');
    expect(tex('<p><i>one <b>two</b> three</i></p>')).toBe('\\emph{one \\textbf{two} three}');
  });

  it('writes each look: underlining as emphasis (not in a link), small capitals, monospaced, raised and lowered', () => {
    expect(tex('<p><u>u</u> <span style="font-variant:small-caps">sc</span> <code>tt</code> <kbd>k</kbd> x<sup>2</sup> y<sub>i</sub></p>')).toBe(
      '\\emph{u} \\textsc{sc} \\texttt{tt k} x\\textsuperscript{2} y\\textsubscript{i}',
    );
    expect(tex('<p><a href="https://example.org/"><u>site</u></a></p>')).toBe('\\href{https://example.org/}{site}');
    expect(tex('<p><span style="font-weight:bold;font-style:oblique">x</span> <span style="font-weight:normal">y</span></p>')).toBe('\\textbf{\\emph{x}} y');
  });

  it('a heading’s text is not made bold again; a line break is \\\\, and two are a paragraph', () => {
    expect(tex('<h2><b>Title</b></h2>')).toBe('\\section{Title}');
    expect(tex('<p>a<br>b</p>')).toBe('a\\\\\nb');
    expect(tex('<p>a<br>[b]</p>')).toBe('a\\\\\n{}[b]');
    expect(tex('<p>a<br><br>b</p><p>c</p>')).toBe('a\n\nb\n\nc');
  });

  it('a bold heading look of a block’s class is the paragraph style’s, not emphasis', () => {
    const html = '<style>p.Caption { font-style: italic } span.Em { font-style: italic }</style><p class=Caption>Not <span class=Em>this</span></p><p>end</p>';
    expect(tex(html)).toBe('Not \\emph{this}\n\nend');
  });
});

// ---------------------------------------------------------------- the characters

describe('characters', () => {
  it('escapes LaTeX’s special characters', () => {
    expect(texify('% $ & # _ { } ~ ^ \\ < > |')).toBe('\\% \\$ \\& \\# \\_ \\{ \\} \\textasciitilde{} \\textasciicircum{} \\textbackslash{} \\textless{} \\textgreater{} \\textbar{}');
  });

  it('writes quotes, dashes, the ellipsis and spaces as TeX does', () => {
    expect(texify('“a” ‘b’ it’s — x – y … 10\u00a0km 5\u202f000 a\u2009b')).toBe("``a'' `b' it's --- x -- y \\ldots{} 10~km 5\\,000 a\\,b");
    expect(texify('"a" and "b"')).toBe("``a'' and ``b''");
    expect(texify('(“x”) “‘inner’”')).toBe("(``x'') ``\\,`inner'\\,''");
    expect(texify('Why?“Yes”! `back`')).toBe("Why?{}``Yes''! \\textasciigrave{}back\\textasciigrave{}");
    expect(texify('a-–b')).toBe('a-{}--b');
  });

  it('leaves invisible characters out, spells ligatures out, keeps other letters', () => {
    expect(texify('a\u200bb\u00adc\ufeffd\u200ee \ufb01ne ﬂow café Ελλάδα 日本')).toBe('abcde fine flow café Ελλάδα 日本');
  });

  it('plain text: its lines kept, each escaped', () => {
    expect(plainLatex('50% of “us”\r\nsaid #1\t& more  \n')).toBe("50\\% of ``us''\nsaid \\#1 \\& more\n");
  });

  it('URLs: % and # escaped, characters TeX would read otherwise encoded', () => {
    expect(latexUrl('https://e.org/a b?x=50%&y={1}#f~^\\')).toBe('https://e.org/a%20b?x=50\\%&y=%7B1%7D\\#f%7E%5E%5C');
  });
});

// ---------------------------------------------------------------- links

describe('links', () => {
  it('\\href, or \\url when the text is the address; only addresses LaTeX can link to', () => {
    expect(tex('<p><a href="https://example.org/x">the page</a></p>')).toBe('\\href{https://example.org/x}{the page}');
    expect(tex('<p><a href="https://example.org/x/">example.org/x</a> <a href="http://e.org">http://e.org</a></p>')).toBe('\\url{https://example.org/x/} \\url{http://e.org}');
    expect(tex('<p><a href="mailto:someone@example.org">someone@example.org</a></p>')).toBe('\\href{mailto:someone@example.org}{someone@example.org}');
    expect(tex('<p><a href="javascript:alert(1)">click</a> <a href="#top">top</a> <a href="file:///etc/x">file</a></p>')).toBe('click top file');
    expect(tex('<p><a href="https://example.org/"><i>styled</i> link</a></p>')).toBe('\\href{https://example.org/}{\\emph{styled} link}');
  });

  it('undoes Google’s redirect', () => {
    expect(linkTarget('https://www.google.com/url?q=https://example.com/a%3Fb%3D1&sa=D&ust=1')).toBe('https://example.com/a?b=1');
    expect(linkTarget('  https://example.org/a\nb ')).toBe('https://example.org/ab');
    expect(linkTarget('data:text/html,x')).toBeNull();
  });
});

// ---------------------------------------------------------------- notes

describe('notes', () => {
  it('the note at its reference, no blank before it, its mark gone', () => {
    const html = '<p>Text <sup><a href="#fn1" id="r1">1</a></sup> more.</p><hr><ol><li id="fn1">1. The <i>note</i>. <a href="#r1">↩</a></li></ol>';
    expect(tex(html)).toBe('Text\\footnote{The \\emph{note}.} more.');
  });

  it('a second reference to the same note is its mark; a reference whose note was not copied is a raised mark', () => {
    const html = '<p>A<sup><a href="#n1">[1]</a></sup> and B<sup><a href="#n1">[1]</a></sup>.</p><div id="n1"><p>Shared.</p></div>';
    expect(tex(html)).toBe('A\\footnote{Shared.} and B\\textsuperscript{[1]}.');
    expect(tex('<p>Cited<sup><a href="#cite_note-9">[9]</a></sup>.</p>')).toBe('Cited\\textsuperscript{[9]}.');
  });

  it('no note inside a note: a reference in a note’s text is its mark, and its note stays text', () => {
    const html = '<p>X<sup><a href="#n1">1</a></sup></p><div id="n1"><p>One<sup><a href="#n2">2</a></sup>.</p><p>Two.</p></div><div id="n2"><p>Inner.</p></div>';
    expect(tex(html)).toBe('X\\footnote{One\\textsuperscript{2}.\n\nTwo.}\n\nInner.');
    // in one line (an argument), the note's paragraphs too
    expect(tex(html, { inline: true })).toBe('X\\footnote{One\\textsuperscript{2}. Two.} Inner.');
  });
});

// ---------------------------------------------------------------- blocks

describe('blocks', () => {
  it('paragraphs by blank lines, from <p>, <div> or text alone', () => {
    expect(tex('<p>One</p><div>Two</div>Three')).toBe('One\n\nTwo\n\nThree');
  });

  it('lists: hanging or nested as hard wrap places items, numbered by style, descriptions, an item starting with [', () => {
    const html = '<ul><li>a<ul style="list-style-type:decimal"><li>b</li></ul></li><li>[c] d</li></ul>';
    expect(tex(html)).toBe('\\begin{itemize}\n\\item a\n  \\begin{enumerate}\n  \\item b\n  \\end{enumerate}\n\\item {}[c] d\n\\end{itemize}');
    expect(tex(html, { itemIndent: 'nested' })).toBe('\\begin{itemize}\n  \\item a\n    \\begin{enumerate}\n      \\item b\n    \\end{enumerate}\n  \\item {}[c] d\n\\end{itemize}');
    expect(tex('<dl><dt>Term</dt><dd>Meaning</dd><dt>[x]</dt><dd>y</dd></dl>')).toBe('\\begin{description}\n\\item[Term] Meaning\n\\item[{[x]}] y\n\\end{description}');
    expect(tex('<ul><li><p>First para</p><p>Second para</p></li></ul>')).toBe('\\begin{itemize}\n\\item First para\n\n  Second para\n\\end{itemize}');
  });

  it('quotations and preformatted text', () => {
    expect(tex('<blockquote><p>One</p><p>Two</p></blockquote>')).toBe('\\begin{quote}\n  One\n\n  Two\n\\end{quote}');
    expect(tex('<pre>a  b\n\\x</pre>')).toBe('\\begin{verbatim}\na  b\n\\x\n\\end{verbatim}');
    expect(tex('<pre>x\n\\end{verbatim}</pre>')).toBe('\\texttt{x}\\\\\n\\texttt{\\textbackslash{}end\\{verbatim\\}}');
  });

  it('headings: levels by rank from the place’s level, numbers off, too deep or not at the top level bold', () => {
    const html = '<h2>1. One</h2><p>a</p><h4>1.1 Two</h4><p>b</p>';
    expect(tex(html)).toBe('\\section{One}\n\na\n\n\\subsection{Two}\n\nb');
    expect(tex(html, { headingLevel: 3 })).toBe('\\subsubsection{One}\n\na\n\n\\paragraph{Two}\n\nb');
    expect(tex(html, { headingLevel: 5 })).toBe('\\subparagraph{One}\n\na\n\n\\textbf{1.1 Two}\n\nb');
    expect(tex(html, { headingLevel: null })).toBe('\\textbf{1. One}\n\na\n\n\\textbf{1.1 Two}\n\nb');
    expect(tex('<h1>Title<sup><a href="#n">1</a></sup></h1><p>x</p><div id="n"><p>Note.</p></div>')).toBe('\\section[Title]{Title\\footnote{Note.}}\n\nx');
  });

  it('tables: a float with a caption from the paragraph beside it and a label not in use, the tabular alone, or text', () => {
    const table = '<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>';
    const r = latexOf(`<p>Table 2: The data</p>${table}`, { labelTaken: (l) => l === 'tab:1' });
    expect(r.text).toContain('\\caption{The data}\n  \\label{tab:2}');
    expect(r.text).not.toContain('Table 2');
    expect(tex(`<p>Before</p>${table}`, { tables: 'tabular' })).toBe('Before\n\n\\begin{tabular}{rr}\n  \\toprule\n  A & B \\\\\n  \\midrule\n  1 & 2 \\\\\n  \\bottomrule\n\\end{tabular}');
    expect(tex(`<p>Before</p>${table}`, { inline: true })).toBe('Before A B 1 2');
    // a table of one column is paragraphs
    expect(tex('<table><tr><td>Only</td></tr><tr><td>Cells</td></tr></table>')).toBe('Only\n\nCells');
  });

  it('in one line (an argument, a cell): blocks joined by a space, headings as text', () => {
    expect(latexOf('<h2>Head</h2><p>Para <b>bold</b></p><ul><li>item</li></ul>', { inline: true })).toMatchObject({ text: 'Head Para \\textbf{bold} item', inline: true });
  });
});

// ---------------------------------------------------------------- the place

describe('where the paste goes', () => {
  const place = (doc: string) => {
    const s = stateAt(doc);
    return richPlace(s, s.selection.main.from);
  };

  it('nothing in a comment, verbatim text, mathematics, the preamble or a picture', () => {
    expect(place('\\begin{document}\n% a |comment\n\\end{document}')).toMatchObject({ kind: 'none', reason: 'the cursor is in a comment' });
    expect(place('\\begin{document}\n\\begin{verbatim}\n|\n\\end{verbatim}\n\\end{document}')).toMatchObject({ kind: 'none', reason: 'the cursor is in verbatim text' });
    expect(place('\\begin{document}\n$x|$\n\\end{document}')).toMatchObject({ kind: 'none', reason: 'the cursor is in mathematics' });
    expect(place('\\documentclass{article}\n|\n\\begin{document}\n\\end{document}')).toMatchObject({ kind: 'none', reason: 'the cursor is in the preamble' });
    expect(place('\\begin{document}\n\\begin{tikzpicture}\n|\n\\end{tikzpicture}\n\\end{document}')).toMatchObject({ kind: 'none' });
  });

  it('one line in an argument or a cell; blocks elsewhere, at the top level or in a float', () => {
    expect(place('\\begin{document}\n\\emph{|}\n\\end{document}')).toEqual({ kind: 'inline' });
    expect(place('\\begin{document}\n\\begin{tabular}{ll}\n| & b\n\\end{tabular}\n\\end{document}')).toEqual({ kind: 'inline' });
    expect(place('\\begin{document}\n\\begin{figure}\n|\n\\end{figure}\n\\end{document}')).toEqual({ kind: 'blocks', top: false, box: true });
    expect(place('\\begin{document}\n\\begin{itemize}\n\\item |\n\\end{itemize}\n\\end{document}')).toEqual({ kind: 'blocks', top: false, box: false });
    expect(place('\\begin{document}\n|\n\\end{document}')).toEqual({ kind: 'blocks', top: true, box: false });
    expect(place('Text of an included chapter.\n|\n')).toEqual({ kind: 'blocks', top: true, box: false });
  });

  it('a heading is the sibling of the section the cursor is in', () => {
    const level = (doc: string) => {
      const s = stateAt(doc);
      return headingLevelAt(s, s.selection.main.from);
    };
    expect(level('\\begin{document}\n|')).toBe(1);
    expect(level('\\chapter{A}\n|')).toBe(1);
    expect(level('\\section{A}\n\\subsection*{B}\n|')).toBe(2);
    expect(level('\\section{A}\n% \\subsubsection{not}\n|')).toBe(1);
  });
});

// ---------------------------------------------------------------- the paste

describe('the paste', () => {
  it('lays the LaTeX out as hard wrap fills, adds booktabs to this main file’s preamble, in one undo step', () => {
    const r = paste(DOC, F.WORD_MAC);
    expect(r.added).toEqual(['booktabs']);
    expect(r.text).toContain('\\usepackage{booktabs}\n\\begin{document}\nSome text.\n\n\\section{Introduction}\n\nThe ``Draft');
    expect(r.text).toContain('Last line.\n\nMore text.');
    for (const line of r.text.split('\n')) if (!/\\url|\\href|tabular|&/.test(line)) expect(line.length, line).toBeLessThanOrEqual(60);
    expect(r.text).toContain('\\item Second item with \\emph{emphasis}\n  \\begin{itemize}\n  \\item Nested item');
    expect(undoDepth(r.state)).toBe(1);
    const view = fakeView(r.state);
    expect(undo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe(DOC.replace('|', ''));
  });

  it('in soft mode, a line a paragraph; in sentence mode, a sentence a line', () => {
    const soft = paste(DOC, '<p>One sentence here. Another one follows it, and then it goes on for quite a while longer than sixty.</p><p>Two.</p>', 'soft');
    expect(soft.text).toContain('\nOne sentence here. Another one follows it, and then it goes on for quite a while longer than sixty.\n\nTwo.\n');
    const sentence = paste(DOC, '<p>One sentence here. Another one.</p><p>Two.</p>', 'sentence');
    expect(sentence.text).toContain('\nOne sentence here.\nAnother one.\n\nTwo.\n');
  });

  it('at the indentation of the cursor’s line, inside an environment', () => {
    const doc = '\\begin{document}\n\\begin{quote}\n  |\n\\end{quote}\n\\end{document}\n';
    const r = paste(doc, '<p>First.</p><ul><li>Item</li></ul>');
    expect(r.text).toBe('\\begin{document}\n\\begin{quote}\n  First.\n\n  \\begin{itemize}\n  \\item Item\n  \\end{itemize}\n\\end{quote}\n\\end{document}\n');
  });

  it('one paragraph goes in at the cursor, over the selection; blocks go on lines of their own', () => {
    expect(paste('\\begin{document}\nSay |this| now.\n\\end{document}', '<p><i>that</i></p>').text).toBe('\\begin{document}\nSay \\emph{that} now.\n\\end{document}');
    expect(paste('\\begin{document}\nA list: |\n\\end{document}', '<ul><li>x</li></ul>').text).toBe('\\begin{document}\nA list:\n\\begin{itemize}\n\\item x\n\\end{itemize}\n\\end{document}');
    expect(paste('\\begin{document}\n|after\n\\end{document}', '<ul><li>x</li></ul>').text).toBe('\\begin{document}\n\\begin{itemize}\n\\item x\n\\end{itemize}\nafter\n\\end{document}');
    expect(paste('\\begin{document}\n|\\end{document}', '<p>A</p><p>B</p>').text).toBe('\\begin{document}\nA\n\nB\n\\end{document}');
    // on the empty line between two paragraphs: kept apart from both
    expect(paste('\\begin{document}\nPara one.\n|\nPara two.\n\\end{document}', '<p>A</p><p>B</p>').text).toBe('\\begin{document}\nPara one.\n\nA\n\nB\n\nPara two.\n\\end{document}');
  });

  it('in an argument, one line', () => {
    expect(paste('\\begin{document}\n\\footnote{|}\n\\end{document}', '<p>One</p><p>Two <b>b</b></p>').text).toBe('\\begin{document}\n\\footnote{One Two \\textbf{b}}\n\\end{document}');
  });

  it('Paste as Text: straight after, Undo and the text; after edits, the LaTeX replaced if unchanged', () => {
    const notices: ImageNotice[] = [];
    const state = stateAt(DOC, 'soft');
    const p = richPaste(state, readRich('<p><b>bold</b> 50%</p>'), { plain: 'bold 50%' });
    if ('none' in p) throw new Error(p.none);
    const view = fakeView(p.tr.state);
    expect(view.state.doc.toString()).toContain('\n\\textbf{bold} 50\\%\n');
    expect(pasteRichAsText(view, p.id, host(notices))).toBe(true);
    expect(view.state.doc.toString()).toBe(DOC.replace('|', 'bold 50%'));
    expect(notices.at(-1)).toMatchObject({ id: 'assist-rich', text: 'Pasted as text' });

    const later = fakeView(p.tr.state);
    later.dispatch({ changes: { from: 0, insert: '% x\n' }, userEvent: 'input.type' });
    expect(pasteRichAsText(later, p.id, host(notices))).toBe(true);
    expect(later.state.doc.toString()).toBe('% x\n' + DOC.replace('|', 'bold 50%'));

    const changed = fakeView(p.tr.state);
    const at = changed.state.doc.toString().indexOf('bold');
    changed.dispatch({ changes: { from: at, to: at + 4, insert: 'BOLD' }, userEvent: 'input.type' });
    expect(pasteRichAsText(changed, p.id, host(notices))).toBe(false);
    expect(notices.at(-1)?.tone).toBe('warning');
    expect(changed.state.field(richRecord)?.id).toBe(p.id);
  });
});

// ---------------------------------------------------------------- the handler's choices and the notice

describe('pasting', () => {
  it('the notice says what was made and what was left out, and offers Paste as Text', () => {
    const notices: ImageNotice[] = [];
    const view = fakeView(stateAt(DOC));
    expect(pasteRich(view, { html: F.WORD_MAC, text: 'plain' }, host(notices), false)).toBe(true);
    const n = notices.at(-1)!;
    expect(n).toMatchObject({ id: 'assist-rich', tone: 'info', text: 'Pasted as LaTeX' });
    expect(n.detail).toBe(
      'Made 2 headings, 2 footnotes, 2 lists, 1 quotation, 1 table and 2 links. Added \\usepackage{booktabs} to the preamble; Undo takes it away with the paste. Left out: 1 comment. Tracked changes taken as accepted: insertions kept, deletions left out. Links need hyperref: the document does not load it (\\usepackage{hyperref}, last in the preamble).',
    );
    expect(n.actions?.map((a) => [a.label, a.testId])).toEqual([['Paste as Text', 'paste-rich-text']]);
    n.actions![0]!.run();
    expect(view.state.doc.toString()).toBe(DOC.replace('|', 'plain'));
  });

  it('says nothing of links when the document loads hyperref, or the engine knows \\href', () => {
    const notices: ImageNotice[] = [];
    pasteRich(fakeView(stateAt(LINKS)), { html: '<p><a href="https://e.org/">site</a></p>' }, host(notices), false);
    expect(notices.at(-1)!.detail).toBe('Made 1 link.');
    pasteRich(fakeView(stateAt(DOC)), { html: '<p><a href="https://e.org/">site</a></p>' }, host(notices, { defined: (n) => n === 'href' }), false);
    expect(notices.at(-1)!.detail).toBe('Made 1 link.');
    pasteRich(fakeView(stateAt(DOC)), { html: '<p><a href="https://e.org/">https://e.org/</a></p>' }, host(notices), false);
    expect(notices.at(-1)!.detail).toContain('\\url needs the url package or hyperref');
  });

  it('pastes as it is: code, text that is LaTeX already, and text whose LaTeX is itself', () => {
    const notices: ImageNotice[] = [];
    expect(pasteRich(fakeView(stateAt(DOC)), { html: F.CODE_EDITOR, text: 'const x = 1;' }, host(notices), false)).toBe(false);
    expect(pasteRich(fakeView(stateAt(DOC)), { html: '<p>See \\emph{x}</p>', text: 'See \\emph{x}' }, host(notices), false)).toBe(false);
    expect(pasteRich(fakeView(stateAt(DOC)), { html: '<p>Use $x^2$ here</p>', text: 'Use $x^2$ here' }, host(notices), false)).toBe(false);
    expect(pasteRich(fakeView(stateAt(DOC)), { html: '<span style="color:red">word</span>', text: 'word' }, host(notices), false)).toBe(false);
    expect(notices).toEqual([]);
  });

  it('characters alone are converted without a notice', () => {
    const notices: ImageNotice[] = [];
    const view = fakeView(stateAt(DOC));
    expect(pasteRich(view, { html: F.WEB_PHRASE, text: 'it’s 50% “done”' }, host(notices), false)).toBe(true);
    expect(view.state.doc.toString()).toContain("\nit's 50\\% ``done''\n");
    expect(notices).toEqual([]);
  });

  it('a table alone is Paste as Table’s, as its handler decides', () => {
    expect(clipboardTable({ html: EXCEL, text: 'a\tb\n1\t2' })).not.toBeNull();
    expect(clipboardTable({ html: F.WORD_MAC, text: 'x' })).toBeNull();
  });

  it('Paste as LaTeX: plain text too; where LaTeX text cannot go, the text as it is', () => {
    const notices: ImageNotice[] = [];
    const view = fakeView(stateAt(DOC));
    expect(pasteRich(view, { text: '50% & “co”', html: '' }, host(notices), true)).toBe(true);
    expect(view.state.doc.toString()).toContain("\n50\\% \\& ``co''\n");
    expect(notices.at(-1)!.text).toBe('Pasted as LaTeX');

    const comment = fakeView(stateAt('\\begin{document}\n% |\n\\end{document}'));
    expect(pasteRich(comment, { html: '<p><b>x</b> 5%</p>', text: 'x 5%' }, host(notices), true)).toBe(true);
    expect(comment.state.doc.toString()).toBe('\\begin{document}\n% x 5%\n\\end{document}');
    expect(notices.at(-1)).toMatchObject({ text: 'Pasted as text', detail: 'Not converted: the cursor is in a comment.' });
  });

  it('macOS’s RTF comes as HTML with no plain text: Paste as Text has the text the HTML shows', () => {
    const notices: ImageNotice[] = [];
    const view = fakeView(stateAt(DOC, 'soft'));
    expect(pasteRich(view, { html: '<p><b>Bold</b> and plain.</p><p>Second.</p>', text: '' }, host(notices), false)).toBe(true);
    notices.at(-1)!.actions![0]!.run();
    expect(view.state.doc.toString()).toBe(DOC.replace('|', 'Bold and plain.\n\nSecond.'));
  });
});

// ---------------------------------------------------------------- safety

describe('untrusted HTML', () => {
  it('scripts, handlers and pictures never reach the text; nothing is loaded', () => {
    const html = '<p onclick="steal()">a<script>steal()</script><img src="https://evil.example/x.png" onerror="steal()"><iframe src="https://evil.example/"></iframe><object data="x"></object>b</p>';
    expect(tex(html)).toBe('ab');
    expect(readRich(html).dropped.images).toBe(1);
  });

  it('TeX from a formula’s annotation only when it is plain mathematics', () => {
    const math = (t: string) => `<p>x <math><semantics><mi>x</mi><annotation encoding="application/x-tex">${t}</annotation></semantics></math></p>`;
    expect(tex(math('\\frac{a}{b}'))).toBe('x $\\frac{a}{b}$');
    for (const good of ['\\begin{aligned} a &= b \\\\ c &= d \\end{aligned}', '\\left( \\vert x \\vert \\right) \\det A \\delta', '50\\%\\ \\#1 \\$']) {
      expect(tex(math(good)), good).toBe(`x $${good}$`);
    }
    for (const bad of ['\\end', 'a % rest', 'a # b', 'a $ b', '\\input{/etc/passwd}', '\\def\\x{1}', '\\catcode`\\@=11', '^^5cinput', 'a}{b', '\\immediate\\write18{rm}', '\\csname x\\endcsname', '\\usepackage{x}', '\\makeatletter', '\\directlua{os.exit()}']) {
      const r = readRich(math(bad));
      expect(latexOf(math(bad)).text, bad).toBe('x');
      expect(r.dropped.equations, bad).toBe(1);
    }
  });

  it('copes with deep lists and large clipboards', () => {
    const lists = '<ul><li>x'.repeat(3000) + '</li></ul>'.repeat(3000);
    expect(() => tex(lists)).not.toThrow();
    const big = '<p>Some <b>words</b> and <i>more</i> words.</p>'.repeat(20000);
    const t0 = Date.now();
    const out = tex(big);
    expect(out.split('\n\n')).toHaveLength(20000);
    expect(Date.now() - t0).toBeLessThan(20000);
  });
});
