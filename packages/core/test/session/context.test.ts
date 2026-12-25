/**
 * ConTeXt's session parts that need no engine (docs/20-context.md): the log's diagnostics, the
 * `.tuc`'s Outline and labels, a PDF's pages and what they draw, and the passes' command line.
 */
import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { contextDiagnostics, contextFileId } from '../../src/session/context-log.ts';
import { contextArgs } from '../../src/session/context-run.ts';
import { contextNames } from '../../src/session/context-names.ts';
import { contextStructure, headingsOf, parseTuc, plainContextTitle } from '../../src/session/context-tuc.ts';
import { pdfPages } from '../../src/session/pdf-pages.ts';

describe('the log', () => {
  it('a TeX error: the message before, the file and line, the help after', () => {
    const log = [
      'open source     > level 1, order 1, name \'./doc.tex\'',
      '! Undefined control sequence',
      'tex error       > tex error on line 5 in file ./doc.tex: ',
      '',
      '<line 3.5> ',
      '    \\undefinedthing',
      '     here.',
      '',
      ' 4     A second paragraph',
      ' 5 >>  \\undefinedthing here.',
      ' 6     ',
      'The control sequence at the end of the top line of your error message was never',
      "\\def'ed.",
      '',
      'mkxl run stats  > loaded patterns: en::1',
    ].join('\n');
    const d = contextDiagnostics(log);
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ severity: 'error', kind: 'tex', message: 'Undefined control sequence', file: 'doc.tex', line: 5, fatal: true });
    expect(d[0]!.help).toMatch(/^The control sequence at the end/);
  });

  it('a Lua error: the message after the blank line', () => {
    const log = ['lua error       > lua error on line 4 in file ./sub/part.tex:', '', 'token call, execute: [ctxlua]:2: attempt to perform arithmetic on a nil value', 'stack traceback:', '  [C]: in ?'].join('\n');
    expect(contextDiagnostics(log)).toEqual([expect.objectContaining({ kind: 'tool', message: 'Lua error: token call, execute: [ctxlua]:2: attempt to perform arithmetic on a nil value', file: 'sub/part.tex', line: 4 })]);
  });

  it('a group left open, with no place; a file in the trees has no file', () => {
    expect(contextDiagnostics('(\\end occurred inside a group at level 1)')).toEqual([expect.objectContaining({ severity: 'warning', message: '\\end occurred inside a group at level 1' })]);
    const d = contextDiagnostics('! Missing number\ntex error       > tex error on line 12 in file /t/1/tex/context/base/mkxl/x.mkxl: \n');
    expect(d[0]).toMatchObject({ message: 'Missing number' });
    expect(d[0]!.file).toBeUndefined();
  });

  it('file names: relative, /p, the folder’s host path; never above the project', () => {
    expect(contextFileId('./a/b.tex', null)).toBe('a/b.tex');
    expect(contextFileId('/p/main.tex', null)).toBe('main.tex');
    expect(contextFileId('/Users/x/proj/ch/one.tex', '/Users/x/proj')).toBe('ch/one.tex');
    expect(contextFileId('/Users/x/other.tex', '/Users/x/proj')).toBeNull();
    expect(contextFileId('../up.tex', null)).toBeNull();
  });
});

