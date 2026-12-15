// A hand-assembled WebAssembly module with a SIMD page-comparison kernel, for the kernel
// comparison in compare-kernels.ts. No toolchain: the bytes are written out below.
//
//   eq(a, b, n) -> 1 if the n bytes at a and b are equal (n a multiple of 64), else 0
//   scan(a, b, pages, out) -> number of 4 KiB pages that differ; their indices are stored at out
//
// Both read the one imported memory "e"."m". The loop XORs four 16-byte vectors from each side,
// ORs them, and leaves at the first nonzero vector (v128.any_true).

const leb = (n: number): number[] => {
  const out: number[] = [];
  do {
    let b = n & 0x7f;
    n >>>= 7;
    if (n !== 0) b |= 0x80;
    out.push(b);
  } while (n !== 0);
  return out;
};
const sleb = (n: number): number[] => {
  const out: number[] = [];
  for (;;) {
    const b = n & 0x7f;
    n >>= 7;
    if ((n === 0 && (b & 0x40) === 0) || (n === -1 && (b & 0x40) !== 0)) { out.push(b); return out; }
    out.push(b | 0x80);
  }
};
const vec = (items: number[][]): number[] => [...leb(items.length), ...items.flat()];
const section = (id: number, body: number[]): number[] => [id, ...leb(body.length), ...body];
const str = (s: string): number[] => [...leb(s.length), ...[...s].map((c) => c.charCodeAt(0))];

const I32 = 0x7f;
const op = {
  block: 0x02, loop: 0x03, if: 0x04, end: 0x0b, br: 0x0c, brIf: 0x0d, ret: 0x0f, call: 0x10,
  get: 0x20, set: 0x21, tee: 0x22, i32store: 0x36, i32const: 0x41, eqz: 0x45, geu: 0x4f,
  add: 0x6a, sub: 0x6b, shl: 0x74, void: 0x40,
};
const v128load = (offset: number): number[] => [0xfd, 0x00, 4, ...leb(offset)];
const v128xor = [0xfd, 0x51];
const v128or = [0xfd, 0x50];
const anyTrue = [0xfd, 0x53];

function eqBody(): number[] {
  const pair = (off: number): number[] => [op.get, 0, ...v128load(off), op.get, 1, ...v128load(off), ...v128xor];
  const code = [
    op.block, op.void,
    op.loop, op.void,
    ...pair(0), ...pair(16), ...v128or, ...pair(32), ...v128or, ...pair(48), ...v128or,
    ...anyTrue, op.brIf, 1,
    op.get, 0, op.i32const, ...sleb(64), op.add, op.set, 0,
    op.get, 1, op.i32const, ...sleb(64), op.add, op.set, 1,
    op.get, 2, op.i32const, ...sleb(64), op.sub, op.tee, 2,
    op.brIf, 0,
    op.end,
    op.i32const, 1, op.ret,
    op.end,
    op.i32const, 0,
    op.end,
  ];
  return [...vec([]), ...code];
}

function scanBody(): number[] {
  // params a=0 b=1 np=2 out=3; locals cnt=4 p=5
  const code = [
    op.block, op.void,
    op.loop, op.void,
    op.get, 5, op.get, 2, op.geu, op.brIf, 1,
    op.get, 0, op.get, 1, op.i32const, ...sleb(4096), op.call, 0,
    op.eqz, op.if, op.void,
    op.get, 3, op.get, 4, op.i32const, 2, op.shl, op.add, op.get, 5, op.i32store, 2, 0,
    op.get, 4, op.i32const, 1, op.add, op.set, 4,
    op.end,
    op.get, 0, op.i32const, ...sleb(4096), op.add, op.set, 0,
    op.get, 1, op.i32const, ...sleb(4096), op.add, op.set, 1,
    op.get, 5, op.i32const, 1, op.add, op.set, 5,
    op.br, 0,
    op.end,
    op.end,
    op.get, 4,
    op.end,
  ];
  return [...vec([[2, I32]]), ...code];
}

export function simdModuleBytes(minPages: number): Uint8Array {
  const types = section(1, vec([
    [0x60, ...vec([[I32], [I32], [I32]]), ...vec([[I32]])],
    [0x60, ...vec([[I32], [I32], [I32], [I32]]), ...vec([[I32]])],
  ]));
  const imports = section(2, vec([[...str('e'), ...str('m'), 0x02, 0x00, ...leb(minPages)]]));
  const funcs = section(3, vec([[0], [1]]));
  const exports = section(7, vec([[...str('eq'), 0x00, 0], [...str('scan'), 0x00, 1]]));
  const bodies = [eqBody(), scanBody()].map((b) => [...leb(b.length), ...b]);
  const code = section(10, vec(bodies));
  return new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, ...types, ...imports, ...funcs, ...exports, ...code]);
}

export interface SimdKernel {
  memory: WebAssembly.Memory;
  u8: Uint8Array;
  eq(a: number, b: number, n: number): number;
  scan(a: number, b: number, pages: number, out: number): number;
}

export function instantiateSimd(bytes: number): SimdKernel {
  const pages = Math.ceil(bytes / 65536);
  const memory = new WebAssembly.Memory({ initial: pages });
  const mod = new WebAssembly.Module(simdModuleBytes(pages) as Uint8Array<ArrayBuffer>);
  const inst = new WebAssembly.Instance(mod, { e: { m: memory } });
  const ex = inst.exports as unknown as { eq(a: number, b: number, n: number): number; scan(a: number, b: number, p: number, o: number): number };
  return { memory, u8: new Uint8Array(memory.buffer), eq: ex.eq, scan: ex.scan };
}
