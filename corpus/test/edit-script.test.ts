import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { documentFiles, getDocument, listCorpus } from '../lib/corpus.ts';
import {
  type EditScript,
  type FileSet,
  applyEdits,
  applyScript,
  baseHashes,
  byteOffset,
  charIndex,
  checkScript,
  decodeUtf8,
  fuzzScript,
  manifestFuzzOptions,
  replay,
  splitLines,
  toFilesChanged,
  toMessages,
  typingScript,
  utf8Length,
} from '../lib/edit-script.ts';

const encoder = new TextEncoder();
const files = (o: Record<string, string>): FileSet => new Map(Object.entries(o).map(([k, v]) => [k, encoder.encode(v)]));
const text = (fs: FileSet, p: string): string => decodeUtf8(fs.get(p) as Uint8Array) as string;

// Every document whose files can be loaded here (the TeX-tree documents are built in place).
const docs = listCorpus({ schedules: ['commit', 'nightly'] }).filter((d) => d.manifest.source.kind !== 'texlive');
const loaded = new Map(docs.map((d) => [d.name, documentFiles(d)]));

/**
 * An independent reference: apply a script with string operations, converting each byte offset
 * to a UTF-16 index of the current text. Agreement with `applyScript` checks the byte offsets.
 */
function applyByStrings(base: FileSet, script: EditScript): Map<string, string | Uint8Array> {
  const state = new Map<string, string | Uint8Array>();
  for (const [p, b] of base) state.set(p, decodeUtf8(b) ?? b);
  for (const step of script.steps) {
    for (const ch of step.changes) {
      if (ch.deleted) state.delete(ch.file);
      else if (ch.text !== undefined) state.set(ch.file, ch.text);
      else {
        const old = state.get(ch.file) as string;
        let out = '';
        let src = 0;
        for (const e of ch.edits ?? []) {
          const from = charIndex(old, e.from);
          const to = charIndex(old, e.to);
          out += old.slice(src, from) + e.insert;
          src = to;
        }
        state.set(ch.file, out + old.slice(src));
      }
    }
  }
  return state;
}

function sameAsReference(base: FileSet, script: EditScript): void {
  const bytes = applyScript(base, script);
  const strings = applyByStrings(base, script);
  expect([...bytes.keys()].sort()).toEqual([...strings.keys()].sort());
  for (const [p, b] of bytes) {
    const s = strings.get(p);
    if (typeof s === 'string') expect(text(bytes, p), p).toBe(s);
    else expect(b).toEqual(s);
  }
}

describe('UTF-8 offsets', () => {
  it('counts bytes as TextEncoder does', () => {
    for (const s of ['', 'abc', 'é', 'naïve café', '日本語', '😀 grin', 'a\u{10348}b', 'Ὀδυσσεύς', 'Пушкин', '\r\n\r']) {
      expect(utf8Length(s), s).toBe(encoder.encode(s).length);
    }
  });

  it('converts between byte offsets and string indices', () => {
    const s = 'aé日😀z';
    // By hand: a=1, é=2, 日=3, 😀=4 (two UTF-16 units), z=1.
    expect(byteOffset(s, 1)).toBe(1);
    expect(byteOffset(s, 2)).toBe(3);
    expect(byteOffset(s, 3)).toBe(6);
    expect(byteOffset(s, 5)).toBe(10);
    expect(byteOffset(s, 6)).toBe(11);
    for (const [b, i] of [[0, 0], [1, 1], [3, 2], [6, 3], [10, 5], [11, 6]] as const) expect(charIndex(s, b)).toBe(i);
    expect(() => charIndex(s, 2)).toThrow(); // inside é
    expect(() => charIndex(s, 8)).toThrow(); // inside 😀
  });

  it('applies edits at byte offsets in non-ASCII text', () => {
    const old = encoder.encode('Café — naïve');
    // Replace "é" (bytes 3–5) and insert after the em dash (bytes 6–9).
    const out = applyEdits(old, [
      { from: 3, to: 5, insert: 'e' },
      { from: 9, to: 9, insert: '—' },
    ]);
    expect(new TextDecoder().decode(out)).toBe('Cafe —— naïve');
  });

  it('property: string edits converted to byte offsets give the same text', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'grapheme', maxLength: 40 }), fc.nat(), fc.nat(), fc.string({ unit: 'grapheme', maxLength: 5 }), (s, a, b, ins) => {
        const cps = Array.from(s);
        const i = a % (cps.length + 1);
        const j = i + (b % (cps.length - i + 1));
        const from = cps.slice(0, i).join('').length;
        const to = cps.slice(0, j).join('').length;
        const out = applyEdits(encoder.encode(s), [{ from: byteOffset(s, from), to: byteOffset(s, to), insert: ins }]);
        expect(new TextDecoder().decode(out)).toBe(s.slice(0, from) + ins + s.slice(to));
      }),
      { numRuns: 300 },
    );
  });

  it('splits lines at LF, CR LF and bare CR', () => {
    const s = 'a\nb\r\nc\rd';
    expect(splitLines(s).map((l) => s.slice(l.start, l.end))).toEqual(['a', 'b', 'c', 'd']);
    expect(splitLines(s).map((l) => s.slice(l.end, l.next))).toEqual(['\n', '\r\n', '\r', '']);
  });
});

