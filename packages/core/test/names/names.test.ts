// The defined names' pure parts (names/): meanings read for their arguments, ltcmd's argument
// specifications, the string pool found in memory, the probe's answers, and the list made of them.
import { describe, expect, it } from 'vitest';
import { innerName, paramArgs, parseMeaning, parseSpec, shapeOf, specOf, trimmed } from '../../src/names/meaning.ts';
import { POOL_PROBES, findPool, poolStrings } from '../../src/names/pool.ts';
import { csnameText, parseAnswers } from '../../src/names/probe.ts';
import { buildNames, classify, definitionOf } from '../../src/names/work.ts';

/** Meanings as pdfLaTeX (TeX Live 2025) writes them for the test documents' definitions. */
const M: Record<string, string> = {
  vect: '\\long macro:#1->\\mathbf {#1}',
  pair: 'macro:->\\@protected@testopt \\pair \\\\pair {x}',
  '\\pair': '\\long macro:[#1]#2->(#1,#2)',
  robby: 'macro:->\\protect \\robby  ',
  'robby ': 'macro:->\\@protected@testopt \\robby  \\\\robby  {a}',
  '\\robby ': '\\long macro:[#1]#2->#1#2',
  xcmd: '\\protected macro:->\\__cmd_start:nNNnnn {O{z} m m}\\xcmd  \\xcmd code {\\__cmd_grab_D:w []\\__cmd_grab_m_2:w }{{\\prg_do_nothing: z}\\c_novalue_tl \\c_novalue_tl }{}',
  'xcmd code': '\\protected\\long macro:#1#2#3->#1#2#3',
  plainx: '\\protected macro:->\\__cmd_start_optimized: \\plainx code ',
  'plainx code': '\\protected macro:#1#2->#1#2',
  newtcolorbox: '\\protected macro:->\\__cmd_start_optimized: \\newtcolorbox code ',
  'newtcolorbox code': '\\protected macro:->\\bool_set_true:N \\l__tcobox_prevent_init_overwrite_bool \\__tcobox_new_tcolorbox:w \\newenvironment ',
  xenv: '\\protected macro:->\\__cmd_start_env:nnnnn {O{q} m}{xenv}{\\__cmd_grab_D:w []\\__cmd_grab_m_1:w }{{\\prg_do_nothing: q}\\c_novalue_tl }{}',
  'environment xenv code': '\\protected\\long macro:#1#2->#1#2',
  endxenv: '\\protected macro:->\\environment xenv end aux ',
  SI: '\\protected macro:->\\__cmd_start:nNNnnn {O{}mo>{\\TrimSpaces }m}\\SI  \\SI code {}{}{}',
  myenv: '\\long macro:#1->\\textbf {#1}',
  endmyenv: '\\long macro:->',
  theorem: 'macro:->\\@thm {theorem}{Theorem}',
  endtheorem: 'macro:->\\@endtheorem ',
  textbf: 'macro:->\\protect \\textbf  ',
  'textbf ': '\\long macro:#1->\\ifmmode \\nfss@text {\\bfseries #1}\\else \\hmode@bgroup \\text@command {#1}\\bfseries \\check@icl #1\\check@icr \\expandafter \\egroup \\fi ',
  alpha: '\\mathchar"10B',
  rawdef: 'macro:#1#2->#1#2',
  item: 'macro:->\\@inmatherr \\item \\@ifnextchar [\\@item {\\@noitemargtrue \\@item [\\@itemlabel ]}',
  input: '\\input',
  endinput: '\\endinput',
  count: '\\count',
  footnotesep: '\\skip45',
  tenrm: 'select font cmr10',
};
const look = (n: string): string | undefined => M[n];

