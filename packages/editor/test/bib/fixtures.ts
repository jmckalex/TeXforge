/** Made-up `.bib` files for the bib tests: a generator of varied, well-formed entries. */

const SURNAMES = ['Nash', 'Lewis', 'Skyrms', 'van Fraassen', 'G{\\"o}del', 'Turing', 'von Neumann', 'Morgenstern', 'Harsanyi', 'Selten', 'Łukasiewicz', 'Sm\\\'{i}th'];
const GIVEN = ['John F.', 'David', 'Brian', 'Bas C.', 'Kurt', 'Alan M.', 'John', 'Oskar', 'John C.', 'Reinhard', 'Jan', 'Anna'];
const WORDS = ['equilibrium', 'convention', 'evolution', 'signals', 'theory', 'games', 'computable', 'numbers', 'logic', 'scientific', 'image', 'behavior'];
const TYPES = ['article', 'book', 'incollection', 'inproceedings', 'misc', 'phdthesis'];

/**
 * A file of `n` entries, varied by `seed`: braces and quotes, macros, @string, comments, accents,
 * long values on several lines; `comments`: `%` lines inside some entries too.
 */
export function generatedBib(n: number, seed: number, comments = true): string {
  let s = seed;
  const rnd = (k: number): number => ((s = (s * 1103515245 + 12345) & 0x7fffffff) % k);
  let out = '% A made-up bibliography.\n\n@string{jgt = "Journal of Made-up Games"}\n\n';
  for (let i = 0; i < n; i++) {
    const a = rnd(SURNAMES.length);
    const b = rnd(SURNAMES.length);
    const type = TYPES[rnd(TYPES.length)];
    const title = `The ${WORDS[rnd(WORDS.length)]} of {${WORDS[rnd(WORDS.length)]}} and $x^${i % 9}$`;
    const quoted = rnd(5) === 0;
    const v = (x: string): string => (quoted ? `"${x}"` : `{${x}}`);
    out += `@${type}{key${i},\n`;
    out += `  author    = ${v(`${SURNAMES[a]}, ${GIVEN[a]} and ${GIVEN[b]} ${SURNAMES[b]}`)},\n`;
    out += `  title     = ${v(title)},\n`;
    if (rnd(3) === 0) out += '  journal   = jgt,\n';
    else out += `  journal   = ${v('Journal of Examples')},\n`;
    out += `  volume    = ${rnd(2) ? i % 90 : `{${i % 90}}`},\n`;
    out += `  pages     = {${i}--${i + 20}},\n`;
    out += `  year      = ${1950 + (i % 70)},\n`;
    if (rnd(4) === 0) out += '  month     = jan,\n';
    if (rnd(3) === 0) out += `  doi       = {10.1000/example.${i}},\n`;
    if (rnd(6) === 0 && comments) out += '% a field put aside:\n%  note = {aside},\n';
    if (rnd(2) === 0) out += '  abstract  = {Lorem ipsum dolor sit amet, consectetur adipiscing elit,\n               sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.},\n';
    out += '}\n\n';
    if (rnd(40) === 0) out += '% A comment between entries.\n\n';
  }
  return out;
}
