/**
 * The fuzzer of docs/12 §2: seeded edit scripts of typing, deletions, line joins and splits, pastes
 * of TeX fragments (broken ones too), file creation and deletion, and pauses of every length, so
 * that changes land at every phase of the conductor. A script is a function of its seed.
 */
import { isBinary } from './script.ts';
import type { EditScript, OutsideWorld, ScriptEvent } from './script.ts';

/** mulberry32: small, fast, and enough for test generation. */
export class Prng {
  #s: number;
  constructor(seed: number) {
    this.#s = seed >>> 0 || 0x9e3779b9;
  }
  next(): number {
    let t = (this.#s = (this.#s + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  int(lo: number, hi: number): number {
    return lo + Math.floor(this.next() * (hi - lo + 1));
  }
  chance(p: number): boolean {
    return this.next() < p;
  }
  pick<T>(xs: readonly T[]): T {
    return xs[Math.floor(this.next() * xs.length)]!;
  }
  weighted<T>(xs: ReadonlyArray<readonly [T, number]>): T {
    let total = 0;
    for (const [, w] of xs) total += w;
    let r = this.next() * total;
    for (const [x, w] of xs) if ((r -= w) < 0) return x;
    return xs[xs.length - 1]![0];
  }
}

export const FRAGMENTS: readonly string[] = [
  'the ', 'and ', 'a word ', 'Lorem ipsum dolor sit amet, consectetur adipiscing elit. ',
  'Each line ending is a decision, and the decisions interact. ',
  '\\textbf{bold} ', '\\emph{emphasis} ', '\\textit{it}', '\\footnote{A fuzzed footnote.} ',
  '\\label{fz:a}', '\\ref{fz:a}', '\\pageref{fz:a}', '\\section{Fuzzed section}\n', '\\subsection{Fuzz}\n',
  '\n\n', '\n', '\\par ', '\\\\ ', '\\newpage\n', '\\clearpage\n', '\\vspace{4cm}', '\\noindent ',
  '$x^2+y^2$', '\\[ \\int_0^1 f(x)\\,dx \\]', '~', '--', '``quoted\'\'',
  // broken
  '{', '}', '\\undefinedcmd ', '$', '\\begin{figure}', '\\end{figure}', '\\end{itemize}', '\\input{fz-missing}',
  '&', '#', '^', '_', '\\', '%', '\\end{document}', '\\begin{document}', '\\item ', '\\verb|x',
];

/**
 * TikZ pictures placed in a document that externalises them (docs/19): each is a figure of its own,
 * one named, one inline, one broken (an error in a picture: its figure job makes none).
 */
export const PICTURES: readonly string[] = [
  '\\begin{tikzpicture}\\draw (0,0) -- (1,1);\\end{tikzpicture}',
  '\n\n\\begin{tikzpicture}\\draw[thick] (0,0) rectangle (2,1);\n  \\node at (1,0.5) {fuzzed};\n\\end{tikzpicture}\n\n',
  '\\tikz\\fill[red] (0,0) circle (0.2);',
  '\\tikzsetnextfilename{fz-named}\\begin{tikzpicture}\\draw[blue] (0,0) -- (0.5,0.5) -- (1,0);\\end{tikzpicture}',
  '\\begin{tikzpicture}[baseline=-0.5ex]\\fill (0,0) circle (0.5ex);\\end{tikzpicture}',
  '\\begin{tikzpicture}\\draw (0,0) -- ;\\end{tikzpicture}',
];

/** Colours a picture's code names, swapped one for another. */
const COLOURS = ['red', 'blue', 'green', 'orange', 'gray', 'black'];

/** A document that externalises its TikZ pictures (docs/19): the fuzzer then edits them as such. */
const EXTERNALISES = /^[^%\n]*\\tikzexternalize(?![A-Za-z])/m;

/** The pictures in a text: `\begin{tikzpicture}…\end{tikzpicture}` and `\tikz…;`, as byte ranges. */
function pictureSpans(s: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const m of s.matchAll(/\\begin\{tikzpicture\}[\s\S]*?\\end\{tikzpicture\}|\\tikz(?![A-Za-z])[^;]*;/g)) out.push([m.index, m.index + m[0].length]);
  return out;
}

