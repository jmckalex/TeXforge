/**
 * Reading what the tools need from a run's files: the `.aux` lines that matter to BibTeX
 * (following `\@input` as BibTeX does), the glossaries' declarations, a `.bcf`'s data sources.
 */
import * as os from 'node:os';
import type { ToolWorld } from './wasm.ts';

const dec = new TextDecoder();

export function text(bytes: Uint8Array | null): string | null {
  return bytes ? dec.decode(bytes) : null;
}

/**
 * The path a tool reads for a file name the document wrote (`\bibdata`, `-s style`), as kpathsea
 * finds it: relative to /p, or outside the project (vfs/outside.ts): absolute, `~/…` (expanded with
 * the user's home, as kpathsea does with HOME), or climbing out of /p ('/p/../shared/x', which the
 * world resolves from the project folder). The world answers null for an outside file it may not
 * read. Null for a name on another drive (Windows).
 */
export function toolPath(name: string, home: string = os.homedir()): string | null {
  if (/^[A-Za-z]:/.test(name)) return null;
  if (name.startsWith('/')) return name;
  if (name === '~' || name.startsWith('~/')) return home + name.slice(1);
  return projectRelative(name) ?? '/p/' + name.replace(/\\/g, '/');
}

/**
 * The path of the file a tool reads for `name`: `toolPath`'s, or, for a plain name that is not
 * there, the first of the folders the world searches besides the project's (`ToolWorld.also`) that
 * has it. As kpathsea: `.` first, and no search for a name that says where it is (absolute, `~`,
 * `./`, `../`).
 */
export function searchedPath(world: ToolWorld, name: string): string | null {
  const path = toolPath(name);
  if (!path || !world.also || /^(\/|~|\.\.?[/\\]|[A-Za-z]:)/.test(name) || world.kind(path) === 'file') return path;
  return world.also.map((dir) => `${dir}/${name}`).find((p) => world.kind(p) === 'file') ?? path;
}

/** An engine path for a name relative to /p, or null if it leaves /p (`..`, absolute). */
export function projectRelative(name: string, cwd = '/p'): string | null {
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name) || name.startsWith('~')) return null;
  const out = cwd.split('/').filter(Boolean);
  const base = out.length;
  for (const s of name.split(/[/\\]/)) {
    if (s === '' || s === '.') continue;
    if (s === '..') {
      if (out.length <= base) return null;
      out.pop();
    } else out.push(s);
  }
  return out.length > base ? '/' + out.join('/') : null;
}

export interface AuxLines {
  /** `\citation`, `\bibdata`, `\bibstyle` lines, in BibTeX's reading order. */
  lines: string[];
  bibdata: string[];
  bibstyle: string | null;
  /** The aux files read (engine paths), the top-level one first. */
  files: string[];
}

/**
 * BibTeX's view of the `.aux` files (bibtex.web §110 on): `\citation{…}`, `\bibdata{…}`,
 * `\bibstyle{…}` and `\@input{…}`, which it follows to further aux files. Other lines are
 * irrelevant to it, which is what makes the fingerprint latexmk-like.
 */
export function bibtexAuxLines(world: ToolWorld, top: string): AuxLines | null {
  const first = text(world.read(top));
  if (first === null) return null;
  const out: AuxLines = { lines: [], bibdata: [], bibstyle: null, files: [] };
  const visit = (path: string, content: string, depth: number) => {
    out.files.push(path);
    for (const line of content.split(/\r\n|\r|\n/)) {
      const m = /^\\(citation|bibdata|bibstyle|@input)\{(.*)\}\s*$/.exec(line);
      if (!m) continue;
      const [, cmd, arg] = m as unknown as [string, string, string];
      if (cmd === '@input') {
        const p = projectRelative(arg);
        const c = p && depth < 20 ? text(world.read(p)) : null;
        out.lines.push(`\\@input{${arg}}${c === null ? ' (absent)' : ''}`);
        if (p && c !== null) visit(p, c, depth + 1);
        continue;
      }
      out.lines.push(line);
      if (cmd === 'bibdata') out.bibdata.push(...arg.split(',').map((s) => s.trim()).filter(Boolean));
      if (cmd === 'bibstyle' && out.bibstyle === null) out.bibstyle = arg.trim();
    }
  };
  visit(top, first, 0);
  return out;
}

/** Glossaries (the `glossaries` package with makeindex): `\@newglossary{name}{log}{out}{in}`, `\@istfilename`, `\@glsorder`. */
export interface GlossaryDecl {
  name: string;
  log: string;
  out: string;
  in: string;
}

export function glossaryDecls(aux: string): { glossaries: GlossaryDecl[]; ist: string | null; order: 'word' | 'letter' } {
  const glossaries: GlossaryDecl[] = [];
  let ist: string | null = null;
  let order: 'word' | 'letter' = 'word';
  for (const line of aux.split(/\r\n|\r|\n/)) {
    let m = /^\\@newglossary\{([^}]*)\}\{([^}]*)\}\{([^}]*)\}\{([^}]*)\}/.exec(line);
    if (m) glossaries.push({ name: m[1]!, log: m[2]!, out: m[3]!, in: m[4]! });
    m = /^\\@istfilename\{([^}]*)\}/.exec(line);
    if (m) ist = m[1]!;
    m = /^\\@glsorder\{([^}]*)\}/.exec(line);
    if (m) order = m[1] === 'letter' ? 'letter' : 'word';
  }
  return { glossaries, ist, order };
}

/** The data sources a biblatex `.bcf` names: `<bcf:datasource type="file" datatype="bibtex" …>refs.bib</bcf:datasource>`. */
export interface BcfSource {
  name: string;
  type: string;
  datatype: string;
  /** The `location` attribute if present ('local' or 'remote'). */
  location: string | null;
}

/**
 * The `.bcf` with data source names replaced: `rename` is asked for each `<bcf:datasource>` in
 * order and returns the new name, or null to keep it. Nothing else changes.
 */
export function renameBcfSources(bcf: string, rename: (s: BcfSource) => string | null): string {
  return bcf.replace(/(<bcf:datasource\b([^>]*)>)([^<]*)(<\/bcf:datasource>)/g, (all, open: string, attrs: string, body: string, close: string) => {
    const attr = (n: string) => new RegExp(`\\b${n}="([^"]*)"`).exec(attrs)?.[1] ?? null;
    const to = rename({ name: unescapeXml(body.trim()), type: attr('type') ?? 'file', datatype: attr('datatype') ?? 'bibtex', location: attr('location') });
    return to === null ? all : open + escapeXml(to) + close;
  });
}

function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function unescapeXml(s: string): string {
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

export function bcfSources(bcf: string): BcfSource[] {
  const out: BcfSource[] = [];
  for (const m of bcf.matchAll(/<bcf:datasource\b([^>]*)>([^<]*)<\/bcf:datasource>/g)) {
    const attrs = m[1]!;
    const attr = (n: string) => new RegExp(`\\b${n}="([^"]*)"`).exec(attrs)?.[1] ?? null;
    out.push({ name: unescapeXml(m[2]!.trim()), type: attr('type') ?? 'file', datatype: attr('datatype') ?? 'bibtex', location: attr('location') });
  }
  return out;
}