describe('the .tuc', () => {
  const tuc = `local utilitydata = { }
utilitydata.comment={ ["file"]="doc", ["version"]=0x1.547ae147ae148p+0, }
utilitydata.structures.lists.collected={
 { ["metadata"]=1, ["references"]={ ["realpage"]=1, ["reference"]="ch:one" }, ["titledata"]={ ["title"]="One {\\\\em big} chapter" } },
 { ["metadata"]=2, ["references"]={ ["realpage"]=3 }, ["titledata"]={ ["title"]="Caf\\195\\169" } },
 { ["metadata"]={ ["kind"]="float", ["name"]="figure" }, ["references"]={ ["realpage"]=3, ["reference"]="fig:a" }, ["titledata"]={ ["title"]="A figure" } },
}
utilitydata.job.packed={
 ["index"]={
  { ["kind"]="section", ["level"]=2, ["name"]="chapter" },
  { ["kind"]="section", ["level"]=3, ["name"]="section" },
 },
}
return utilitydata
`;
  it('reads Lua tables without running anything: numbers, strings with escapes, nested tables', () => {
    const t = parseTuc(tuc);
    expect([...t.keys()]).toEqual(['comment', 'structures.lists.collected', 'job.packed']);
    expect(t.get('comment')!.map.get('version')).toBeCloseTo(1.33, 2);
  });

  it('the Outline: sections by level (chapter 0), pages from 0, lines from the source', () => {
    const src = '\\starttext\n\\startchapter[title={One {\\em big} chapter},reference=ch:one]\nText.\n\\section{Café}\n\\stopchapter\n\\stoptext\n';
    const s = contextStructure(new TextEncoder().encode(tuc), [{ file: 'doc.tex', text: src }], ['doc.tex']);
    expect(s.outline).toEqual([
      { level: 0, title: 'One big chapter', page: 0, file: 'doc.tex', line: 2 },
      { level: 1, title: 'Café', page: 2, file: 'doc.tex', line: 4 },
    ]);
    expect(s.labels.map((l) => l.key)).toEqual(['ch:one', 'fig:a']);
    expect(s.inputs).toEqual(['doc.tex']);
  });

  it('no .tuc: an empty Outline; titles as plain text', () => {
    expect(contextStructure(null, [], []).outline).toEqual([]);
    expect(plainContextTitle('A {\\bf bold}\\ title')).toBe('A bold title');
    expect(headingsOf('\\startsection[reference=x,title=Plain]\n')).toEqual([{ title: 'Plain', line: 1 }]);
  });
});

/** A PDF with classic xref and the given pages' content streams (the second compressed). */
function pdf(contents: string[], box = '0 0 420 595'): Uint8Array {
  const objs: Array<Uint8Array> = [];
  const kids = contents.map((_, i) => `${3 + 2 * i} 0 R`).join(' ');
  const text = (s: string) => new TextEncoder().encode(s);
  objs.push(text('<< /Type /Catalog /Pages 2 0 R >>'));
  objs.push(text(`<< /Type /Pages /Kids [${kids}] /Count ${contents.length} /MediaBox [${box}] >>`));
  contents.forEach((c, i) => {
    objs.push(text(`<< /Type /Page /Parent 2 0 R /Contents ${4 + 2 * i} 0 R >>`));
    if (i % 2 === 1) {
      const z = zlib.deflateSync(Buffer.from(c));
      objs.push(new Uint8Array([...text(`<< /Length ${z.length} /Filter /FlateDecode >>\nstream\n`), ...z, ...text('\nendstream')]));
    } else objs.push(text(`<< /Length ${c.length} >>\nstream\n${c}\nendstream`));
  });
  const parts: number[] = [...text('%PDF-1.7\n')];
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(parts.length);
    parts.push(...text(`${i + 1} 0 obj\n`), ...o, ...text('\nendobj\n'));
  });
  const xref = parts.length;
  parts.push(...text(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`));
  return new Uint8Array(parts);
}

describe('pdfPages', () => {
  it('the pages, their boxes (inherited) and what each draws', () => {
    const a = pdfPages(pdf(['BT (one) Tj ET', 'BT (two) Tj ET']))!;
    expect(a).toHaveLength(2);
    expect(a[0]!.box).toEqual([0, 0, 420, 595]);
    const b = pdfPages(pdf(['BT (one) Tj ET', 'BT (TWO) Tj ET']))!;
    expect(b[0]!.digest).toBe(a[0]!.digest);
    expect(b[1]!.digest).not.toBe(a[1]!.digest);
  });

  it('not a PDF: null', () => {
    expect(pdfPages(new TextEncoder().encode('hello'))).toBeNull();
  });

  it('without digests (the documentation window): the same boxes, empty digests', () => {
    const a = pdfPages(pdf(['BT (one) Tj ET', 'BT (two) Tj ET']), { digests: false })!;
    expect(a.map((p) => [p.box, p.rotate, p.digest])).toEqual([
      [[0, 0, 420, 595], 0, ''],
      [[0, 0, 420, 595], 0, ''],
    ]);
  });

  it('a page tree that names a node twice, or itself: each node read once, at once', () => {
    const text = (s: string) => new TextEncoder().encode(s);
    const file = (objs: string[]): Uint8Array => {
      let out = '%PDF-1.4\n';
      const offsets: number[] = [];
      objs.forEach((o, i) => {
        offsets.push(out.length);
        out += `${i + 1} 0 obj\n${o}\nendobj\n`;
      });
      const xref = out.length;
      out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
      return text(`${out}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
    };
    // 60 levels, each naming the next twice: 2^60 pages if each mention were walked
    const levels = 60;
    const objs = ['<< /Type /Catalog /Pages 2 0 R >>'];
    for (let k = 0; k < levels; k++) objs.push(`<< /Type /Pages /Kids [${k + 3} 0 R ${k + 3} 0 R] /Count 2 >>`);
    objs.push('<< /Type /Page /MediaBox [0 0 10 10] >>');
    const t0 = performance.now();
    expect(pdfPages(file(objs), { digests: false })).toEqual([{ box: [0, 0, 10, 10], rotate: 0, digest: '' }]);
    expect(pdfPages(file(objs))).toHaveLength(1);
    // a node that is its own kid
    expect(pdfPages(file(['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [2 0 R 3 0 R] >>', '<< /Type /Page /MediaBox [0 0 5 5] >>']), { digests: false })).toEqual([{ box: [0, 0, 5, 5], rotate: 0, digest: '' }]);
    expect(performance.now() - t0).toBeLessThan(2000);
  });
});

