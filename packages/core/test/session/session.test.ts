// The session with the real engine, through the protocol (docs/03): the SessionFactory on the
// event loop, cross-references at settled after a \label crosses a page boundary (gate 2), and
// robustness to invalid edits and endless loops (gate 3). Every scenario is also checked by the
// master oracle (step after each change, settled at each settle).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import type { SessionMessage } from '@texforge/protocol';
import { describe, expect, it } from 'vitest';
import { createSession, Session } from '../../src/session/session.ts';
import { replay } from '../../src/conductor/oracle/replay.ts';
import type { EditScript, ScriptEvent } from '../../src/conductor/oracle/script.ts';
import { ClientView } from '../../src/conductor/oracle/compare.ts';
import { findTree, REPO_ROOT } from '../../src/host/tree.ts';
import { openDistribution } from '../../src/host/distribution.ts';
import { defaultResources } from '../../src/host/resources.ts';

const tree = findTree();
const latin1 = new TextDecoder('latin1');

/** The text-showing operators of a page's content streams, inflated. */
function pageText(bytes: Uint8Array): string {
  const s = latin1.decode(bytes);
  let out = '';
  const re = /stream\r?\n/g;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    const start = m.index + m[0].length;
    const end = s.indexOf('endstream', start);
    const raw = Buffer.from(bytes.subarray(start, end));
    try {
      out += zlib.inflateSync(raw).toString('latin1');
    } catch {
      out += raw.toString('latin1');
    }
  }
  // Glyph strings of TJ arrays, joined.
  return [...out.matchAll(/\(((?:[^()\\]|\\.)*)\)/g)].map((x) => x[1]).join('');
}

