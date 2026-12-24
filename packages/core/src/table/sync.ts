/**
 * The table's SyncTeX, read back from the run (docs/25 §5.2): the `Input:` lines and the sheets of
 * the table's pages, renumbered from 1 in the order the pages were sent, for the window to read
 * with packages/tables `parseSynctex` (the cells' boxes, `alignmentsAt`, `matchShape`).
 *
 * Positions come back in sp from each page's top left corner. Engines differ in where SyncTeX's
 * origin is on a page shipped past the output routine (XeTeX's and DVI's an inch in, as their
 * `\hoffset` of −1in leaves it; LuaTeX records a vbox at its top, not its baseline): on the
 * table's own page, the first hbox is the table's box, whose top left corner is the page's, so
 * every record is moved by what puts it there. The paper's own pages (a longtable's) are as the
 * preview reads them: the header's offsets added.
 */

/** `<kind><tag>,<line>…:<x>,<y>`: a record with a position (boxes, glue, kerns, math, rules). */
const POSITIONED = /^([[(vhxkg$rf])([^:]*):(-?\d+),(-?\d+)(.*)$/;

/** The SyncTeX text for `pages` (the engine's 0-based indices: sheet n is page n − 1), and the input tag of `file`; null when the run wrote none of them. `own`: the pages are the table's own (its box), else the paper's. */
export function syncSheets(text: string | null, pages: readonly number[], file: string, own = true): { text: string; tag: number | null } | null {
  if (!text || pages.length === 0) return null;
  const inputs: string[] = [];
  let tag: number | null = null;
  const re = /^Input:(\d+):(.*)$/gm;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    inputs.push(m[0]);
    const p = m[2]!;
    if (tag === null && (p === file || p.endsWith(`/${file}`) || p.endsWith(`/./${file}`))) tag = Number(m[1]);
  }
  const header = (name: string): number => Number(new RegExp(`^${name}:(-?\\d+)$`, 'm').exec(text)?.[1] ?? 0);
  const xOffset = header('X Offset');
  const yOffset = header('Y Offset');
  const sheets: string[] = [];
  pages.forEach((index, i) => {
    const n = index + 1;
    const open = text.indexOf(`\n{${n}\n`);
    if (open < 0) return;
    const close = text.indexOf(`\n}${n}`, open);
    if (close < 0) return;
    const lines = text.slice(open + `\n{${n}\n`.length, close).split('\n');
    let dx = xOffset;
    let dy = yOffset;
    if (own) {
      // the table's box: the first hbox of the page
      const box = lines.map((l) => /^[(h][^:]*:(-?\d+),(-?\d+):(-?\d+),(-?\d+),(-?\d+)/.exec(l)).find((m) => m !== null);
      if (box) {
        dx = -Number(box[1]);
        dy = Number(box[4]) - Number(box[2]);
      }
    }
    const moved = dx === 0 && dy === 0 ? lines : lines.map((l) => {
      const m = POSITIONED.exec(l);
      return m ? `${m[1]}${m[2]}:${Number(m[3]) + dx},${Number(m[4]) + dy}${m[5]}` : l;
    });
    sheets.push(`{${i + 1}\n${moved.join('\n')}\n}${i + 1}`);
  });
  if (sheets.length === 0) return null;
  return { text: `${inputs.join('\n')}\n${sheets.join('\n')}\n`, tag };
}
