/**
 * The capture macros (docs/22 §1.3) as the picture session uses them: where the file is, the name
 * the session's VFS serves it under, the job's first line and the picture's marked text (both
 * packages/tikz's), and the file the macros write. The session knows nothing else of them: it passes
 * what they write on as bytes, and stops when their last record says a page follows (`PAGE`, the
 * picture's page is the next one shipped) or none will (`END`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { captureClosed, captureFile as tikzCaptureFile, markPicture, parsePicture, PICTURE_PACKAGES, prelude, TIKZ_LIBRARIES } from '@texforge/tikz';
import type { SessionResources } from '../host/resources.ts';
import { TIKZ_CAPTURE_FILE } from '../host/resources.ts';

/**
 * The name the picture session's VFS serves the macros under: a buffer of the session's own copy of
 * the project, never on disk, shadowing a project file of that name only in that copy.
 */
export const CAPTURE_MACROS_NAME = 'texforge-tfcapture.tex';

/** The file the macros write, beside the job's other outputs, in the session's overlay only. */
export const captureFile = (jobname: string): string => `/p/${tikzCaptureFile(jobname)}`;

/** In a beamer frame, where the macros write the frame's slide count at its end, once the capture is closed. */
export const slidesFile = (jobname: string): string => `/p/${jobname}.tfslides`;

/** `page`: the picture's page is the next one shipped; `end`: none will be; null: not yet closed. */
export const captureState = (bytes: Uint8Array): 'page' | 'end' | null => captureClosed(bytes);

/** The macro file's bytes from the resources (`tikzDir`), or null when there are none. */
export function captureMacros(resources: SessionResources): Uint8Array | null {
  if (!resources.tikzDir) return null;
  try {
    return new Uint8Array(fs.readFileSync(path.join(resources.tikzDir, TIKZ_CAPTURE_FILE)));
  } catch {
    return null;
  }
}

/**
 * The definition of `\tfthis`, which reads the macros where the marked picture is, as stage 1 wrote
 * it to go before the main file's first character, with no line break (no line moves). The session
 * puts it before the picture (`defineHere`), or there with `defineAtTop` (as stage 2 did).
 */
export const firstLine = (): string => prelude(CAPTURE_MACROS_NAME);

/**
 * What goes before the main file's first character, with no line break, when the picture needs TikZ
 * libraries the paper's preamble does not load (packages/tikz `librariesNeeded`, of a fixed list):
 * loaded at `\begin{document}`. Before Apply adds them to the preamble, a picture the window's tools
 * wrote for is typeset with them. (In the body, where the picture is, some cannot be loaded:
 * arrows.meta's code wants horizontal mode.) Empty when there are none: the job is then the paper's
 * up to the picture, and the paper's checkpoints serve; with some, it differs from the first line.
 */
export function librariesLine(libraries: readonly string[]): string {
  const ok = libraries.filter((l) => TIKZ_LIBRARIES.includes(l));
  return ok.length > 0 ? `\\AtBeginDocument{\\ifdefined\\usetikzlibrary\\usetikzlibrary{${ok.join(',')}}\\fi}` : '';
}

/**
 * The characters a package is read with at their catcodes as at the job's start, when it is loaded
 * at `\begin{document}` (`packagesLine`): babel's shorthands have made some active by then
 * (`;` `:` `!` `?` in French, `"` in German, `<` `>` in Spanish, `=` in Turkish), and tikz-cd's and
 * pgf's files read them as other characters.
 */
const PACKAGE_CATCODES: ReadonlyArray<readonly [number, number]> = [
  [33, 12], // !
  [34, 12], // "
  [39, 12], // '
  [44, 12], // ,
  [45, 12], // -
  [46, 12], // .
  [58, 12], // :
  [59, 12], // ;
  [60, 12], // <
  [61, 12], // =
  [62, 12], // >
  [63, 12], // ?
  [96, 12], // `
  [124, 12], // |
];

