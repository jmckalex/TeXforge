/**
 * The note scanner (src/shared/notes.ts): comment tags, note commands in the text and in
 * comments, multi-line arguments, escaped `\%`, verbatim and comment environments, definitions,
 * and the files a document brings in.
 */

import { describe, expect, it } from 'vitest';

import { collectNotes, DEFAULT_NOTE_COMMANDS, DEFAULT_NOTE_TAGS, noteNames, noteOptions, noteTags, scanNotes, type NoteOptions } from '../../src/shared/notes.ts';

const OPTIONS: NoteOptions = { tags: DEFAULT_NOTE_TAGS, commands: [...DEFAULT_NOTE_COMMANDS, 'rec', 'fix'] };
const notes = (text: string, options: NoteOptions = OPTIONS) => scanNotes(text, 'main.tex', options).notes;
const brief = (text: string, options?: NoteOptions) => notes(text, options).map((n) => `${n.line}:${n.column} ${n.tag} ${JSON.stringify(n.text)}${n.comment ? ' %' : ''}`);

describe('comment tags', () => {
  it('finds the tags first in a comment, with a colon in any case', () => {
    expect(brief('% TODO: check the year\n%FIXME: wrong sign\n  %% Fix: spacing\ntext % XXX: odd\n')).toEqual([
      '1:2 TODO "check the year" %',
      '2:1 FIXME "wrong sign" %',
      '3:5 FIX "spacing" %',
      '4:7 XXX "odd" %',
    ]);
  });

  it('takes a tag in capitals without a colon, and a name in brackets before one', () => {
    expect(brief('% TODO check this\n% XXX\n% TODO(rk): ask Kim\n% TODO - dash\n')).toEqual([
      '1:2 TODO "check this" %',
      '2:2 XXX "" %',
      '3:2 TODO "ask Kim" %',
      '4:2 TODO "dash" %',
    ]);
  });

  it('leaves out words that only look like tags', () => {
    expect(brief('% todo list for later\n% Fix the spacing\n% FIXMEs are welcome\n% the TODO: here is not first\n% Note: not a note tag\n% FIXED: done\n')).toEqual([]);
  });

  it('prefers the longer tag (FIXME before FIX)', () => {
    expect(notes('% FIXME: x\n% FIX: y\n').map((n) => n.tag)).toEqual(['FIXME', 'FIX']);
  });

  it('files a tag under the settings’ spelling in capitals', () => {
    expect(notes('% todo: lower\n% Todo: mixed\n', { tags: ['todo'], commands: [] }).map((n) => n.tag)).toEqual(['TODO', 'TODO']);
  });

  it('reports where the note starts and where its tag ends', () => {
    const [n] = notes('abc\n  % TODO: here\n');
    expect(n).toMatchObject({ line: 2, column: 4, from: 8, to: 12, kind: 'tag' });
  });

  it('does not take an escaped \\% for a comment', () => {
    expect(brief('50\\% TODO: not a comment\n')).toEqual([]);
    expect(brief('50\\% done % TODO: a comment\n')).toEqual(['1:12 TODO "a comment" %']);
    // \\ then % is a comment
    expect(brief('a line\\\\% TODO: after a line break\n')).toEqual(['1:10 TODO "after a line break" %']);
  });
});

