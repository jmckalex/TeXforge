/**
 * Patch 0060 (engines/src/tf_date_cells.h, docs/05 §5 "The clock"), pdfTeX and XeTeX: expl3's \everyjob reads
 * the date into its six constants without a read being reported; the document's own reads are;
 * meeting a constant is a read; a checkpoint taken after \everyjob and before the first read,
 * restored with setNow on another day, finishes as a fresh run on that day (the log's date apart,
 * which the host rewrites); held reads or a redefined constant make setNow refuse.
 */
import { describe, expect, it } from 'vitest';
import { TF_MODE_DEFAULT, TfMode } from '../src/index.ts';
import type { Engine, EngineOptions } from '../src/index.ts';
import { checkpoint, haveEngine, haveReference, latexArgs, newEngine, newFs, restore, SDE } from './helpers.ts';
import type { Files } from './helpers.ts';
import { haveXeEngine, haveXeReference, newXeEngine, newXeFs, xeArgs } from './xetex-helpers.ts';

interface Kind {
  name: string;
  have: boolean;
  fs: (files: Files) => ReturnType<typeof newFs>;
  engine: (dfs: ReturnType<typeof newFs>, opts: Partial<EngineOptions>) => Promise<Engine>;
  args: string[];
  creation: string;
  out: string;
}
const KINDS: Kind[] = [
  { name: 'pdfTeX', have: haveEngine && haveReference, fs: (f) => newFs(f), engine: newEngine, args: latexArgs(), creation: '\\pdfcreationdate', out: '/p/doc.pdf' },
  { name: 'XeTeX', have: haveXeEngine && haveXeReference, fs: (f) => newXeFs(f), engine: newXeEngine, args: xeArgs(), creation: '\\creationdate', out: '/p/doc.xdv' },
];

const PREVIEW = TF_MODE_DEFAULT | TfMode.PREVIEW;
const DAY = 86400;
const dec = new TextDecoder('latin1');

const doc = (body: string, pre = '') => `\\documentclass{article}\n${pre}\\begin{document}\n${body}\n\\end{document}\n`;

interface Run {
  e: Engine;
  reads: bigint[];
  /** A checkpoint at each line boundary: the clock and the reads before it. */
  lines: Array<{ cp: ReturnType<typeof checkpoint>; clock: bigint; reads: number }>;
  log: string;
  err: string[];
}

