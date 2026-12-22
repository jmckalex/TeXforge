/**
 * The `.bib` scanner (bib/scan.ts): entries, fields and values with their positions, the other
 * blocks, errors with their places and words, recovery, block-by-block reading, and its speed on
 * a generated file of 5,000 entries.
 */

import { describe, expect, it } from 'vitest';
import {
  blockAt, entryAt, fieldOf, fieldText, scanBib, scanBlock, stringMacros, valueText, type BibEntry, type BibScan,
} from '../../src/bib/scan.ts';
import { parseBib } from '../../src/assist/bib.ts';
import { generatedBib } from './fixtures.ts';

const at = (text: string, from: number, to: number): string => text.slice(from, to);

/** Every position of every block and field points at what it names. */
function checkPositions(text: string, scan: BibScan): void {
  for (const b of scan.blocks) {
    expect(b.from).toBeLessThanOrEqual(b.to);
    if (b.kind === 'text') continue;
    expect(text[b.from]).toBe('@');
    expect(at(text, b.typeFrom, b.typeTo)).toBe(b.type);
    expect(text[b.openAt]).toBe(b.open);
    if (b.closeAt >= 0) {
      expect(text[b.closeAt]).toBe(b.open === '{' ? '}' : ')');
      expect(b.to).toBe(b.closeAt + 1);
    }
    if (b.kind === 'entry') expect(at(text, b.keyFrom, b.keyTo)).toBe(b.key);
    if (b.kind === 'entry' || b.kind === 'string') {
      for (const f of b.fields) {
        expect(at(text, f.nameFrom, f.nameTo)).toBe(f.name);
        if (f.eq >= 0) expect(text[f.eq]).toBe('=');
        if (f.comma >= 0) expect(text[f.comma]).toBe(',');
        if (f.value) {
          expect(at(text, f.value.from, f.value.to)).toBe(f.value.raw);
          for (const p of f.value.parts) {
            if (p.kind === 'braced' && text[p.to - 1] === '}') expect(at(text, p.from, p.to)).toBe(`{${p.inner}}`);
            if (p.kind === 'quoted' && text[p.to - 1] === '"') expect(at(text, p.from, p.to)).toBe(`"${p.inner}"`);
            if (p.kind === 'number' || p.kind === 'macro') expect(at(text, p.from, p.to)).toBe(p.inner);
          }
        }
      }
    }
  }
  for (const e of scan.errors) {
    expect(e.from).toBeLessThan(e.to);
    expect(e.to).toBeLessThanOrEqual(text.length + 1);
  }
}

function scan(text: string): BibScan {
  const s = scanBib(text);
  checkPositions(text, s);
  return s;
}

const codes = (s: BibScan): string[] => s.errors.map((e) => e.code);

