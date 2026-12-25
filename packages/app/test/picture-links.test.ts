/**
 * The project window's side of the picture windows (renderer/picture-links.ts) over a made-up
 * editor and API: the open request carries the paper's preamble (read, not opened, when the main
 * file is not open); an Apply's libraries and layers' lines go to the editor, in the same step for
 * a picture in the main file, else as steps of their own in the main file, and the notice says what
 * was added. The gutter mark's state from main's `picture-pending`, and a click on it brings the
 * window forward; the preview's right click finds the picture from SyncTeX's lines (a beamer
 * frame's from its \end{frame} line, a fragile frame's from the page's other lines). All with the
 * TikZ editor on; held back (shared/features.ts), none of its ways in asks main for a window.
 */

import { describe, expect, it, vi } from 'vitest';
import type { FileId } from '@texforge/protocol';
import type { PictureAtCursor } from '@texforge/editor';
import { PictureLinks, type PictureEditor } from '../src/renderer/picture-links.ts';
import type { TexforgeApi } from '../src/shared/api.ts';
import type { PictureApplyResult, PictureOpenRequest } from '../src/shared/picture-api.ts';

// the controller as it works with the TikZ editor on, whatever the release's switch; the last test turns it off
const feature = vi.hoisted(() => ({ tikz: true }));
vi.mock('../src/shared/features.ts', async (load) => ({
  ...(await load<typeof import('../src/shared/features.ts')>()),
  get TIKZ_EDITOR() {
    return feature.tikz;
  },
}));

const MAIN = '\\documentclass{article}\n\\usepackage{tikz}\n\\begin{document}\nText.\n\\end{document}\n';

function rig(o: { mainOpen: boolean; pictureFile: FileId; edits?: boolean }) {
  const listeners = new Map<string, (x: never) => void>();
  const opened: PictureOpenRequest[] = [];
  const answers: PictureApplyResult[] = [];
  const notices: string[] = [];
  const calls: string[] = [];
  const reads: string[] = [];
  const api = {
    on: (name: string, fn: (x: never) => void) => void listeners.set(name, fn),
    picture: {
      open: async (r: PictureOpenRequest) => {
        opened.push(r);
        return 'opened' as const;
      },
      applied: (_nonce: string, r: PictureApplyResult) => void answers.push(r),
    },
    fs: {
      read: async (path: string) => {
        reads.push(path);
        return { path, text: MAIN, format: { eol: '\n', bom: false, encoding: 'utf-8' }, stamp: { mtimeMs: 0, size: 0 }, roundTrips: true };
      },
    },
  } as unknown as TexforgeApi;
  const texts = new Map<FileId, string>(o.mainOpen ? [['main.tex', MAIN]] : []);
  const at: PictureAtCursor = { id: 1, file: o.pictureFile, text: '\\begin{tikzpicture}\\end{tikzpicture}', line: 4, label: null, version: 2, bytes: { from: 50, to: 86 }, existing: false };
  const editor: PictureEditor = {
    pictureAtCursor: () => at,
    newPictureAtCursor: () => at,
    applyPicture: (_id, _base, _text, more) => {
      calls.push(`apply ${JSON.stringify(more)}`);
      return more?.main === o.pictureFile ? { ok: true, libraries: [...(more?.libraries ?? [])], preamble: [...(more?.preamble ?? [])], packages: (more?.packages ?? []).map((x) => `\\usepackage{${x}}`) } : { ok: true };
    },
    addTikzLibraries: (file, libs) => {
      calls.push(`libraries ${file} ${libs.join(',')}`);
      return [...libs];
    },
    addPreambleLines: (file, lines) => {
      calls.push(`lines ${file} ${lines.join(' ')}`);
      return [...lines];
    },
    addPicturePackages: (file, packages) => {
      calls.push(`packages ${file} ${packages.join(',')}`);
      return packages.map((x) => `\\usepackage{${x}}`);
    },
    ...(o.edits
      ? {
          addPreambleEdits: (file: FileId, e: { libraries?: readonly string[]; lines?: readonly string[]; styles?: ReadonlyArray<{ name: string }>; colours?: ReadonlyArray<{ name: string }> }) => {
            calls.push(`edits ${file} ${JSON.stringify(e)}`);
            return { libraries: [...(e.libraries ?? [])], lines: [...(e.lines ?? [])], styles: (e.styles ?? []).map((x) => x.name), colours: (e.colours ?? []).map((x) => x.name) };
          },
        }
      : {}),
    dropPicture: () => {},
    textOf: (file) => texts.get(file) ?? null,
    insertInto: () => true,
    open: (read) => void texts.set(read.path, read.text),
    show: () => true,
  };
  const links = new PictureLinks({ api, editor: () => editor, slot: () => 0, main: () => 'main.tex', notice: (t) => void notices.push(t) });
  const apply = async (m: Record<string, unknown>): Promise<void> => {
    (listeners.get('picture-apply') as (x: unknown) => void)({ nonce: 'n', link: 1, base: '', text: 'x', libraries: [], preamble: [], ...m });
    for (let i = 0; i < 20 && answers.length === 0; i++) await new Promise((r) => setTimeout(r, 0));
  };
  return { links, opened, answers, notices, calls, reads, texts, apply };
}

