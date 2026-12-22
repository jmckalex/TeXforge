// Typeset → Engine: the radio items (their labels and the one checked, for each reason an engine
// has), what the window may tell main, and what a choice writes into .texforge.toml and takes out
// (the same writer as Project Settings' row, given the window's document).

import { describe, expect, it } from 'vitest';

import { MAIN_COMMANDS } from '../src/main/commands.ts';
import { FILE_ENGINE, projectSet } from '../src/main/project-form.ts';
import { PROJECT_KEYS } from '../src/main/project-settings.ts';
import { COMMANDS } from '../src/shared/commands/index.ts';
import { engineCommandId } from '../src/shared/commands/typeset.ts';
import { automaticEngine, automaticLabel, docEngineOf, ENGINE_CHOICES, engineChecked, type DocEngine, type EngineFields } from '../src/shared/engine-menu.ts';
import { texFacts } from '../src/shared/standalone.ts';

const LATEX = '\\documentclass{article}\n\\begin{document}\nHi.\n\\end{document}\n';
const doc = (shown: EngineFields, automatic: EngineFields): DocEngine => ({ file: 'paper.tex', ...shown, automatic });
const NONE = { files: {} };

describe('Typeset → Engine: the items', () => {
  it('Automatic, then every engine [engines] takes, named as Project Settings names them, LaTeX, plain TeX and ConTeXt apart', () => {
    const items = COMMANDS.filter((c) => c.engine !== undefined);
    expect(items.map((c) => c.engine)).toEqual([...ENGINE_CHOICES]);
    expect(items.map((c) => c.id)).toEqual(ENGINE_CHOICES.map(engineCommandId));
    const labels = PROJECT_KEYS.find((k) => k.table === 'project' && k.key === 'engine')!.labels!;
    const engineKeyValues = PROJECT_KEYS.find((k) => k.table === 'project' && k.key === 'engine')!.values!;
    expect(items.slice(1).map((c) => c.engine)).toEqual([...engineKeyValues]);
    expect(items.map((c) => c.title)).toEqual(['Automatic', ...engineKeyValues.map((v) => labels[v])]);
    expect(items.map((c) => c.title)).toEqual(['Automatic', 'pdfLaTeX', 'LuaLaTeX', 'XeLaTeX', 'LaTeX (dvips)', 'pdfTeX (plain TeX)', 'LuaTeX (plain TeX)', 'XeTeX (plain TeX)', 'ConTeXt (LMTX)']);
    expect(new Set(items.map((c) => `${c.menu?.menu} → ${c.menu?.submenu}`))).toEqual(new Set(['Typeset → Engine']));
    expect(items.map((c) => c.menu?.group)).toEqual(['automatic', 'latex', 'latex', 'latex', 'latex', 'plain', 'plain', 'plain', 'context']);
    for (const c of items) {
      expect(c.run, c.id).toBe('main');
      expect(c.key, `${c.id}: no default key`).toBeUndefined();
      expect(c.palette, `${c.id}: in the command palette`).toBeUndefined();
      expect(MAIN_COMMANDS[c.id], c.id).toBeTypeOf('function');
    }
  });
});

