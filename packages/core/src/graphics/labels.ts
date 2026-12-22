/**
 * MetaPost's labels typeset by TeX (`btex … etex`, `verbatimtex … etex`, `maketext`, and what
 * uses them: `TEX`, `textext`-like macros): as mp-tikz-wasm does it (its docs/05), with TeXforge's
 * own engine instead of a program.
 *
 * mplib asks for each label as it meets it (`make_text`), and must be answered at once. So a job
 * answers from the labels typeset already and records the rest (`LabelEvent`, protocol.ts); the
 * session then typesets those in one TeX run, as MetaPost's `mpto` would write them (one shipped
 * page per label, `verbatimtex` material where it stood), turns the DVI into MetaPost pictures with
 * dvitomp (inside mplib, worker.ts), and runs the job again. A label is known by its text and the
 * `verbatimtex` material before it (`labelKey`).
 *
 * The TeX run is pdfTeX writing DVI: LaTeX when the `verbatimtex` material has `\documentclass`
 * (or a first line `%&latex`), else plain TeX. No program runs: `makempx` is never called.
 */
import { createHash } from 'node:crypto';
import type { LabelEvent } from './protocol.ts';

/** A label's key: its text and the verbatimtex material before it. */
export function labelKey(verbatim: readonly string[], text: string): string {
  return createHash('sha1').update(JSON.stringify([verbatim, text])).digest('hex').slice(0, 20);
}

/** mpto's prologue (MetaPost 2.11, mpxout.w): each label one page, its height and depth kept by a rule. */
const PROLOGUE = String.raw`\gdef\mpxshipout{\shipout\hbox\bgroup
  \setbox0=\hbox\bgroup}%
\gdef\stopmpxshipout{\egroup  \dimen0=\ht0 \advance\dimen0\dp0
  \dimen1=\ht0 \dimen2=\dp0
  \setbox0=\hbox\bgroup
    \box0
    \ifnum\dimen0>0 \vrule width1sp height\dimen1 depth\dimen2
    \else \vrule width1sp height1sp depth0sp\relax
    \fi\egroup
  \ht0=0pt \dp0=0pt \box0 \egroup}%
`;

export interface LabelJob {
  /** The TeX file. */
  tex: string;
  /** LaTeX (pdfLaTeX's format) or plain TeX. */
  latex: boolean;
  /** The labels it typesets, one page each, in order. */
  keys: string[];
  texts: string[];
}

/** The TeX run for the labels a job could not answer, or null when it answered them all. */
export function labelJob(events: readonly LabelEvent[]): LabelJob | null {
  const keys: string[] = [];
  const texts: string[] = [];
  const seen = new Set<string>();
  let body = '';
  let verbatim = '';
  for (const e of events) {
    if ('verbatim' in e) {
      body += e.verbatim + '\n';
      verbatim += e.verbatim + '\n';
    } else if (e.missing && !seen.has(e.key)) {
      seen.add(e.key);
      keys.push(e.key);
      texts.push(e.text);
      body += `\\mpxshipout%\n${e.text}\n\\stopmpxshipout\n`;
    }
  }
  if (keys.length === 0) return null;
  const latex = /\\documentclass\b/.test(verbatim) || /^%&latex\b/.test(verbatim);
  // \pdfoutput=0: pdfTeX writes DVI, which dvitomp reads; \end{document} ends plain TeX too (\end)
  return { tex: `\\pdfoutput=0\\relax\n${PROLOGUE}${body}\\end{document}\n`, latex, keys, texts };
}

/** dvitomp's output split into one picture per page (each a MetaPost primary). */
export function splitMpx(mpx: string): string[] {
  const lines = mpx.split(/\r?\n/);
  if (lines[0]?.startsWith('%')) lines.shift();
  const out: string[] = [];
  let cur: string[] = [];
  for (const l of lines) {
    if (l === 'mpxbreak') {
      out.push(cur.join(' '));
      cur = [];
    } else if (l !== '') cur.push(l);
  }
  return out;
}
