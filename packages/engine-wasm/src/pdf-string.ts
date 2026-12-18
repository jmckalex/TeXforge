/**
 * The value of a string that pdfTeX or LuaTeX prints into the PDF (`pdf_print_str`), such as a
 * named destination's name: what a PDF reader gets when it reads the printed string back.
 *
 * pdfTeX and LuaTeX print the string's bytes as they are, adding nothing but the delimiters, by
 * this rule: a string that begins with `(` and ends with `)` is printed as it is (a literal string
 * with its own delimiters); one that is `<`, an even length and hex digits, `>` is printed as it
 * is (a hex string); anything else is printed between `(` and `)`, as the body of a literal
 * string. So the bytes are written in PDF's string syntax, escapes and all: hyperref escapes a
 * name with `\pdfescapestring` before it places it (`odd\(name\)`, `M\303\274ller`), and a link
 * printed from the same bytes holds the same string; the reader undoes the escapes of both.
 *
 * No DOM, no engine.
 */

const isHex = (c: number): boolean => (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66);
const hexVal = (c: number): number => (c <= 0x39 ? c - 0x30 : c <= 0x46 ? c - 0x37 : c - 0x57);

export function printedStringValue(b: Uint8Array): Uint8Array {
  const n = b.length;
  if (n >= 2 && b[0] === 0x28 && b[n - 1] === 0x29) return literalBody(b.subarray(1, n - 1));
  if (n >= 2 && n % 2 === 0 && b[0] === 0x3c && b[n - 1] === 0x3e && b.subarray(1, n - 1).every(isHex)) {
    const out = new Uint8Array((n - 2) / 2);
    for (let i = 0; i < out.length; i++) out[i] = hexVal(b[1 + 2 * i]!) * 16 + hexVal(b[2 + 2 * i]!);
    return out;
  }
  return literalBody(b);
}

/** The body of a literal string (between its parentheses), its escapes undone (PDF 32000-1 §7.3.4.2). */
function literalBody(b: Uint8Array): Uint8Array {
  if (!b.includes(0x5c) && !b.includes(0x0d)) return b;
  const out: number[] = [];
  for (let i = 0; i < b.length; i++) {
    let c = b[i]!;
    if (c === 0x0d) {
      // an unescaped end of line is read as LF
      if (b[i + 1] === 0x0a) i++;
      out.push(0x0a);
      continue;
    }
    if (c !== 0x5c) {
      out.push(c);
      continue;
    }
    if (i + 1 >= b.length) break; // a lone backslash at the end: ignored, as a reader does
    c = b[++i]!;
    switch (c) {
      case 0x6e: out.push(0x0a); break; // \n
      case 0x72: out.push(0x0d); break; // \r
      case 0x74: out.push(0x09); break; // \t
      case 0x62: out.push(0x08); break; // \b
      case 0x66: out.push(0x0c); break; // \f
      case 0x0d: if (b[i + 1] === 0x0a) i++; break; // a line continued
      case 0x0a: break;
      default:
        if (c >= 0x30 && c <= 0x37) {
          let v = c - 0x30;
          for (let k = 0; k < 2 && i + 1 < b.length && b[i + 1]! >= 0x30 && b[i + 1]! <= 0x37; k++) v = v * 8 + (b[++i]! - 0x30);
          out.push(v & 0xff);
        } else out.push(c); // \( \) \\ and any other: the character itself
    }
  }
  return Uint8Array.from(out);
}