describe('picture links', () => {
  it('the open request carries the paper’s preamble, read without opening the main file', async () => {
    const r = rig({ mainOpen: false, pictureFile: 'chapter.tex' });
    await r.links.editAtCursor();
    expect(r.opened).toHaveLength(1);
    expect(r.opened[0]!.preamble).toBe('\\documentclass{article}\n\\usepackage{tikz}\n');
    expect(r.reads).toEqual(['main.tex']);
    expect(r.texts.has('main.tex')).toBe(false);
    const open = rig({ mainOpen: true, pictureFile: 'main.tex' });
    await open.links.editAtCursor();
    expect(open.opened[0]!.preamble).toBe('\\documentclass{article}\n\\usepackage{tikz}\n');
    expect(open.reads).toEqual([]);
  });

  it('a picture in the main file: the libraries and the layers’ lines in its Apply; the notice says what was added', async () => {
    const r = rig({ mainOpen: true, pictureFile: 'main.tex' });
    await r.apply({ libraries: ['patterns'], preamble: ['\\pgfdeclarelayer{background}', '\\pgfsetlayers{background,main}'] });
    expect(r.answers).toEqual([{ ok: true }]);
    expect(r.calls).toEqual([`apply ${JSON.stringify({ libraries: ['patterns'], preamble: ['\\pgfdeclarelayer{background}', '\\pgfsetlayers{background,main}'], main: 'main.tex', wrap: null })}`]);
    expect(r.notices).toEqual(['Added \\usetikzlibrary{patterns}, \\pgfdeclarelayer{background}, \\pgfsetlayers{background,main} to main.tex.']);
  });

  it('a picture in another file: the main file’s libraries, then its layers’ lines, as steps of their own', async () => {
    const r = rig({ mainOpen: false, pictureFile: 'chapter.tex' });
    await r.apply({ preamble: ['\\pgfdeclarelayer{foreground}', '\\pgfsetlayers{main,foreground}'] });
    expect(r.answers).toEqual([{ ok: true }]);
    expect(r.calls.slice(1)).toEqual(['lines main.tex \\pgfdeclarelayer{foreground} \\pgfsetlayers{main,foreground}']);
    expect(r.notices).toEqual(['Added \\pgfdeclarelayer{foreground}, \\pgfsetlayers{main,foreground} to main.tex.']);
    const both = rig({ mainOpen: true, pictureFile: 'chapter.tex' });
    await both.apply({ libraries: ['calc'], preamble: ['\\pgfdeclarelayer{background}', '\\pgfsetlayers{background,main}'] });
    expect(both.calls.slice(1)).toEqual(['libraries main.tex calc', 'lines main.tex \\pgfdeclarelayer{background} \\pgfsetlayers{background,main}']);
    // nothing to add: no notice
    const none = rig({ mainOpen: true, pictureFile: 'chapter.tex' });
    await none.apply({});
    expect(none.calls).toHaveLength(1);
    expect(none.notices).toEqual([]);
  });

  it('a new diagram in a paper without tikz-cd: \\usepackage{tikz-cd} with its Apply (docs/24 §5), in the main file or as a step of its own there', async () => {
    const cd = '\\begin{tikzcd} A \\arrow[r] & B \\end{tikzcd}';
    const r = rig({ mainOpen: true, pictureFile: 'main.tex' });
    await r.apply({ text: cd });
    expect(r.calls).toEqual([`apply ${JSON.stringify({ libraries: [], preamble: [], packages: ['tikz-cd'], main: 'main.tex', wrap: null })}`]);
    expect(r.notices).toEqual(['Added \\usepackage{tikz-cd} to main.tex.']);
    const other = rig({ mainOpen: false, pictureFile: 'chapter.tex' });
    await other.apply({ text: cd });
    expect(other.calls.slice(1)).toEqual(['packages main.tex tikz-cd']);
    // a picture: no package, and the main file not opened for it
    const pic = rig({ mainOpen: false, pictureFile: 'chapter.tex' });
    await pic.apply({ text: '\\begin{tikzpicture}\\end{tikzpicture}' });
    expect(pic.calls).toHaveLength(1);
    expect(pic.texts.has('main.tex')).toBe(false);
  });

  it('Insert → Commutative Diagram…: the template’s name in the open request; the paper left alone', async () => {
    const r = rig({ mainOpen: true, pictureFile: 'main.tex' });
    await r.links.newAtCursor('pullback');
    expect(r.opened[0]!.template).toBe('pullback');
    await r.links.newAtCursor();
    expect(r.opened[1]!.template).toBeUndefined();
  });

  it('named styles and new colours: checked against the main file first, in the Apply for a picture in it, else a step of their own; refused with words', async () => {
    const styles = [{ kind: 'define', name: 'warm', keys: ['red', 'thick'] }];
    const colours = [{ name: 'sea', hex: '#2E8B57' }];
    const r = rig({ mainOpen: true, pictureFile: 'main.tex' });
    await r.apply({ styles, colours });
    expect(r.answers).toEqual([{ ok: true }]);
    expect(r.calls).toEqual([`apply ${JSON.stringify({ libraries: [], preamble: [], styles, colours: [{ name: 'sea', hex: '#2e8b57' }], main: 'main.tex', wrap: null })}`]);
    expect(r.notices).toEqual(['main.tex’s preamble: the style warm, the colour sea.']);

    // in another file: the picture, then the main file's preamble as a step of its own
    const other = rig({ mainOpen: false, pictureFile: 'chapter.tex', edits: true });
    await other.apply({ libraries: ['calc'], styles, colours });
    expect(other.answers).toEqual([{ ok: true }]);
    expect(other.reads).toEqual(['main.tex']);
    expect(other.calls.slice(1)).toEqual([`edits main.tex ${JSON.stringify({ libraries: ['calc'], lines: [], styles, colours: [{ name: 'sea', hex: '#2e8b57' }] })}`]);
    expect(other.notices).toEqual(['main.tex’s preamble: \\usetikzlibrary{calc}, the style warm, the colour sea.']);

    // one that cannot be made against the main file's text: nothing applied
    const bad = rig({ mainOpen: true, pictureFile: 'main.tex' });
    await bad.apply({ styles: [{ kind: 'set', name: 'nosuch', field: 'fill', value: 'red' }] });
    expect(bad.answers[0]).toMatchObject({ ok: false });
    expect((bad.answers[0] as { reason: string }).reason).toMatch(/^Not applied: /);
    expect(bad.calls).toEqual([]);

    // not what main would pass: refused
    const odd = rig({ mainOpen: true, pictureFile: 'main.tex' });
    await odd.apply({ styles: [{ kind: 'define', name: 'x', keys: ['red}\\end{document}'] }] });
    expect(odd.answers[0]).toMatchObject({ ok: false });
    expect(odd.calls).toEqual([]);
  });
});

