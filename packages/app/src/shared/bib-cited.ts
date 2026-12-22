/**
 * The keys a document cites and the data files it names, read from the files of its latest run
 * (the session's object -6, docs/03 "The bibliography's files"), for Project → Extract Cited
 * References… (docs/11 §5f). Each program has its own record:
 *
 * - BibTeX: `\citation{a,b}` and `\bibdata{refs,more}` in `<job>.aux` and the `.aux` files it
 *   `\@input`s (an `\include`d file's), read in that order;
 * - biblatex (biber): `<bcf:citekey>` and `<bcf:datasource>` in `<job>.bcf`, every refsection;
 * - citation-style-language: `id={…}` in `\csl@aux@cite` and the names in `\csl@aux@data`.
 *
 * `\nocite{*}` is `*` in each (`all`). Plain functions of the files' text: no TeX is run.
 * Text is a byte string (one character per byte), as the session sends it; keys stay so, and
 * match the `.bib` files read the same way (shared/bib-extract.ts).
 */

export type BibProgram = 'bibtex' | 'biber' | 'citeproc';

export interface CitedKeys {
  /** The keys cited, in the order first cited, each once (`*` is not one: see `all`). */
  keys: string[];
  /** `\nocite{*}`: every entry of the data files. */
  all: boolean;
  /** The data files named, as written (BibTeX's without `.bib`), each once, in order. */
  data: string[];
  /** Data sources that are not `.bib` files read from disk (biblatexml, remote, globbed), as written. */
  unsupported: string[];
}

export interface AuxFile {
  name: string;
  bytes: string;
}

const add = (into: string[], seen: Set<string>, v: string): void => {
  if (v && !seen.has(v)) {
    seen.add(v);
    into.push(v);
  }
};

/** The aux files in BibTeX's order: the job's, with each `\@input`'d one where it is read. */
function auxInOrder(files: readonly AuxFile[], job: string): string[] {
  const byName = new Map(files.map((f) => [f.name.replace(/\\/g, '/'), f.bytes]));
  const out: string[] = [];
  const seen = new Set<string>();
  const visit = (name: string, depth: number): void => {
    const norm = name.replace(/\\/g, '/').replace(/^\.\//, '');
    const text = byName.get(norm);
    if (text === undefined || seen.has(norm) || depth > 20) return;
    seen.add(norm);
    // the text up to each \@input, then the file it names, as BibTeX reads them
    let at = 0;
    for (const m of text.matchAll(/^\\@input\{([^}\n]*)\}/gm)) {
      out.push(text.slice(at, m.index));
      at = m.index + m[0].length;
      visit(m[1]!, depth + 1);
    }
    out.push(text.slice(at));
  };
  visit(`${job}.aux`, 0);
  return out;
}

/** BibTeX's record: `\citation` and `\bibdata` lines of the aux files. */
export function bibtexCited(files: readonly AuxFile[], job: string): CitedKeys {
  const keys: string[] = [];
  const data: string[] = [];
  const seenKeys = new Set<string>();
  const seenData = new Set<string>();
  let all = false;
  for (const text of auxInOrder(files, job)) {
    for (const m of text.matchAll(/^\\(citation|bibdata)\{([^}\n]*)\}/gm)) {
      for (const raw of m[2]!.split(',')) {
        const v = raw.trim();
        if (m[1] === 'bibdata') add(data, seenData, v);
        else if (v === '*') all = true;
        else add(keys, seenKeys, v);
      }
    }
  }
  return { keys, all, data, unsupported: [] };
}

const XML_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unxml = (s: string): string =>
  s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (all, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      // a byte string: a code point above 255 as its UTF-8 bytes
      return [...new TextEncoder().encode(String.fromCodePoint(n))].map((b) => String.fromCharCode(b)).join('');
    }
    return XML_ENTITIES[e.toLowerCase()] ?? all;
  });

