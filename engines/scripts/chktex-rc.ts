/**
 * chktex-rc.ts <chktexrc.in> <chktexrc> -- the global chktexrc made from ChkTeX's chktexrc.in, as
 * ChkTeX's MakeChkTeXRC.pl --chktexrc makes it (and TeX Live's texmf-dist/chktex/chktexrc is
 * made), without running that script from the downloaded source (build-chktex.sh):
 *
 *   - stop at a line `#### END`;
 *   - leave out every line beginning with three or more `#` (the LaTeX manual's lines);
 *   - replace the manual's markup in the rest (@verb@ ` and @endverb@ ', @emph@ and @endemph@ *,
 *     @ref@ a space, @endref@ nothing, @TeX@ @LaTeX@ @ChkTeX@ their names, @\\@ nothing, `\@` and
 *     the spaces after it one space, `@bf ` nothing, @&@ nothing), in that order.
 *
 * The input is ASCII (checked), so lines are compared and written as bytes.
 */
import fs from 'node:fs';

const [input, output] = process.argv.slice(2);
if (!input || !output) {
  console.error('usage: chktex-rc.ts <chktexrc.in> <chktexrc>');
  process.exit(2);
}
const text = fs.readFileSync(input, 'latin1');
if (/[^\t\n\r\x20-\x7e]/.test(text)) throw new Error(`${input} is not ASCII: the generator would have to know how MakeChkTeXRC.pl writes it`);
const out: string[] = [];
for (const line of text.split(/(?<=\n)/)) {
  const body = line.endsWith('\n') ? line.slice(0, -1) : line;
  if (body === '#### END') break;
  if (/^#{3,}/.test(line)) continue;
  out.push(
    line
      .replace(/@verb@/g, '`')
      .replace(/@endverb@/g, "'")
      .replace(/@emph@/g, '*')
      .replace(/@endemph@/g, '*')
      .replace(/@ref@/g, ' ')
      .replace(/@endref@/g, '')
      .replace(/@TeX@/g, 'TeX')
      .replace(/@LaTeX@/g, 'LaTeX')
      .replace(/@ChkTeX@/g, 'ChkTeX')
      .replace(/@\\{2}@/g, '')
      .replace(/\\@ */g, ' ')
      .replace(/@bf /g, '')
      .replace(/@&@/g, ''),
  );
}
fs.writeFileSync(output, out.join(''), 'latin1');
