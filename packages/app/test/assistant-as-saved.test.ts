// What the window says of its typesetting (renderer/assistant-link.ts, docs/23 §8): the open files
// with unsaved changes that it read as they are saved, because they lie outside the folder of a
// paper in a subfolder (core session/paper-folder.ts). Node has no document, so the few elements the
// link makes are stood in for.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AssistantLink } from '../src/renderer/assistant-link.ts';
import type { AssistantAnswer, AssistantRequest } from '../src/shared/assistant-api.ts';

function element(): HTMLElement {
  const el = { className: '', title: '', textContent: '', hidden: false, append: () => undefined, setAttribute: () => undefined, addEventListener: () => undefined };
  return el as unknown as HTMLElement;
}

beforeEach(() => {
  vi.stubGlobal('document', { createElement: () => element() });
  // (dom.ts appends an element as it is, and anything else as text)
  vi.stubGlobal('Node', Object);
});
afterEach(() => vi.unstubAllGlobals());

/** `as_saved` of the window's answer about `main`, which read `inputs`, with these files open (true: unsaved changes). */
async function asSaved(main: string, inputs: string[] | null, open: Array<[string, boolean]>): Promise<unknown> {
  const handlers = new Map<string, (payload: unknown) => void>();
  let answer: AssistantAnswer | undefined;
  new AssistantLink({
    api: {
      on: (name: string, fn: (payload: unknown) => void) => (handlers.set(name, fn), () => undefined),
      assistant: { answer: (_nonce: string, a: AssistantAnswer) => void (answer = a), disconnect: () => undefined },
    } as never,
    editor: () => ({
      tabs: () => open.map(([file]) => file),
      buffers: () => open.map(([file, dirty]) => ({ file, version: 2, dirty })),
      outsideState: () => null,
      applyOutside: () => false,
      suggest: () => false,
      lineNow: (_file: string, line: number) => line,
    }),
    bar: element(),
    notice: () => undefined,
    closeNotice: () => undefined,
    snapshot: () => ({ doc: { main, engine: 'pdflatex' }, messages: inputs === null ? [] : [{ type: 'structure', outline: [], labels: [], citations: [], inputs }] }),
    diagnostics: () => [],
    send: () => undefined,
    nextId: () => 1,
    changeEpoch: () => 0,
    readFile: async () => {
      throw new Error('not here');
    },
  });
  handlers.get('assistant-request')!({ nonce: 'n1', review: false, op: 'doc', wait: false } as AssistantRequest);
  await vi.waitFor(() => expect(answer).toBeDefined());
  expect(answer).toMatchObject({ ok: true });
  return (answer as unknown as { result: { as_saved?: unknown } }).result.as_saved;
}

const KOREAN = 'shared/공통.tex';

describe('the files the window typesets as they are saved', () => {
  // (the document names a file in composed letters; the Mac's file list has them in pieces)
  const inputs = ['papers/one/main.tex', 'papers/one/sections/method.tex', 'shared/common.tex', 'shared/refs.bib', KOREAN.normalize('NFC'), 'papers/one-more/notes.tex'];

  it('are those outside the paper’s folder that it read and that have unsaved changes', async () => {
    const open: Array<[string, boolean]> = [
      ['papers/one/main.tex', true],
      ['shared/common.tex', true],
      ['papers/one/sections/method.tex', true],
      ['shared/refs.bib', false],
      [KOREAN.normalize('NFD'), true],
      // (not read by this document; and a folder whose name only begins like the paper's)
      ['papers/two/main.tex', true],
      ['papers/one-more/notes.tex', true],
    ];
    expect(await asSaved('papers/one/main.tex', inputs, open)).toEqual(['shared/common.tex', KOREAN.normalize('NFD'), 'papers/one-more/notes.tex']);
  });

  it('are none for a main file at the top of the opened folder, with nothing unsaved, or before a run has said what it read', async () => {
    expect(await asSaved('main.tex', ['main.tex', 'shared/common.tex'], [['shared/common.tex', true]])).toBeUndefined();
    expect(await asSaved('papers/one/main.tex', inputs, [['shared/common.tex', false], ['papers/one/main.tex', true]])).toBeUndefined();
    expect(await asSaved('papers/one/main.tex', null, [['shared/common.tex', true]])).toBeUndefined();
  });
});
