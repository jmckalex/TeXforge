/**
 * A generated multi-file book: main.tex \include's chapters/chNN.tex. Sections, labels, \ref and
 * \pageref across chapters (forward and backward), footnotes, lists, inline maths and a table of
 * contents. Deterministic in its seed.
 *
 * corpus/book-300 had not landed when M4 was built (corpus/lib/book300.ts still throws), so the
 * 300-page book of the M4 gate is generated here: `bookFiles({ chapters: 20, paragraphs: 76 })` is
 * about 300 pages.
 *
 *   node packages/core/test/oracle/fixtures/book.ts <dir> [chapters] [paragraphs] [seed]
 */
import fs from 'node:fs';
import path from 'node:path';
import { Prng } from '../../../src/conductor/oracle/fuzz.ts';

const WORDS = (
  'the of and a to in is that it was for on are as with his they at be this from have or by one had not but what all were when we there can an your which their said if do will each about how up out them then she many some so these would other into has more her two like him see time could no make than first been its who now people my made over did down only way find use may water long little very after words called just where most know get through back much before go good new write our used me man too any day same right look think also around another came come work three word must because does part even place well such here take why things help put years different away again off went old number great tell men say small every found still between name should home big give air line set own under read last never us left end along while might next sound below saw something thought both few those always looked show large often together asked house world going want school important until form food keep children feet land side without boy once animal life enough took sometimes four head above kind began almost live page got earth need far hand high year mother light parts country father let night following picture being study second eyes soon times story boys since white days ever paper hard near sentence better best across during today others however sure means knew try told young miles sun ways thing whole hear example heard several change answer room sea against top turned learn point city play toward five using himself usually money seen car morning given order upon rule press compositor type stick galley proof margin measure leading kerning ligature hyphen justification glue penalty badness demerit paragraph'
).split(' ');

export interface BookOptions {
  chapters: number;
  paragraphs: number;
  seed?: number;
}

export function bookFiles(o: BookOptions): Map<string, string> {
  const rng = new Prng(o.seed ?? 300);
  const files = new Map<string, string>();
  const labels: string[][] = [];
  const sectionsPer = 5;
  for (let c = 0; c < o.chapters; c++) {
    labels.push([`ch:${c + 1}`]);
    for (let s = 0; s < sectionsPer; s++) labels[c]!.push(`sec:${c + 1}.${s + 1}`);
  }
  const word = () => WORDS[Math.floor(rng.next() * WORDS.length)]!;
  const sentence = (refs: boolean, c: number): string => {
    const n = rng.int(8, 20);
    const ws: string[] = [];
    for (let i = 0; i < n; i++) ws.push(word());
    ws[0] = ws[0]![0]!.toUpperCase() + ws[0]!.slice(1);
    let s = ws.join(' ');
    if (refs && rng.chance(0.08)) {
      const tc = rng.int(0, o.chapters - 1);
      const l = rng.pick(labels[tc]!);
      s += rng.chance(0.5) ? `, as Section~\\ref{${l}} shows` : ` (see page~\\pageref{${l}})`;
    }
    if (rng.chance(0.04)) s += `\\footnote{${word()} ${word()} ${word()} ${word()}.}`;
    if (rng.chance(0.04)) s += ` $x_{${c}}^2 + y^2 = z^2$`;
    if (rng.chance(0.05)) s = s.replace(/ (\w+) /, ' \\emph{$1} ');
    return s + '.';
  };
  const paragraph = (c: number): string => {
    const lines: string[] = [];
    let line = '';
    const n = rng.int(4, 7);
    for (let i = 0; i < n; i++) {
      for (const w of sentence(true, c).split(' ')) {
        if (line.length + w.length + 1 > 72) {
          lines.push(line);
          line = w;
        } else line = line ? `${line} ${w}` : w;
      }
    }
    if (line) lines.push(line);
    return lines.join('\n');
  };
  const includes: string[] = [];
  for (let c = 0; c < o.chapters; c++) {
    const name = `chapters/ch${String(c + 1).padStart(2, '0')}`;
    includes.push(`\\include{${name}}`);
    const out: string[] = [`\\chapter{Chapter ${c + 1}: ${word()} and ${word()}}`, `\\label{ch:${c + 1}}`, ''];
    for (let p = 0; p < o.paragraphs; p++) {
      const s = Math.floor((p * sectionsPer) / o.paragraphs);
      const prev = p === 0 ? -1 : Math.floor(((p - 1) * sectionsPer) / o.paragraphs);
      if (s !== prev) {
        out.push(`\\section{The ${word()} of ${word()}}`, `\\label{sec:${c + 1}.${s + 1}}`, '');
      }
      out.push(paragraph(c), '');
      if (rng.chance(0.05)) out.push('\\begin{itemize}', `  \\item ${sentence(false, c)}`, `  \\item ${sentence(false, c)}`, '\\end{itemize}', '');
    }
    files.set(`${name}.tex`, out.join('\n'));
  }
  files.set(
    'main.tex',
    [
      '\\documentclass[11pt]{report}',
      '\\usepackage[T1]{fontenc}',
      '\\usepackage{lmodern}',
      '',
      '\\title{A Generated Book}',
      '\\author{TeXforge test fixtures}',
      '\\date{}',
      '',
      '\\begin{document}',
      '',
      '\\maketitle',
      '\\tableofcontents',
      '',
      ...includes,
      '',
      '\\end{document}',
      '',
    ].join('\n'),
  );
  return files;
}

export function writeBook(dir: string, o: BookOptions): void {
  for (const [rel, text] of bookFiles(o)) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [dir, chapters, paragraphs, seed] = process.argv.slice(2);
  writeBook(path.resolve(dir!), { chapters: Number(chapters ?? 20), paragraphs: Number(paragraphs ?? 76), seed: Number(seed ?? 300) });
}
