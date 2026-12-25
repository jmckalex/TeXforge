/** For tests only: tabulars made from parts at random (fast-check), with their rows and columns known. */
import fc from 'fast-check';

export const word = fc.stringMatching(/^[A-Za-z0-9.,$^_ -]{0,8}$/).map((x) => x.replace(/[$^_]/g, ''));
export const letter = fc.constantFrom('l', 'c', 'r', 'p{2cm}', 'm{1cm}', 'X', 'S', '>{\\bfseries}l', 'c<{\\,}');
export const between = fc.constantFrom('', '', '|', '@{}', '!{\\quad}', ' ');

export interface Made {
  text: string;
  rows: number;
  columns: number;
  spans: number;
}

/** A tabular made from parts, with its rows and columns known. */
export const tables: fc.Arbitrary<Made> = fc
  .record({
    cols: fc.array(fc.tuple(between, letter), { minLength: 1, maxLength: 5 }),
    edge: between,
    rows: fc.array(fc.array(fc.tuple(word, fc.boolean()), { minLength: 1, maxLength: 5 }), { minLength: 1, maxLength: 5 }),
    rules: fc.array(fc.constantFrom('', '\\hline', '\\midrule', '\\cline{1-1}', '\\addlinespace[2pt]', '% a note'), { minLength: 6, maxLength: 6 }),
    sep: fc.constantFrom(' & ', '&', ' &  ', '\t&\t'),
    end: fc.constantFrom(' \\\\', '\\\\', ' \\\\[2pt]', ' \\tabularnewline', ' \\\\*'),
    nl: fc.constantFrom('\n', '\n  ', ' '),
    lastEnd: fc.boolean(),
  })
  .map(({ cols, edge, rows, rules, sep, end, nl, lastEnd }) => {
    const n = cols.length;
    const spec = cols.map(([b, l]) => b + l).join('') + edge;
    let spans = 0;
    let lastEmpty = false;
    const lines = rows.map((cells, ri) => {
      const out: string[] = [];
      let k = 0;
      for (const [w, span] of cells) {
        if (k >= n) break;
        if (span && n - k >= 2) {
          out.push(`\\multicolumn{2}{c}{${w}}`);
          spans++;
          k += 2;
        } else {
          out.push(w);
          k++;
        }
      }
      // a last row with nothing in it and no row end is no row (TeX's \\end{tabular} begins with \\crcr)
      if (ri === rows.length - 1 && !lastEnd) lastEmpty = out.length === 1 && out[0]!.trim() === '';
      return out.join(sep) + (ri < rows.length - 1 || lastEnd ? end : '');
    });
    let body = '';
    lines.forEach((l, k) => {
      if (rules[k]) body += `${nl}${rules[k]}${rules[k]!.startsWith('%') ? '\n' : ''}`;
      body += `${nl}${l}`;
    });
    if (rules[5] && !rules[5].startsWith('%')) body += `${nl}${rules[5]}`;
    return { text: `\\begin{tabular}{${spec}}${body}\n\\end{tabular}`, rows: rows.length - (lastEmpty ? 1 : 0), columns: n, spans };
  });
