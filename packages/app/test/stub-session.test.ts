// The stub session behind `SessionHost`: plausible behaviour, and the ordering rules of
// docs/03 §4, which the real session must also keep.

import type { ClientMessage, FileChange, SessionMessage } from '@texforge/protocol';
import { afterEach, describe, expect, it } from 'vitest';

import { applyEdits, createStubSession } from '../src/core/stub-session.ts';

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const ROOT = '/project';
const TEXT = '\\documentclass{article}\n\\begin{document}\n\\section{One}\n' + 'x'.repeat(250) + '\n\\section{Two}\\label{two}\n\\undefined\n\\end{document}\n';

/** Checks the ordering rules of docs/03 §4 on the stream as it arrives. */
class Recorder {
  readonly all: SessionMessage[] = [];
  #invalidated = new Set<number>();
  #lastPageEpoch = -1;
  #lastIndex = new Map<number, number>();
  /** The highest epoch when the client last sent a change. */
  epochAtChange = -1;
  maxEpoch = -1;

  emit = (m: SessionMessage): void => {
    this.all.push(m);
    if ('epoch' in m) this.maxEpoch = Math.max(this.maxEpoch, m.epoch);
    if (m.type === 'invalidated') this.#invalidated.add(m.epoch);
    if (m.type === 'page') {
      expect(this.#invalidated.has(m.epoch), `invalidated precedes pages of epoch ${m.epoch}`).toBe(true);
      expect(m.epoch, 'no page of an older epoch after a newer one').toBeGreaterThanOrEqual(this.#lastPageEpoch);
      const last = this.#lastIndex.get(m.epoch) ?? -1;
      expect(m.index, 'pages of an epoch in increasing index, once each').toBeGreaterThan(last);
      this.#lastIndex.set(m.epoch, m.index);
      this.#lastPageEpoch = m.epoch;
    }
    if (m.type === 'status' && m.phase === 'settled') {
      expect(m.epoch, 'settled only when no change is unprocessed').toBeGreaterThan(this.epochAtChange);
    }
  };

  of<T extends SessionMessage['type']>(type: T): Extract<SessionMessage, { type: T }>[] {
    return this.all.filter((m) => m.type === type) as Extract<SessionMessage, { type: T }>[];
  }

  async settled(after = -1, timeout = 3000): Promise<Extract<SessionMessage, { type: 'status' }>> {
    const end = Date.now() + timeout;
    for (;;) {
      const s = this.of('status').find((m) => m.phase === 'settled' && m.epoch > after);
      if (s) return s;
      if (Date.now() > end) throw new Error(`no settled after epoch ${after}: ${JSON.stringify(this.all.map((m) => m.type))}`);
      await new Promise((r) => setTimeout(r, 2));
    }
  }
}

let disposers: Array<() => void> = [];
afterEach(() => {
  disposers.forEach((d) => d());
  disposers = [];
});

function start(files: Record<string, string> = { 'main.tex': TEXT }) {
  const rec = new Recorder();
  const session = createStubSession(
    { emit: rec.emit, cacheDir: '/cache' },
    {
      bootMs: 2,
      pageMs: 1,
      editDelayMs: 3,
      bytesPerPage: 100,
      readProjectFile: async (root, file) => {
        expect(root).toBe(ROOT);
        if (!(file in files)) throw new Error(`ENOENT: ${file}`);
        return enc(files[file]!);
      },
    },
  );
  disposers.push(() => void session.dispose());
  const send = (m: ClientMessage): void => {
    if (m.type === 'files') rec.epochAtChange = rec.maxEpoch;
    session.receive(m);
  };
  const open = (): void => send({ type: 'open', root: ROOT, main: 'main.tex', engine: 'pdflatex', settings: { shellEscape: 'restricted', bibliography: 'auto', date: 'today' } });
  return { rec, session, send, open };
}

const pages = Math.ceil(enc(TEXT).length / 100);

describe('open', () => {
  it('reports booting, then typesetting, then the pages, then settled', async () => {
    const { rec, open } = start();
    open();
    const settled = await rec.settled();
    const statuses = rec.of('status').map((s) => s.phase);
    expect(statuses).toEqual(['booting', 'typesetting', 'settled']);
    expect(rec.of('page').map((p) => p.index)).toEqual(Array.from({ length: pages }, (_, i) => i));
    expect(settled).toMatchObject({ epoch: 1, current: pages, total: pages });
    expect(rec.of('invalidated')).toEqual([{ type: 'invalidated', epoch: 1, from: 0, total: pages }]);
    const page = rec.of('page')[0]!;
    expect(page.output.kind).toBe('svg');
    expect(page.versions).toEqual({ 'main.tex': 0 });
  });

  it('sends an outline, labels and a plausible error', async () => {
    const { rec, open } = start();
    open();
    await rec.settled();
    const s = rec.of('structure')[0]!;
    expect(s.outline.map((o) => [o.title, o.line])).toEqual([
      ['One', 3],
      ['Two', 5],
    ]);
    expect(s.labels.map((l) => l.key)).toEqual(['two']);
    const d = rec.of('diagnostics').at(-1)!;
    expect(d.items).toMatchObject([{ severity: 'error', message: 'Undefined control sequence.', file: 'main.tex', line: 6 }]);
  });

  it('fails clearly when the main file cannot be read', async () => {
    const { rec, open } = start({});
    open();
    await new Promise((r) => setTimeout(r, 30));
    expect(rec.of('status').map((s) => s.phase)).toEqual(['booting', 'failed']);
    expect(rec.of('diagnostics')[0]!.items[0]).toMatchObject({ kind: 'file', fatal: true });
  });
});

describe('files', () => {
  it('bumps the epoch, invalidates from the changed page, retypesets from there, settles', async () => {
    const { rec, open, send } = start();
    open();
    await rec.settled();
    const at = enc(TEXT).indexOf(enc('\\section{Two}')[0]!, 300);
    rec.all.length = 0;
    send({ type: 'files', changes: [{ file: 'main.tex', version: 1, edits: [{ from: at, to: at, insert: enc('More. ') }] }] });
    const settled = await rec.settled(1);
    expect(settled.epoch).toBe(2);
    const inv = rec.of('invalidated')[0]!;
    expect(inv).toMatchObject({ epoch: 2, from: Math.floor(at / 100) });
    expect(rec.of('page')[0]!.index).toBe(inv.from);
    expect(rec.of('page').every((p) => p.versions['main.tex'] === 1)).toBe(true);
  });

  it('a burst of edits: each abandons the last run; one settled, for the last epoch', async () => {
    const { rec, open, send } = start();
    open();
    await rec.settled();
    rec.all.length = 0;
    let text = TEXT;
    for (let v = 1; v <= 20; v++) {
      const at = 10 + v;
      text = text.slice(0, at) + 'a' + text.slice(at);
      send({ type: 'files', changes: [{ file: 'main.tex', version: v, edits: [{ from: at, to: at, insert: enc('a') }] }] });
    }
    const settled = await rec.settled(1);
    await new Promise((r) => setTimeout(r, 30));
    expect(rec.of('status').filter((s) => s.phase === 'settled')).toEqual([settled]);
    expect(settled.epoch).toBe(21);
    expect(settled.total).toBe(Math.ceil(enc(text).length / 100));
  });

  it('a run interrupted later in the document restarts from the first page not yet confirmed', async () => {
    const { rec, open, send } = start();
    open();
    await rec.settled();
    rec.all.length = 0;
    send({ type: 'files', changes: [{ file: 'main.tex', version: 1, edits: [{ from: 5, to: 5, insert: enc('b') }] }] });
    // Immediately, before any page: an edit near the end.
    const end = enc(TEXT).length - 5;
    send({ type: 'files', changes: [{ file: 'main.tex', version: 2, edits: [{ from: end, to: end, insert: enc('c') }] }] });
    await rec.settled(1);
    expect(rec.of('invalidated').map((i) => i.from)).toEqual([0, 0]);
  });

  it('whole texts replace the file (as after a restart of the core)', async () => {
    const { rec, open, send } = start();
    open();
    send({ type: 'files', changes: [{ file: 'main.tex', version: 7, text: enc('short\n') }] });
    const settled = await rec.settled(1);
    expect(settled.total).toBe(1);
    expect(rec.of('page').at(-1)!.versions).toEqual({ 'main.tex': 7 });
  });

  it('refuses bad edits and stale versions with an internal diagnostic, and settles again', async () => {
    const { rec, open, send } = start();
    open();
    await rec.settled();
    rec.all.length = 0;
    send({ type: 'files', changes: [{ file: 'main.tex', version: 1, edits: [{ from: 10, to: 5, insert: enc('x') }] }] });
    send({ type: 'files', changes: [{ file: 'main.tex', version: 0, text: enc('x') }] });
    await new Promise((r) => setTimeout(r, 20));
    const messages = rec.of('diagnostics').flatMap((d) => d.items.map((i) => i.message));
    expect(messages.join('\n')).toMatch(/bad edit/);
    expect(messages.join('\n')).toMatch(/not newer/);
    expect(rec.of('invalidated')).toEqual([]);
  });
});

describe('requests and disposal', () => {
  it('answers forward, inverse and export', async () => {
    const { rec, open, send } = start();
    open();
    await rec.settled();
    send({ type: 'forward', file: 'main.tex', offset: 250, id: 1 });
    send({ type: 'inverse', page: 1, x: 0, y: 0, id: 2 });
    send({ type: 'export', to: '/tmp/x.pdf', engine: 'wasm', id: 3 });
    expect(rec.of('forward')[0]).toMatchObject({ id: 1, hits: [{ page: 2 }] });
    expect(rec.of('inverse')[0]).toMatchObject({ id: 2, file: 'main.tex', version: 0 });
    expect(rec.of('export')[0]).toMatchObject({ id: 3, ok: false });
  });

  it('emits nothing after dispose', async () => {
    const { rec, open, session } = start();
    open();
    await new Promise((r) => setTimeout(r, 5));
    void session.dispose();
    const n = rec.all.length;
    await new Promise((r) => setTimeout(r, 40));
    expect(rec.all.length).toBe(n);
  });
});

describe('applyEdits', () => {
  it('applies ascending, non-overlapping byte edits and rejects others', () => {
    const base = enc('hello world');
    const edits: NonNullable<FileChange['edits']> = [
      { from: 0, to: 5, insert: enc('HELLO') },
      { from: 6, to: 11, insert: enc('there') },
    ];
    expect(new TextDecoder().decode(applyEdits(base, edits) as Uint8Array)).toBe('HELLO there');
    expect(typeof applyEdits(base, [{ from: 6, to: 7, insert: enc('') }, { from: 2, to: 3, insert: enc('') }])).toBe('string');
    expect(typeof applyEdits(base, [{ from: 0, to: 99, insert: enc('') }])).toBe('string');
  });
});
