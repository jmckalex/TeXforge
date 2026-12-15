/**
 * The verdict on a size request (patch 0015, size-readers.ts) from descriptions written here, with
 * a made-up kernel: which requests may be served as 'digits', and that any departure from the
 * kernel's own lookup makes the request a full stat again.
 */
import { describe, expect, it } from 'vitest';
import { absolutePath, parseSizeRequest, sizeVerdict } from '../src/size-readers.ts';
import type { SizeKernel } from '../src/size-readers.ts';

const K: SizeKernel = {
  from: 'test',
  frames: { ne: '00000000000000a1', aux: '00000000000000a2', nne: '00000000000000a3' },
  named: { '__file_full_name_auxii:nn': '00000000000000c1' },
  lua: ['00000000000000d1', '00000000000000d2', '00000000000000d3'],
};

interface Opts {
  seq?: number;
  commands?: number;
  prev?: [number, number, number, string, string];
  asked: string;
  found: string;
  consumer?: string;
  frames?: string[];
  named?: string;
  lua?: string;
}

function desc(o: Opts): string {
  const consumer = o.consumer ?? '\\__file_full_name_auxii:nn';
  const [ps, pv, pc, pa, pf] = o.prev ?? [0, 0, 0, '', ''];
  const lines = [
    `seq ${o.seq ?? 5}`,
    `commands ${o.commands ?? 100}`,
    `prev ${ps} ${pv} ${pc}`,
    `prevasked ${pa}`,
    `prevfound ${pf}`,
    `asked ${o.asked}`,
    `found ${o.found}`,
  ];
  if (o.lua !== undefined) lines.push(o.lua);
  lines.push(
    ...(o.frames ?? [
      `frame ${K.frames.ne} exp_args:Ne\t\\__file_full_name_auxi:nn\t-`,
      `frame ${K.frames.aux} __file_full_name_aux:n\t=${o.asked}\t-`,
      `frame ${K.frames.nne} exp_args:Nne\t${consumer}\t=${o.asked}`,
      `frame 1234123412341234 @iinput\t=${o.asked}\t-`,
    ]),
  );
  lines.push(`named ${o.named ?? K.named['__file_full_name_auxii:nn']} __file_full_name_auxii:nn`);
  return lines.join('\n');
}

const verdict = (o: Opts, kind: 'pdftex' | 'luatex' = 'pdftex') => {
  const r = parseSizeRequest(desc(o));
  expect(r).not.toBeNull();
  return sizeVerdict(r!, kind, [K]);
};

describe('size readers: rule 1, the lookup of a name', () => {
  it('a name kpathsea found by adding .tex, or a name with an extension', () => {
    expect(verdict({ asked: 'chapters/colony', found: './chapters/colony.tex' })).toBe(1);
    expect(verdict({ asked: 'colony', found: 'colony.tex' })).toBe(1);
    expect(verdict({ asked: 'article.cls', found: '/t/0/tex/latex/base/article.cls' })).toBe(1);
    expect(verdict({ asked: 'data.v2', found: './data.v2.tex' })).toBe(1);
  });

  it('not a name found as itself, without an extension: its size is compared with name.tex', () => {
    expect(verdict({ asked: 'colony', found: './colony' })).toBe(0);
    expect(verdict({ asked: 'colony', found: './xcolony.tex' })).toBe(0);
    expect(verdict({ asked: 'sub.d/colony', found: './sub.d/colony' })).toBe(0);
  });

  it('any frame, argument or meaning not the kernel’s is a full stat', () => {
    const base = { asked: 'colony', found: './colony.tex' };
    expect(verdict({ ...base, named: '00000000000000c2' })).toBe(0);
    expect(verdict({ ...base, consumer: '\\my_reader:nn' })).toBe(0);
    expect(verdict({ ...base, consumer: '-' })).toBe(0);
    const f = [
      `frame ${K.frames.ne} exp_args:Ne\t\\__file_full_name_auxi:nn\t-`,
      `frame ${K.frames.aux} __file_full_name_aux:n\t=colony\t-`,
      `frame ${K.frames.nne} exp_args:Nne\t\\__file_full_name_auxii:nn\t=colony`,
    ];
    expect(verdict({ ...base, frames: f })).toBe(1);
    expect(verdict({ ...base, frames: [f[0]!.replace('a1', 'b1'), f[1]!, f[2]!] })).toBe(0);
    expect(verdict({ ...base, frames: [f[0]!.replace('auxi:nn', 'aux:nn'), f[1]!, f[2]!] })).toBe(0);
    expect(verdict({ ...base, frames: [f[0]!, f[1]!.replace('=colony', '=other'), f[2]!] })).toBe(0);
    expect(verdict({ ...base, frames: [f[0]!, f[1]!, f[2]!.replace('=colony', '=bar')] })).toBe(0);
    expect(verdict({ ...base, frames: [f[0]!, f[1]!, f[2]!.replace('=colony', '-')] })).toBe(0);
    expect(verdict({ ...base, frames: [f[1]!, f[0]!, f[2]!] })).toBe(0);
    expect(verdict({ ...base, frames: [f[0]!, f[1]!] })).toBe(0);
    // The search-path variant (\__file_full_name_aux:nnN) is not narrowed: its third argument
    // comes from outside the frames.
    expect(verdict({ ...base, consumer: '\\__file_full_name_aux:nnN' })).toBe(0);
  });

  it('LuaTeX: the Lua functions must be expl3’s', () => {
    const base = { asked: 'colony', found: './colony.tex' };
    expect(verdict({ ...base, lua: `lua ${K.lua!.join(' ')}` }, 'luatex')).toBe(1);
    expect(verdict({ ...base, lua: `lua ${K.lua![0]} 00000000000000e2 ${K.lua![2]}` }, 'luatex')).toBe(0);
    expect(verdict({ ...base, lua: `lua ${K.lua![0]} ${K.lua![1]}` }, 'luatex')).toBe(0);
    expect(verdict({ ...base, lua: 'lua c -' }, 'luatex')).toBe(0);
    expect(verdict(base, 'luatex')).toBe(0);
  });

  it('no known kernel: nothing is narrowed', () => {
    const r = parseSizeRequest(desc({ asked: 'colony', found: './colony.tex' }))!;
    expect(sizeVerdict(r, 'pdftex', [])).toBe(0);
  });
});

