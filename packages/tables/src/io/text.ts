/**
 * Bytes of a text file as text (docs/25 stage 9): UTF-8 with or without its byte order mark,
 * UTF-16 little- or big-endian by its mark (or, without one, by the zero bytes every other byte of
 * mostly-ASCII text has), and Windows-1252 when the bytes are not UTF-8. No Node: TextDecoder only
 * for UTF-8 and UTF-16, which every runtime has; Windows-1252 by a table of its own.
 */

export type Encoding = 'utf-8' | 'utf-8-bom' | 'utf-16le' | 'utf-16be' | 'windows-1252';

/** Windows-1252's 0x80–0x9F (the rest of its upper half is Latin-1's); undefined bytes stay as C1 controls. */
const CP1252_HIGH = [
  0x20ac, 0x81, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0x8d, 0x017d, 0x8f,
  0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x9d, 0x017e, 0x0178,
];

function windows1252(b: Uint8Array): string {
  const parts: string[] = [];
  const CHUNK = 8192;
  for (let at = 0; at < b.length; at += CHUNK) {
    const end = Math.min(b.length, at + CHUNK);
    const codes = new Array<number>(end - at);
    for (let i = at; i < end; i++) {
      const c = b[i]!;
      codes[i - at] = c >= 0x80 && c <= 0x9f ? CP1252_HIGH[c - 0x80]! : c;
    }
    parts.push(String.fromCharCode(...codes));
  }
  return parts.join('');
}

/** Whether bytes without a mark look like UTF-16 of mostly-ASCII text: zero bytes at most odd (LE) or even (BE) places. */
function zeroBytes(b: Uint8Array): 'utf-16le' | 'utf-16be' | null {
  const n = Math.min(b.length, 4096) & ~1;
  if (n < 4) return null;
  let odd = 0;
  let even = 0;
  for (let i = 0; i < n; i += 2) {
    if (b[i] === 0) even++;
    if (b[i + 1] === 0) odd++;
  }
  const pairs = n / 2;
  if (odd > pairs * 0.6 && even < pairs * 0.05) return 'utf-16le';
  if (even > pairs * 0.6 && odd < pairs * 0.05) return 'utf-16be';
  return null;
}

/** UTF-16 big-endian, by swapping each pair and reading little-endian (which every TextDecoder knows). */
function utf16be(b: Uint8Array): string {
  const n = b.length & ~1;
  const swapped = new Uint8Array(n);
  for (let i = 0; i < n; i += 2) {
    swapped[i] = b[i + 1]!;
    swapped[i + 1] = b[i]!;
  }
  return new TextDecoder('utf-16le').decode(swapped);
}

/** The text of a file's bytes, and the encoding it was read in. A byte order mark is not part of the text. */
export function decodeText(b: Uint8Array): { text: string; encoding: Encoding } {
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return { text: new TextDecoder('utf-8').decode(b.subarray(3)), encoding: 'utf-8-bom' };
  if (b[0] === 0xff && b[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(b.subarray(2)), encoding: 'utf-16le' };
  if (b[0] === 0xfe && b[1] === 0xff) return { text: utf16be(b.subarray(2)), encoding: 'utf-16be' };
  const wide = zeroBytes(b);
  if (wide) return { text: wide === 'utf-16le' ? new TextDecoder('utf-16le').decode(b) : utf16be(b), encoding: wide };
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(b), encoding: 'utf-8' };
  } catch {
    return { text: windows1252(b), encoding: 'windows-1252' };
  }
}