describe('meanings', () => {
  it('reads a macro, its prefixes, parameters and body, and the other kinds', () => {
    expect(parseMeaning(M.vect!)).toEqual({ kind: 'macro', prefixes: ['\\long'], params: '#1', body: '\\mathbf {#1}' });
    expect(parseMeaning(M['xcmd code']!)).toMatchObject({ kind: 'macro', prefixes: ['\\protected', '\\long'], params: '#1#2#3' });
    expect(parseMeaning(M.alpha!).kind).toBe('char');
    expect(parseMeaning(M.footnotesep!).kind).toBe('register');
    expect(parseMeaning(M.tenrm!).kind).toBe('font');
    expect(parseMeaning(M.input!).kind).toBe('primitive');
    expect(parseMeaning('the letter A').kind).toBe('other');
  });

  it('plain parameter texts, and the inner macro of an optional argument', () => {
    expect(paramArgs('#1#2')).toEqual([{ type: 'm' }, { type: 'm' }]);
    expect(paramArgs('[#1]#2')).toEqual([{ type: 'o', open: '[', close: ']' }, { type: 'm' }]);
    expect(paramArgs('#1.#2\\par')).toBeNull();
  });

  it("ltcmd's argument specifications", () => {
    expect(specOf(parseSpec('O{z} m m')!)).toBe('O{z} m m');
    expect(specOf(parseSpec('O{}mo>{\\TrimSpaces }m')!)).toBe('O{} m o m');
    expect(specOf(parseSpec('s t+ r() R<>{x} d|| D(){y} e{^_} E{^}{{a}} +b !v')!)).toBe('s t+ r() R<>{x} d|| D(){y} e{^_} E^{{a}} b v');
    expect(parseSpec('q')).toBeNull();
    expect(parseSpec('O{unbalanced')).toBeNull();
  });

  it('the macro each kind of definition leads to', () => {
    expect(innerName('robby', M.robby!)).toBe('robby ');
    expect(innerName('robby ', M['robby ']!)).toBe('\\robby ');
    expect(innerName('pair', M.pair!)).toBe('\\pair');
    expect(innerName('xcmd', M.xcmd!)).toBe('xcmd code');
    expect(innerName('plainx', M.plainx!)).toBe('plainx code');
    expect(innerName('xenv', M.xenv!)).toBe('environment xenv code');
    expect(innerName('vect', M.vect!)).toBeNull();
    expect(innerName('theorem', M.theorem!)).toBeNull();
  });

  it('the arguments of each kind of definition', () => {
    const args = (n: string) => {
      const s = shapeOf(n, M[n]!, look);
      return { how: s.how, args: s.args ? specOf(s.args) : null };
    };
    expect(args('vect')).toEqual({ how: 'macro', args: 'm' });
    expect(args('rawdef')).toEqual({ how: 'macro', args: 'm m' });
    expect(args('pair')).toEqual({ how: 'macro', args: 'O{x} m' });
    expect(args('robby')).toEqual({ how: 'robust', args: 'O{a} m' });
    expect(args('textbf')).toEqual({ how: 'robust', args: 'm' });
    expect(args('xcmd')).toEqual({ how: 'document', args: 'O{z} m m' });
    expect(args('plainx')).toEqual({ how: 'document', args: 'm m' });
    expect(args('SI')).toEqual({ how: 'document', args: 'O{} m o m' });
    expect(args('xenv')).toEqual({ how: 'document', args: 'O{q} m' });
    // reads its arguments itself: not known
    expect(args('newtcolorbox')).toEqual({ how: 'document', args: null });
    expect(args('theorem')).toEqual({ how: 'macro', args: null });
    expect(args('item')).toEqual({ how: 'macro', args: null });
    expect(args('alpha')).toEqual({ how: 'char', args: null });
    // an inner macro not asked about yet: the kind, not the arguments
    expect(shapeOf('robby', M.robby!, () => undefined)).toEqual({ how: 'robust', args: null });
  });

  it('a definition for hover, shortened', () => {
    expect(definitionOf('xcmd', M.xcmd!, 'preamble', look)).toEqual({
      name: 'xcmd',
      how: 'document',
      origin: 'preamble',
      meaning: M.xcmd,
      args: 'O{z} m m',
      spec: 'O{z} m m',
      inner: { name: 'xcmd code', meaning: M['xcmd code'] },
    });
    const long = 'macro:->' + 'word '.repeat(300);
    const t = trimmed(long);
    expect(t.length).toBeLessThanOrEqual(602);
    expect(t.endsWith(' …')).toBe(true);
  });
});

describe('the list of names', () => {
  it('user-facing and internal names; private expl3 names and others dropped', () => {
    const { user, internal } = classify(['vect', 'align*', 'vect', '@startsection', 'tl_set:Nn', '__cmd_start:nNNnnn', 'l__tmp_tl', 'a b', 'x-y', '12', 'c@page']);
    expect(user).toEqual(['vect', 'align*']);
    expect(internal).toEqual(['@startsection', 'tl_set:Nn', 'c@page']);
  });

  it('commands and environments, the ends of environments left out, with origins', () => {
    // the user-facing names' meanings and the inner macros' (`textbf `), as a job keeps them
    const meanings = new Map(Object.entries(M));
    const { names, origins } = buildNames(meanings, new Set(['textbf', 'alpha', 'item', 'input', 'endinput', 'count']));
    const by = new Map(names.map((n) => [n.name, n]));
    expect(by.get('myenv')).toMatchObject({ kind: 'environment', args: 'm', origin: 'preamble' });
    expect(by.get('xenv')).toMatchObject({ kind: 'environment', args: 'O{q} m' });
    expect(by.get('theorem')).toMatchObject({ kind: 'environment' });
    expect(by.has('endmyenv')).toBe(false);
    expect(by.has('endtheorem')).toBe(false);
    // \endinput is a primitive: input is no environment
    expect(by.get('input')).toMatchObject({ kind: 'command', how: 'primitive', origin: 'format' });
    expect(by.get('endinput')).toMatchObject({ kind: 'command' });
    expect(by.get('textbf')).toMatchObject({ kind: 'command', origin: 'format', how: 'robust', args: 'm' });
    expect(origins.get('vect')).toBe('preamble');
  });
});