describe('the gutter mark and the preview’s right click', () => {
  const BEAMER = [
    '\\documentclass{beamer}', // 1
    '\\usepackage{tikz}', // 2
    '\\begin{document}', // 3
    '\\begin{frame}[fragile]{F}', // 4
    '  \\begin{tikzpicture}', // 5
    '    \\draw (0,0) -- (1,1);', // 6
    '  \\end{tikzpicture}', // 7
    '  \\begin{tikzpicture}', // 8
    '    \\fill (0,0) circle (1pt);', // 9
    '  \\end{tikzpicture}', // 10
    '\\end{frame}', // 11
    '\\end{document}', // 12
    '',
  ].join('\n');

  function rig2() {
    const listeners = new Map<string, (x: never) => void>();
    const pending: string[] = [];
    const focused: number[] = [];
    const api = {
      on: (name: string, fn: (x: never) => void) => void listeners.set(name, fn),
      picture: { open: async () => 'opened' as const, applied: () => {}, focus: (link: number) => void focused.push(link) },
      fs: { read: async () => null },
    } as unknown as TexforgeApi;
    const editor = {
      pictureAtCursor: () => ({ error: 'no' }),
      applyPicture: () => ({ ok: true }),
      dropPicture: () => {},
      textOf: (file: FileId) => (file === 'main.tex' ? BEAMER : null),
      setPicturePending: (id: number, on: boolean) => void pending.push(`${id}:${on}`),
      lineNow: (_file: FileId, line: number) => line,
    } as unknown as PictureEditor;
    const links = new PictureLinks({ api, editor: () => editor, slot: () => 0, main: () => 'main.tex', notice: () => {} });
    return { links, listeners, pending, focused };
  }

  it('main’s picture-pending to the editor; a click on the mark brings the window forward', () => {
    const r = rig2();
    (r.listeners.get('picture-pending') as (x: unknown) => void)({ link: 4, pending: true });
    (r.listeners.get('picture-pending') as (x: unknown) => void)({ link: 4, pending: false });
    expect(r.pending).toEqual(['4:true', '4:false']);
    r.links.focus(4);
    expect(r.focused).toEqual([4]);
  });

  it('the picture under the click; a fragile frame’s pictures from the page’s lines', async () => {
    const r = rig2();
    const line = (file: FileId, n: number) => ({ file, line: n, version: 0 });
    expect(await r.links.picturesAt({ at: line('main.tex', 6), page: [] })).toEqual({ file: 'main.tex', pictures: [{ from: BEAMER.indexOf('  \\begin{tikzpicture}') + 2, to: BEAMER.indexOf('\\end{tikzpicture}') + 17, line: 5 }] });
    // a fragile frame: the click is in main.vrb; the page's main.tex lines hold the frame's end
    const found = await r.links.picturesAt({ at: line('main.vrb', 3), page: [line('main.vrb', 3), line('main.tex', 11)] });
    expect(found?.pictures.map((p) => p.line)).toEqual([5, 8]);
    // text: nothing
    expect(await r.links.picturesAt({ at: line('main.tex', 3), page: [line('main.tex', 3)] })).toBeNull();
  });

  it('held back (shared/features.ts): Edit Picture, a new picture, diagram or plot, and the preview’s right click ask main for no window and no menu', async () => {
    const asked: string[] = [];
    const api = {
      on: () => {},
      picture: {
        open: async () => {
          asked.push('open');
          return 'opened' as const;
        },
        applied: () => {},
        focus: () => {},
      },
      window: {
        previewMenu: async () => {
          asked.push('menu');
          return null;
        },
      },
      fs: { read: async () => null },
    } as unknown as TexforgeApi;
    const at: PictureAtCursor = { id: 1, file: 'main.tex', text: '\\begin{tikzpicture}\\end{tikzpicture}', line: 5, label: null, version: 2, bytes: { from: 50, to: 86 }, existing: true };
    const editor = {
      pictureAtCursor: () => at,
      newPictureAtCursor: () => ({ ...at, existing: false }),
      applyPicture: () => ({ ok: true }),
      dropPicture: () => {},
      textOf: (file: FileId) => (file === 'main.tex' ? BEAMER : null),
      insertInto: () => {
        asked.push('insert');
        return true;
      },
      lineNow: (_file: FileId, line: number) => line,
    } as unknown as PictureEditor;
    const notices: string[] = [];
    const links = new PictureLinks({ api, editor: () => editor, slot: () => 0, main: () => 'main.tex', notice: (t) => void notices.push(t), reveal: async () => void asked.push('reveal') });
    const run = async (): Promise<boolean> => {
      await links.editAtCursor();
      await links.newAtCursor();
      await links.newAtCursor('pullback');
      await links.newPlotAtCursor();
      return links.previewMenu({ at: { file: 'main.tex', line: 6, version: 0 }, page: [] });
    };
    feature.tikz = false;
    try {
      // the page's own right click (false), as on a page with no picture
      expect(await run()).toBe(false);
      expect(asked).toEqual([]);
      expect(notices).toEqual([]);
    } finally {
      feature.tikz = true;
    }
    // on: the same calls open windows and ask for the menu
    expect(await run()).toBe(true);
    expect(asked.filter((x) => x === 'open')).toHaveLength(4);
    expect(asked).toContain('menu');
  });
});
