/**
 * Where the application-side speed measurements (handover/perf-app.md) keep things.
 *
 *   TEXFORGE_PERF_DIR   documents, user data, formats and results (default <tmpdir>/texforge-perf)
 *   TEXFORGE_PERF_APP   the app build to measure: a directory with package.json and out/
 *                       (default test/perf/out/app, made by test/perf/build.ts)
 */

import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PERF_SRC = path.dirname(fileURLToPath(import.meta.url));
export const APP_DIR = path.resolve(PERF_SRC, '../..');
export const REPO = path.resolve(APP_DIR, '../..');
export const PERF_DIR = process.env.TEXFORGE_PERF_DIR ?? path.join(os.tmpdir(), 'texforge-perf');
export const PERF_APP = process.env.TEXFORGE_PERF_APP ?? path.join(PERF_SRC, 'out', 'app');
export const DOCS_DIR = path.join(PERF_DIR, 'docs');
export const FORMATS_DIR = path.join(PERF_DIR, 'formats');

/** The documents, the file and the places typed in (a prose line at that fraction of the file). */
export type Place = [file: string, frac: number];
export const DOCS: Record<string, { main: string; places: Record<'25' | '50' | '90', Place>; openMs: number }> = {
  article: { main: 'main.tex', places: { '25': ['main.tex', 0.25], '50': ['main.tex', 0.5], '90': ['main.tex', 0.9] }, openMs: 300_000 },
  tikz: { main: 'main.tex', places: { '25': ['main.tex', 0.25], '50': ['main.tex', 0.5], '90': ['main.tex', 0.9] }, openMs: 600_000 },
  figures: { main: 'main.tex', places: { '25': ['main.tex', 0.25], '50': ['main.tex', 0.5], '90': ['main.tex', 0.9] }, openMs: 300_000 },
  book: { main: 'book.tex', places: { '25': ['chapters/ch04.tex', 0.1], '50': ['chapters/ch07.tex', 0.1], '90': ['chapters/ch11.tex', 0.8] }, openMs: 900_000 },
};

/** The last line of the shared machine's CPU log, if there is one (TF_CPU_LOG). */
export async function cpuLine(): Promise<string> {
  const file = process.env.TF_CPU_LOG;
  if (!file) return '';
  try {
    const { readFile } = await import('node:fs/promises');
    const t = (await readFile(file, 'utf8')).trim().split('\n');
    return t[t.length - 1] ?? '';
  } catch {
    return '';
  }
}
