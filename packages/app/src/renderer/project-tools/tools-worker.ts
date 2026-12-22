/**
 * The project tools' Web Worker (handover/project-tools.md): the word count, the change marks'
 * line diff and the Notes panel's scan, off the interface thread so that none costs a keystroke
 * anything.
 * Bundled on its own as `tools-worker.js` beside the page (bin/build.ts); it has no access to
 * anything but the messages it is sent.
 */

import { changeHunks, type ChangeHunk } from '../../shared/line-diff.ts';
import { collectNotes, type CollectedNotes, type NoteOptions } from '../../shared/notes.ts';
import { countFragment, countWords, fromFolder, resolveInclude, type CountResult, type Counts } from '../../shared/word-count.ts';

export type ToToolsWorker =
  /** Count `main` and what it includes; `files` has the texts known (null: known to be absent). */
  | { type: 'count'; id: number; main: string; text: string; files: Record<string, string | null> }
  /** Count a selection as running text. */
  | { type: 'fragment'; id: number; text: string }
  /** The change marks: `text` against the base kept under `key` (sent with `base` the first time). */
  | { type: 'diff'; id: number; key: string; base?: string; text: string }
  /** The notes of `main` and what it brings in; `files` has the texts known (null: known to be absent). */
  | { type: 'notes'; id: number; main: string; files: Record<string, string | null>; options: NoteOptions };

export type FromToolsWorker =
  | { type: 'count'; id: number; result: CountResult; wanted: string[]; ms: number }
  | { type: 'fragment'; id: number; counts: Counts }
  | { type: 'diff'; id: number; hunks: ChangeHunk[]; ms: number }
  | { type: 'notes'; id: number; result: CollectedNotes; ms: number }
  /** The base for this key is not kept (any more): send it again. */
  | { type: 'need-base'; id: number; key: string }
  | { type: 'error'; id: number; message: string };

interface Scope {
  onmessage: ((ev: MessageEvent<ToToolsWorker>) => void) | null;
  postMessage(m: FromToolsWorker): void;
}

/** Bases by key, the most recently used last (a few files' HEAD copies). */
const bases = new Map<string, string>();
const MAX_BASES = 8;

export function handle(m: ToToolsWorker): FromToolsWorker {
  try {
    switch (m.type) {
      case 'count': {
        const t0 = performance.now();
        const wanted = new Set<string>();
        // TeX runs in the main file's folder: names are relative to it
        const slash = m.main.lastIndexOf('/');
        const folder = slash < 0 ? '' : m.main.slice(0, slash + 1);
        const result = countWords(m.main, m.text, {
          read: (name) => {
            if (name in m.files) return m.files[name] ?? null;
            wanted.add(name);
            return null;
          },
          resolve: (name, kind, dir) => resolveInclude(name, kind, dir).map((f) => fromFolder(folder, f)),
        });
        return { type: 'count', id: m.id, result, wanted: [...wanted], ms: performance.now() - t0 };
      }
      case 'fragment':
        return { type: 'fragment', id: m.id, counts: countFragment(m.text) };
      case 'notes': {
        const t0 = performance.now();
        const result = collectNotes(m.main, m.files, m.options);
        return { type: 'notes', id: m.id, result, ms: performance.now() - t0 };
      }
      case 'diff': {
        let base = m.base;
        if (base !== undefined) bases.set(m.key, base);
        else base = bases.get(m.key);
        if (base === undefined) return { type: 'need-base', id: m.id, key: m.key };
        bases.delete(m.key);
        bases.set(m.key, base);
        while (bases.size > MAX_BASES) bases.delete(bases.keys().next().value!);
        const t0 = performance.now();
        const hunks = changeHunks(base, m.text);
        return { type: 'diff', id: m.id, hunks, ms: performance.now() - t0 };
      }
    }
  } catch (err) {
    return { type: 'error', id: (m as { id: number }).id, message: (err as Error)?.message ?? String(err) };
  }
}

// in the worker only (the interface thread imports `handle` as its fallback)
if (typeof (globalThis as { WorkerGlobalScope?: unknown }).WorkerGlobalScope !== 'undefined') {
  const scope = globalThis as unknown as Scope;
  scope.onmessage = (ev) => scope.postMessage(handle(ev.data));
}
