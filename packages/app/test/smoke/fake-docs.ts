/**
 * A made-up TeX Live root with documentation, for the package documentation test and the help's
 * pictures (main/package-docs.ts, through TEXFORGE_DOC_TREE): a tlpdb fragment, a doc folder with
 * a two-page manual of the made-up package `demounits`, a second PDF and a README, and a package
 * `demoextras` whose documentation the database lists but which is not there.
 */

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

type Line = { size: number; text: string; bold?: boolean; gap?: number };

const esc = (s: string): string => s.replace(/[\\()]/g, (c) => `\\${c}`);

/** A small PDF: A4 pages of Helvetica lines, top to bottom. */
export function fakePdf(pages: Line[][]): Buffer {
  const objects: string[] = [];
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
  objects[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>';
  const kids: number[] = [];
  pages.forEach((lines, i) => {
    const page = 5 + i * 2;
    const content = page + 1;
    kids.push(page);
    let y = 770;
    const ops = lines.map((l) => {
      y -= l.gap ?? l.size * 1.5;
      return `BT /${l.bold ? 'F2' : 'F1'} ${l.size} Tf 72 ${y} Td (${esc(l.text)}) Tj ET`;
    });
    ops.push(`BT /F1 9 Tf 290 40 Td (${i + 1}) Tj ET`);
    const stream = ops.join('\n');
    objects[page] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${content} 0 R >>`;
    objects[content] = `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`;
  });
  objects[2] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (let n = 1; n < objects.length; n++) {
    offsets[n] = Buffer.byteLength(out, 'latin1');
    out += `${n} 0 obj\n${objects[n]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let n = 1; n < objects.length; n++) out += `${String(offsets[n]).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

const MANUAL: Line[][] = [
  [
    { size: 22, text: 'The demounits package', bold: true, gap: 40 },
    { size: 12, text: 'Quantities and units, typeset consistently', gap: 26 },
    { size: 10, text: "Version 1.0 (a made-up package for TeXforge's tests)", gap: 40 },
    { size: 14, text: '1  Introduction', bold: true, gap: 36 },
    { size: 10.5, text: 'demounits prints a number and its unit with the right space between them,' },
    { size: 10.5, text: 'upright units in text and in mathematics, and the same rounding everywhere.' },
    { size: 10.5, text: 'Load it in the preamble:' },
    { size: 10.5, text: '    \\usepackage{demounits}', gap: 22 },
    { size: 14, text: '2  Usage', bold: true, gap: 36 },
    { size: 10.5, text: '\\quantity{3.5}{metre}  gives 3.5 m;  \\quantity{300}{kelvin}  gives 300 K.' },
    { size: 10.5, text: 'Options: round-digits = <n>, unit-spacing = thin | normal, per-mode = slash.' },
    { size: 10.5, text: 'Units may be combined: \\quantity{9.81}{metre per second squared}.' },
    { size: 14, text: '3  Options', bold: true, gap: 36 },
    { size: 10.5, text: 'Every option may be given when loading the package or with \\unitsetup{...}.' },
  ],
  [
    { size: 14, text: '4  Reference', bold: true, gap: 36 },
    { size: 10.5, text: '\\quantity[options]{number}{unit}     a number and its unit' },
    { size: 10.5, text: '\\unit[options]{unit}                 a unit alone' },
    { size: 10.5, text: '\\unitsetup{options}                  options from here on' },
    { size: 14, text: '5  History', bold: true, gap: 36 },
    { size: 10.5, text: '1.0  First version.' },
  ],
];

export const DOC_PACKAGE = 'demounits';
export const MISSING_PACKAGE = 'demoextras';

/** Writes the made-up TeX Live root under `dir`; returns its path (for TEXFORGE_DOC_TREE). */
export async function makeDocTree(dir: string): Promise<string> {
  const root = path.join(dir, 'texlive-docs');
  const doc = path.join(root, 'texmf-dist', 'doc', 'latex', DOC_PACKAGE);
  await mkdir(doc, { recursive: true });
  await mkdir(path.join(root, 'tlpkg'), { recursive: true });
  await writeFile(path.join(doc, `${DOC_PACKAGE}.pdf`), fakePdf(MANUAL));
  await writeFile(path.join(doc, `${DOC_PACKAGE}-code.pdf`), fakePdf([[{ size: 16, text: 'demounits: the implementation', bold: true, gap: 40 }, { size: 10.5, text: 'The code, documented.' }]]));
  await writeFile(path.join(doc, 'README.md'), '# demounits\n\nQuantities and units, typeset consistently (a made-up package).\n\nRead demounits.pdf for the manual.\n');
  await writeFile(
    path.join(root, 'tlpkg', 'texlive.tlpdb'),
    [
      'name 00texlive.installation',
      'category TLCore',
      'depend opt_install_docfiles:1',
      '',
      `name ${DOC_PACKAGE}`,
      'category Package',
      'docfiles size=3',
      ` texmf-dist/doc/latex/${DOC_PACKAGE}/README.md details="Readme"`,
      ` texmf-dist/doc/latex/${DOC_PACKAGE}/${DOC_PACKAGE}-code.pdf details="The implementation"`,
      ` texmf-dist/doc/latex/${DOC_PACKAGE}/${DOC_PACKAGE}.pdf details="Package documentation" language="en"`,
      'runfiles size=1',
      ` texmf-dist/tex/latex/${DOC_PACKAGE}/${DOC_PACKAGE}.sty`,
      '',
      `name ${MISSING_PACKAGE}`,
      'category Package',
      'docfiles size=1',
      ` texmf-dist/doc/latex/${MISSING_PACKAGE}/${MISSING_PACKAGE}.pdf details="Package documentation"`,
      'runfiles size=1',
      ` texmf-dist/tex/latex/${MISSING_PACKAGE}/${MISSING_PACKAGE}.sty`,
      '',
    ].join('\n'),
  );
  return root;
}
