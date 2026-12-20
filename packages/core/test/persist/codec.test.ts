// The graph codec of saved typesetting (persist/codec.ts): sharing and cycles kept, typed arrays as
// the bytes they view, registered classes rebuilt, owners supplied by the reader, and anything
// else refused rather than written wrongly.
import { describe, expect, it } from 'vitest';
import { CodecError, decodeGraph, encodeGraph } from '../../src/persist/codec.ts';
import type { ClassCodec } from '../../src/persist/codec.ts';

class Point {
  readonly x: number;
  readonly y: number;
  constructor(x: number, y: number) {
    this.x = x;
    this.y = y;
  }
}
const classes: ClassCodec[] = [
  { tag: 'Point', test: (x): x is Point => x instanceof Point, write: (p: Point) => ({ x: p.x, y: p.y }), read: (v) => new Point((v as Point).x, (v as Point).y) } as ClassCodec,
];

describe('the graph codec', () => {
  it('keeps sharing and cycles, Maps and Sets, and rebuilds registered classes', () => {
    const shared = { n: 1 };
    const p = new Point(1, 2);
    const root: Record<string, unknown> = { a: shared, b: [shared, p, p], m: new Map<unknown, unknown>([[p, shared]]), s: new Set([p]), big: 12n, u: undefined, nul: null };
    root.self = root;
    const back = decodeGraph(encodeGraph(root, classes), classes) as typeof root;
    expect(back.self).toBe(back);
    const b = back.b as unknown[];
    expect(b[0]).toBe(back.a);
    expect(b[1]).toBeInstanceOf(Point);
    expect(b[1]).toBe(b[2]);
    expect((back.m as Map<unknown, unknown>).get(b[1])).toBe(back.a);
    expect((back.s as Set<unknown>).has(b[1])).toBe(true);
    expect(back.big).toBe(12n);
    expect('u' in back).toBe(true);
    expect(back.nul).toBeNull();
  });

  it('writes a typed array as the bytes it views, not the buffer behind it', () => {
    const big = new Uint8Array(1 << 20).fill(7);
    const view = big.subarray(10, 20);
    const f = new Float32Array([1.5, 2.5]);
    const bytes = encodeGraph({ view, f, again: view }, classes);
    expect(bytes.length).toBeLessThan(1000);
    const back = decodeGraph(bytes, classes) as { view: Uint8Array; f: Float32Array; again: Uint8Array };
    expect([...back.view]).toEqual(new Array(10).fill(7));
    expect(back.again).toBe(back.view);
    expect([...back.f]).toEqual([1.5, 2.5]);
  });

  it('writes an owner as a sentinel, and the reader gives its own', () => {
    const owner = { name: 'writer' };
    const reader = { name: 'reader' };
    const back = decodeGraph(encodeGraph({ o: owner, list: [owner] }, classes, [{ tag: 'vfs', value: owner }]), classes, [{ tag: 'vfs', value: reader }]) as { o: object; list: object[] };
    expect(back.o).toBe(reader);
    expect(back.list[0]).toBe(reader);
    expect(() => decodeGraph(encodeGraph({ o: owner }, classes, [{ tag: 'vfs', value: owner }]), classes)).toThrow(CodecError);
  });

  it('refuses what it cannot rebuild: a function, an unregistered class, a symbol', () => {
    expect(() => encodeGraph({ f: () => 1 }, classes)).toThrow(CodecError);
    expect(() => encodeGraph({ d: new Date() }, classes)).toThrow(/Date/);
    class Other {}
    expect(() => encodeGraph([new Other()], classes)).toThrow(/Other/);
    expect(() => encodeGraph({ s: Symbol('x') }, classes)).toThrow(CodecError);
  });

  it('a replacement is written in place of the object it stands for', () => {
    const content = { bytes: new Uint8Array(1000), hash: 'abc' };
    const entry = { kind: 'whole', content };
    const bytes = encodeGraph({ e: entry, again: entry }, classes, [], (x) => ((x as { kind?: string }).kind === 'whole' ? { kind: 'whole', content: { hash: 'abc' } } : undefined));
    const back = decodeGraph(bytes, classes) as { e: { content: { hash: string; bytes?: unknown } }; again: unknown };
    expect(back.e.content).toEqual({ hash: 'abc' });
    expect(back.again).toBe(back.e);
  });
});
