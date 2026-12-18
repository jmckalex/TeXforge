/**
 * The scripts' sandbox (renderer/scripts/sandbox.ts, prelude.ts; docs/18 §6, §8), under Node with
 * the WebAssembly the window's worker uses: code sees the language and `tf`, nothing of the host;
 * time and memory are limited; errors name the file and line; the document model follows the
 * script's own changes; calls out go through the one door, with the changes so far.
 */

import RELEASE_SYNC from '@jitl/quickjs-wasmfile-release-sync';
import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core';
import { beforeAll, describe, expect, it } from 'vitest';

import { Sandbox, type HostCall, type RunRequest } from '../src/renderer/scripts/sandbox.ts';
import { syncVariant } from '../src/renderer/scripts/variant.ts';

let box: Sandbox;
beforeAll(async () => {
  box = new Sandbox(await newQuickJSWASMModuleFromVariant(syncVariant(RELEASE_SYNC)));
});

const snapshot = (o: Record<string, unknown> = {}) =>
  JSON.stringify({ kind: 'command', text: 'Hello world', sels: [[6, 11]], file: 'main.tex', name: 'main.tex', main: 'main.tex', context: { math: null, env: null, envs: [] }, labels: [{ key: 'eq:1' }, { key: 'eq:2' }], citations: [], packages: ['amsmath'], preamble: '', match: [], visual: '', ...o });
const req = (kind: RunRequest['kind'], source: string, o: Partial<RunRequest> & { snap?: Record<string, unknown> } = {}): RunRequest => ({
  kind,
  file: o.file ?? 'mine.snippets',
  globals: o.globals ?? [],
  pieces: o.pieces ?? [{ source, line: 10 }],
  snapshot: snapshot({ kind, ...(o.snap ?? {}) }),
});
const noCalls: HostCall = async (name) => {
  throw new Error(`unexpected call ${name}`);
};
const effects = (finish: string | null) => JSON.parse(finish ?? 'null') as { effects: Array<Record<string, unknown>>; sels: number[][] };

describe('the sandbox', () => {
  it('computes a snippet’s text, as an expression or with return', async () => {
    const r = await box.run(req('snippet', '', { pieces: [{ source: '1 + 2', line: 3 }, { source: 'const n = tf.labels.length;\nreturn "n=" + n;', line: 4 }], snap: { match: ['bmat2x3', 'b', '2', '3'] } }), noCalls);
    expect(r).toMatchObject({ ok: true, values: ['3', 'n=2'] });
    const m = await box.run(req('snippet', 'match[2] * match[3]', { snap: { match: ['bmat2x3', 'b', '2', '3'] } }), noCalls);
    expect(m.values).toEqual(['6']);
  });

  it('has nothing of the host: no require, process, fetch, timers or eval of the host', async () => {
    const r = await box.run(
      req('snippet', '[typeof require, typeof process, typeof fetch, typeof setTimeout, typeof XMLHttpRequest, typeof importScripts, typeof window, typeof globalThis.Deno].join()'),
      noCalls,
    );
    expect(r.values).toEqual(['undefined,undefined,undefined,undefined,undefined,undefined,undefined,undefined']);
  });

  it('keeps a file’s global code, and files apart', async () => {
    const globals = [{ source: 'function twice(x) { return x + x; }\nvar counter = 0;', line: 2 }];
    expect((await box.run(req('snippet', 'twice("ab")', { globals }), noCalls)).values).toEqual(['abab']);
    const other = await box.run(req('snippet', 'typeof twice', { file: 'other.snippets' }), noCalls);
    expect(other.values).toEqual(['undefined']);
  });

  it('stops code that runs too long, and goes on working', async () => {
    const r = await box.run(req('snippet', 'while (true) {}'), noCalls);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/mine\.snippets: took too long and was stopped/);
    expect((await box.run(req('snippet', '"after"'), noCalls)).values).toEqual(['after']);
  });

  it('stops code that takes too much memory', async () => {
    const r = await box.run(req('command', 'const a = []; for (;;) a.push("x".repeat(1 << 20));'), noCalls);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/memory|too long/);
    expect((await box.run(req('snippet', '"still here"'), noCalls)).values).toEqual(['still here']);
  });

  it('names the file and line of an error', async () => {
    const r = await box.run(req('command', 'const x = 1;\nundefinedFunction();', { pieces: [{ source: 'const x = 1;\nundefinedFunction();', line: 20 }] }), noCalls);
    expect(r.error).toMatch(/^mine\.snippets: line 21: ReferenceError/);
    const g = await box.run(req('snippet', '1', { file: 'g.snippets', globals: [{ source: 'let a = 1;\nnope();', line: 5 }] }), noCalls);
    expect(g.error).toMatch(/^g\.snippets: global js: line 6: ReferenceError/);
  });

  it('follows the script’s own changes in the document and the selection', async () => {
    const r = await box.run(
      req('command', 'tf.selection.wrap("\\\\emph{", "}");\nconst after = tf.doc.text;\ntf.doc.insert(0, ">");\ntf.message(after + "|" + tf.selection.text);'),
      noCalls,
    );
    expect(r.ok).toBe(true);
    const f = effects(r.finish);
    expect(f.effects.map((e) => e.k)).toEqual(['change', 'change', 'change', 'message']);
    expect(f.effects.at(-1)!.text).toBe('Hello \\emph{world}|world');
    expect(f.sels).toEqual([[13, 18]]);
  });

  it('refuses document changes in a snippet’s code', async () => {
    const r = await box.run(req('snippet', 'tf.doc.insert(0, "x")'), noCalls);
    expect(r.error).toMatch(/is for commands/);
  });

  it('asks the window, with the changes so far, and waits without the clock running', async () => {
    const calls: Array<[string, unknown]> = [];
    const call: HostCall = async (name, payload) => {
      calls.push([name, JSON.parse(payload)]);
      await new Promise((r) => setTimeout(r, 300)); // longer than a snippet's limit
      if (name === 'ask') return JSON.stringify({ value: 'answer' });
      return JSON.stringify({ value: true, snapshot: { text: 'new text', sels: [[3, 3]] } });
    };
    const r = await box.run(req('command', 'tf.insert("X");\nconst a = await tf.ask("Name?", "x");\nawait tf.run("edit.toggle-comment");\ntf.message(a + ":" + tf.doc.text + ":" + tf.cursor.offset);'), call);
    expect(r.ok).toBe(true);
    expect(calls.map((c) => c[0])).toEqual(['ask', 'run']);
    expect((calls[1]![1] as { batch: { effects: unknown[] } }).batch.effects).toHaveLength(1);
    expect(effects(r.finish).effects).toEqual([{ k: 'message', text: 'answer:new text:3' }]);
    // a snippet's code waiting for an answer is not stopped by its 250 ms either
    const s = await box.run(req('snippet', 'await tf.ask("Size?")'), call);
    expect(s.values).toEqual(['answer']);
  });

  it('says a condition’s verdict and gives live code the fields', async () => {
    expect((await box.run(req('condition', 'tf.context.math === null'), noCalls)).values).toEqual(['true']);
    expect((await box.run(req('live', 't[1].toUpperCase() + t[2].length', { snap: { fields: ['', 'ab', 'xyz'] } }), noCalls)).values).toEqual(['AB3']);
  });

  it('has the helpers', async () => {
    const r = await box.run(req('snippet', 'tf.slug("Main Results: \\\\emph{Part} Two") + " " + tex`\\frac{1}{2}` + " " + tf.escapeRegExp("a.b")'), noCalls);
    expect(r.values).toEqual(['main-results-part-two \\frac{1}{2} a\\.b']);
  });
});
