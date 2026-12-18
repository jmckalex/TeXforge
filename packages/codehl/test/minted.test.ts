/**
 * latexminted answered in-process, against what TeX Live's own latexminted 0.6.0 wrote for the
 * same data (test/fixtures/minted: a made-up document's data files and the program's outputs).
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';

import { latexminted, type MintedFiles } from '../src/minted.ts';
import { literal, loadPydata } from '../src/pydata.ts';

const FIX = (name: string) => readFileSync(new URL(`./fixtures/minted/${name}`, import.meta.url), 'utf8');
const MD5 = '9A09B4DFDA82E3E665E31092D1C3EC8D';
const enc = new TextEncoder();
const dec = new TextDecoder();

function memory(initial: Record<string, string> = {}): MintedFiles & { files: Map<string, string> } {
  const files = new Map(Object.entries(initial));
  return {
    files,
    read: (p) => (files.has(p) ? enc.encode(files.get(p)!) : null),
    write: (p, t) => void files.set(p, t),
    remove: (p) => void files.delete(p),
    list: (dir) => {
      const pre = dir ? `${dir}/` : '';
      const names = [...files.keys()].filter((k) => k.startsWith(pre) && !k.slice(pre.length).includes('/')).map((k) => k.slice(pre.length));
      return names.length || dir === '' ? names : null;
    },
    md5: (b) => createHash('md5').update(b).digest('hex'),
  };
}

/** The text a `MintedVerbatim` shows: the `\PYG` wrappers and the escapes undone. */
function shown(v: string): string {
  return v
    .replace(/\\PYG\{[^{}]*\}\{((?:[^{}]|\{\})*)\}/g, '$1')
    .replace(/\\PYGZ(\w\w)\{\}/g, (_m, c: string) => ({ bs: '\\', ob: '{', cb: '}', ca: '^', us: '_', am: '&', lt: '<', gt: '>', sh: '#', pc: '%', dl: '$', hy: '-', sq: "'", dq: '"', ti: '~' })[c] ?? `?${c}`);
}

describe('latex2pydata', () => {
  test('a batch: a list of dicts, dotted keys nested, triple-quoted code with its escapes', () => {
    const data = loadPydata(FIX('batch.data.minted'), { list: ['cachefiles'] }) as Array<Record<string, unknown>>;
    expect(data.map((d) => d['command'])).toEqual(['styledef', 'highlight', 'highlight', 'highlight', 'highlight', 'styledef', 'highlight']);
    const first = data[1]!;
    expect((first['pyopt'] as Record<string, string>)['lexer']).toBe('python');
    expect(first['code']).toContain('    """Docstring."""\n');
    expect(first['code']).toContain('"dq"');
  });

  test("Python's string escapes", () => {
    expect(literal(String.raw`"a\tb\x41\u00e9\101\\\"" 'c'`)).toBe('a\tbAé A\\"c'.replace(' ', ''));
    expect(literal('"""\\\nx\n"""')).toBe('x\n');
    expect(literal("['a', 'b',]")).toEqual(['a', 'b']);
    expect(() => literal('{"a": 1}')).toThrow();
  });
});