/** biblatex's record: the `.bcf`'s citation keys and data sources, every refsection. */
export function biberCited(bcf: string): CitedKeys {
  const keys: string[] = [];
  const data: string[] = [];
  const unsupported: string[] = [];
  const seenKeys = new Set<string>();
  const seenData = new Set<string>();
  const seenOther = new Set<string>();
  let all = false;
  for (const m of bcf.matchAll(/<bcf:citekey\b[^>]*>([^<]*)<\/bcf:citekey>/g)) {
    const k = unxml(m[1]!.trim());
    if (k === '*') all = true;
    else add(keys, seenKeys, k);
  }
  for (const m of bcf.matchAll(/<bcf:datasource\b([^>]*)>([^<]*)<\/bcf:datasource>/g)) {
    const attrs = m[1]!;
    const name = unxml(m[2]!.trim());
    const attr = (a: string): string | undefined => new RegExp(`\\b${a}="([^"]*)"`).exec(attrs)?.[1];
    const ok = (attr('type') ?? 'file') === 'file' && (attr('datatype') ?? 'bibtex') === 'bibtex' && attr('glob') !== 'true';
    if (ok) add(data, seenData, name);
    else add(unsupported, seenOther, name);
  }
  return { keys, all, data, unsupported };
}

/** The `{…}` group at `at` (which is `{`), braces balanced: its inside, and the index after it. */
function group(s: string, at: number): { inside: string; end: number } | null {
  if (s[at] !== '{') return null;
  let depth = 0;
  for (let i = at; i < s.length; i++) {
    if (s[i] === '{') depth++;
    else if (s[i] === '}' && --depth === 0) return { inside: s.slice(at + 1, i), end: i + 1 };
  }
  return null;
}

/** citation-style-language's record: `\csl@aux@cite` items and `\csl@aux@data` names, every aux file. */
export function cslCited(files: readonly AuxFile[], job: string): CitedKeys {
  const keys: string[] = [];
  const data: string[] = [];
  const unsupported: string[] = [];
  const seenKeys = new Set<string>();
  const seenData = new Set<string>();
  const seenOther = new Set<string>();
  let all = false;
  for (const text of auxInOrder(files, job)) {
    for (const m of text.matchAll(/^\\csl@aux@(cite|data)\s*/gm)) {
      // \csl@aux@cite {<section>}{<citation>}, \csl@aux@data{<section>}{<files>}{<options>}
      const section = group(text, m.index + m[0].length);
      const body = section && group(text, section.end);
      if (!body) continue;
      if (m[1] === 'data') {
        // CSL-JSON and YAML data are not .bib files: named, not read
        for (const raw of body.inside.split(',')) {
          const name = raw.trim();
          if (/\.(json|ya?ml)$/i.test(name)) add(unsupported, seenOther, name);
          else add(data, seenData, name);
        }
        continue;
      }
      for (const id of body.inside.matchAll(/(?:^|[{,])\s*id\s*=\s*\{/g)) {
        const g = group(body.inside, id.index + id[0].length - 1);
        if (!g) continue;
        const k = g.inside.trim();
        if (k === '*') all = true;
        else add(keys, seenKeys, k);
      }
    }
  }
  return { keys, all, data, unsupported };
}

/** The cited keys and data files of the program's record among the run's files; null without it. */
export function citedKeys(program: BibProgram, files: readonly AuxFile[], job: string): CitedKeys | null {
  if (program === 'biber') {
    const bcf = files.find((f) => f.name === `${job}.bcf`);
    return bcf ? biberCited(bcf.bytes) : null;
  }
  if (!files.some((f) => f.name === `${job}.aux`)) return null;
  return program === 'bibtex' ? bibtexCited(files, job) : cslCited(files, job);
}

/** A byte string (UTF-8 bytes, one character each) as text, for messages; itself if not UTF-8. */
export function bytesToText(s: string): string {
  if (!/[\x80-\xff]/.test(s)) return s;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(s, (c) => c.charCodeAt(0)));
  } catch {
    return s;
  }
}
