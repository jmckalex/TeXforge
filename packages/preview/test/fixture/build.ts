/**
 * Builds the viewer's fixture documents with the native TeX Live into packages/preview/build/fixture/:
 * `long.pdf` and its variants `long-v.pdf` and `long-grow.pdf` (see docs/long.tex), each with its
 * uncompressed SyncTeX file (`-synctex=-1`), for the fixture session's sync records and forward
 * and inverse search.
 *
 *   node packages/preview/test/fixture/build.ts [--force]
 *
 * The stock PDFs are made the way M7a's bench documents are (bench/build-docs.ts: no compression,
 * every font embedded whole), so that the splitter can stand in for the engine's hooks.
 *
 * Node-only.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUILD_DIR, buildDocs, DOCS_DIR } from '../../bench/build-docs.ts';

const here = dirname(fileURLToPath(import.meta.url));
export const FIXTURE_DOCS_DIR = join(here, 'docs');
export const FIXTURE_BUILD_DIR = join(BUILD_DIR, 'fixture');
const TEXBIN = '/Library/TeX/texbin';

/** Job name → the definition that selects the variant ('' for the document itself). */
export const LONG_JOBS: Record<string, string> = { long: '', 'long-v': '\\def\\tfvariant{}', 'long-grow': '\\def\\tfgrow{}', 'long-math': '\\def\\tfmath{}', 'long-mathfont': '\\def\\tfmathfont{}', 'long-tikz': '\\def\\tftikz{}' };

function pdflatex(job: string, input: string): void {
  const tool = existsSync(join(TEXBIN, 'pdflatex')) ? join(TEXBIN, 'pdflatex') : 'pdflatex';
  const env = { ...process.env, TEXINPUTS: `${FIXTURE_DOCS_DIR}:${DOCS_DIR}:`, SOURCE_DATE_EPOCH: '1765584000', FORCE_SOURCE_DATE: '1' };
  // Until the table of contents and the cross-references stop changing (a fresh build needs
  // three passes: the contents lengthen the first page and move everything after it).
  const aux = (): string => ['aux', 'toc', 'out'].map((e) => (existsSync(join(FIXTURE_BUILD_DIR, `${job}.${e}`)) ? readFileSync(join(FIXTURE_BUILD_DIR, `${job}.${e}`), 'latin1') : '')).join('\f');
  for (let pass = 0, before = aux(); pass < 5; pass++) {
    try {
      execFileSync(tool, ['-interaction=nonstopmode', '-halt-on-error', '-synctex=-1', `-jobname=${job}`, input], {
        cwd: FIXTURE_BUILD_DIR,
        env,
        stdio: 'pipe',
        timeout: 240_000,
      });
    } catch (e) {
      const logPath = join(FIXTURE_BUILD_DIR, `${job}.log`);
      const log = existsSync(logPath) ? readFileSync(logPath, 'latin1') : '';
      throw new Error(`pdflatex failed for ${job}:\n${log.slice(-3000)}`, { cause: e });
    }
    const after = aux();
    if (pass > 0 && after === before) break;
    before = after;
  }
}

/** Builds whatever is missing or older than its sources. Returns the job names built or found. */
export function buildFixtureDocs(force = false): string[] {
  buildDocs(); // M7a's documents, and the font map they share
  mkdirSync(FIXTURE_BUILD_DIR, { recursive: true });
  copyFileSync(join(BUILD_DIR, 'tf-full.map'), join(FIXTURE_BUILD_DIR, 'tf-full.map'));
  const sources = [join(FIXTURE_DOCS_DIR, 'long.tex'), join(DOCS_DIR, 'tf-setup.tex')];
  for (const [job, def] of Object.entries(LONG_JOBS)) {
    const pdf = join(FIXTURE_BUILD_DIR, `${job}.pdf`);
    const fresh = existsSync(pdf) && existsSync(join(FIXTURE_BUILD_DIR, `${job}.synctex`)) && sources.every((s) => statSync(s).mtimeMs < statSync(pdf).mtimeMs);
    if (force || !fresh) pdflatex(job, def ? `${def}\\input{long.tex}` : 'long.tex');
  }
  return Object.keys(LONG_JOBS);
}

export function fixturePath(job: string, ext: 'pdf' | 'synctex'): string {
  return join(FIXTURE_BUILD_DIR, `${job}.${ext}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const t0 = performance.now();
  for (const job of buildFixtureDocs(process.argv.includes('--force'))) {
    console.log(`${job.padEnd(10)} ${statSync(fixturePath(job, 'pdf')).size.toString().padStart(9)} bytes`);
  }
  console.log(`(${Math.round(performance.now() - t0)} ms)`);
}