describe('latexminted', () => {
  test('config writes what TeX Live’s does', () => {
    const fs = memory({ [`_${MD5}.data.minted`]: FIX('config.data.minted').replace('20261216152706Z', 'T1') });
    const r = latexminted(['config', '--timestamp', 'T1', MD5], fs);
    expect(r.status).toBe(0);
    expect(fs.files.get(`_${MD5}.config.minted`)).toBe(
      [
        '\\xdef\\minted@executable@version{\\detokenize{0.6.0}}%',
        '\\xdef\\minted@executable@timestamp{\\detokenize{T1}}%',
        '\\xdef\\minted@config@timestamp{\\detokenize{T1}}%',
        '\\xdef\\minted@config@cachepath{\\detokenize{_minted/}}%',
      ].join('\n'),
    );
    expect(fs.files.has(`_${MD5}.data.minted`)).toBe(false);
  });

  test('batch: the styles byte for byte, the code as TeX Live’s shows it, the index', () => {
    const fs = memory({ [`_${MD5}.data.minted`]: FIX('batch.data.minted'), 'code.py': FIX('code.py') });
    const r = latexminted(['batch', '--timestamp', '20261216152706Z', MD5], fs);
    expect(fs.files.get(`_${MD5}.message.minted`)).toBeUndefined();
    expect(r.status).toBe(0);
    expect(fs.files.get('_minted/default.style.minted')).toBe(FIX('default.style.minted'));
    expect(fs.files.get('_minted/monokai.style.minted')).toBe(FIX('monokai.style.minted'));
    for (const h of ['C07CD259C3F9750B479B83F45B8C44D4', 'CA095ED76EC31346E96782C278F61B3F', 'D3DCA7A858BD1ECC9E47D185D4559CD0', '97B88CBC9B20DEE248729C4104E50C9C', '9DA7064C93D0F0A6D76FC39E65103A8C']) {
      const ours = fs.files.get(`_minted/${h}.highlight.minted`)!;
      const theirs = FIX(`${h}.highlight.minted`);
      expect(ours.split('\n')[0], h).toBe(theirs.split('\n')[0]);
      expect(ours.endsWith('\\end{MintedVerbatim}\n')).toBe(true);
      expect(shown(ours), h).toBe(shown(theirs));
    }
    // highlighted, not plain: keywords and comments are marked
    expect(fs.files.get('_minted/C07CD259C3F9750B479B83F45B8C44D4.highlight.minted')).toMatch(/\\PYG\{k[^}]*\}\{def\}/);
    expect(fs.files.get('_minted/CA095ED76EC31346E96782C278F61B3F.highlight.minted')).toContain('\\PYG{esc}{\\textbf{esc}}');
    const index = JSON.parse(fs.files.get(`_minted/_${MD5}.index.minted`)!) as { cachefiles: string[] };
    expect(index.cachefiles).toContain('monokai.style.minted');
    expect(index.cachefiles).toContain(`_${MD5}.index.minted`);
    expect(fs.files.has(`_${MD5}.data.minted`)).toBe(false);
  });

  const one = (pyopt: Record<string, string>, extra = ''): string => {
    const opts = Object.entries({ lexer: 'python', commandprefix: 'PYG', literalenvname: 'MintedVerbatim', ...pyopt })
      .map(([k, v]) => `"pyopt.${k}": "${v}",`)
      .join('\n');
    return `{\n"command": "highlight",\n"code": "x = 1  # TODO later\\n",\n${opts}\n"jobname": "doc",\n"timestamp": "T",\n"currentfilepath": "",\n"currentfile": "",\n"inputlineno": "7",\n"cachepath": "_minted/",\n"highlightfilename": "H.highlight.minted",\n${extra}}`;
  };
  const run = (data: string, files: Record<string, string> = {}) => {
    const fs = memory({ [`_${MD5}.data.minted`]: data, ...files });
    const r = latexminted(['highlight', '--timestamp', 'T', MD5], fs);
    return { r, fs, out: fs.files.get('_minted/H.highlight.minted'), msg: fs.files.get(`_${MD5}.message.minted`) ?? '' };
  };

  test('a lexer Pygments does not know is an error, as in latexminted', () => {
    const { r, msg, out } = run(one({ lexer: 'nosuchlanguage' }));
    expect(r.status).toBe(1);
    expect(out).toBeUndefined();
    expect(msg).toContain('\\def\\minted@exec@error{%');
    expect(msg).toContain('Pygments lexer \\detokenize{"nosuchlanguage"} is unknown');
    expect(msg).toContain('\\detokenize{./doc:7:}');
  });

  test('a Pygments lexer TeXforge lacks is plain text with a warning; a custom lexer is refused', () => {
    const php = run(one({ lexer: 'php' }));
    expect(php.r.status).toBe(0);
    expect(shown(php.out!)).toContain('x = 1  # TODO later');
    expect(php.msg).toContain('\\def\\minted@exec@warning{%');
    const custom = run(one({ lexer: 'mylexer.py:MyLexer' }));
    expect(custom.r.status).toBe(1);
    expect(custom.msg).toContain('TeXforge does not run Python');
  });

  test('options: gobble, the ranges, codetagify, extrakeywords, keywordcase, an unknown key', () => {
    expect(shown(run(one({ gobble: '2' })).out!)).toContain('= 1');
    expect(run(one({ codetagify: 'TODO' })).out).toContain('\\PYG{c+cs}{TODO}');
    expect(run(one({ extrakeywords: 'x' })).out).toContain('\\PYG{k}{x}');
    expect(shown(run(one({ rangestartafterstring: '# ' })).out!)).toContain('\nTODO later\n');
    expect(run(one({ rangestartafterstring: '# ' })).out).not.toContain('{x}');
    const bad = run(one({ nosuchkey: '1' }));
    expect(bad.r.status).toBe(1);
    expect(bad.msg).toContain('Key "nosuchkey" is unknown');
  });

  test('\\inputminted: the file by its MD5; a changed file is an error', () => {
    const file = 'def f():\n    pass\n';
    const md5 = createHash('md5').update(file).digest('hex').toUpperCase();
    const data = one({}).replace('"code": "x = 1  # TODO later\\n",', `"inputfilepath": "src/f.py",\n"inputfilemdfivesum": "${md5}",`);
    const ok = run(data, { 'src/f.py': file });
    expect(ok.r.status).toBe(0);
    expect(shown(ok.out!)).toBe(shown(`\\begin{MintedVerbatim}[commandchars=\\\\\\{\\}]\n${file}\\end{MintedVerbatim}\n`));
    const changed = run(data, { 'src/f.py': file + '# edited\n' });
    expect(changed.r.status).toBe(1);
    expect(changed.msg).toContain('src/f.py');
  });

  test('data for another command, or another timestamp, is refused', () => {
    const fs = memory({ [`_${MD5}.data.minted`]: one({}) });
    expect(latexminted(['styledef', '--timestamp', 'T', MD5], fs).status).toBe(1);
    expect(dec.decode(fs.read(`_${MD5}.message.minted`)!)).toContain('is for "highlight", but expected "styledef"');
    const fs2 = memory({ [`_${MD5}.data.minted`]: one({}) });
    expect(latexminted(['highlight', '--timestamp', 'OTHER', MD5], fs2).status).toBe(1);
  });

  test('cleantemp and cleanconfig remove the temporary files', () => {
    const fs = memory({ [`_${MD5}.config.minted`]: 'c', [`_${MD5}.data.minted`]: 'd', [`_${MD5}.errlog.minted`]: 'e', 'keep.tex': 'k' });
    expect(latexminted(['cleanconfig', MD5], fs).status).toBe(0);
    expect([...fs.files.keys()].sort()).toEqual([`_${MD5}.data.minted`, `_${MD5}.errlog.minted`, 'keep.tex']);
    latexminted(['cleantemp', MD5], fs);
    expect([...fs.files.keys()].sort()).toEqual([`_${MD5}.errlog.minted`, 'keep.tex']);
  });
});
