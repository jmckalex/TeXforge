/**
 * Scripts as the window runs them (renderer/scripts/host.ts, serve.ts; docs/18 §7, §8): the
 * window's host with the sandbox in-process instead of in a worker, on an editor state.
 *
 * - A command's edits land in the editor as one undo step.
 * - `tf.run` reaches only the allow list (shared/commands/script-allowed.ts): a command that
 *   changes a permission, writes a file, exports, publishes or opens anything is refused before
 *   the window is asked, and the script's error says so.
 * - `tf.project.read` stays in the project.
 */

import { history, undo } from '@codemirror/commands';
import { EditorSelection, EditorState, type TransactionSpec } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import RELEASE_SYNC from '@jitl/quickjs-wasmfile-release-sync';
import { newQuickJSWASMModuleFromVariant, type QuickJSWASMModule } from 'quickjs-emscripten-core';
import { beforeAll, describe, expect, it } from 'vitest';

import { oneStepSupport } from '@texforge/editor';
import { SnippetLibrary, type Command } from '@texforge/editor/snippets';

import { COMMANDS } from '../src/shared/commands/index.ts';
import { scriptMayRun } from '../src/shared/commands/script-allowed.ts';
import { WindowScripts, type ScriptWindow, type ScriptWorker } from '../src/renderer/scripts/host.ts';
import { Sandbox } from '../src/renderer/scripts/sandbox.ts';
import { serveSandbox, type FromWorker } from '../src/renderer/scripts/serve.ts';
import { syncVariant } from '../src/renderer/scripts/variant.ts';

let quickjs: QuickJSWASMModule;
beforeAll(async () => {
  quickjs = await newQuickJSWASMModuleFromVariant(syncVariant(RELEASE_SYNC));
});

/** The worker, in-process: the same message handling (serve.ts), the same sandbox. */
function inProcess(): ScriptWorker {
  const w: ScriptWorker = {
    onmessage: null,
    onerror: null,
    terminate() {},
    postMessage: (m) => queueMicrotask(() => handle(m)),
  };
  const handle = serveSandbox(async () => new Sandbox(quickjs), (m: FromWorker) => queueMicrotask(() => w.onmessage?.({ data: m } as MessageEvent<FromWorker>)));
  return w;
}

function fakeView(doc: string, from: number, to = from): EditorView {
  const v = {
    state: EditorState.create({ doc, selection: EditorSelection.range(from, to), extensions: [history(), oneStepSupport(), EditorState.allowMultipleSelections.of(true)] }),
    composing: false,
    dispatch(...specs: TransactionSpec[]) {
      v.state = v.state.update(...specs).state;
    },
  };
  return v as unknown as EditorView;
}

function setup(doc: string, from: number, to = from) {
  const view = fakeView(doc, from, to);
  const ran: string[] = [];
  const reports: string[] = [];
  const reads: string[] = [];
  const win: ScriptWindow = {
    view: () => view,
    file: () => 'main.tex',
    main: () => 'main.tex',
    labels: () => [{ key: 'eq:one' }],
    citations: () => [],
    packages: () => [],
    preamble: () => '',
    ask: async () => null,
    choose: async () => null,
    read: async (p) => {
      reads.push(p);
      return `text of ${p}`;
    },
    files: async () => ['main.tex', 'refs.bib'],
    run: async (id) => {
      ran.push(id);
      return true;
    },
    addPackage: async () => undefined,
    message: () => undefined,
    report: (e) => reports.push(e),
  };
  return { view, ran, reports, reads, host: new WindowScripts(win, inProcess) };
}

function command(code: string): Command {
  const lib = new SnippetLibrary([{ source: 'user', file: 'mine.snippets', text: `command test "Test"\n${code}\nendcommand\n` }]);
  expect(lib.problems.filter((p) => p.severity === 'error')).toEqual([]);
  return lib.commands[0]!;
}

describe('a command run by the window', () => {
  it('changes the editor as one undo step', async () => {
    const { view, host, reports } = setup('Hello world', 6, 11);
    const ok = await host.command(command('tf.selection.wrap("\\\\emph{", "}");\ntf.doc.insert(tf.doc.length, " again");'));
    expect(reports).toEqual([]);
    expect(ok).toBe(true);
    expect(view.state.doc.toString()).toBe('Hello \\emph{world} again');
    undo(view);
    expect(view.state.doc.toString()).toBe('Hello world');
  });

  it('reports an error with the file and line, and changes nothing', async () => {
    const { view, host, reports } = setup('Hello', 0);
    const ok = await host.command(command('tf.insert("x");\nnope();'));
    expect(ok).toBe(false);
    expect(view.state.doc.toString()).toBe('Hello');
    expect(reports[0]).toMatch(/mine\.snippets.*line 3|line 3.*mine\.snippets/);
  });
});

describe('tf.run reaches only the allow list', () => {
  const refused = ['project.settings', 'menu:save', 'menu:save-as', 'menu:export-pdf', 'menu:outside-files', 'menu:settings', 'file.export-pdf', 'user.anything', 'nonsense'];

  it.each(refused)('refuses %s before the window is asked', async (id) => {
    const { host, ran, reports } = setup('Hello', 0);
    const ok = await host.command(command(`await tf.run(${JSON.stringify(id)});`));
    expect(ok).toBe(false);
    expect(ran).toEqual([]);
    expect(reports.join('\n')).toMatch(/is not a command scripts may run/);
  });

  it('runs an allowed command', async () => {
    const { host, ran, reports } = setup('Hello', 0);
    expect(await host.command(command('await tf.run("edit.toggle-comment");\nawait tf.run("menu:rewrap-paragraph");'))).toBe(true);
    expect(reports).toEqual([]);
    expect(ran).toEqual(['edit.toggle-comment', 'menu:rewrap-paragraph']);
  });

  it('refuses every command that runs in main (permissions, files, programs)', () => {
    const main = COMMANDS.filter((c) => c.run === 'main');
    expect(main.length).toBeGreaterThan(0);
    for (const c of main) expect(scriptMayRun(c.id), c.id).toBe(false);
  });
});

describe('tf.project.read', () => {
  it('reads a project path and refuses one outside', async () => {
    const { host, reads, reports } = setup('Hello', 0);
    expect(await host.command(command('tf.insert(await tf.project.read("refs.bib"));'))).toBe(true);
    expect(reads).toEqual(['refs.bib']);
    for (const p of ['../secret.tex', '/etc/hosts', 'a/../../b.tex', '~/x.tex']) {
      expect(await host.command(command(`await tf.project.read(${JSON.stringify(p)});`))).toBe(false);
    }
    expect(reads).toEqual(['refs.bib']);
    expect(reports.length).toBe(4);
  });
});
