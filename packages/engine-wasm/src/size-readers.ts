/**
 * Size requests whose value the run cannot depend on (docs/05-vfs-and-journal.md §5, level 1;
 * patch 0015).
 *
 * LaTeX looks every file up with expl3's \__file_full_name_aux:n, which asks for its size
 * (\pdffilesize in pdfTeX, lfs.attributes in LuaTeX) to see whether it exists, and, for a name
 * without an extension, to compare the sizes of `name` and `name.tex` and so choose one. Served
 * as a full stat, the size makes every edit in an \input file roll back to its \input. The engine
 * describes each request (engines/src/tf_size_asker.h); this module decides from the description
 * whether the request is one of those two, made by a kernel it knows, in which case only the
 * number of digits of the size can matter (the engine makes one token of each, and the log's
 * memory statistics count tokens) and the stat is served with reason 'digits'.
 *
 * A request is the first (rule 1) when:
 *  - the innermost macro frames are \exp_args:Ne with first argument \__file_full_name_auxi:nn,
 *    \__file_full_name_aux:n with the name asked about as its argument, and \exp_args:Nne with
 *    first argument \__file_full_name_auxii:nn and second the name, each with the token list of
 *    a known kernel;
 *  - the meaning of \__file_full_name_auxii:nn, with everything its macros reach (which includes
 *    every macro the size passes through and the three frames), is a known kernel's;
 *  - and either the name's last component has a '.' (expl3 then drops the size after testing it
 *    for blankness), or kpathsea found it by adding '.tex' (`found` is `name.tex` or ends with
 *    `/name.tex`): then kpathsea finds the same file for `name.tex`, since within each path element
 *    it tries `name.tex` and `name` together, and the size is compared only with that file's.
 * It is the second (rule 2) when the frames are the same but for \exp_args:Nne's first argument,
 * \__file_ext_check:nnnn; the name ends with '.tex'; and the request before was a first request
 * by rule 1, for this name without '.tex', that found the same file, with no command dispatched
 * since. Then \__file_ext_check:nnnn compares this size with that one, the same file's, both
 * read in one expansion: nothing could run between them that is not the kernel's own lookup
 * (making `name.tex` unseen again so that a different caller would ask takes an assignment or the
 * end of a group, which main_control dispatches).
 */
import type { EngineKind } from '@texforge/protocol';

/**
 * The control sequences whose meaning the engine reports with each request: the same list as
 * TF_SA_READERS in engines/src/tf_size_asker.h, which is built in.
 */
export const SIZE_READERS = ['__file_full_name_auxii:nn'] as const;

/** 0: the size's value may be depended on; 1 and 2: only its digits are, by rule 1 or 2. */
export type SizeVerdict = 0 | 1 | 2;

export interface SizeFrame {
  hash: string;
  name: string;
  /** The first two arguments: `\name`, `=chars`, or `-`. */
  args: [string, string];
}

export interface SizeRequest {
  seq: number;
  commands: number;
  prev: { seq: number; verdict: number; commands: number; asked: string; found: string };
  asked: string;
  found: string;
  /** LuaTeX: the Lua functions one, two and three levels up from lfs.attributes. */
  lua: string[] | null;
  frames: SizeFrame[];
  named: Map<string, string | null>;
}

/** A known kernel: the hashes its macros and functions have in an engine's format. */
export interface SizeKernel {
  /** Where the hashes were taken, for the record. */
  from: string;
  frames: { ne: string; aux: string; nne: string };
  /** The meaning of each of SIZE_READERS, with all it reaches. */
  named: Record<string, string>;
  /**
   * LuaTeX: luatex-core.lua's wrapper of lfs.attributes, expl3.lua's filesize, and the function
   * of \tex_filesize:D that calls it.
   */
  lua?: string[];
}

/**
 * Kernels whose hashes were taken from the formats the engines are built with: size-asker.test.ts,
 * luatex-size-asker.test.ts and xetex-size-asker.test.ts print `kernelOf` of a format they do not
 * find here. A kernel not listed here gets no narrowing: its requests are full stats, as before
 * patch 0015. The hashes depend on the engine only through its patch 0015 (how it hashes), not on
 * its build.
 */
export const KNOWN_KERNELS: Record<EngineKind, SizeKernel[]> = {
  pdftex: [
    {
      from: 'LaTeX 2025-11-01, expl3 2025-08-13 (TeX Live 2025), pdflatex.fmt',
      frames: { ne: '5f4ac0fa7cdedc54', aux: '0a531b04da027732', nne: '47ef152d2ee90adb' },
      named: { '__file_full_name_auxii:nn': 'b080bc3107499823' },
    },
  ],
  luatex: [
    {
      from: 'LaTeX 2025-11-01, expl3 2025-08-13 (TeX Live 2025), lualatex.fmt',
      frames: { ne: '5f4ac0fa7cdedc54', aux: '0a531b04da027732', nne: '47ef152d2ee90adb' },
      named: { '__file_full_name_auxii:nn': 'e02bbbc0d1a2f30d' },
      lua: ['5fddac0a4b0de532', '84173ea91788c780', 'e8cd23fea3c2a005'],
    },
  ],
  xetex: [
    {
      from: 'LaTeX 2025-06-01 patch level 1, expl3 2025-08-13 (TeX Live 2025), xelatex.fmt',
      frames: { ne: '5f4ac0fa7cdedc54', aux: '0a531b04da027732', nne: '47ef152d2ee90adb' },
      named: { '__file_full_name_auxii:nn': 'e4b033d88bc4af56' },
    },
  ],
  // ConTeXt LMTX's engine has no patch 0015 and is never journaled (docs/20-context.md)
  luametatex: [],
};