describe('checkScript', () => {
  const base = files({ 'a.tex': 'héllo\n', 'b.tex': 'x' });
  const script = (steps: EditScript['steps']): EditScript => ({
    format: 'texforge-edit-script',
    version: 1,
    kind: 'recorded',
    seed: 0,
    base: baseHashes(base),
    steps,
  });

  it('accepts a valid script', () => {
    const s = script([
      { delay: 0, changes: [{ file: 'a.tex', version: 1, edits: [{ from: 0, to: 1, insert: 'H' }, { from: 3, to: 3, insert: 'l' }] }] },
      { delay: 10, changes: [{ file: 'a.tex', version: 2, deleted: true }, { file: 'c.tex', version: 1, text: 'new' }] },
      { delay: 10, changes: [{ file: 'a.tex', version: 3, text: 'back' }], view: { pages: { first: 0, last: 1 }, cursor: { file: 'a.tex', offset: 4 }, follow: true } },
    ]);
    expect(checkScript(base, s)).toEqual([]);
    expect(text(applyScript(base, s), 'a.tex')).toBe('back');
    expect(text(applyScript(base, s, 1), 'a.tex')).toBe('Hélllo\n');
  });

  it('rejects edits out of range, out of order, overlapping or inside a UTF-8 sequence', () => {
    const bad = (edits: Array<{ from: number; to: number; insert: string }>) =>
      checkScript(base, script([{ delay: 0, changes: [{ file: 'a.tex', version: 1, edits }] }]));
    expect(bad([{ from: 0, to: 99, insert: '' }])).toHaveLength(1);
    expect(bad([{ from: 3, to: 4, insert: '' }, { from: 0, to: 1, insert: '' }])).toHaveLength(1);
    expect(bad([{ from: 0, to: 3, insert: '' }, { from: 2, to: 4, insert: '' }])).toHaveLength(1);
    expect(bad([{ from: 2, to: 2, insert: 'x' }])).toHaveLength(1); // between the two bytes of é
  });

  it('rejects versions that do not increase, and edits to missing files', () => {
    const p = checkScript(base, script([
      { delay: 0, changes: [{ file: 'b.tex', version: 2, text: 'y' }] },
      { delay: 0, changes: [{ file: 'b.tex', version: 2, text: 'z' }] },
      { delay: 0, changes: [{ file: 'zz.tex', version: 1, edits: [] }] },
      { delay: -1, changes: [] },
    ]));
    expect(p.some((x) => x.includes('version'))).toBe(true);
    expect(p.some((x) => x.includes('does not exist'))).toBe(true);
    expect(p.some((x) => x.includes('delay'))).toBe(true);
    expect(p.some((x) => x.includes('no changes and no view'))).toBe(true);
  });

  it('rejects a script for other base files', () => {
    const s = script([]);
    expect(checkScript(files({ 'a.tex': 'other' }), s).length).toBeGreaterThan(0);
  });
});