describe('the probe', () => {
  it("a name as the inject regime reads it in \\csname", () => {
    expect(csnameText('tl_set:Nn')).toBe('tl_set:Nn');
    expect(csnameText('robby ')).toBe('robby\\tfsp ');
    expect(csnameText('\\robby ')).toBe('\\tfbs robby\\tfsp ');
    expect(csnameText('a{b')).toBeNull();
    expect(csnameText('a%b')).toBeNull();
  });

  it("the answers: one line each, a line that is not one continuing the last", () => {
    const out = new TextEncoder().encode('0 \\long macro:#1->x\n2\n5 macro:->a\nb\n7 \\relax\n');
    expect([...parseAnswers(out)]).toEqual([
      [0, '\\long macro:#1->x'],
      [2, ''],
      [5, 'macro:->a\nb'],
      [7, '\\relax'],
    ]);
  });
});

/**
 * A memory laid out as pdfTeX's (bytes) or XeTeX's (UTF-16) pool and `str_start`, with a decoy:
 * an earlier run of three entries of the probes' lengths, as expl3's names make.
 */
function fakeMemory(unit: 1 | 2): { mem: Uint8Array; strings: string[] } {
  const strings: string[] = [];
  if (unit === 1) for (let c = 0; c < 256; c++) strings.push(c < 32 ? `^^${String.fromCharCode(c + 64)}` : String.fromCharCode(c));
  strings.push('', 'pool size');
  if (unit === 1) strings.push('buffer size');
  else strings.splice(2, 0, 'buffer size');
  const decoys = POOL_PROBES.map((p) => 'x'.repeat(p.length));
  strings.push('vect', ...decoys, 'tl_set:Nn', 'name with space');
  const all = [...strings, ...POOL_PROBES];
  const mem = new Uint8Array(1 << 20);
  const i32 = new Int32Array(mem.buffer);
  const start = 4096 * 4;            // str_start at 16 KiB
  const base = 200 * 1024;           // the pool at 200 KiB
  let off = 0;
  all.forEach((s, i) => {
    i32[start / 4 + i] = off;
    for (let k = 0; k < s.length; k++) {
      if (unit === 1) mem[base + off + k] = s.charCodeAt(k);
      else {
        mem[base + 2 * (off + k)] = s.charCodeAt(k) & 255;
        mem[base + 2 * (off + k) + 1] = s.charCodeAt(k) >> 8;
      }
    }
    off += s.length;
  });
  i32[start / 4 + all.length] = off;
  // the decoy run, as an earlier array would hold it
  i32[100] = 5;
  i32[101] = 5 + POOL_PROBES[0].length;
  i32[102] = 5 + POOL_PROBES[0].length + POOL_PROBES[1].length;
  i32[103] = 5 + POOL_PROBES[0].length + POOL_PROBES[1].length + POOL_PROBES[2].length;
  return { mem, strings };
}

describe('the string pool', () => {
  for (const unit of [1, 2] as const) {
    it(`is found from the probe names, and read (${unit === 1 ? 'pdfTeX' : 'XeTeX'})`, () => {
      const { mem, strings } = fakeMemory(unit);
      const found = findPool(mem, unit);
      expect(found).not.toBeNull();
      expect(found!.layout).toEqual({ start: 4096 * 4, base: 200 * 1024, unit });
      expect(found!.count).toBe(strings.length);
      expect(poolStrings(mem, found!.layout, found!.count)).toEqual(strings);
      // with the layout as a hint, and searching only the parts that are not zeros
      expect(findPool(mem, unit, found!.layout)!.count).toBe(strings.length);
      expect(findPool(mem, unit, null, [[4096 * 4, 4096 * 5], [200 * 1024, 204 * 1024]])!.count).toBe(strings.length);
      // a wrong hint costs a search, not a wrong answer
      expect(findPool(mem, unit, { start: 0, base: 0, unit })!.layout.start).toBe(4096 * 4);
    });
  }

  it('is not found when the known string is not where it belongs', () => {
    const { mem } = fakeMemory(1);
    const at = Buffer.from(mem.buffer).indexOf('buffer size');
    if (at >= 0) mem[at + 10] = 'f'.charCodeAt(0);
    expect(findPool(mem, 1)).toBeNull();
  });
});