describe('Typeset → Engine: the label and the item checked, for each reason', () => {
  const cases: Array<[string, EngineFields, EngineFields, string, string]> = [
    ['the default', { engine: 'pdflatex', engineSource: 'default' }, { engine: 'pdflatex', engineSource: 'default' }, 'Automatic: pdfLaTeX', 'automatic'],
    ['a % !TeX program line', { engine: 'xelatex', engineSource: 'magic' }, { engine: 'xelatex', engineSource: 'magic' }, 'Automatic: XeLaTeX, from % !TeX program', 'automatic'],
    ['plain TeX', { engine: 'pdftex', engineSource: 'plain' }, { engine: 'pdftex', engineSource: 'plain' }, 'Automatic: pdfTeX, for plain TeX', 'automatic'],
    ['plain TeX with Lua', { engine: 'luatex', engineSource: 'plain', engineFound: '\\directlua' }, { engine: 'luatex', engineSource: 'plain', engineFound: '\\directlua' }, 'Automatic: LuaTeX, for plain TeX with \\directlua', 'automatic'],
    ['a package', { engine: 'lualatex', engineSource: 'package', engineFound: 'fontspec' }, { engine: 'lualatex', engineSource: 'package', engineFound: 'fontspec' }, 'Automatic: LuaLaTeX, for fontspec', 'automatic'],
    ['PSTricks', { engine: 'latex', engineSource: 'pstricks', engineFound: 'pst-node' }, { engine: 'latex', engineSource: 'pstricks', engineFound: 'pst-node' }, 'Automatic: LaTeX (dvips), for pst-node', 'automatic'],
    ['the last run', { engine: 'lualatex', engineSource: 'run', engineFound: 'luacas' }, { engine: 'lualatex', engineSource: 'run', engineFound: 'luacas' }, 'Automatic: LuaLaTeX, for luacas, from the last run', 'automatic'],
    ['the project’s engine', { engine: 'lualatex', engineSource: 'toml' }, { engine: 'lualatex', engineSource: 'toml' }, 'Automatic: LuaLaTeX, the project’s engine', 'automatic'],
    ['its own entry, over the default', { engine: 'xelatex', engineSource: 'toml-file' }, { engine: 'pdflatex', engineSource: 'default' }, 'Automatic: pdfLaTeX', 'xelatex'],
    ['its own entry, over the project’s', { engine: 'pdflatex', engineSource: 'toml-file' }, { engine: 'lualatex', engineSource: 'toml' }, 'Automatic: LuaLaTeX, the project’s engine', 'pdflatex'],
    ['its own entry, over a program line', { engine: 'latex', engineSource: 'toml-file' }, { engine: 'xelatex', engineSource: 'magic' }, 'Automatic: XeLaTeX, from % !TeX program', 'latex'],
  ];
  for (const [why, shown, automatic, label, checked] of cases) {
    it(why, () => {
      expect(automaticLabel(doc(shown, automatic))).toBe(label);
      expect(engineChecked(doc(shown, automatic))).toBe(checked);
    });
  }
  it('no document: plain Automatic, nothing checked', () => {
    expect(automaticLabel(undefined)).toBe('Automatic');
    expect(engineChecked(undefined)).toBeNull();
  });
});

describe('what Automatic gives a document', () => {
  it('the engine shown, when it is not the document’s own entry', () => {
    expect(automaticEngine({ engine: 'lualatex', engineSource: 'package', engineFound: 'fontspec' }, NONE, null)).toEqual({ engine: 'lualatex', engineSource: 'package', engineFound: 'fontspec' });
    expect(automaticEngine({ engine: 'xelatex', engineSource: 'toml' }, { project: 'xelatex', files: {} }, null)).toEqual({ engine: 'xelatex', engineSource: 'toml' });
  });
  it('under its own entry: the project’s engine, else what the document says or needs, from its text', () => {
    const own = { engine: 'xelatex', engineSource: 'toml-file' } as const;
    expect(automaticEngine(own, { project: 'lualatex', files: { 'paper.tex': 'xelatex' } }, null)).toEqual({ engine: 'lualatex', engineSource: 'toml' });
    expect(automaticEngine(own, { files: { 'paper.tex': 'xelatex' } }, null), 'needs the text').toBeNull();
    expect(automaticEngine(own, NONE, texFacts(LATEX))).toEqual({ engine: 'pdflatex', engineSource: 'default' });
    expect(automaticEngine(own, NONE, texFacts(`% !TeX program = lualatex\n${LATEX}`))).toEqual({ engine: 'lualatex', engineSource: 'magic' });
    expect(automaticEngine(own, NONE, texFacts(LATEX.replace('\\begin', '\\usepackage{xeCJK}\n\\begin')))).toEqual({ engine: 'xelatex', engineSource: 'package', engineFound: 'xeCJK' });
    expect(automaticEngine(own, NONE, texFacts('Hello.\n\\bye\n'))).toEqual({ engine: 'pdftex', engineSource: 'plain' });
  });
});

