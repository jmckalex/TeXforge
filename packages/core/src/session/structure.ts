/**
 * The `Structure` message (docs/03): the document's outline, labels and citations as the settled
 * generation's `.aux` and `.toc` files have them, and the project files the run read (from the
 * journal), so that the editor can offer completion and navigation.
 *
 * Read at settled, from the generation (the files the next run reads), not the overlay.
 */
import * as path from 'node:path';
import type { FileId, Structure } from '@texforge/protocol';
import type { EngineHost } from '../host/engine-host.ts';

const latin1 = new TextDecoder('latin1');
const utf8 = new TextDecoder('utf-8', { fatal: true });

function text(b: Uint8Array): string {
  try {
    return utf8.decode(b);
  } catch {
    return latin1.decode(b);
  }
}

/** Brace-balanced arguments after position `i` of `s` (`{a}{b{c}}` → ['a', 'b{c}']), at most `n`. */
export function args(s: string, i: number, n: number): { args: string[]; end: number } {
  const out: string[] = [];
  while (out.length < n) {
    while (s[i] === ' ') i++;
    if (s[i] !== '{') break;
    let depth = 0;
    let j = i;
    for (; j < s.length; j++) {
      const c = s[j];
      if (c === '\\') {
        j++;
        continue;
      }
      if (c === '{') depth++;
      else if (c === '}' && --depth === 0) break;
    }
    if (j >= s.length) break;
    out.push(s.slice(i + 1, j));
    i = j + 1;
  }
  return { args: out, end: i };
}

/** Every occurrence of `\cmd` followed by `n` arguments. */
function commands(s: string, cmd: string, n: number): string[][] {
  const out: string[][] = [];
  let at = 0;
  for (;;) {
    const i = s.indexOf(cmd, at);
    if (i < 0) break;
    at = i + cmd.length;
    if (/[A-Za-z@]/.test(s[at] ?? '')) continue;
    const a = args(s, at, n);
    if (a.args.length === n) out.push(a.args);
    at = a.end;
  }
  return out;
}

/** Strip one level of braces: `{1}` → `1`. */
function unbrace(s: string): string {
  const t = s.trim();
  return t.startsWith('{') && t.endsWith('}') ? args(t, 0, 1).args[0] ?? t : t;
}