describe('entries', () => {
  const text = `@article{nash1950equilibrium,
  author  = {Nash, John F.},
  title   = {Equilibrium Points in {$n$}-Person Games},
  journal = "Proceedings of the National Academy of Sciences",
  year    = 1950,
  month   = jan,
  note    = {Part } # "one" # { and } # two,
}
`;

  it('reads the type, key and fields with their places', () => {
    const s = scan(text);
    expect(s.errors).toEqual([]);
    expect(s.blocks.map((b) => b.kind)).toEqual(['entry']);
    const e = s.entries[0]!;
    expect(e.type).toBe('article');
    expect(e.key).toBe('nash1950equilibrium');
    expect(e.open).toBe('{');
    expect(e.keyComma).toBe(text.indexOf(','));
    expect(e.fields.map((f) => f.name)).toEqual(['author', 'title', 'journal', 'year', 'month', 'note']);
    expect(e.fields.every((f) => f.comma > 0)).toBe(true);
    expect(e.to).toBe(text.lastIndexOf('}') + 1);
  });

  it('keeps each value part with its delimiter', () => {
    const e = scan(text).entries[0]!;
    expect(fieldOf(e, 'title')!.value!.parts).toMatchObject([{ kind: 'braced', inner: 'Equilibrium Points in {$n$}-Person Games' }]);
    expect(fieldOf(e, 'journal')!.value!.parts).toMatchObject([{ kind: 'quoted', inner: 'Proceedings of the National Academy of Sciences' }]);
    expect(fieldOf(e, 'year')!.value!.parts).toMatchObject([{ kind: 'number', inner: '1950' }]);
    expect(fieldOf(e, 'month')!.value!.parts).toMatchObject([{ kind: 'macro', inner: 'jan' }]);
    expect(fieldOf(e, 'note')!.value!.parts.map((p) => p.kind)).toEqual(['braced', 'quoted', 'braced', 'macro']);
    expect(fieldOf(e, 'note')!.value!.raw).toBe('{Part } # "one" # { and } # two');
  });

  it('expands macros in a value’s text, months by default', () => {
    const e = scan(text).entries[0]!;
    const macros = stringMacros(scan(text));
    expect(fieldText(e, 'month', macros)).toBe('January');
    expect(fieldText(e, 'note', new Map([['two', '2']]))).toBe('Part one and 2');
    expect(valueText(null)).toBe('');
  });

  it('finds field names in any case', () => {
    const e = scan('@ARTICLE{K, TITLE = {T}, Year = 2001}').entries[0]!;
    expect(e.type).toBe('ARTICLE');
    expect(fieldText(e, 'title')).toBe('T');
    expect(fieldText(e, 'YEAR')).toBe('2001');
  });

  it('reads parenthesised entries, blank space between @ and the type, and keys of every sort', () => {
    const s = scan('@book( lewis:1969/convention.v2+x , title = {Convention (a study)} )\n@ misc {a-b_c, year = 2000}');
    expect(s.errors).toEqual([]);
    expect(s.entries.map((e) => [e.type, e.key, e.open])).toEqual([['book', 'lewis:1969/convention.v2+x', '('], ['misc', 'a-b_c', '{']]);
    expect(fieldText(s.entries[0]!, 'title')).toBe('Convention (a study)');
  });

  it('reads an entry without fields, without a comma after the last field, on one line', () => {
    const s = scan('@misc{empty}\n@misc{one, title = {x}}\n@misc{two,title={x},year={2001},}');
    expect(s.errors).toEqual([]);
    expect(s.entries.map((e) => e.fields.length)).toEqual([0, 1, 2]);
    expect(s.entries[1]!.fields[0]!.comma).toBe(-1);
  });

  it('keeps quotes inside braces and braces inside quotes', () => {
    const e = scan('@misc{q, title = "A {"quoted"} word", note = {Say "hi"}}').entries[0]!;
    expect(fieldText(e, 'title')).toBe('A {"quoted"} word');
    expect(fieldText(e, 'note')).toBe('Say "hi"');
  });

  it('reads biblatex types and fields as any other', () => {
    const e = scan('@online{w, date = {2020-05-01}, journaltitle = {J}, urldate = {2021-01-01}}').entries[0]!;
    expect(e.type).toBe('online');
    expect(e.fields.map((f) => f.name)).toEqual(['date', 'journaltitle', 'urldate']);
  });
});

describe('other blocks', () => {
  const text = `% Made by hand.
% Two lines of comment.

@string{jgt = "Journal of Game Theory"}
@String(short = {S} # jgt)
@preamble{ "\\newcommand{\\noopsort}[1]{}" # "\\relax" }
@comment{jabref-meta: databaseType:biblatex;}
Some text BibTeX ignores, with an address me@example.com in it.
@article{a, journal = jgt, title = short}
`;

  it('reads @string, @preamble, @comment and the text between entries', () => {
    const s = scan(text);
    expect(s.errors).toEqual([]);
    expect(s.blocks.map((b) => b.kind)).toEqual(['text', 'string', 'string', 'preamble', 'comment', 'text', 'entry']);
    const t0 = s.blocks[0]!;
    expect(at(text, t0.from, t0.to)).toBe('% Made by hand.\n% Two lines of comment.');
    const pre = s.blocks[3]!;
    expect(pre.kind === 'preamble' && pre.value!.parts.length).toBe(2);
    const cm = s.blocks[4]!;
    expect(at(text, cm.from, cm.to)).toBe('@comment{jabref-meta: databaseType:biblatex;}');
    expect(at(text, s.blocks[5]!.from, s.blocks[5]!.to)).toBe('Some text BibTeX ignores, with an address me@example.com in it.');
  });

  it('expands @string definitions in order', () => {
    const s = scan(text);
    const m = stringMacros(s);
    expect(m.get('jgt')).toBe('Journal of Game Theory');
    expect(m.get('short')).toBe('SJournal of Game Theory');
    expect(fieldText(s.entries[0]!, 'journal', m)).toBe('Journal of Game Theory');
  });

  it('reads an @ in a % comment as comment', () => {
    const s = scan('% see @article{fake, title={x}}\n@misc{real}\n');
    expect(s.blocks.map((b) => b.kind)).toEqual(['text', 'entry']);
    expect(s.entries.map((e) => e.key)).toEqual(['real']);
  });

  it('reads % lines inside an entry as comments', () => {
    const text2 = '@misc{a,\n  title = {T},\n%  note = {put aside},\n  year = 2000,\n}';
    const s = scan(text2);
    expect(s.errors).toEqual([]);
    const e = s.entries[0]!;
    expect(e.fields.map((f) => f.name)).toEqual(['title', 'year']);
    expect(e.comments.map((c) => at(text2, c.from, c.to))).toEqual(['%  note = {put aside},']);
  });

  it('finds the block and the entry at a position', () => {
    const s = scan(text);
    const e = s.entries[0]!;
    expect(entryAt(s, e.from + 3)).toBe(e);
    expect(entryAt(s, 3)).toBeNull();
    expect(blockAt(s, 3)!.kind).toBe('text');
    expect(blockAt(s, text.indexOf('\n\n') + 1)).toBeNull();
  });
});