describe('note commands', () => {
  it('finds \\todo with and without options, and \\missingfigure', () => {
    expect(brief('Text \\todo{Cite Smith here} and \\todo[inline, color=red]{Rewrite} then\n\\missingfigure[figwidth=6cm]{A plot of $x^2$}\n')).toEqual([
      '1:5 \\todo "Cite Smith here"',
      '1:32 \\todo "Rewrite"',
      '2:0 \\missingfigure "A plot of $x^2$"',
    ]);
  });

  it('finds the user’s own commands, in the text and inside a comment', () => {
    expect(brief('\\rec{CUT: the second example}{It is long.}\n% \\rec{CUT: the footnote}{Too much.}\n%\\fix{the date}\n')).toEqual([
      '1:0 \\rec "CUT: the second example"',
      '2:2 \\rec "CUT: the footnote" %',
      '3:1 \\fix "the date" %',
    ]);
  });

  it('takes the first line of a multi-line argument, or of the next line when the first is empty', () => {
    expect(brief('\\todo{First line of the note\n  and its second line}\n\\todo{\n  Starts on the next line\n}\n')).toEqual([
      '1:0 \\todo "First line of the note"',
      '3:0 \\todo "Starts on the next line"',
    ]);
    expect(brief('% \\todo{\n%   in a comment, next line\n% }\n')).toEqual(['1:2 \\todo "in a comment, next line" %']);
    // a comment's argument does not go on into the text after it
    expect(brief('% \\todo\n{not its argument}\n')).toEqual(['1:2 \\todo "" %']);
  });

  it('keeps nested braces and escapes in the text, and stops at a comment in the argument', () => {
    expect(brief('\\todo{Use \\emph{this}, 50\\% of it} x\n\\todo{before % after\n}\n')).toEqual([
      '1:0 \\todo "Use \\\\emph{this}, 50\\\\% of it"',
      '2:0 \\todo "before"',
    ]);
  });

  it('matches a command name whole: \\listoftodos and \\todonotes are not \\todo', () => {
    expect(brief('\\listoftodos \\todostyle{x} \\todo{yes}\n')).toEqual(['1:27 \\todo "yes"']);
  });

  it('leaves out a command being defined, and one inside a definition', () => {
    const src = [
      '\\newcommand{\\rec}[2]{\\textcolor{red}{#1: #2}}',
      '\\renewcommand*{\\todo}[2][]{\\marginpar{#2}}',
      '\\newcommand\\fix[1]{\\todo{FIX: #1}}',
      '\\def\\fix#1{#1}',
      '\\let\\oldtodo\\todo',
      '\\let\\oldtodo=\\todo',
      '\\NewDocumentCommand{\\rec}{mm}{#2}',
      '\\fix{a real one}',
    ].join('\n');
    expect(brief(src)).toEqual(['8:0 \\fix "a real one"']);
  });

  it('finds a command with no argument, with no text', () => {
    expect(brief('Here \\fix\\ and there.\n')).toEqual(['1:5 \\fix ""']);
  });

  it('lists a tag and the commands after it on the same comment only once (the tag)', () => {
    expect(brief('% TODO: see \\todo{x}\n% \\todo{a} \\todo{b}\n')).toEqual(['1:2 TODO "see \\\\todo{x}" %', '2:2 \\todo "a" %', '2:11 \\todo "b" %']);
  });
});

describe('what is not TeX', () => {
  it('ignores verbatim, listings, minted and the comment environment', () => {
    const src = [
      '\\begin{verbatim}',
      '% TODO: shown, not a note',
      '\\todo{shown}',
      '\\end{verbatim}',
      '\\begin{lstlisting}[language=Python]',
      '# TODO: code',
      '\\end{lstlisting}',
      '\\begin{minted}{latex}',
      '\\todo{in a listing}',
      '\\end{minted}',
      '\\begin{comment}',
      '% FIXME: commented out',
      '\\todo{commented out}',
      '\\end{comment}',
      '\\begin{Verbatim*}',
      '% XXX',
      '\\end{Verbatim*}',
      '% TODO: after them all',
    ].join('\n');
    expect(brief(src)).toEqual(['18:2 TODO "after them all" %']);
  });

  it('does not start verbatim from a commented-out \\begin{verbatim}', () => {
    expect(brief('% \\begin{verbatim}\n\\todo{counted}\n')).toEqual(['2:0 \\todo "counted"']);
  });

  it('ignores \\verb, and a % inside it', () => {
    expect(brief('\\verb|% TODO: x| and \\verb*+\\todo{y}+ then \\todo{z}\n')).toEqual(['1:43 \\todo "z"']);
  });
});