/** A title from `.toc`: `\numberline {1.2}Intro` → `1.2 Intro`; control words dropped, spaces collapsed. */
export function plainTitle(s: string): string {
  return s
    .replace(/\\numberline\s*\{([^}]*)\}/g, '$1 ')
    .replace(/\\(?:protect|relax|nobreakspace|ignorespaces)\b\s*/g, (m) => (m.includes('nobreakspace') ? ' ' : ''))
    .replace(/\\[A-Za-z@]+\s*/g, '')
    .replace(/[{}]/g, '')
    .replace(/~/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const LEVELS: Record<string, number> = { part: -1, chapter: 0, section: 1, subsection: 2, subsubsection: 3, paragraph: 4, subparagraph: 5 };

/** A title reduced for comparison: letters and digits only, lower case. */
function squash(s: string): string {
  return plainTitle(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

interface Heading {
  name: string;
  file: FileId;
  line: number;
  /** The title as the table of contents would have it (the optional argument if given), squashed. */
  title: string;
  /** The title did not end on its line: `title` is its beginning. */
  partial: boolean;
}

/**
 * The sectioning commands of the source (`\section{…}`, `\chapter[…]{…}`; starred ones are not in
 * the contents) in the order the last run read their lines (the journal), with file and line.
 */
function headingsRead(host: EngineHost): Heading[] {
  const out: Heading[] = [];
  const files = new Map<string, { text: Uint8Array; starts: number[] } | null>();
  const fileOf = (f: string, outside: string | null) => {
    if (!files.has(f)) {
      const t = (outside === null ? host.vfs.project.file(f)?.bytes : host.vfs.outsideFile(outside)) ?? null;
      let starts: number[] = [];
      if (t) {
        starts = [0];
        for (let i = 0; i < t.length; i++) if (t[i] === 0x0a) starts.push(i + 1);
      }
      files.set(f, t ? { text: t, starts } : null);
    }
    return files.get(f)!;
  };
  const re = /\\(part|chapter|section|subsection|subsubsection|paragraph|subparagraph)(\*?)\s*/g;
  for (const e of host.vfs.journal.entries) {
    if (e.kind !== 'line' || e.scan.kind !== 'line') continue;
    const key = String(e.file);
    // (a paper's: also the files elsewhere in the opened folder, paper-folder.ts)
    const elsewhere = key.startsWith('out:') ? (host.options.outsideName?.(key.slice(4)) ?? null) : null;
    if (!key.startsWith('proj:/p/') && elsewhere === null) continue;
    const f = elsewhere ?? key.slice('proj:/p/'.length);
    const x = fileOf(f, elsewhere === null ? null : key.slice(4));
    if (!x) continue;
    const s = text(x.text.subarray(e.s, Math.min(e.scan.t, x.text.length)));
    if (!s.includes('\\')) continue;
    for (const m of s.matchAll(re)) {
      if (m[2] || /(^|[^\\])%/.test(s.slice(0, m.index))) continue;
      let i = m.index + m[0].length;
      let short: string | null = null;
      if (s[i] === '[') {
        const close = s.indexOf(']', i);
        if (close < 0) continue;
        short = s.slice(i + 1, close);
        i = close + 1;
      }
      const a = args(s, i, 1);
      if (a.args.length === 0 && s[i] !== '{' && s.slice(i).trim() !== '') continue;
      const partial = short === null && a.args.length === 0;
      const title = short ?? (a.args[0] ?? s.slice(i + 1));
      let lo = 0;
      let hi = x.starts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (x.starts[mid]! <= e.s) lo = mid;
        else hi = mid - 1;
      }
      out.push({ name: m[1]!, file: f, line: lo + 1, title: squash(title), partial });
    }
  }
  return out;
}

/** Each contents entry's heading in the source: the next unused one of its kind whose title agrees. */
function placeOutline(entries: Array<{ name: string; title: string }>, headings: Heading[]): Array<Heading | null> {
  const next = new Map<string, number>();
  return entries.map((e) => {
    const want = squash(e.title.replace(/\\numberline\s*\{[^}]*\}/g, ''));
    for (let k = next.get(e.name) ?? 0; k < headings.length; k++) {
      const h = headings[k]!;
      if (h.name !== e.name) continue;
      if (h.partial ? want.startsWith(h.title) : h.title === want) {
        next.set(e.name, k + 1);
        return h;
      }
    }
    return null;
  });
}

export function structureOf(host: EngineHost): Structure {
  const gen = host.vfs.generation;
  const job = host.jobname;
  const read = (p: string) => gen.get(p)?.bytes ?? null;
  const pageIndex = (printed: string): number => {
    const i = host.pages.findIndex((p) => p.label === printed);
    if (i >= 0) return i;
    const n = Number.parseInt(printed, 10);
    return Number.isFinite(n) && n > 0 ? n - 1 : 0;
  };

  // The .aux files: the main one and those it \@input's (\include'd chapters), once each.
  const auxTexts: string[] = [];
  const seen = new Set<string>();
  const visit = (p: string) => {
    if (seen.has(p)) return;
    seen.add(p);
    const b = read(p);
    if (!b) return;
    const s = text(b);
    auxTexts.push(s);
    for (const [f] of commands(s, '\\@input', 1)) visit(`/p/${f!.replace(/^\.\//, '')}`);
  };
  visit(`/p/${job}.aux`);
  const aux = auxTexts.join('\n');

  const labels: Structure['labels'] = [];
  for (const [key, value] of commands(aux, '\\newlabel', 2)) {
    if (key!.endsWith('@cref') || key!.startsWith('tocindent')) continue;
    const v = args(value!, 0, 5).args;
    const l: Structure['labels'][number] = { key: key!, text: plainTitle(unbrace(v[0] ?? '')), page: plainTitle(unbrace(v[1] ?? '')) };
    const anchor = v[3] ? unbrace(v[3]).trim() : '';
    if (anchor) {
      const k = /^([A-Za-z]+)[.*]/.exec(anchor);
      if (k) l.kind = k[1]!;
      // the name of its destination (a hover preview of a reference finds the label's place by it)
      l.anchor = anchor;
    }
    labels.push(l);
  }

  const citations: Structure['citations'] = [];
  const cited = new Map<string, string | undefined>();
  for (const [key, value] of commands(aux, '\\bibcite', 2)) {
    const v = args(value!, 0, 1).args;
    cited.set(key!, plainTitle(v.length > 0 ? v[0]! : value!));
  }
  for (const [keys] of commands(aux, '\\citation', 1)) for (const k of keys!.split(',')) if (k.trim() && !cited.has(k.trim())) cited.set(k.trim(), undefined);
  for (const [, key] of commands(aux, '\\abx@aux@cite', 2)) if (!cited.has(key!)) cited.set(key!, undefined);
  for (const [key, label] of cited) if (key !== '*') citations.push(label ? { key, label } : { key });

  const outline: Structure['outline'] = [];
  const toc = read(`/p/${job}.toc`);
  const contents = (s: string) => commands(s, '\\contentsline', 3).filter((a) => LEVELS[a[0]!] !== undefined);
  let entries = toc ? contents(text(toc)) : [];
  if (entries.length === 0) {
    // No \tableofcontents, so no .toc (LaTeX opens it only there). The same entries are in the
    // .aux files all the same: \addcontentsline writes a \@writefile{toc} line whether or not
    // anything will read it. In the document's order: an \include'd chapter's where its \@input is.
    const met = new Set<string>();
    const inOrder = (p: string): string => {
      if (met.has(p)) return '';
      met.add(p);
      const b = read(p);
      return b ? text(b).replace(/\\@input\{([^}]*)\}/g, (_m, f: string) => inOrder(`/p/${f.replace(/^\.\//, '')}`)) : '';
    };
    entries = commands(inOrder(`/p/${job}.aux`), '\\@writefile', 2).flatMap((a) => (a[0] === 'toc' ? contents(a[1]!) : []));
  }
  if (entries.length > 0) {
    const places = placeOutline(entries.map((a) => ({ name: a[0]!, title: a[1]! })), headingsRead(host));
    entries.forEach((a, k) => {
      const at = places[k];
      outline.push({ level: LEVELS[a[0]!]!, title: plainTitle(a[1]!), page: pageIndex(plainTitle(a[2]!)), ...(at ? { file: at.file, line: at.line } : {}) });
    });
  }

  // Project files the run opened, and the tools' inputs (a .bib), in the order first read. A paper's
  // (paper-folder.ts): also the files elsewhere in the opened folder.
  const inputs: FileId[] = [];
  const have = new Set<string>();
  const { outside, outsideName } = host.options;
  const add = (p: string) => {
    const f = p.startsWith('/p/') ? (host.vfs.isGenerated(p) ? null : p.slice(3)) : (outsideName?.(p) ?? null);
    if (f === null || have.has(f)) return;
    have.add(f);
    inputs.push(f);
  };
  for (const e of host.vfs.journal.entries) {
    if (e.kind === 'open' && (e.answer.layer === 'proj' || e.answer.layer === 'out')) add(e.path);
  }
  for (const p of host.vfs.journal.toolInputPaths()) add(p);
  // The bibliography databases, read by BibTeX or biber, never by the engine.
  const bibs: string[] = [];
  for (const [list] of commands(aux, '\\bibdata', 1)) for (const b of list!.split(',')) if (b.trim()) bibs.push(b.trim().endsWith('.bib') ? b.trim() : `${b.trim()}.bib`);
  const bcf = read(`/p/${job}.bcf`) ?? host.vfs.overlayFile(`/p/${job}.bcf`);
  if (bcf) for (const m of text(bcf).matchAll(/<bcf:datasource[^>]*>([^<]+)<\/bcf:datasource>/g)) bibs.push(m[1]!.trim());
  const world = outsideName && outside ? host.vfs.view() : null;
  for (const b of bibs) {
    const name = b.replace(/^\.\//, '');
    if (host.vfs.project.file(name)) add(`/p/${name}`);
    else if (world) {
      // a paper's .bib elsewhere in the opened folder: where the tool finds it
      const at = [outside!.root, ...outside!.also].map((dir) => path.resolve(dir, name)).find((p) => world.kind(p) === 'file');
      if (at) add(at.startsWith(outside!.root + path.sep) ? `/p/${at.slice(outside!.root.length + 1)}` : at);
    }
  }
  return { type: 'structure', outline, labels, citations, inputs };
}