for (const K of KINDS) describe.skipIf(!K.have)(`0060: expl3’s date constants (${K.name})`, () => {
async function run(files: Files, o: { mode?: number; now?: number; watch?: boolean } = {}): Promise<Run> {
  const dfs = K.fs(files);
  const reads: bigint[] = [];
  const err: string[] = [];
  const lines: Run['lines'] = [];
  const e = await K.engine(dfs, { mode: o.mode ?? PREVIEW, now: o.now ?? SDE, events: { clockRead: () => void reads.push(e.ctl.clock) }, printErr: (l) => void err.push(l) });
  e.boot(K.args);
  for (;;) {
    if (o.watch) e.ctl.watch = 1;
    const r = e.run(1 << 20);
    e.ctl.event = 0;
    if (r === 'end') break;
    if (o.watch && e.ctl.reason === 'line') lines.push({ cp: checkpoint(e, dfs), clock: e.ctl.clock, reads: reads.length });
  }
  e.finish();
  return { e, reads, lines, log: dec.decode(dfs.written('/p/doc.log') ?? new Uint8Array()), err, dfs } as Run & { dfs: typeof dfs };
}

  it('everyjob’s reads are not reported; \\today is; without preview mode every read is', async () => {
    const plain = await run({ 'doc.tex': doc('Hello.') });
    expect(plain.reads, plain.err.join('\n')).toEqual([]);
    const today = await run({ 'doc.tex': doc('Hello, \\today.') });
    expect(today.reads.length, today.err.filter((l) => l.startsWith('DC')).join('\n')).toBe(3);   // \day, \month, \year
    expect(today.reads[0]! > 100n).toBe(true);
    const old = await run({ 'doc.tex': doc('Hello.') }, { mode: TF_MODE_DEFAULT });
    expect(old.reads.length).toBe(6);
  });

  it('meeting a constant is a read, however it is met', async () => {
    for (const use of ['\\ExplSyntaxOn\\int_use:N\\c_sys_year_int\\ExplSyntaxOff', '\\csname c_sys_day_int\\endcsname', '\\expandafter\\meaning\\csname c_sys_timestamp_str\\endcsname', '\\expandafter\\let\\expandafter\\x\\csname c_sys_minute_int\\endcsname']) {
      const r = await run({ 'doc.tex': doc(`Use: ${use}.`) });
      expect(r.reads.length, use).toBeGreaterThan(0);
    }
  });

  it('a read of the date in the preamble is one; so is the creation date', async () => {
    expect((await run({ 'doc.tex': doc('Hello.', '\\edef\\y{\\the\\year}\n') })).reads.length).toBe(1);
    expect((await run({ 'doc.tex': doc('Hello.', `\\edef\\y{${K.creation}}\n`) })).reads.length).toBe(1);
  });

  it('restored on another day with setNow: as a fresh run on that day, constants and all', async () => {
    const body = '\\ExplSyntaxOn \\iow_log:e{Made~on~\\int_use:N\\c_sys_day_int{}.\\int_use:N\\c_sys_month_int{}.\\int_use:N\\c_sys_year_int{}~at~\\int_use:N\\c_sys_hour_int{}h\\int_use:N\\c_sys_minute_int{},~\\c_sys_timestamp_str.}\\ExplSyntaxOff\n\nToday is \\today.';
    const files = { 'doc.tex': doc(`Line one.\n\nLine two.\n\n${body}`) };
    const day1 = (await run(files, { watch: true })) as Run & { dfs: ReturnType<typeof newFs> };
    const before = day1.lines.filter((l) => l.reads === 0);
    expect(before.length).toBeGreaterThan(1);
    const cp = before[before.length - 1]!;
    const fresh = await run(files, { now: SDE + 40 * DAY + 3600 });
    // The checkpoint, restored, takes the new date and finishes as the fresh run did.
    const e = day1.e;
    restore(e, day1.dfs, cp.cp);
    expect(e.setNow(BigInt(SDE + 40 * DAY + 3600))).toBe(true);
    for (;;) {
      const r = e.run(1 << 20);
      e.ctl.event = 0;
      if (r === 'end') break;
    }
    e.finish();
    const pdfA = day1.dfs.written(K.out)!;
    const pdfB = (fresh as Run & { dfs: ReturnType<typeof newFs> }).dfs.written(K.out)!;
    expect(Buffer.compare(Buffer.from(pdfA), Buffer.from(pdfB))).toBe(0);
    const logA = dec.decode(day1.dfs.written('/p/doc.log')!).split('\n').slice(1).join('\n');
    expect(logA).toBe(fresh.log.split('\n').slice(1).join('\n'));
    expect(fresh.log.match(/Made on[^\n]*/)?.[0]).toBe('Made on 10{}.2{}.2025{} at 1{}h0{}, D:20250210010000Z.');
  });

  it('setNow refuses a checkpoint whose constant was redefined (through the cell, so after a read)', async () => {
    const files = { 'doc.tex': doc('One.\n\nTwo.\n\nThree.', '\\ExplSyntaxOn\\cs_gset_nopar:Npn\\c_sys_timestamp_str{x}\\ExplSyntaxOff\n') };
    const r = (await run(files, { watch: true })) as Run & { dfs: ReturnType<typeof newFs> };
    const last = r.lines[r.lines.length - 1]!;
    expect(last.reads).toBeGreaterThan(0);
    restore(r.e, r.dfs, last.cp);
    expect(r.e.setNow(BigInt(SDE + DAY))).toBe(false);
  });
});
