/**
 * The bibliography's generated files, served through `resource` as object -6 (docs/03 "The
 * bibliography's files"): the `.aux` files, the `.bcf` and the `.bbl` of the generation in force,
 * the program they call for, and whether its `.bbl` is up to date. The application's
 * bibliography commands read the cited keys and the `.bbl` from it (Extract Cited References…,
 * Inline Bibliography): these files live in the session's generation, never on disk.
 *
 * Up to date (`current`) means: the session has settled in this epoch with nothing waiting, and
 * the rerun loop says the `.bbl` was written by the program's latest run from the inputs it has
 * now (`RerunLoop.outputState`). A `.bbl` kept from an earlier run because BibTeX could not find
 * its `.bib` this time, one read from the project folder that no run of TeXforge's made, or one
 * whose program has not run on the latest citations, is not.
 */
import type { BibliographyFiles } from '@texforge/protocol';
import type { Conductor } from '../conductor/conductor.ts';
import type { EngineHost } from '../host/engine-host.ts';

/** The `resource` number of the bibliography's files (below zero: never a PDF object). */
export const BIBLIOGRAPHY_FILES = -6;

const utf8 = new TextDecoder();

/** Bytes as a string of one character per byte (TextDecoder's 'latin1' is windows-1252, which is not that). */
function byteString(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return s;
}

/** `\@input{name}` lines of an aux file: the further aux files it reads (`\include`d files'). */
function auxInputs(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/^\\@input\{([^}\n]*)\}/gm)) out.push(m[1]!);
  return out;
}

/** A name relative to the project folder, as an engine path under /p, or null if it leaves it. */
function underProject(name: string): string | null {
  if (name.startsWith('/') || name.startsWith('~') || /^[A-Za-z]:/.test(name)) return null;
  const parts: string[] = [];
  for (const s of name.split(/[/\\]/)) {
    if (s === '' || s === '.') continue;
    if (s === '..') {
      if (parts.length === 0) return null;
      parts.pop();
    } else parts.push(s);
  }
  return parts.length ? `/p/${parts.join('/')}` : null;
}

/** The program a run's files call for, as the rerun loop's tools decide it. */
function programOf(auxTexts: readonly string[], hasBcf: boolean): BibliographyFiles['program'] {
  if (hasBcf) return 'biber';
  if (auxTexts.some((t) => /^\\csl@aux@style\s*\{/m.test(t))) return 'citeproc';
  if (auxTexts.some((t) => /^\\bibdata\{/m.test(t))) return 'bibtex';
  return null;
}

/** The bibliography's files and state, for the `resource` reply (object BIBLIOGRAPHY_FILES). */
export function bibliographyFiles(host: EngineHost | null, conductor: Conductor | null): BibliographyFiles {
  const epoch = conductor?.epoch ?? 0;
  if (!host || !conductor) return { epoch, settled: false, job: '', program: null, current: false, files: [] };
  const job = host.jobname;
  const gen = host.vfs.generation;
  const files: BibliographyFiles['files'] = [];
  const take = (path: string): Uint8Array | null => {
    const bytes = gen.get(path)?.bytes ?? null;
    if (bytes) files.push({ name: path.slice('/p/'.length), bytes: byteString(bytes) });
    return bytes;
  };
  // The job's .aux and those it \@inputs (BibTeX reads them so: bibtex.web §110 on), at most 20 deep.
  const auxTexts: string[] = [];
  const seen = new Set<string>();
  const visit = (path: string, depth: number): void => {
    if (seen.has(path) || depth > 20) return;
    seen.add(path);
    const bytes = take(path);
    if (!bytes) return;
    const text = utf8.decode(bytes);
    auxTexts.push(text);
    for (const name of auxInputs(text)) {
      const p = underProject(name);
      if (p) visit(p, depth + 1);
    }
  };
  visit(`/p/${job}.aux`, 0);
  const bcf = take(`/p/${job}.bcf`);
  const bbl = `/p/${job}.bbl`;
  take(bbl);
  const program = programOf(auxTexts, bcf !== null);
  const settled = conductor.phase === 'settled' && conductor.quiet;
  const state = settled && program ? host.host.rerun.outputState(bbl) : null;
  const current = state !== null && state.current && state.tool === program;
  return { epoch, settled, job, program, current, files };
}