describe('errors and recovery', () => {
  const errorsOf = (text: string): Array<[string, string]> => scan(text).errors.map((e) => [e.code, text.slice(e.from, e.to)]);

  it('a missing key', () => {
    expect(errorsOf('@article{, title = {T}}')).toEqual([['missing-key', '{,']]);
    const s = scan('@article{title = {T}, year = 2001}');
    expect(codes(s)).toEqual(['missing-key']);
    expect(s.entries[0]!.key).toBe('');
    expect(s.entries[0]!.fields.map((f) => f.name)).toEqual(['title', 'year']);
  });

  it('a missing comma after the key or between fields', () => {
    const s = scan('@article{k\n  title = {T}\n  year = {2001}\n}');
    expect(codes(s)).toEqual(['missing-comma', 'missing-comma']);
    expect(s.errors[1]!.message).toContain('before “year”');
    expect(s.entries[0]!.fields.map((f) => f.name)).toEqual(['title', 'year']);
  });

  it('a missing = or value', () => {
    expect(codes(scan('@misc{k, title {T}, year = 2001}'))).toEqual(['missing-equals']);
    const s = scan('@misc{k, title = , year = 2001}');
    expect(codes(s)).toEqual(['missing-value']);
    expect(s.errors[0]!.message).toBe('“title” has no value');
    expect(s.entries[0]!.fields.map((f) => f.name)).toEqual(['title', 'year']);
    expect(codes(scan('@misc{k, title = {a} # , year = 1}'))).toEqual(['missing-value']);
  });

  it('a number that is not one', () => {
    const s = scan('@misc{k, year = 2001a}');
    expect(codes(s)).toEqual(['bad-number']);
    expect(s.errors[0]!.message).toContain('{2001a}');
  });

  it('an unclosed brace in a value ends the entry before the next one, which is read', () => {
    const text = '@article{broken,\n  title = {Never closed,\n  year = 2000\n\n@book{fine, title = {Fine}}\n';
    const s = scan(text);
    expect(codes(s)).toEqual(['unbalanced-brace', 'unclosed-entry']);
    expect(s.entries.map((e) => e.key)).toEqual(['broken', 'fine']);
    expect(s.entries[0]!.closeAt).toBe(-1);
    expect(text.slice(s.entries[0]!.to - 4, s.entries[0]!.to)).toBe('2000');
    expect(fieldText(s.entries[1]!, 'title')).toBe('Fine');
  });

  it('a brace closed too late: the value that runs into the next field is named', () => {
    const text = '@article{a,\n  title = {Unclosed,\n  year = 2000,\n}\n@misc{after, title={Fine}}\n';
    const s = scan(text);
    expect(codes(s).sort()).toEqual(['unbalanced-brace', 'unclosed-entry']);
    expect(s.errors.find((e) => e.code === 'unbalanced-brace')!.message).toContain('“title”');
    expect(s.entries.map((e) => e.key)).toEqual(['a', 'after']);
  });

  it('an unterminated quote', () => {
    const s = scan('@misc{a, title = "Open\n}\n@misc{b, title = "Shut"}');
    expect(codes(s)).toEqual(['unterminated-quote', 'unclosed-entry']);
    expect(s.entries.map((e) => [e.key, fieldText(e, 'title')])).toEqual([['a', 'Open\n}'], ['b', 'Shut']]);
  });

  it('an entry left open at the end of the file, or before the next one', () => {
    expect(codes(scan('@misc{a, title = {T},\n'))).toEqual(['unclosed-entry']);
    const s = scan('@misc{a, title = {T},\n\n@misc{b, title = {U}}');
    expect(codes(s)).toEqual(['unclosed-entry']);
    expect(s.errors[0]!.message).toBe('This @misc is not closed: a } is missing at its end');
    expect(s.entries.map((e) => e.key)).toEqual(['a', 'b']);
  });

  it('something that is not a field', () => {
    const s = scan('@misc{a, title = {T}, "oops", year = 2000}');
    expect(codes(s)).toEqual(['missing-field-name']);
    expect(s.entries[0]!.fields.map((f) => f.name)).toEqual(['title', 'year']);
  });

  it('@type with no brace after it', () => {
    const s = scan('@article nash1950,\n  title = {T},\n}\n@misc{b}');
    expect(codes(s)).toEqual(['bad-entry']);
    expect(s.blocks.map((b) => b.kind)).toEqual(['text', 'entry']);
  });

  it('text after an entry closed too early', () => {
    const s = scan('@misc{a, title = {T}}, year = 2000}\n@misc{b}');
    expect(codes(s)).toEqual(['stray-text']);
    expect(s.entries.map((e) => e.key)).toEqual(['a', 'b']);
    // a comment after an entry is not
    expect(codes(scan('@misc{a, title = {T}} % ok\n'))).toEqual([]);
  });

  it('an unclosed @comment', () => {
    const s = scan('@comment{ open\n@misc{b}');
    expect(codes(s)).toEqual(['unbalanced-brace']);
    expect(s.entries.map((e) => e.key)).toEqual(['b']);
  });

  it('never throws and covers the text in order, whatever it is given', () => {
    let seed = 7;
    const rnd = (n: number): number => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n);
    const alphabet = ['@', 'article', '{', '}', '(', ')', ',', '=', '"', '#', '%', '\n', ' ', 'key', 'title', 'x', '1999', '\\"o', '@misc{', 'é'];
    for (let round = 0; round < 300; round++) {
      let text = '';
      const len = rnd(60);
      for (let i = 0; i < len; i++) text += alphabet[rnd(alphabet.length)];
      const s = scan(text);
      for (let i = 1; i < s.blocks.length; i++) expect(s.blocks[i]!.from).toBeGreaterThanOrEqual(s.blocks[i - 1]!.to);
    }
  });
});