describe('size readers: rule 2, the lookup of name.tex', () => {
  const s2 = (o: Partial<Opts>) =>
    verdict({ seq: 8, commands: 40, prev: [7, 1, 40, 'colony', './colony.tex'], asked: 'colony.tex', found: './colony.tex', consumer: '\\__file_ext_check:nnnn', ...o });

  it('right after rule 1 for the same name and file, in the same expansion', () => {
    expect(s2({})).toBe(2);
  });

  it('anything between, or a different name, file or verdict, is a full stat', () => {
    expect(s2({ commands: 41 })).toBe(0);
    expect(s2({ seq: 9 })).toBe(0);
    expect(s2({ prev: [7, 0, 40, 'colony', './colony.tex'] })).toBe(0);
    expect(s2({ prev: [7, 2, 40, 'colony', './colony.tex'] })).toBe(0);
    expect(s2({ prev: [7, 1, 40, 'other', './colony.tex'] })).toBe(0);
    expect(s2({ prev: [7, 1, 40, 'colony', './sub/colony.tex'] })).toBe(0);
    expect(s2({ asked: 'colony.ltx', prev: [7, 1, 40, 'colony', './colony.tex'] })).toBe(0);
  });
});

describe('size readers: parsing', () => {
  it('a description that cannot be read is none', () => {
    expect(parseSizeRequest('seq 3\nunreadable')).toBeNull();
    expect(parseSizeRequest('seq 3\ncommands 1\nasked a\nfound b')).toBeNull();
    expect(parseSizeRequest(desc({ asked: 'a', found: 'a.tex' }) + '\nsurprise 1')).toBeNull();
    expect(parseSizeRequest(desc({ asked: 'a', found: 'a.tex' }) + '\nframe 12 broken')).toBeNull();
  });

  it('names with spaces and an undefined reader', () => {
    const r = parseSizeRequest(desc({ asked: 'my file', found: './my file.tex', named: '-' }))!;
    expect(r.asked).toBe('my file');
    expect(r.found).toBe('./my file.tex');
    expect(r.named.get('__file_full_name_auxii:nn')).toBeNull();
    expect(r.frames[1]!.args[0]).toBe('=my file');
    expect(sizeVerdict(r, 'pdftex', [K])).toBe(0);
  });

  it('absolute paths of what kpathsea found', () => {
    expect(absolutePath('./chapters/colony.tex', '/p')).toBe('/p/chapters/colony.tex');
    expect(absolutePath('../x.tex', '/p/sub')).toBe('/p/x.tex');
    expect(absolutePath('/t/0/tex/a.cls', '/p')).toBe('/t/0/tex/a.cls');
  });
});
