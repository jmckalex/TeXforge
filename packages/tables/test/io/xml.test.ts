// The bounded XML tokenizer (src/io/xml.ts): events by local name, the five entities and character
// references, DTDs refused, limits on depth, attributes and length, linear time on hostile input.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { scanXml, xmlBytesToText } from '../../src/io/xml.ts';

type Ev = string;
function events(xml: string, limits = {}): Ev[] | string {
  const out: Ev[] = [];
  const r = scanXml(
    xml,
    {
      open: (n, a, empty) => out.push(`<${n}${[...a].map(([k, v]) => ` ${k}=${v}`).join('')}${empty ? '/' : ''}>`),
      close: (n) => out.push(`</${n}>`),
      text: (t) => out.push(JSON.stringify(t)),
    },
    { limits },
  );
  return r.ok ? out : r.why;
}

describe('scanXml', () => {
  it('gives elements by local name, attributes by local name, text decoded', () => {
    const xml = '<?xml version="1.0"?>\n<!-- c --><x:a xmlns:x="u" xmlns="v" r:id="rId1" b=\'2\'><x:b/>t &amp; &lt;&gt;&quot;&apos;&#65;&#x42;<![CDATA[<raw&>]]><?pi x?></x:a>';
    expect(events(xml)).toEqual(['<a id=rId1 b=2>', '<b/>', '"t & <>\\"\'AB"', '"<raw&>"', '</a>']);
  });

  it('keeps a file’s attribute names in a Map, never on an object', () => {
    let seen: ReadonlyMap<string, string> | null = null;
    scanXml('<a __proto__="x" constructor="y"/>', { open: (_n, a) => (seen = a) });
    expect(seen!.get('__proto__')).toBe('x');
    expect(({} as Record<string, unknown>).x).toBeUndefined();
  });

  it('refuses DTDs and entity declarations, and undefined entities', () => {
    expect(events('<!DOCTYPE a [<!ENTITY x "y">]><a>&x;</a>')).toBe('not well-formed XML: a DTD or declaration (<!DOCTYPE, <!ENTITY…), which is refused');
    expect(events('<a><!ENTITY x "y"></a>')).toMatch(/DTD or declaration/);
    expect(events('<a>&x;</a>')).toBe('not well-formed XML: an undefined entity &x; (no DTD is read)');
    expect(events('<a b="&nbsp;"/>')).toMatch(/undefined entity/);
    expect(events('<a>&#0;</a>')).toMatch(/forbids/);
    expect(events('<a>&#xD800;</a>')).toMatch(/forbids/);
    expect(events('<a>a & b</a>')).toMatch(/begins no reference/);
  });

  it('refuses what is not well-formed', () => {
    expect(events('<a><b></a>')).toMatch(/does not close/);
    expect(events('<a>')).toMatch(/never closed/);
    expect(events('<a b="1></a>')).toMatch(/unclosed attribute|a "<" in an attribute/);
    expect(events('<a b=1/>')).toMatch(/without quotes/);
    expect(events('x<a/>')).toMatch(/outside the root/);
    expect(events('<a><!-- x</a>')).toMatch(/unclosed comment/);
    expect(events('<a b="1"c="2"/>')).toMatch(/not separated/);
  });

  it('keeps its limits', () => {
    const deep = (n: number): string => '<a>'.repeat(n) + '</a>'.repeat(n);
    expect(events(deep(256))).not.toBeTypeOf('string');
    expect(events(deep(257))).toBe('not well-formed XML: elements nested more than 256 deep');
    expect(events(deep(11), { maxDepth: 10 })).toMatch(/more than 10 deep/);
    expect(events(`<a ${Array.from({ length: 5 }, (_, k) => `x${k}="1"`).join(' ')}/>`, { maxAttributes: 4 })).toMatch(/more than 4 attributes/);
    expect(events('<a>' + 'x'.repeat(100) + '</a>', { maxLength: 50 })).toBe('an XML part longer than 50 characters');
  });

  it('takes linear time on hostile text', () => {
    const cases = ['<a'.repeat(200_000), `<a b="${'x'.repeat(1_000_000)}`, `<a>${'<b>'.repeat(200).padEnd(1_000_000, 'x')}`, `<a>${'&amp;'.repeat(200_000)}</a>`, `<a>${'<b/>'.repeat(250_000)}</a>`];
    for (const c of cases) {
      const t0 = performance.now();
      scanXml(c, {});
      expect(performance.now() - t0, c.slice(0, 20)).toBeLessThan(1500);
    }
  });

  it('never throws', () => {
    const piece = fc.constantFrom('<', '>', '/', '&', ';', '"', "'", '=', '<!--', '-->', '<![CDATA[', ']]>', '<?', '?>', '<!DOCTYPE', 'a', ' ', '&amp;', '&#x41;', 'x:y', '\u0000');
    fc.assert(
      fc.property(fc.array(fc.oneof(piece, fc.string({ maxLength: 5 })), { maxLength: 60 }), (parts) => {
        const r = scanXml(parts.join(''), { open() {}, close() {}, text() {} });
        expect(typeof r.ok).toBe('boolean');
      }),
      { numRuns: 3000 },
    );
  });
});

describe('xmlBytesToText', () => {
  it('reads UTF-8 with or without its mark, and UTF-16 by its mark', () => {
    expect(xmlBytesToText(Uint8Array.from([0xef, 0xbb, 0xbf, 0x3c, 0x61, 0x2f, 0x3e]))).toBe('<a/>');
    expect(events(xmlBytesToText(Uint8Array.from([0xef, 0xbb, 0xbf, 0x3c, 0x61, 0x2f, 0x3e])))).toEqual(['<a/>']);
    expect(xmlBytesToText(Uint8Array.from([0xff, 0xfe, 0x3c, 0, 0x61, 0, 0x2f, 0, 0x3e, 0]))).toBe('<a/>');
    expect(xmlBytesToText(Uint8Array.from([0xfe, 0xff, 0, 0x3c, 0, 0x61, 0, 0x2f, 0, 0x3e]))).toBe('<a/>');
  });
});