describe('the files a document brings in', () => {
  it('lists \\input, \\include, \\subfile and \\import, wherever they stand', () => {
    const src = '\\input{macros}\n\\input chapter1\n\\begin{figure}\\input{fig/plot.tex}\\end{figure}\n\\include{ch2}\n\\subfile{parts/a}\n\\import{sections/}{intro}\n% \\input{not}\n\\verb|\\input{no}|\n';
    expect(scanNotes(src, 'main.tex', OPTIONS).includes).toEqual([
      { name: 'macros', kind: 'input' },
      { name: 'chapter1', kind: 'input' },
      { name: 'fig/plot.tex', kind: 'input' },
      { name: 'ch2', kind: 'texfile' },
      { name: 'parts/a', kind: 'file' },
      { name: 'intro', kind: 'file', dir: 'sections/' },
    ]);
  });

  it('collects notes file by file in the order they are brought in, and asks for what it lacks', () => {
    const texts: Record<string, string | null> = {
      'main.tex': '% TODO: main first\n\\input{chapters/one}\n\\include{chapters/two}\n\\input{missing}\n% TODO: main last\n',
      'chapters/one.tex': '\\todo{in one}\n\\input{chapters/nested}\n',
      'chapters/nested.tex': '% FIXME: nested\n\\input{chapters/one}\n',
      'missing.tex': null,
      missing: null,
    };
    const r = collectNotes('main.tex', texts, OPTIONS);
    expect(r.files).toEqual(['main.tex', 'chapters/one.tex', 'chapters/nested.tex']);
    expect(r.wanted).toEqual(['chapters/two.tex']);
    expect(r.notes.map((n) => `${n.file}:${n.line} ${n.text}`)).toEqual(['main.tex:1 main first', 'main.tex:5 main last', 'chapters/one.tex:1 in one', 'chapters/nested.tex:1 nested']);
  });

  it('resolves names from the main file’s folder', () => {
    const r = collectNotes('paper/main.tex', { 'paper/main.tex': '\\input{sec}\n', 'paper/sec.tex': '% XXX: here\n' }, OPTIONS);
    expect(r.notes.map((n) => n.file)).toEqual(['paper/sec.tex']);
  });

  it('asks for the main file when it was not given', () => {
    expect(collectNotes('main.tex', {}, OPTIONS).wanted).toEqual(['main.tex']);
  });
});

describe('settings', () => {
  it('reads names separated by commas or blanks, with or without the backslash', () => {
    expect(noteNames('todo, \\rec  fix,,\\fix', 'commands')).toEqual(['todo', 'rec', 'fix']);
    expect(noteNames('TODO, FIXME: , bad*name', 'tags')).toEqual(['TODO', 'FIXME']);
    expect(noteNames(['\\note', 'not a name'], 'commands')).toEqual(['note']);
  });

  it('takes the defaults when the user names nothing, none when the setting is empty, and adds the project’s', () => {
    expect(noteOptions(undefined)).toEqual({ tags: [...DEFAULT_NOTE_TAGS], commands: [...DEFAULT_NOTE_COMMANDS] });
    expect(noteOptions({ tags: '', commands: '' })).toEqual({ tags: [], commands: [] });
    expect(noteOptions({ tags: 'TODO', commands: 'todo' }, { tags: ['todo', 'CHECK'], commands: ['rec', 'todo'] })).toEqual({ tags: ['TODO', 'CHECK'], commands: ['todo', 'rec'] });
  });

  it('counts the notes of each tag', () => {
    expect(noteTags(notes('% TODO: a\n\\todo{b}\n% TODO: c\n'))).toEqual([
      { tag: 'TODO', count: 2 },
      { tag: '\\todo', count: 1 },
    ]);
  });
});