/** Endless loops: one in pure expansion (the poll watchdog), one through the main loop (the clock watchdog). */
export const LOOPS: readonly string[] = ['\\def\\fzloop{\\fzloop}\\fzloop ', '\\def\\fzspin{\\relax\\fzspin}\\fzspin '];

export interface FuzzOptions {
  seed: number;
  /** Project files (path → text). */
  files: Map<string, Uint8Array>;
  main: string;
  /** Changes in the script. */
  edits: number;
  /** Mean changes between settles. Default 12. */
  settleEvery?: number;
  /** Allow file creation and deletion (multi-file documents). Default: more than one .tex file. */
  fileOps?: boolean;
  /** Probability of an endless loop per paste. Default 0.01. */
  loops?: number;
  /** What is pasted, and the endless loops; default the TeX ones above. */
  fragments?: readonly string[];
  loopFragments?: readonly string[];
  /**
   * Files outside the project (script.ts OutsideWorld): some changes are then another program's
   * edits to them (a word typed or deleted, the file removed, put back as it was).
   */
  outside?: OutsideWorld;
  /**
   * Other versions of project files that are not text (script.ts `projectVariants`): some changes
   * are then such a file replaced by one of them, as a script that makes a figure would
   * regenerate it, or put back as it was.
   */
  variants?: Map<string, Uint8Array[]>;
  /**
   * Edit TikZ's pictures as such (a number or a colour in their code changed, a picture added,
   * removed, copied or named): default, when the document externalises them (`\tikzexternalize`).
   */
  pictures?: boolean;
}

/** Figures among the project's files: with the default fragments, pasting one is a paste too. */
const GRAPHIC = /\.(pdf|png|jpe?g)$/i;

const dec = new TextDecoder('latin1');
const enc = new TextEncoder();

