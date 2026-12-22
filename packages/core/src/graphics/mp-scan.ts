/**
 * Where a MetaPost file's figures are (`beginfig` to `endfig`), and a Metafont file's characters
 * (`beginchar` to `endchar`), read from the text, comments and strings left out: for the preview's
 * forward and inverse search (the figure the cursor is in, the line a figure starts on). The n-th
 * `beginfig` of the file is taken to draw the n-th figure, which holds unless figures are made in a
 * loop or a macro; a character is matched by its code where `beginchar` gives it plainly.
 */

export interface FigureSpan {
  /** Byte offsets of `beginfig` and of the end of `endfig`'s line (or of the file). */
  from: number;
  to: number;
  /** The line of `beginfig`, from 1. */
  line: number;
}

/** The figures of a MetaPost file given as its bytes (UTF-8; offsets are bytes). */
export function figureSpans(bytes: Uint8Array): FigureSpan[] {
  return blockSpans(bytes, 'beginfig', 'endfig', true);
}

export interface CharSpan extends FigureSpan {
  /** The code `beginchar` gives, when it is a string, a number, `oct"…"` or `hex"…"`; else null. */
  code: number | null;
}

/** The characters of a Metafont file given as its bytes. */
export function charSpans(bytes: Uint8Array): CharSpan[] {
  const text = new TextDecoder('latin1').decode(bytes);
  return blockSpans(bytes, 'beginchar', 'endchar', false).map((s) => ({ ...s, code: charCodeAt(text, s.from + 'beginchar'.length) }));
}

/** The code of `beginchar("A", …)`, `beginchar(65, …)`, `beginchar(oct"101", …)` from `at`, or null. */
function charCodeAt(text: string, at: number): number | null {
  const m = /^\s*\(\s*(?:"([^"\n]*)"|(\d+(?:\.\d*)?)|oct\s*"([0-7]+)"|hex\s*"([0-9A-Fa-f]+)")\s*,/.exec(text.slice(at, at + 80));
  if (!m) return null;
  const v = m[1] !== undefined ? (m[1].length > 0 ? m[1].charCodeAt(0) : null) : m[2] !== undefined ? Math.round(Number(m[2])) : m[3] !== undefined ? parseInt(m[3], 8) : parseInt(m[4]!, 16);
  return v === null || !Number.isFinite(v) ? null : ((v % 256) + 256) % 256;
}

/**
 * Each GF character's place in the file: the first span not taken with its code, else the next one
 * whose code is not known, in order; null for a character made elsewhere (a file it inputs).
 */
export function spansOfChars(codes: readonly number[], spans: readonly CharSpan[]): Array<CharSpan | null> {
  const taken = new Set<number>();
  let next = 0;
  return codes.map((code) => {
    let k = spans.findIndex((s, i) => !taken.has(i) && s.code === code);
    if (k < 0) {
      while (next < spans.length && (taken.has(next) || spans[next]!.code !== null)) next++;
      k = next < spans.length ? next : -1;
    }
    if (k < 0) return null;
    taken.add(k);
    return spans[k]!;
  });
}

function blockSpans(bytes: Uint8Array, opener: string, closer: string, tex: boolean): FigureSpan[] {
  // one character per byte, so that offsets are bytes
  const text = new TextDecoder('latin1').decode(bytes);
  const out: FigureSpan[] = [];
  let open: { from: number; line: number } | null = null;
  let line = 1;
  let i = 0;
  const n = text.length;
  const word = /[A-Za-z_]+/y;
  while (i < n) {
    const c = text[i]!;
    if (c === '\n') {
      line++;
      i++;
    } else if (c === '%') {
      while (i < n && text[i] !== '\n') i++;
    } else if (c === '"') {
      i++;
      while (i < n && text[i] !== '"' && text[i] !== '\n') i++;
      i++;
    } else if (/[A-Za-z_]/.test(c)) {
      word.lastIndex = i;
      const w = word.exec(text)![0];
      if (w === opener) {
        if (open) out.push({ from: open.from, to: i, line: open.line });
        open = { from: i, line };
      } else if (w === closer && open) {
        let e = i + w.length;
        while (e < n && text[e] !== '\n') e++;
        out.push({ from: open.from, to: e, line: open.line });
        open = null;
      } else if (tex && (w === 'btex' || w === 'verbatimtex') && i + w.length < n) {
        // TeX material up to etex: not MetaPost's words
        const end = text.indexOf('etex', i + w.length);
        const stop = end < 0 ? n : end + 4;
        for (let k = i; k < stop; k++) if (text[k] === '\n') line++;
        i = stop;
        continue;
      }
      i += w.length;
    } else i++;
  }
  if (open) out.push({ from: open.from, to: n, line: open.line });
  return out;
}