describe('the passes', () => {
  it('as mtx-context runs them: the kind of run, SyncTeX, the format and its Lua start-up', () => {
    const spec = { main: 'doc.tex', fmt: '/v/formats/cont-en.fmt', lua: '/v/formats/cont-en.lui' };
    expect(contextArgs(spec, 1)).toEqual(expect.arrayContaining(['--jobname=./doc.tex', '--fmt=/v/formats/cont-en.fmt', '--lua=/v/formats/cont-en.lui', '--c:kindofrun=1', '--c:currentrun=1', '--c:synctex']));
    expect(contextArgs(spec, 2)).toContain('--c:kindofrun=2');
    expect(contextArgs(spec, 9)).toContain('--c:kindofrun=4');
  });

  it('past an error: one --c:directives, with the extra flags\' directives', () => {
    const base = { main: 'doc.tex', fmt: 'f', lua: 'l' };
    expect(contextArgs(base, 1).some((a) => a.startsWith('--c:directives'))).toBe(false);
    expect(contextArgs({ ...base, carryOn: true }, 1)).toContain('--c:directives=system.quitonerror=no');
    const both = contextArgs({ ...base, carryOn: true, extra: ['--c:directives="backend.trailerid=fixed"', '--c:nodates=x'] }, 1);
    expect(both.filter((a) => a.startsWith('--c:directives'))).toEqual(['--c:directives=system.quitonerror=no,backend.trailerid=fixed']);
    expect(both.at(-1)).toBe('--c:nodates=x');
  });
});

describe('completion names from the interface file', () => {
  // made up, in the shape of context-en.xml
  const XML = `<cd:interface>
 <cd:command name="setuppapersize" file="page-lay.mkxl">
  <cd:arguments><cd:keywords optional="yes"/><cd:keywords optional="yes"/></cd:arguments>
 </cd:command>
 <cd:command name="section" type="environment" file="strc-sec.mkxl">
  <cd:arguments><cd:assignments optional="yes"/></cd:arguments>
 </cd:command>
 <cd:command name="emphasized" file="x.mkxl"><cd:arguments><cd:content/></cd:arguments></cd:command>
 <cd:command name="internalthing" level="system" file="y.mkxl"/>
 <cd:command name="odd" file="z.mkxl"><cd:arguments><cd:csname/></cd:arguments></cd:command>
 <cd:command name="placefigure" file="w.mkxl"/>
</cd:interface>`;
  it('commands with their arguments; environments as \\start and \\stop; system commands left out', () => {
    const names = new Map(contextNames(XML).map((n) => [n.name, n.args ?? '']));
    expect(names.get('setuppapersize')).toBe('o o');
    expect(names.get('startsection')).toBe('o');
    expect(names.has('stopsection')).toBe(true);
    expect(names.get('emphasized')).toBe('m');
    expect(names.has('internalthing')).toBe(false);
    expect(names.get('odd')).toBe('');
    expect(names.has('placefigure')).toBe(true);
  });
});
