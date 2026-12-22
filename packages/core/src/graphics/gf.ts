/**
 * Metafont's GF files read (The METAFONTbook, appendix G; GFtype's documentation): each character's
 * pixels as black runs, and the specials proof mode writes before it, which GFtoDVI turns into a
 * proof sheet: titles (`title The letter A`), labels (`makelabel`: " 0" … " 8" and the label, then
 * the point's x and y as numspecials) and rules (`proofrule`, and endchar's box: "rule", then x1, y1,
 * x2, y2). Coordinates are pixels, y upwards, the character's reference point at 0, 0; pixel (m, n)
 * is the square from (m, n) to (m + 1, n + 1).
 */

export interface GfLabel {
  text: string;
  /** Where the label goes from its point: 0 automatic, 1 top, 2 left, 3 right, 4 bottom. */
  place: 0 | 1 | 2 | 3 | 4;
  /** The point is marked with a dot. */
  dot: boolean;
  x: number;
  y: number;
}

export interface GfChar {
  /** The character code (charcode mod 256). */
  code: number;
  titles: string[];
  labels: GfLabel[];
  rules: Array<[number, number, number, number]>;
  /** The box of its pixels: columns minM … maxM, rows minN … maxN (empty when maxM < minM). */
  minM: number;
  maxM: number;
  minN: number;
  maxN: number;
  /** Black runs: row n, columns from m0 to m1 (exclusive). */
  runs: Array<[number, number, number]>;
  /** The escapement in pixels (char_loc's dx), when the postamble gives it. */
  dx: number | null;
}

export interface GfFont {
  chars: GfChar[];
  /** The design size in points (128 when the file set none). */
  designSize: number;
  /** Pixels per point, across and up. */
  hppp: number;
  vppp: number;
}

/** A GF file's characters, or null when it is not one. Never throws. */
export function parseGf(bytes: Uint8Array): GfFont | null {
  try {
    return parse(bytes);
  } catch {
    return null;
  }
}

function parse(b: Uint8Array): GfFont | null {
  if (b.length < 3 || b[0] !== 247 || b[1] !== 131) return null;
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let i = 0;
  const u = (n: number): number => {
    let v = 0;
    for (let k = 0; k < n; k++) v = v * 256 + b[i++]!;
    if (i > b.length) throw new Error('truncated');
    return v;
  };
  const s4 = (): number => {
    const v = view.getInt32(i);
    i += 4;
    return v;
  };
  const latin1 = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  i = 2;
  i += u(1); // the comment

  const chars: GfChar[] = [];
  let titles: string[] = [];
  let labels: GfLabel[] = [];
  let rules: Array<[number, number, number, number]> = [];
  /** The special waiting for its numbers, and the numbers so far. */
  let pending: { kind: 'label'; text: string; place: GfLabel['place']; dot: boolean } | { kind: 'rule' } | null = null;
  let nums: number[] = [];
  let ch = null as GfChar | null;
  let m = 0;
  let n = 0;
  let black = false;
  let designSize = 128;
  let hppp = 1;
  let vppp = 1;
  const dx = new Map<number, number>();

  const special = (text: string) => {
    pending = null;
    nums = [];
    if (text.startsWith('title ')) titles.push(text.slice(6));
    else if (text === 'rule') pending = { kind: 'rule' };
    else if (/^ [0-8/]/.test(text)) {
      const c = text[1]!;
      const k = c === '/' ? 0 : Number(c);
      pending = { kind: 'label', text: text.slice(2), place: (k > 4 ? k - 4 : k) as GfLabel['place'], dot: k <= 4 };
    }
  };
  const number = (v: number) => {
    if (!pending) return;
    nums.push(v);
    const p = pending as NonNullable<typeof pending>;
    if (p.kind === 'label' && nums.length === 2) {
      labels.push({ text: p.text, place: p.place, dot: p.dot, x: nums[0]!, y: nums[1]! });
      pending = null;
    } else if (p.kind === 'rule' && nums.length === 4) {
      rules.push([nums[0]!, nums[1]!, nums[2]!, nums[3]!]);
      pending = null;
    }
  };
  const paint = (d: number) => {
    if (!ch) return;
    if (black && d > 0) ch.runs.push([n, m, m + d]);
    m += d;
    black = !black;
  };
  const begin = (code: number, minM: number, maxM: number, minN: number, maxN: number) => {
    ch = { code: ((code % 256) + 256) % 256, titles, labels, rules, minM, maxM, minN, maxN, runs: [], dx: null };
    titles = [];
    labels = [];
    rules = [];
    pending = null;
    m = minM;
    n = maxN;
    black = false;
  };

  while (i < b.length) {
    const op = b[i++]!;
    if (op <= 63) paint(op);
    else if (op <= 66) paint(u(op - 63));
    else if (op === 67) {
      const c = s4();
      s4(); // the previous character's place
      const minM = s4();
      const maxM = s4();
      const minN = s4();
      const maxN = s4();
      begin(c, minM, maxM, minN, maxN);
    } else if (op === 68) {
      const c = u(1);
      const dm = u(1);
      const maxM = u(1);
      const dn = u(1);
      const maxN = u(1);
      begin(c, maxM - dm, maxM, maxN - dn, maxN);
    } else if (op === 69) {
      if (ch) chars.push(ch);
      ch = null;
    } else if (op === 70 || (op >= 71 && op <= 73)) {
      const d = op === 70 ? 0 : u(op - 70);
      if (ch) {
        n -= d + 1;
        m = ch.minM;
        black = false;
      }
    } else if (op >= 74 && op <= 238) {
      if (ch) {
        n -= 1;
        m = ch.minM + (op - 74);
        black = true;
      }
    } else if (op >= 239 && op <= 242) {
      const k = u(op - 238);
      const from = i;
      i += k;
      if (i > b.length) break;
      special(latin1(from, i));
    } else if (op === 243) number(s4() / 65536);
    else if (op === 244) continue;
    else if (op === 248) {
      s4(); // the last character's place
      designSize = s4() / 2 ** 20;
      s4(); // the checksum
      hppp = s4() / 65536;
      vppp = s4() / 65536;
      i += 16;
    } else if (op === 245) {
      const c = u(1);
      dx.set(c, s4() / 65536);
      i += 12;
    } else if (op === 246) {
      const c = u(1);
      dx.set(c, u(1));
      i += 8;
    } else if (op === 249) break;
    else return null;
  }
  for (const c of chars) c.dx = dx.get(c.code) ?? null;
  return { chars, designSize, hppp: hppp > 0 ? hppp : 1, vppp: vppp > 0 ? vppp : 1 };
}