/**
 * What goes before the main file's first character, with no line break, when a new diagram needs
 * tikz-cd (or amssymb, a pullback's corner) and the paper does not load it (packages/tikz
 * `packagesNeeded`; docs/24 §5): loaded at `\begin{document}`, with the characters of
 * `PACKAGE_CATCODES` as at the job's start for the load and as they were after it, and TikZ's babel
 * library with babel (a label's quotes). Before Apply adds `\usepackage{tikz-cd}` to the preamble,
 * the diagram is typeset with it. Empty for none, or for names not in `PICTURE_PACKAGES`.
 */
export function packagesLine(packages: readonly string[]): string {
  const ok = PICTURE_PACKAGES.filter((p) => packages.includes(p));
  if (ok.length === 0) return '';
  const save = PACKAGE_CATCODES.map(([c]) => `\\catcode${c}=\\the\\catcode${c}\\relax`).join('');
  const set = PACKAGE_CATCODES.map(([c, v]) => `\\catcode${c}=${v}\\relax`).join('');
  const babel = ok.includes('tikz-cd') ? `\\expandafter\\ifx\\csname ver@babel.sty\\endcsname\\relax\\else\\usetikzlibrary{babel}\\fi` : '';
  return `\\AtBeginDocument{\\edef\\TFcdcatcodes{${save}}${set}\\RequirePackage{${ok.join(',')}}${babel}\\TFcdcatcodes}`;
}

/**
 * The characters `firstLine` holds outside control sequences, with their catcodes at the job's
 * start (LaTeX's): a document may have made one active by the picture (babel's shorthands make `:`
 * active in French, `=` in Turkish).
 */
const CATCODES: ReadonlyArray<readonly [number, number]> = [
  [58, 12], // :
  [61, 12], // =
  [45, 12], // -
  [96, 12], // `
  [46, 12], // .
  [95, 8], //  _
];

/**
 * The definition of `\tfthis` where the picture is (docs/22 §8 "Stage 7, as built"): stage 1's
 * first line, global, read in a group with those characters' catcodes as at the job's start. It
 * goes before the marked picture, so the job is the paper's up to the picture's first character and
 * the paper's own checkpoints before the picture serve the picture session (fork.ts).
 */
export const defineHere = (): string => `\\begingroup${CATCODES.map(([c, v]) => `\\catcode${c} ${v}\\relax`).join('')}\\global${firstLine()}\\endgroup`;

/**
 * The slide of a beamer frame the capture is of (docs/22 §8 "Stage 8b, as built"): the macros
 * compare `\tf@slide` with beamer's `\beamer@slideinframe` where the picture is typeset, once per
 * slide. Named through `\csname`, so whatever `@` is where the picture is read (a frame's body is
 * read as an argument, its catcodes fixed there).
 */
export const slideHere = (slide: number): string => `\\expandafter\\gdef\\csname tf@slide\\endcsname{${Math.trunc(slide)}}`;

/**
 * TeX shows every level of an error's context (LaTeX shows only the first and the file's line):
 * in a beamer frame that is not fragile, where an error is can be read only from the frame's body
 * as TeX shows it (core conductor/frame-lines.ts). Local to the frame's body.
 */
export const CONTEXT_LINES = '\\errorcontextlines=100\\relax ';

/**
 * The picture's text as the job reads it: the definition of `\tfthis` (`defineHere`; none with
 * `define: false`, when the job's first line has it), the slide asked for in a beamer frame
 * (`slideHere`; none: the first slide the picture is typeset on), the context shown whole in a
 * frame that is not fragile (`contextLines`, CONTEXT_LINES), TikZ's externalisation turned off for
 * it (it is typeset, not included), then `\tfthis` and the marks of packages/tikz
 * (`markPicture(parsePicture(text))`, which a client computes alike to tie the capture's records to
 * items). No line is added.
 */
export function markedPicture(text: string, o: { define?: boolean; slide?: number | null; contextLines?: boolean } = {}): string {
  const slide = o.slide ? slideHere(o.slide) : '';
  return `${o.define === false ? '' : defineHere()}${slide}${o.contextLines ? CONTEXT_LINES : ''}\\ifdefined\\tikzexternaldisable\\tikzexternaldisable\\fi${markPicture(parsePicture(text)).text}`;
}