describe('what a window may tell main', () => {
  const good = { file: 'talks/slides.tex', engine: 'xelatex', engineSource: 'toml-file', automatic: { engine: 'latex', engineSource: 'pstricks', engineFound: 'pst-node' } };
  it('a document, its engine and why, and what Automatic gives it', () => {
    expect(docEngineOf(good)).toEqual(good);
    expect(docEngineOf({ ...good, automatic: { engine: 'lualatex', engineSource: 'package', engineFound: '\\RequireLuaTeX' } })?.automatic.engineFound).toBe('\\RequireLuaTeX');
  });
  it('nothing else', () => {
    expect(docEngineOf(null)).toBeNull();
    expect(docEngineOf({ ...good, file: '' })).toBeNull();
    expect(docEngineOf({ ...good, engine: 'optex' })).toBeNull();
    expect(docEngineOf({ ...good, engineSource: 'whim' })).toBeNull();
    expect(docEngineOf({ ...good, automatic: undefined })).toBeNull();
    expect(docEngineOf({ ...good, automatic: { engine: 'xelatex', engineSource: 'toml-file' } }), 'Automatic is never the entry itself').toBeNull();
    expect(docEngineOf({ ...good, automatic: { ...good.automatic, engineFound: '<b>x</b>' } })).toBeNull();
  });
});

describe('what a choice writes into .texforge.toml (as Project Settings writes it)', () => {
  // main/project-settings-window.ts setDocumentEngine: the window's document is the one document given
  const choose = (text: string | null, file: string, engine: string): string | null => {
    const r = projectSet(text, `${FILE_ENGINE}${file}`, engine === 'automatic' ? '' : engine, [file]);
    if (!r.ok) throw new Error(r.message);
    return r.text;
  };
  const FILE = [
    '# The moon base: settings',
    '[project]',
    'main = "moonbase.tex"   # the book',
    '',
    '[wrap]',
    'mode = "fill"',
    'column = 72 # narrow',
    '',
  ].join('\n');

  it('adds the entry, every other line and comment kept; Automatic takes it out again, and the table with it', () => {
    const written = choose(FILE, 'chapters/letter.tex', 'xelatex');
    expect(written).toBe(`${FILE}\n[engines]\n"chapters/letter.tex" = "xelatex"\n`);
    expect(choose(written, 'chapters/letter.tex', 'automatic')).toBe(FILE);
  });

  it('replaces an entry where it stands, its comment and the other entries kept; Automatic takes only that line', () => {
    const text = `${FILE}\n[engines]  # one each\n"Slides.tex" = "lualatex"  # the talk\n"paper.tex" = "pdflatex"\n`;
    expect(choose(text, 'slides.tex', 'xelatex')).toBe(`${FILE}\n[engines]  # one each\n"Slides.tex" = "xelatex"  # the talk\n"paper.tex" = "pdflatex"\n`);
    expect(choose(text, 'slides.tex', 'automatic')).toBe(`${FILE}\n[engines]  # one each\n"paper.tex" = "pdflatex"\n`);
    expect(choose(text, 'paper.tex', 'pdflatex'), 'the same engine again changes nothing').toBe(text);
  });

  it('no file: one is made with the entry; Automatic makes none', () => {
    expect(choose(null, 'paper.tex', 'latex')).toBe('[engines]\n"paper.tex" = "latex"\n');
    expect(choose(null, 'paper.tex', 'automatic')).toBeNull();
  });

  it('a file that is not TOML is not changed, and says why', () => {
    const r = projectSet('[project\nmain = 1\n', `${FILE_ENGINE}paper.tex`, 'xelatex', ['paper.tex']);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.message).toMatch(/not valid TOML/);
  });
});