/** The description the engine sends (tf_abi.h, tf_size_asker); null if it is not one. */
export function parseSizeRequest(text: string): SizeRequest | null {
  const lines = text.split('\n');
  const r: SizeRequest = {
    seq: -1,
    commands: -1,
    prev: { seq: -1, verdict: 0, commands: -1, asked: '', found: '' },
    asked: '',
    found: '',
    lua: null,
    frames: [],
    named: new Map(),
  };
  let have = 0;
  for (const line of lines) {
    const sp = line.indexOf(' ');
    const key = sp < 0 ? line : line.slice(0, sp);
    const rest = sp < 0 ? '' : line.slice(sp + 1);
    switch (key) {
      case 'seq':
        r.seq = Number(rest);
        break;
      case 'unreadable':
        return null;
      case 'commands':
        r.commands = Number(rest);
        have |= 1;
        break;
      case 'prev': {
        const [s, v, c] = rest.split(' ').map(Number);
        r.prev.seq = s!;
        r.prev.verdict = v!;
        r.prev.commands = c!;
        have |= 2;
        break;
      }
      case 'prevasked':
        r.prev.asked = rest;
        break;
      case 'prevfound':
        r.prev.found = rest;
        break;
      case 'asked':
        r.asked = rest;
        have |= 4;
        break;
      case 'found':
        r.found = rest;
        have |= 8;
        break;
      case 'lua':
        r.lua = rest.split(' ');
        break;
      case 'frame': {
        const sp2 = rest.indexOf(' ');
        const [name, a1, a2] = rest.slice(sp2 + 1).split('\t');
        if (sp2 < 0 || a2 === undefined) return null;
        r.frames.push({ hash: rest.slice(0, sp2), name: name!, args: [a1!, a2] });
        break;
      }
      case 'named': {
        const sp2 = rest.indexOf(' ');
        if (sp2 < 0) return null;
        const h = rest.slice(0, sp2);
        r.named.set(rest.slice(sp2 + 1), h === '-' ? null : h);
        break;
      }
      default:
        return null;
    }
  }
  return have === 15 && Number.isInteger(r.seq) && r.seq > 0 ? r : null;
}

/** Rule 1's condition on the name and the file found. */
function firstIsExact(asked: string, found: string): boolean {
  const last = asked.slice(asked.lastIndexOf('/') + 1);
  if (last.includes('.')) return true;
  const tex = asked + '.tex';
  return found === tex || found.endsWith('/' + tex);
}

/** Whether the request's size can matter beyond its number of digits (0), or by which rule not. */
export function sizeVerdict(r: SizeRequest, kind: EngineKind, kernels: readonly SizeKernel[] = KNOWN_KERNELS[kind]): SizeVerdict {
  const k = kernels.find((k) => SIZE_READERS.every((n) => k.named[n] !== undefined && r.named.get(n) === k.named[n]));
  if (!k) return 0;
  if (kind === 'luatex' && !(k.lua && r.lua && r.lua.length === k.lua.length && r.lua.every((h, i) => h === k.lua![i]))) return 0;
  const [ne, aux, nne] = r.frames;
  const name = '=' + r.asked;
  if (!ne || ne.name !== 'exp_args:Ne' || ne.hash !== k.frames.ne || ne.args[0] !== '\\__file_full_name_auxi:nn') return 0;
  if (!aux || aux.name !== '__file_full_name_aux:n' || aux.hash !== k.frames.aux || aux.args[0] !== name) return 0;
  if (!nne || nne.name !== 'exp_args:Nne' || nne.hash !== k.frames.nne || nne.args[1] !== name) return 0;
  if (nne.args[0] === '\\__file_full_name_auxii:nn') return firstIsExact(r.asked, r.found) ? 1 : 0;
  if (nne.args[0] !== '\\__file_ext_check:nnnn') return 0;
  const p = r.prev;
  const second =
    r.asked.endsWith('.tex') &&
    p.seq === r.seq - 1 &&
    p.verdict === 1 &&
    p.commands === r.commands &&
    p.asked + '.tex' === r.asked &&
    p.found === r.found;
  return second ? 2 : 0;
}

/**
 * The kernel a rule-1 request shows (its frames, the readers' meanings, the Lua functions), for
 * KNOWN_KERNELS: what a run of a LaTeX document with `\input{name}` reports when the table does
 * not know its format yet. Null if the request is not shaped as rule 1 expects.
 */
export function kernelOf(r: SizeRequest, from: string): SizeKernel | null {
  const [ne, aux, nne] = r.frames;
  if (ne?.name !== 'exp_args:Ne' || aux?.name !== '__file_full_name_aux:n' || nne?.name !== 'exp_args:Nne') return null;
  if (nne.args[0] !== '\\__file_full_name_auxii:nn') return null;
  const named: Record<string, string> = {};
  for (const n of SIZE_READERS) {
    const h = r.named.get(n);
    if (!h) return null;
    named[n] = h;
  }
  return { from, frames: { ne: ne.hash, aux: aux.hash, nne: nne.hash }, named, ...(r.lua ? { lua: r.lua } : {}) };
}

/** `found` as an absolute path: kpathsea's answer may be relative to the working directory. */
export function absolutePath(found: string, cwd: string): string {
  const parts: string[] = [];
  for (const s of (found.startsWith('/') ? found : cwd + '/' + found).split('/')) {
    if (s === '' || s === '.') continue;
    if (s === '..') parts.pop();
    else parts.push(s);
  }
  return '/' + parts.join('/');
}
