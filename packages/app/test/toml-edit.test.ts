// The small TOML editor behind Project Settings… (main/toml-edit.ts): one key changed, the rest of
// the file byte for byte.

import { parse } from 'smol-toml';
import { describe, expect, it } from 'vitest';

import { setTomlValue, TomlEditRefused } from '../src/main/toml-edit.ts';

const FILE = [
  '# Settings for the thesis: committed, shared with everyone.',
  '',
  '[project]',
  'main   = "thesis.tex"   # the document',
  '# engine = "lualatex"   (not yet)',
  '',
  '[wrap]',
  '  mode = "fill"',
  '  protect = [',
  '    "tikzpicture",  # drawings',
  '    "algorithm",',
  '  ]',
  '',
  '# what runs',
  '[build]',
  "bibliography = 'biber'",
  '',
].join('\n');

describe('setTomlValue', () => {
  it('changes a value in place, keeping its spacing and comment, and every other line', () => {
    const out = setTomlValue(FILE, 'project', 'main', 'chapters/all.tex');
    expect(out).toBe(FILE.replace('main   = "thesis.tex"   # the document', 'main   = "chapters/all.tex"   # the document'));
    // a value over several lines, and a literal string
    const arr = setTomlValue(FILE, 'wrap', 'protect', ['forest']);
    expect(arr).toBe(FILE.replace(/ {2}protect = \[[\s\S]*?\n {2}\]/, '  protect = ["forest"]'));
    expect(setTomlValue(FILE, 'build', 'bibliography', 'bibtex')).toBe(FILE.replace("bibliography = 'biber'", 'bibliography = "bibtex"'));
  });

  it('adds a key after the table’s last entry, aligned and indented as its neighbours', () => {
    const out = setTomlValue(FILE, 'project', 'engine', 'lualatex');
    expect(out).toBe(FILE.replace('main   = "thesis.tex"   # the document\n', 'main   = "thesis.tex"   # the document\nengine = "lualatex"\n'));
    const col = setTomlValue(FILE, 'wrap', 'column', 72);
    expect(col).toBe(FILE.replace('    "algorithm",\n  ]\n', '    "algorithm",\n  ]\n  column = 72\n'));
    // or first, as Project → Hard Wrap does
    expect(setTomlValue('[wrap]\ncolumn = 60\n', 'wrap', 'mode', 'off', { first: true })).toBe('[wrap]\nmode = "off"\ncolumn = 60\n');
    // aligned keys line up
    expect(setTomlValue('[project]\nmain     = "a.tex"\n', 'project', 'engine', 'xelatex')).toBe('[project]\nmain     = "a.tex"\nengine   = "xelatex"\n');
    // a table with no entries yet
    expect(setTomlValue('[build]\n\n[wrap]\nmode = "off"\n', 'build', 'bibliography', 'none')).toBe('[build]\nbibliography = "none"\n\n[wrap]\nmode = "off"\n');
  });

  it('adds a table at the end, and makes a file from nothing', () => {
    expect(setTomlValue('[project]\nmain = "a.tex"\n', 'wrap', 'mode', 'fill')).toBe('[project]\nmain = "a.tex"\n\n[wrap]\nmode = "fill"\n');
    expect(setTomlValue('[project]\nmain = "a.tex"', 'build', 'bibliography', 'auto')).toBe('[project]\nmain = "a.tex"\n\n[build]\nbibliography = "auto"\n');
    expect(setTomlValue('', 'project', 'engine', 'pdflatex')).toBe('[project]\nengine = "pdflatex"\n');
    expect(setTomlValue('# only a comment\n', 'wrap', 'column', 66)).toBe('# only a comment\n\n[wrap]\ncolumn = 66\n');
  });

  it('removes a key with its line and its own comment; a table left bare goes too', () => {
    const out = setTomlValue(FILE, 'project', 'main', undefined);
    // the comment line under it stays, so the table does
    expect(out).toBe(FILE.replace('main   = "thesis.tex"   # the document\n', ''));
    const lines = setTomlValue(FILE, 'wrap', 'protect', undefined);
    expect(lines).toBe(FILE.replace(/ {2}protect = \[[\s\S]*?\n {2}\]\n/, ''));
    // a bare table: its header goes, and the blank line after it
    expect(setTomlValue('[project]\nengine = "xetex"\n\n[wrap]\nmode = "off"\n', 'project', 'engine', undefined)).toBe('[wrap]\nmode = "off"\n');
    expect(setTomlValue('[project]\nmain = "a.tex"\n\n[wrap]\nmode = "off"\n', 'wrap', 'mode', undefined)).toBe('[project]\nmain = "a.tex"\n');
    // the last key of the file
    expect(setTomlValue('[project]\nengine = "xetex"\n', 'project', 'engine', undefined)).toBe('');
    // a header with its own comment stays
    expect(setTomlValue('[build] # what runs\nbibliography = "none"\n', 'build', 'bibliography', undefined)).toBe('[build] # what runs\n');
    // nothing to remove: the text as it was
    expect(setTomlValue(FILE, 'build', 'shell-escape', undefined)).toBe(FILE);
  });

  it('keeps CRLF line endings and a file without a final newline', () => {
    expect(setTomlValue('[wrap]\r\nmode = "fill"\r\n', 'wrap', 'mode', 'off')).toBe('[wrap]\r\nmode = "off"\r\n');
    expect(setTomlValue('[wrap]\r\nmode = "fill"\r\n', 'wrap', 'column', 70)).toBe('[wrap]\r\nmode = "fill"\r\ncolumn = 70\r\n');
    expect(setTomlValue('[wrap]\nmode = "fill"', 'wrap', 'mode', 'sentence')).toBe('[wrap]\nmode = "sentence"');
  });

  it('writes strings, numbers and lists as TOML reads them back', () => {
    const out = setTomlValue('', 'wrap', 'abbreviations', ['approx.', 'say "hi"', 'back\\slash', 'tab\there']);
    expect(parse(out)).toEqual({ wrap: { abbreviations: ['approx.', 'say "hi"', 'back\\slash', 'tab\there'] } });
    expect(parse(setTomlValue('', 'project', 'main', 'Kapitel/Einführung.tex'))).toEqual({ project: { main: 'Kapitel/Einführung.tex' } });
  });

  it('leaves other tables and keys alone, quoted keys and sub-tables included', () => {
    const text = '[wrap]\n"mode" = "fill"\n\n[wrap.extra]\nmode = "x"\n\n[other]\nmain = 1\n';
    expect(setTomlValue(text, 'wrap', 'mode', 'off')).toBe(text.replace('"mode" = "fill"', '"mode" = "off"'));
    expect(setTomlValue(text, 'project', 'main', 'b.tex')).toBe(`${text}\n[project]\nmain = "b.tex"\n`);
  });

  it('refuses what it does not edit, and a file that is not TOML, leaving it to be changed by hand', () => {
    expect(() => setTomlValue('wrap.mode = "fill"\n', 'wrap', 'mode', 'off')).toThrow(/by hand/);
    expect(() => setTomlValue('wrap = { mode = "fill" }\n', 'wrap', 'mode', 'off')).toThrow(/by hand/);
    expect(() => setTomlValue('[wrap]\nmode.x = 1\n', 'wrap', 'mode', 'off')).toThrow(TomlEditRefused);
    expect(() => setTomlValue('[[wrap]]\nmode = "fill"\n', 'wrap', 'mode', 'off')).toThrow(/by hand/);
    expect(() => setTomlValue('[wrap\nmode = "fill"\n', 'wrap', 'mode', 'off')).toThrow(/not valid TOML/);
    expect(() => setTomlValue('[wrap]\nmode = "fill"\nmode = "off"\n', 'wrap', 'mode', 'off')).toThrow(/not valid TOML/);
  });
});
