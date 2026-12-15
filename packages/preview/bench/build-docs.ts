/**
 * Builds M7a's test documents with the native TeX Live into packages/preview/build/.
 *
 *   node packages/preview/bench/build-docs.ts [--force]
 *
 * Each document in bench/docs/ is built twice by pdflatex (for its table of contents and
 * references), once as itself (<doc>.pdf) and once as the variant (<doc>-v.pdf), in which
 * \edit{...} typesets its argument: the keystroke case of the benchmark.
 *
 * Node-only; not part of the browser-side code.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const DOCS_DIR = join(here, 'docs');
export const BUILD_DIR = join(here, '..', 'build');
const TEXBIN = '/Library/TeX/texbin';

/** The documents, in the order the benchmark reports them. */
export const DOCUMENTS = ['text', 'math', 'tikz', 'rotate'] as const;
export type DocName = (typeof DOCUMENTS)[number];
/** Documents that have a variant build (a small edit on one page). */
export const VARIANTS: readonly DocName[] = ['text', 'math', 'tikz'];

function texbin(tool: string): string {
  const p = join(TEXBIN, tool);
  return existsSync(p) ? p : tool;
}

/** tf-full.map: the installed pdftex.map with every font file embedded whole ("<<"). */
function writeFullMap(): void {
  const out = join(BUILD_DIR, 'tf-full.map');
  if (existsSync(out)) return;
  const src = execFileSync(texbin('kpsewhich'), ['pdftex.map'], { encoding: 'utf8' }).trim();
  const text = readFileSync(src, 'latin1');
  // "<cmr10.pfb" or "<[foo.pfb" becomes "<<cmr10.pfb"; encodings ("<lm-ec.enc") are untouched.
  const full = text.replace(/(^|\s)<\[?([^\s<]+\.(?:pfb|pfa|ttf|otf))/gim, '$1<<$2');
  writeFileSync(out, full, 'latin1');
}

function pdflatex(job: string, input: string): void {
  const env = { ...process.env, TEXINPUTS: `${DOCS_DIR}:`, SOURCE_DATE_EPOCH: '1765584000', FORCE_SOURCE_DATE: '1' };
  for (let pass = 0; pass < 2; pass++) {
    try {
      execFileSync(
        texbin('pdflatex'),
        ['-interaction=nonstopmode', '-halt-on-error', `-jobname=${job}`, input],
        { cwd: BUILD_DIR, env, stdio: 'pipe', timeout: 120_000 },
      );
    } catch (e) {
      const log = existsSync(join(BUILD_DIR, `${job}.log`)) ? readFileSync(join(BUILD_DIR, `${job}.log`), 'utf8') : '';
      throw new Error(`pdflatex failed for ${job}:\n${log.slice(-3000)}`, { cause: e });
    }
  }
}

function upToDate(pdf: string, sources: string[]): boolean {
  if (!existsSync(pdf)) return false;
  const t = statSync(pdf).mtimeMs;
  return sources.every((s) => statSync(s).mtimeMs < t);
}

/** Builds whatever is missing or older than its sources. Returns the paths of the PDFs. */
export function buildDocs(force = false): Record<string, string> {
  mkdirSync(BUILD_DIR, { recursive: true });
  writeFullMap();
  const setup = join(DOCS_DIR, 'tf-setup.tex');
  const out: Record<string, string> = {};
  for (const doc of DOCUMENTS) {
    const src = join(DOCS_DIR, `${doc}.tex`);
    const pdf = join(BUILD_DIR, `${doc}.pdf`);
    if (force || !upToDate(pdf, [src, setup])) pdflatex(doc, `${doc}.tex`);
    out[doc] = pdf;
    if (VARIANTS.includes(doc)) {
      const vpdf = join(BUILD_DIR, `${doc}-v.pdf`);
      if (force || !upToDate(vpdf, [src, setup])) pdflatex(`${doc}-v`, `\\def\\tfvariant{}\\input{${doc}.tex}`);
      out[`${doc}-v`] = vpdf;
    }
  }
  return out;
}

export function readDoc(name: string): Uint8Array {
  return new Uint8Array(readFileSync(join(BUILD_DIR, `${name}.pdf`)));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const t0 = performance.now();
  const pdfs = buildDocs(process.argv.includes('--force'));
  for (const [name, path] of Object.entries(pdfs)) console.log(`${name.padEnd(8)} ${statSync(path).size.toString().padStart(9)} bytes  ${path}`);
  console.log(`(${Math.round(performance.now() - t0)} ms)`);
}