describe.skipIf(!tree)('session with the real engine', () => {
  it('createSession: the SessionFactory serves a project on the event loop', { timeout: 60_000 }, async () => {
    const dir = path.join(REPO_ROOT, 'corpus/article');
    const client = new ClientView();
    let settled: (() => void) | null = null;
    const host = createSession({
      emit: (m: SessionMessage) => {
        client.receive(m);
        if (m.type === 'status' && m.phase === 'settled' && m.epoch > client.epochAtChange) settled?.();
      },
      cacheDir: '/tmp',
    });
    const wait = () => new Promise<void>((r) => (settled = r));
    let w = wait();
    host.receive({ type: 'open', root: dir, main: 'main.tex', engine: 'pdflatex', settings: { shellEscape: 'off', bibliography: 'none', date: { fixed: 1735732800 } } });
    await w;
    expect(client.current().length).toBe(6);
    expect(client.violations).toEqual([]);
    // Page.versions names the files a page was typeset from, unchanged ones at version 0.
    expect(client.bundles.get(0)!.versions).toEqual({ 'main.tex': 0 });
    // A keystroke, as the app sends it.
    const text = fs.readFileSync(path.join(dir, 'main.tex'), 'utf8');
    const at = Buffer.byteLength(text.slice(0, text.indexOf('Look at a page')));
    w = wait();
    client.sentChange();
    host.receive({ type: 'files', changes: [{ file: 'main.tex', version: 1, edits: [{ from: at, to: at, insert: new TextEncoder().encode('Now, ') }] }] });
    client.sentView({ file: 'main.tex', offset: at + 5 }, true);
    host.receive({ type: 'view', pages: null, cursor: { file: 'main.tex', offset: at + 5 }, follow: true });
    await w;
    expect(client.violations).toEqual([]);
    expect(client.current().length).toBe(6);
    // Following the cursor: the page with the cursor's line was delivered, so one unasked reply.
    expect(client.follows).toHaveLength(1);
    expect(client.diagnostics.every((d) => typeof d.order === 'number')).toBe(true);
    expect(client.bundles.get(5)!.versions).toEqual({ 'main.tex': 1 });
    // What it holds, for the app's memory limit (docs/11 §2, "Memory"): the engine's memory, in
    // whole WebAssembly pages, and the checkpoint store's slabs.
    const m = host.memory();
    expect(m.engine).toBeGreaterThanOrEqual(16 * 2 ** 20);
    expect(m.engine % 65536).toBe(0);
    expect(m.checkpoints).toBeGreaterThan(0);
    await host.dispose();
    expect(host.memory()).toEqual({ engine: 0, checkpoints: 0 });
  });

  it('clear-cache ("Typeset from scratch"): nothing typeset is kept, the format is; epochs go on', { timeout: 120_000 }, async () => {
    const dir = path.join(REPO_ROOT, 'corpus/article');
    const client = new ClientView();
    const details: string[] = [];
    let invalidatedFrom0 = 0;
    let settled: (() => void) | null = null;
    const session = new Session({
      emit: (m: SessionMessage) => {
        client.receive(m);
        if (m.type === 'status' && m.detail) details.push(m.detail);
        if (m.type === 'invalidated' && m.from === 0) invalidatedFrom0++;
        if (m.type === 'status' && m.phase === 'settled' && session.conductor?.quiet !== false) settled?.();
      },
      cacheDir: '/tmp',
    });
    const wait = () => new Promise<void>((r) => (settled = r));
    let w = wait();
    session.receive({ type: 'open', root: dir, main: 'main.tex', engine: 'pdflatex', settings: { shellEscape: 'off', bibliography: 'none', date: { fixed: 1735732800 } } });
    await w;
    const first = { host: session.host!, epoch: client.epoch, passes: session.conductor!.decisions.length, aux: session.host!.vfs.generation.get('/p/main.aux') };
    expect(first.aux).toBeTruthy();
    const opens = invalidatedFrom0;
    details.length = 0;
    w = wait();
    session.receive({ type: 'clear-cache' });
    await w;
    // A new engine host: no checkpoint and no generated file carried over; the passes again.
    expect(session.host).not.toBe(first.host);
    expect(invalidatedFrom0).toBeGreaterThan(opens);
    expect(session.conductor!.decisions.length).toBe(first.passes);
    expect(client.epoch).toBeGreaterThan(first.epoch);
    expect(client.violations).toEqual([]);
    expect(client.current().length).toBe(6);
    expect([...client.bundles.values()].every((p) => p.epoch > first.epoch)).toBe(true);
    // The format was not built again.
    expect(details.some((d) => /building|built/.test(d))).toBe(false);
    session.dispose();
  });

  it('clear-cache keeps the version of a file reported with the text it already had', { timeout: 120_000 }, async () => {
    // A file saved unchanged (an editor's save, a tool rewriting the same bytes): the client's
    // version moves on, the folder's text stays. After "Typeset from scratch" a diagnostic in that
    // file must still name the version its line refers to, so the editor maps it to the line now.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-same-text-'));
    const text = '\\documentclass{article}\n\\begin{document}\n\\hbox to 1pt{overfull}\n\\end{document}\n';
    fs.writeFileSync(path.join(dir, 'main.tex'), text);
    const client = new ClientView();
    let settled: (() => void) | null = null;
    const session = new Session({
      emit: (m: SessionMessage) => {
        client.receive(m);
        if (m.type === 'status' && m.phase === 'settled' && session.conductor?.quiet !== false) settled?.();
      },
      cacheDir: '/tmp',
    });
    try {
      const wait = () => new Promise<void>((r) => (settled = r));
      let w = wait();
      session.receive({ type: 'open', root: dir, main: 'main.tex', engine: 'pdflatex', settings: { shellEscape: 'off', bibliography: 'none', date: { fixed: 1735732800 } } });
      await w;
      const overfull = () => client.diagnostics.find((d) => d.file === 'main.tex' && d.message.startsWith('Overfull'));
      expect(overfull()?.line).toBe(3);
      client.sentChange();
      session.receive({ type: 'files', changes: [{ file: 'main.tex', version: 1, text: new TextEncoder().encode(text) }] });
      for (let i = 0; i < 1000 && session.host!.vfs.versionOf('main.tex') !== 1; i++) await new Promise((r) => setTimeout(r, 10));
      expect(session.host!.vfs.versionOf('main.tex')).toBe(1);
      const first = session.host!;
      w = wait();
      session.receive({ type: 'clear-cache' });
      await w;
      expect(session.host).not.toBe(first);
      expect(session.host!.vfs.versionOf('main.tex')).toBe(1);
      expect(overfull()?.version).toBe(1);
      expect(client.violations).toEqual([]);
    } finally {
      session.dispose();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('clear-cache right after a keystroke keeps the keystroke', { timeout: 120_000 }, async () => {
    // The conductor still holds the change when "Typeset from scratch" arrives: the new session
    // must start from the editor's text, or the next edit (offsets in that text) lands wrongly.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-restart-key-'));
    const text = '\\documentclass{article}\n\\begin{document}\nFirst.\n\\end{document}\n';
    fs.writeFileSync(path.join(dir, 'main.tex'), text);
    const client = new ClientView();
    let settled: (() => void) | null = null;
    const session = new Session({
      emit: (m: SessionMessage) => {
        client.receive(m);
        if (m.type === 'status' && m.phase === 'settled' && session.conductor?.quiet !== false) settled?.();
      },
      cacheDir: '/tmp',
    });
    try {
      const wait = () => new Promise<void>((r) => (settled = r));
      let w = wait();
      session.receive({ type: 'open', root: dir, main: 'main.tex', engine: 'pdflatex', settings: { shellEscape: 'off', bibliography: 'none', date: { fixed: 1735732800 } } });
      await w;
      const at = text.indexOf('First');
      const enc = new TextEncoder();
      client.sentChange();
      session.receive({ type: 'files', changes: [{ file: 'main.tex', version: 1, edits: [{ from: at, to: at + 5, insert: enc.encode('Second') }] }] });
      expect(session.conductor!.pendingChanges).toBe(1);
      w = wait();
      session.receive({ type: 'clear-cache' });
      await w;
      const now = () => new TextDecoder().decode(session.host!.vfs.project.file('main.tex')!.bytes);
      expect(session.host!.vfs.versionOf('main.tex')).toBe(1);
      expect(now()).toContain('Second.');
      // The next keystroke, in the editor's text, lands where it was typed.
      w = wait();
      client.sentChange();
      session.receive({ type: 'files', changes: [{ file: 'main.tex', version: 2, edits: [{ from: at + 6, to: at + 6, insert: enc.encode('!') }] }] });
      await w;
      expect(now()).toContain('Second!.');
      expect(client.violations).toEqual([]);
    } finally {
      session.dispose();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('gate 2: a \\label moved across a page boundary changes a \\pageref on an earlier page at settled', { timeout: 120_000 }, async () => {
    const filler = (n: number) => Array.from({ length: n }, (_, k) => `Paragraph ${k} of filler text, long enough to take up a line or two of the page so that pages fill up at a steady rate.`).join('\n\n');
    const main = [
      '\\documentclass{article}',
      '\\pdfcompresslevel=0',
      '\\begin{document}',
      'The target is on page xx\\pageref{target}yy.',
      '',
      filler(30),
      '',
      'MARK',
      '',
      filler(5),
      '\\label{target}Target here.',
      '',
      filler(10),
      '\\end{document}',
      '',
    ].join('\n');
    const mark = Buffer.byteLength(main.slice(0, main.indexOf('MARK')));
    const script: EditScript = {
      name: 'label-across-page',
      project: { 'main.tex': main },
      main: 'main.tex',
      events: [{ type: 'settle' }, { type: 'edit', file: 'main.tex', from: mark, to: mark + 4, insert: filler(12) }, { type: 'settle' }],
    };
    const pagerefs: string[] = [];
    let label = '';
    const r = await replay(script, '.', {
      onMessage: (m) => {
        if (m.type === 'page' && m.index === 0 && m.output.kind !== 'svg') {
          // A pdf-objects bundle: the content stream is one of the page's own objects.
          const t = pageText(m.output.kind === 'pdf-file' ? m.output.bytes : Buffer.concat(m.output.own.map((o) => o.bytes)));
          const x = /xx(\S*?)yy/.exec(t);
          if (x) pagerefs.push(x[1]!);
        }
        if (m.type === 'status' && m.phase === 'settled') label = pagerefs.at(-1) ?? '';
      },
    });
    expect(r.failures).toEqual([]);
    expect(r.checks.settled).toBeGreaterThanOrEqual(2);
    // Before the edit the label is on page 2; after it, on page 3, and page 1 says so.
    expect(pagerefs).toContain('2');
    expect(label).toBe('3');
  });

  describe('gate 3: invalid edits leave the session alive, report diagnostics, and the next valid edit is served', () => {
    const dir = path.join(REPO_ROOT, 'corpus/article');
    const text = fs.readFileSync(path.join(dir, 'main.tex'), 'utf8');
    const at = Buffer.byteLength(text.slice(0, text.indexOf('Look at a page')));
    const end = Buffer.byteLength(text.slice(0, text.indexOf('\\end{document}')));
    const cases: Array<[string, ScriptEvent[]]> = [
      ['unbalanced brace: an extra }', [{ type: 'edit', file: 'main.tex', from: at, to: at, insert: '}' }]],
      // An unclosed { is no TeX error ("\end occurred inside a group" goes to the log only): the
      // session must still settle, equal to the clean run.
      ['unbalanced brace: an unclosed {', [{ type: 'edit', file: 'main.tex', from: at, to: at, insert: '{' }]],
      ['undefined command', [{ type: 'edit', file: 'main.tex', from: at, to: at, insert: '\\undefinedcommand ' }]],
      ['deleted \\end{document}', [{ type: 'edit', file: 'main.tex', from: end, to: end + 14, insert: '' }]],
      ['missing \\input file', [{ type: 'edit', file: 'main.tex', from: at, to: at, insert: '\\input{no-such-file}' }]],
    ];
    for (const [name, bad] of cases) {
      it(name, { timeout: 120_000 }, async () => {
        const undo: ScriptEvent =
          bad[0]!.type === 'edit' ? { type: 'write', file: 'main.tex', text } : { type: 'settle' };
        const diags: number[] = [];
        let phaseAfterBad = '';
        const r = await replay(
          { name, project: 'corpus/article', main: 'main.tex', events: [{ type: 'settle' }, ...bad, { type: 'settle' }, undo, { type: 'edit', file: 'main.tex', from: at, to: at, insert: 'Valid. ' }, { type: 'settle' }] },
          REPO_ROOT,
          {
            onMessage: (m) => {
              if (m.type === 'diagnostics') diags.push(m.items.filter((d) => d.severity === 'error').length);
              if (m.type === 'status' && (m.phase === 'settled' || m.phase === 'failed') && !phaseAfterBad && diags.some((n) => n > 0)) phaseAfterBad = m.phase;
            },
          },
        );
        expect(r.failures).toEqual([]);
        if (!name.includes('unclosed')) {
          expect(diags.some((n) => n > 0)).toBe(true);
          expect(phaseAfterBad).not.toBe('');
        }
        expect(r.client.phase).toBe('settled');
        expect(r.client.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
        expect(r.client.current().length).toBe(6);
      });
    }

    it('an endless loop is cut off (default watchdog limits) and recovered from', { timeout: 180_000 }, async () => {
      const seen: string[] = [];
      const stops = new Set<string>();
      const r = await replay(
        {
          name: 'endless',
          project: 'corpus/article',
          main: 'main.tex',
          events: [
            { type: 'settle' },
            { type: 'edit', file: 'main.tex', from: at, to: at, insert: '\\def\\loopy{\\loopy}\\loopy ' },
            { type: 'settle' },
            { type: 'write', file: 'main.tex', text },
            { type: 'settle' },
            { type: 'edit', file: 'main.tex', from: at, to: at, insert: '\\def\\spin{\\relax\\spin}\\spin ' },
            { type: 'settle' },
            { type: 'write', file: 'main.tex', text },
            { type: 'settle' },
          ],
        },
        REPO_ROOT,
        {
          pollLimit: undefined,
          loopLimit: 5_000_000,
          onMessage: (m) => {
            if (m.type === 'status') seen.push(`${m.phase}${m.detail ? `:${m.detail}` : ''}`);
            if (m.type === 'diagnostics') for (const d of m.items) if (d.fatal) stops.add(`${d.kind} ${d.file}:${d.line} ${d.message}`);
          },
        },
      );
      expect(r.failures).toEqual([]);
      // Both loops are said in words (docs/03 "When the engine stops"), each at its line: the
      // poll watchdog (no return to the main loop) and the loop watchdog (no input, no page).
      expect(seen.filter((x) => x === 'failed:stopped: the document seems to be in an endless loop').length).toBeGreaterThanOrEqual(2);
      const line = text.slice(0, at).split('\n').length;
      expect([...stops].sort()).toEqual([
        `internal main.tex:${line} the document seems to be in an endless loop: 5000000 quiescent points without reading input or shipping a page`,
        `internal main.tex:${line} the document seems to be in an endless loop: the run was stopped (no return to the main loop)`,
      ]);
      expect(r.client.phase).toBe('settled');
      expect(r.client.current().length).toBe(6);
    });
  });

  it('a forward request is heard as where the cursor went: a jump there is prepared before the view says so', { timeout: 120_000 }, async () => {
    // The application asks forward search at once when the cursor moves without an edit and sends
    // its view 150 ms later (docs/03, "Following the cursor"): a key typed straight after a click
    // finds the place prepared.
    const dir = path.join(REPO_ROOT, 'corpus/article');
    const replies: number[] = [];
    let settled: (() => void) | null = null;
    const session = new Session({
      emit: (m: SessionMessage) => {
        if (m.type === 'forward' && m.id !== 0) replies.push(m.id);
        if (m.type === 'status' && m.phase === 'settled' && session.conductor?.quiet !== false) settled?.();
      },
      cacheDir: '/tmp',
    });
    const wait = () => new Promise<void>((r) => (settled = r));
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const quiet = async () => {
      for (let k = 0; k < 400 && !session.conductor?.quiet; k++) await sleep(10);
    };
    let w = wait();
    session.receive({ type: 'open', root: dir, main: 'main.tex', engine: 'pdflatex', settings: { shellEscape: 'off', bibliography: 'none', date: { fixed: 1735732800 } } });
    await w;
    const text = fs.readFileSync(path.join(dir, 'main.tex'), 'utf8');
    const near = Buffer.byteLength(text.slice(0, text.indexOf('Look at a page')));
    const far = Buffer.byteLength(text.slice(0, text.lastIndexOf('\n\n', text.indexOf('\\end{document}') - 2) + 2));
    w = wait();
    session.receive({ type: 'files', changes: [{ file: 'main.tex', version: 1, edits: [{ from: near, to: near, insert: new TextEncoder().encode('Now, ') }] }] });
    session.receive({ type: 'view', pages: null, cursor: { file: 'main.tex', offset: near + 5 }, follow: true });
    await w;
    // The typing place is prepared after a rest; then nothing more is to be done.
    await sleep(500);
    await quiet();
    const c = session.conductor!;
    const before = c.counts.repositions as number;
    session.receive({ type: 'forward', file: 'main.tex', offset: far + 5, id: 7 });
    expect(replies).toEqual([7]);
    for (let k = 0; k < 200 && (c.counts.repositions as number) === before; k++) await sleep(10);
    await quiet();
    expect(c.counts.repositions as number).toBe(before + 1);
    // The view still says where it said; the place prepared is the one asked about.
    expect(c.currentView.cursor).toEqual({ file: 'main.tex', offset: near + 5 });
    // The view that follows, to the same place, prepares nothing again.
    session.receive({ type: 'view', pages: null, cursor: { file: 'main.tex', offset: far + 5 }, follow: true });
    await sleep(300);
    await quiet();
    expect(c.counts.repositions as number).toBe(before + 1);
    session.dispose();
  });
});

describe.skipIf(!tree)('session over a MessagePort', () => {
  it('serves the protocol on a worker_threads MessageChannel', { timeout: 60_000 }, async () => {
    const { MessageChannel } = await import('node:worker_threads');
    const { serveSession } = await import('../../src/actor/port.ts');
    const ch = new MessageChannel();
    const served = serveSession(ch.port1, createSession, '/tmp');
    const client = new ClientView();
    const done = new Promise<void>((resolve) => {
      ch.port2.on('message', (m: SessionMessage) => {
        client.receive(m);
        if (m.type === 'status' && m.phase === 'settled') resolve();
      });
    });
    ch.port2.postMessage({ type: 'open', root: path.join(REPO_ROOT, 'corpus/article'), main: 'main.tex', engine: 'pdflatex', settings: { shellEscape: 'off', bibliography: 'none', date: { fixed: 1735732800 } } });
    await done;
    expect(client.current().length).toBe(6);
    expect(client.violations).toEqual([]);
    await served.dispose();
    ch.port2.close();
  });
});

describe('no TeX Live', () => {
  it('one error diagnostic saying TeXforge needs TeX Live and where to get it; the session fails', async () => {
    const msgs: SessionMessage[] = [];
    const session = new Session(
      { emit: (m: SessionMessage) => void msgs.push(m), cacheDir: '/tmp' },
      {
        autoRun: false,
        // No TeX Live (ignored) and no built-in tree.
        distribution: (o) => openDistribution({ ...o, prefer: 'builtin', resources: { ...defaultResources(), builtinTree: path.join(REPO_ROOT, 'no-such-tree') } }),
      },
    );
    session.receive({ type: 'open', root: path.join(REPO_ROOT, 'corpus/hello'), main: 'main.tex', engine: 'pdflatex', settings: { shellEscape: 'off', bibliography: 'none', date: { fixed: 1735732800 } } });
    for (let i = 0; i < 20 && (await session.step()).busy; i++);
    const d = msgs.filter((m) => m.type === 'diagnostics').flatMap((m) => m.items);
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ severity: 'error', kind: 'tool' });
    expect(d[0]!.message).toMatch(/TeXforge needs TeX Live/);
    expect(d[0]!.message).toMatch(/https:\/\/tug\.org\/texlive\//);
    expect(d[0]!.message).toMatch(/MacTeX/);
    expect(msgs.filter((m) => m.type === 'status').at(-1)).toMatchObject({ phase: 'failed', detail: 'no TeX Live' });
    session.dispose();
  });
});