export function fuzzScript(o: FuzzOptions): EditScript {
  const rng = new Prng(o.seed);
  const text = new Map([...o.files].filter(([k]) => k.endsWith('.tex')).map(([k, v]) => [k, v.slice()]));
  if (!text.has(o.main)) throw new Error(`fuzz: no ${o.main} among the project's .tex files`);
  const original = new Map([...text].map(([k, v]) => [k, v.slice()]));
  const texFiles = () => [...text.keys()].sort();
  const fileOps = o.fileOps ?? original.size > 1;
  const events: ScriptEvent[] = [];
  const settleEvery = o.settleEvery ?? 12;
  const loopP = o.loops ?? 0.01;
  let changes = 0;
  let created = 0;
  const outsideText = new Map(Object.entries(o.outside?.files ?? {}));
  const outsideGone = new Set<string>();
  const deleted = new Map<string, Uint8Array>();
  const variants = [...(o.variants ?? new Map<string, Uint8Array[]>())].filter(([k, v]) => o.files.has(k) && v.length > 0).sort(([a], [b]) => (a < b ? -1 : 1));
  const replaced = new Set<string>();
  const binaries = [...o.files.keys()].filter((k) => !k.endsWith('.tex') && isBinary(o.files.get(k)!)).sort();
  // A figure of the project placed anew (its own path, so no \graphicspath is needed).
  const fragments = o.fragments ?? (binaries.some((k) => GRAPHIC.test(k)) ? [...FRAGMENTS, ...binaries.filter((k) => GRAPHIC.test(k)).map((k) => `\\includegraphics[width=3cm]{${k}}`)] : FRAGMENTS);
  // TikZ figures (docs/19): their pictures edited as such. Only for such a document, so that the
  // scripts of every other document stay what they were.
  const pictures = o.pictures ?? [...original.values()].some((v) => EXTERNALISES.test(dec.decode(v)));
  let named = 0;
  // Every edit to a file a figure job read makes its figure again until a pass promotes it (docs/19
  // §5.2), so typing from the start keeps the first figures from being made, and the step checks
  // wait (replay.ts). Even seeds let the opening make its figures first; odd ones type at once.
  if (pictures && o.seed % 2 === 0) events.push({ type: 'settle' });

  const apply = (file: string, from: number, to: number, insert: string) => {
    const old = text.get(file)!;
    const ins = enc.encode(insert);
    const next = new Uint8Array(old.length - (to - from) + ins.length);
    next.set(old.subarray(0, from), 0);
    next.set(ins, from);
    next.set(old.subarray(to), from + ins.length);
    text.set(file, next);
  };
  /** A position, mostly in the body, often at a word boundary. */
  const position = (file: string): number => {
    const t = text.get(file)!;
    let lo = 0;
    {
      const s = dec.decode(t);
      const b = s.indexOf('\\begin{document}');
      if (b >= 0 && rng.chance(0.9)) lo = b + 16;
    }
    let p = rng.int(lo, t.length);
    if (rng.chance(0.6)) while (p < t.length && t[p] !== 0x20 && t[p] !== 0x0a) p++;
    return Math.min(p, t.length);
  };
  /** Typing: often faster than a page (key repeat, bursts), so that changes land mid-run. */
  const keyWait = () => rng.weighted<() => number>([[() => rng.int(0, 15), 4], [() => rng.int(15, 60), 3], [() => rng.int(60, 220), 3]])();
  const edit = (file: string, from: number, to: number, insert: string, wait: number) => {
    events.push({ wait, type: 'edit', file, from, to, insert });
    apply(file, from, to, insert);
    changes++;
  };

  while (changes < o.edits) {
    const files = texFiles();
    // Files in proportion to their size: a tiny driver file is rarely edited.
    const file = rng.weighted(files.map((f) => [f, Math.max(200, text.get(f)!.length)] as const));
    // Another program's edit of a file outside the project: about one step in three.
    const kind = outsideText.size > 0 && rng.chance(0.3) ? 'outside' : variants.length > 0 && rng.chance(0.06) ? 'figure' : rng.weighted<string>([
      ['type', 30],
      ['backspace', 6],
      ['delete', 8],
      ['split', 5],
      ['join', 5],
      ['paste', 14],
      ['view', 4],
      ['rest', 3],
      ['pause', 4],
      ['reset', 1.2],
      ['end-document', 0.6],
      ['file', fileOps ? 3 : 0],
      ...(pictures ? [['picture', 12] as const] : []),
    ]);
    const t = text.get(file)!;
    switch (kind) {
      case 'type': {
        let p = position(file);
        const word = rng.pick(['the', 'compositor', 'x', 'line', 'Knuth', 'glue', 'é', 'and so on', '1997', 'paragraph']);
        const n = rng.int(2, 12);
        for (let k = 0; k < n && changes < o.edits; k++) {
          if (rng.chance(0.12) && p > 0) {
            edit(file, p - 1, p, '', keyWait());
            p--;
          } else {
            const ch = (word + ' ')[k % (word.length + 1)]!;
            edit(file, p, p, ch, keyWait());
            p += enc.encode(ch).length;
          }
        }
        break;
      }
      case 'backspace': {
        const p = position(file);
        const n = rng.int(1, 6);
        for (let k = 0; k < n && p - k > 0 && changes < o.edits; k++) edit(file, p - k - 1, p - k, '', keyWait());
        break;
      }
      case 'delete': {
        const p = position(file);
        const len = rng.chance(0.8) ? rng.int(1, 30) : rng.int(30, 400);
        edit(file, p, Math.min(t.length, p + len), '', rng.int(0, 800));
        break;
      }
      case 'split': {
        const p = position(file);
        edit(file, p, p, rng.chance(0.5) ? '\n' : '\n\n', rng.int(30, 400));
        break;
      }
      case 'join': {
        const s = dec.decode(t);
        let p = s.indexOf('\n', position(file));
        if (p < 0) break;
        edit(file, p, p + 1, rng.chance(0.5) ? ' ' : '', rng.int(30, 400));
        break;
      }
      case 'paste': {
        const p = position(file);
        const frag = rng.chance(loopP) ? rng.pick(o.loopFragments ?? LOOPS) : rng.pick(fragments);
        edit(file, p, p, frag, rng.int(0, 600));
        break;
      }
      case 'view': {
        events.push({ wait: rng.int(0, 300), type: 'view', file, cursor: position(file) });
        break;
      }
      case 'rest':
        events.push({ wait: rng.int(0, 100), type: 'rest' });
        break;
      case 'pause':
        // A change lands anywhere: mid-slice, mid-pass, after settling.
        events.push({ wait: rng.int(0, 3000), type: 'view', file, cursor: position(file) });
        break;
      case 'reset': {
        for (const [f, v] of original) {
          const cur = text.get(f);
          if (!cur || cur.length !== v.length || cur.some((b, i) => b !== v[i])) {
            events.push({ wait: rng.int(0, 200), type: 'write', file: f, text: new TextDecoder().decode(v) });
            text.set(f, v.slice());
            deleted.delete(f);
            changes++;
          }
        }
        for (const f of [...text.keys()]) {
          if (!original.has(f)) {
            events.push({ wait: 0, type: 'delete', file: f });
            text.delete(f);
            changes++;
          }
        }
        for (const f of [...replaced].sort()) {
          events.push({ wait: 0, type: 'replace', file: f, base64: Buffer.from(o.files.get(f)!).toString('base64') });
          replaced.delete(f);
          changes++;
        }
        events.push({ type: 'settle' });
        break;
      }
      case 'end-document': {
        const s = dec.decode(text.get(o.main)!);
        const i = s.indexOf('\\end{document}');
        if (i >= 0) edit(o.main, i, i + 14, '', rng.int(0, 400));
        else edit(o.main, text.get(o.main)!.length, text.get(o.main)!.length, '\\end{document}\n', rng.int(0, 400));
        break;
      }
      case 'outside': {
        const path = rng.pick([...outsideText.keys()].sort());
        const original0 = o.outside!.files[path]!;
        const r = rng.next();
        let next: string | null;
        if (outsideGone.has(path) || r < 0.15) next = original0;
        else if (r < 0.2) next = null;
        else {
          const cur = outsideText.get(path)!;
          let p = rng.int(0, cur.length);
          while (p < cur.length && cur[p] !== ' ' && cur[p] !== '\n') p++;
          next = r < 0.75
            ? cur.slice(0, p) + rng.pick([' fuzzed', ' outside', ' and more text', ' x', '\n\nA new paragraph.']) + cur.slice(p)
            : cur.slice(0, p) + cur.slice(Math.min(cur.length, p + rng.int(1, 12)));
        }
        if (next === null) outsideGone.add(path);
        else {
          outsideGone.delete(path);
          outsideText.set(path, next);
        }
        events.push({ wait: rng.int(0, 600), type: 'outside', path, text: next });
        changes++;
        break;
      }
      case 'picture': {
        // A TikZ picture's code changed, or a picture added, removed, copied or named: each is a
        // figure made again, a figure more or less, or figures renumbered (docs/19 §8).
        const spans = texFiles().flatMap((f) => pictureSpans(dec.decode(text.get(f)!)).map(([a, b]) => [f, a, b] as const));
        const what = spans.length === 0 ? 'add' : rng.weighted<string>([['number', 35], ['colour', 15], ['add', 20], ['remove', 15], ['copy', 10], ['name', 5]]);
        if (what === 'add') {
          const p = position(file);
          edit(file, p, p, rng.pick(PICTURES), rng.int(0, 600));
          break;
        }
        const [f, a, b] = rng.pick(spans);
        const code = dec.decode(text.get(f)!.subarray(a, b));
        switch (what) {
          case 'number': {
            const ns = [...code.matchAll(/\d+(?:\.\d+)?/g)];
            if (ns.length === 0) break;
            const m = rng.pick(ns);
            const by = rng.pick(['0', '0.5', '1', '1.5', '2', '3'].filter((x) => x !== m[0]));
            edit(f, a + m.index, a + m.index + m[0].length, by, rng.int(0, 400));
            break;
          }
          case 'colour': {
            const cs = [...code.matchAll(new RegExp(`\\b(${COLOURS.join('|')})\\b`, 'g'))];
            if (cs.length === 0) break;
            const m = rng.pick(cs);
            edit(f, a + m.index, a + m.index + m[0].length, rng.pick(COLOURS.filter((x) => x !== m[0])), rng.int(0, 400));
            break;
          }
          case 'remove':
            edit(f, a, b, '', rng.int(0, 600));
            break;
          case 'copy': {
            // The same code again: two figures with one MD5, or one name asked for twice.
            const p = position(file);
            edit(file, p, p, new TextDecoder().decode(text.get(f)!.subarray(a, b)), rng.int(0, 600));
            break;
          }
          case 'name':
            edit(f, a, a, `\\tikzsetnextfilename{fz-${named++}}`, rng.int(0, 400));
            break;
        }
        break;
      }
      case 'figure': {
        // A figure regenerated (one of its other versions), or put back as it was.
        const [f, vs] = rng.pick(variants);
        const back = replaced.has(f) && rng.chance(0.4);
        const bytes = back ? o.files.get(f)! : rng.pick(vs);
        if (back) replaced.delete(f);
        else replaced.add(f);
        events.push({ wait: rng.int(0, 800), type: 'replace', file: f, base64: Buffer.from(bytes).toString('base64') });
        changes++;
        break;
      }
      case 'file': {
        const r = rng.next();
        if (r < 0.35 && deleted.size > 0) {
          // Bring a deleted file back.
          const [f, v] = [...deleted][0]!;
          events.push({ wait: rng.int(0, 500), type: 'write', file: f, text: new TextDecoder().decode(v) });
          text.set(f, v.slice());
          deleted.delete(f);
          changes++;
        } else if (r < 0.6) {
          // Delete a file other than the main one (an \include'd chapter goes missing).
          const others = texFiles().filter((f) => f !== o.main);
          if (others.length === 0) break;
          const f = rng.pick(others);
          deleted.set(f, text.get(f)!);
          text.delete(f);
          events.push({ wait: rng.int(0, 500), type: 'delete', file: f });
          changes++;
        } else {
          // Create a file and \input it somewhere.
          const name = `fz${created++}.tex`;
          const body = rng.pick(['A fuzzed file. ', '\\section{From a new file}\\label{fz:new}\nText.\n', '\\footnote{new}', '{']);
          events.push({ wait: rng.int(0, 300), type: 'write', file: name, text: body });
          text.set(name, enc.encode(body));
          changes++;
          const host = rng.pick(texFiles().filter((f) => !f.startsWith('fz')));
          const p = position(host);
          edit(host, p, p, `\\input{${name.replace(/\.tex$/, '')}}`, rng.int(0, 300));
        }
        break;
      }
    }
    if (events.length > 0 && rng.chance(1 / settleEvery) && events[events.length - 1]!.type !== 'settle') events.push({ type: 'settle' });
  }
  events.push({ type: 'settle' });
  const binary = [...o.files].filter(([k]) => binaries.includes(k));
  return {
    name: `fuzz-${o.seed}`,
    project: Object.fromEntries([...o.files].filter(([k]) => !binaries.includes(k)).map(([k, v]) => [k, new TextDecoder().decode(v)])),
    ...(binary.length > 0 ? { binary: Object.fromEntries(binary.map(([k, v]) => [k, Buffer.from(v).toString('base64')])) } : {}),
    main: o.main,
    seed: o.seed,
    ...(o.outside ? { outside: o.outside } : {}),
    events,
  };
}