describe('reading block by block', () => {
  it('scanBlock from each block’s end gives the same blocks, offsets added', () => {
    const text = generatedBib(30, 3);
    const whole = scanBib(text).blocks;
    const parts = [];
    let pos = 0;
    while (pos < text.length) {
      const r = scanBlock(text.slice(pos), 0, pos);
      if (r.block) parts.push(r.block);
      expect(r.end).toBeGreaterThan(pos);
      expect(r.readTo).toBeGreaterThanOrEqual(r.end - 1);
      pos = r.end;
    }
    expect(parts).toEqual(whole.map((b) => ({ ...b, errors: b.errors.filter((e) => e.code !== 'stray-text') })));
  });

  it('a block that could not be closed has read on to where reading resumed', () => {
    const text = '@misc{a, title = {open\n\n\n@misc{b}';
    const r = scanBlock(text, 0);
    expect(r.end).toBe(text.indexOf('@misc{b'));
    expect(r.readTo).toBeGreaterThan(r.end);
  });
});

describe('agrees with the completion parser', () => {
  // (the completion parser drops an entry with a `%` line inside: the generator leaves them out here)
  it('finds the same keys and types on a generated file', () => {
    const text = generatedBib(400, 11, false);
    const s = scanBib(text);
    const p = parseBib(text);
    expect(s.errors).toEqual([]);
    expect(s.entries.map((e) => e.key)).toEqual(p.map((e) => e.key));
    expect(s.entries.map((e: BibEntry) => e.type.toLowerCase())).toEqual(p.map((e) => e.type));
  });
});

describe('speed', () => {
  it('scans 5,000 entries in well under a second', () => {
    const text = generatedBib(5000, 1);
    scanBib(text);
    const t0 = performance.now();
    const s = scanBib(text);
    const ms = performance.now() - t0;
    expect(s.entries.length).toBe(5000);
    expect(s.errors).toEqual([]);
    console.log(`scanBib: ${text.length} characters, 5,000 entries in ${ms.toFixed(1)} ms`);
    expect(ms).toBeLessThan(400);
  });
});