describe('generated scripts', () => {
  for (const doc of docs) {
    const base = loaded.get(doc.name) as FileSet;
    const opts = manifestFuzzOptions(doc.manifest);

    it(`${doc.name}: typing and fuzz scripts apply cleanly`, () => {
      for (const s of [
        typingScript(base, { seed: 11, document: doc.name }),
        fuzzScript(base, { seed: 12, ...opts }),
        fuzzScript(base, { seed: 13, allowFatal: true, ...opts }),
      ]) {
        expect(checkScript(base, s)).toEqual([]);
        expect(s.steps.length).toBeGreaterThan(0);
        sameAsReference(base, s);
      }
    });
  }

  it('are deterministic per seed, and differ between seeds', () => {
    for (const name of ['article', 'fontspec', 'line-endings', 'book-300']) {
      const base = loaded.get(name) as FileSet;
      const opts = manifestFuzzOptions(getDocument(name).manifest);
      expect(JSON.stringify(typingScript(base, { seed: 5 }))).toBe(JSON.stringify(typingScript(base, { seed: 5 })));
      expect(JSON.stringify(fuzzScript(base, { seed: 5, ...opts }))).toBe(JSON.stringify(fuzzScript(base, { seed: 5, ...opts })));
      expect(JSON.stringify(fuzzScript(base, { seed: 5, ...opts }))).not.toBe(JSON.stringify(fuzzScript(base, { seed: 6, ...opts })));
      expect(JSON.stringify(typingScript(base, { seed: 5 }))).not.toBe(JSON.stringify(typingScript(base, { seed: 6 })));
    }
  });

  it('do not depend on the order of the files given', () => {
    const base = loaded.get('includeonly') as FileSet;
    const reversed: FileSet = new Map([...base].reverse());
    expect(JSON.stringify(fuzzScript(reversed, { seed: 9 }))).toBe(JSON.stringify(fuzzScript(base, { seed: 9 })));
  });

  it('property: any seed gives a valid script', () => {
    const small = ['hello', 'article', 'fontspec', 'line-endings', 'includeonly', 'natbib-bibtex', 'errors'];
    fc.assert(
      fc.property(fc.constantFrom(...small), fc.integer(), fc.boolean(), (name, seed, fatal) => {
        const base = loaded.get(name) as FileSet;
        const s = fuzzScript(base, { seed, steps: 60, allowFatal: fatal, ...manifestFuzzOptions(getDocument(name).manifest) });
        expect(checkScript(base, s)).toEqual([]);
        const t = typingScript(base, { seed, bursts: 2 });
        expect(checkScript(base, t)).toEqual([]);
      }),
      { numRuns: 40 },
    );
  });

  it('type multi-byte characters at the right byte offsets', () => {
    // Greek, Cyrillic and Vietnamese in the base text, and é, —, “ ” and ï typed into it.
    const base = files({ 'main.tex': '\\documentclass{article}\n\\begin{document}\nὈδυσσεύς and Пушкин met Hàn Thế Thành.\n\nA second line of text.\n\\end{document}\n' });
    for (let seed = 0; seed < 20; seed++) {
      const s = typingScript(base, { seed, bursts: 3, paragraphs: ['Café owners — “naïve” ones — typed {braces} too.'] });
      expect(checkScript(base, s)).toEqual([]);
      sameAsReference(base, s);
      const out = text(applyScript(base, s), 'main.tex');
      expect(out).toContain('Ὀδυσσεύς');
      expect(out.replace(/\s+/g, ' ')).toContain('“naïve”');
    }
  });

  it('hard-wrap a line that grows past the column in the same change as the keystroke', () => {
    const base = files({ 'main.tex': '\\documentclass{article}\n\\begin{document}\nShort.\n\\end{document}\n' });
    const s = typingScript(base, { seed: 3, bursts: 1, typo: 0, paragraphs: ['word '.repeat(40).trim()] });
    expect(s.steps.some((st) => (st.changes[0]?.edits?.length ?? 0) === 2)).toBe(true);
    const out = text(applyScript(base, s), 'main.tex');
    for (const line of out.split('\n')) expect(line.length).toBeLessThanOrEqual(80);
  });

  it('correct typos with backspaces and leave the intended text', () => {
    const base = files({ 'main.tex': '\\documentclass{article}\n\\begin{document}\nStart here.\n\\end{document}\n' });
    const para = 'the quick brown fox jumps over the lazy dog';
    const s = typingScript(base, { seed: 4, bursts: 1, typo: 0.3, wrap: null, paragraphs: [para] });
    const deletions = s.steps.filter((st) => st.changes[0]?.edits?.[0]?.insert === '').length;
    expect(deletions).toBeGreaterThan(0);
    expect(text(applyScript(base, s), 'main.tex')).toContain(para);
  });

  it('convert to protocol messages with UTF-8 inserts', () => {
    const base = loaded.get('fontspec') as FileSet;
    const s = fuzzScript(base, { seed: 21 });
    for (const step of s.steps) {
      const msg = toFilesChanged(step);
      if (step.changes.length === 0) expect(msg).toBeNull();
      else {
        expect(msg?.type).toBe('files');
        for (const [i, ch] of (msg?.changes ?? []).entries()) {
          const src = step.changes[i];
          for (const [k, e] of (ch.edits ?? []).entries()) expect(e.insert).toEqual(encoder.encode(src?.edits?.[k]?.insert ?? ''));
        }
      }
      expect(toMessages(step).length).toBe(Number(step.changes.length > 0) + Number(step.view !== undefined));
    }
  });

  it('survive a JSON round trip', () => {
    const base = loaded.get('biblatex-biber') as FileSet;
    const s = fuzzScript(base, { seed: 31, ...manifestFuzzOptions(getDocument('biblatex-biber').manifest) });
    const back = JSON.parse(JSON.stringify(s)) as EditScript;
    expect(back).toEqual(s);
    expect(checkScript(base, back)).toEqual([]);
  });

  it('replay yields every intermediate state', () => {
    const base = loaded.get('article') as FileSet;
    const s = fuzzScript(base, { seed: 41, steps: 30 });
    let n = 0;
    for (const { index, files: state } of replay(base, s)) {
      expect(state).toEqual(applyScript(base, s, index + 1));
      n++;
    }
    expect(n).toBe(30);
  });

  it('exercise files, line endings and the bibliography', () => {
    const base = loaded.get('natbib-bibtex') as FileSet;
    const ops = new Set<string>();
    let created = false;
    let deleted = false;
    let crlf = false;
    for (let seed = 0; seed < 6; seed++) {
      const s = fuzzScript(base, { seed, ...manifestFuzzOptions(getDocument('natbib-bibtex').manifest) });
      for (const st of s.steps) {
        for (const o of (st.op ?? '').split(' + ')) ops.add(o);
        for (const ch of st.changes) {
          if (ch.text !== undefined && !base.has(ch.file)) created = true;
          if (ch.deleted) deleted = true;
          if ((ch.text ?? '').includes('\r') || (ch.edits ?? []).some((e) => e.insert.includes('\r'))) crlf = true;
        }
      }
    }
    for (const o of ['insert', 'delete', 'join', 'split', 'paste', 'paste-broken', 'refill', 'comment', 'undo', 'bib', 'view', 'line-ending', 'create', 'rename', 'alternative']) {
      expect(ops, o).toContain(o);
    }
    expect(created && deleted && crlf).toBe(true);
  });

  it('never touch binary files', () => {
    const base = loaded.get('graphics') as FileSet;
    for (let seed = 0; seed < 5; seed++) {
      const s = fuzzScript(base, { seed, allowFatal: true });
      for (const st of s.steps) for (const ch of st.changes) expect(ch.file).not.toMatch(/\.(png|jpg|pdf)$/);
    }
  });
});
