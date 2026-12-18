/**
 * Keyboard macros (docs/18 §7): what is typed in the editor is recorded as steps (text, keys,
 * commands run from a menu or the palette) and replayed as if typed again: snippets expand,
 * brackets close, Tab moves through fields. A replay is one undo step (one-step.ts). The mouse is
 * not recorded.
 *
 * A step's key is in CodeMirror's notation (`Mod-ArrowRight`, `Shift-Enter`): what a saved macro's
 * script passes to `tf.keys`.
 */

import { EditorSelection, type Extension } from '@codemirror/state';
import { EditorView, runScopeHandlers } from '@codemirror/view';

import { asOneStep, track, tracked, untrack } from './one-step.ts';

export type MacroStep = { text: string } | { key: string } | { command: string };

const mac = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform);

/** Keys a recording keeps as keys (with or without modifiers); other single characters are text. */
const NAMED = new Set([
  'Enter', 'Tab', 'Backspace', 'Delete', 'Escape', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown', 'Insert',
]);

/** A key event in CodeMirror's notation, or null for one that is not kept (a modifier alone, a dead key). */
export function keyName(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>, isMac = mac): string | null {
  const key = e.key;
  if (!key || key === 'Dead' || key === 'Unidentified' || key === 'Process' || ['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Fn'].includes(key)) return null;
  const mods: string[] = [];
  if (e.shiftKey && (key.length > 1 || e.ctrlKey || e.metaKey)) mods.push('Shift');
  if (e.altKey) mods.push('Alt');
  if (isMac ? e.metaKey : e.ctrlKey) mods.push('Mod');
  if (isMac && e.ctrlKey) mods.push('Ctrl');
  if (!isMac && e.metaKey) mods.push('Meta');
  const name = key === ' ' ? 'Space' : key.length === 1 && mods.length ? key.toLowerCase() : key;
  return [...mods, name].join('-');
}

/** A step's key as a key event, to run through the editor's keymaps. */
export function keyEvent(name: string, isMac = mac): KeyboardEvent {
  const parts = name.split(/-(?!$)/);
  let key = parts.pop()!;
  const has = (m: string) => parts.includes(m);
  if (key === 'Space') key = ' ';
  const shift = has('Shift');
  if (key.length === 1 && shift) key = key.toUpperCase();
  return new KeyboardEvent('keydown', {
    key,
    shiftKey: shift,
    altKey: has('Alt'),
    ctrlKey: (has('Mod') && !isMac) || has('Ctrl'),
    metaKey: (has('Mod') && isMac) || has('Meta'),
    bubbles: true,
    cancelable: true,
  });
}

/** The recording now going on, if any (one per window: the editor on screen records). */
let recording: MacroRecorder | null = null;

export class MacroRecorder {
  readonly steps: MacroStep[] = [];
  /** Keys not recorded (the keys that start, stop and replay macros). */
  readonly ignore: ReadonlySet<string>;
  /** Told after each step (the window's indicator). */
  readonly changed: () => void;

  constructor(ignore: Iterable<string> = [], changed: () => void = () => {}) {
    this.ignore = new Set(ignore);
    this.changed = changed;
  }

  text(t: string): void {
    const last = this.steps.at(-1);
    if (last && 'text' in last) this.steps[this.steps.length - 1] = { text: last.text + t };
    else this.steps.push({ text: t });
    this.changed();
  }

  key(k: string): void {
    if (this.ignore.has(k)) return;
    this.steps.push({ key: k });
    this.changed();
  }

  command(id: string): void {
    this.steps.push({ command: id });
    this.changed();
  }
}

export function startRecording(r: MacroRecorder): void {
  recording = r;
}

export function stopRecording(): MacroStep[] | null {
  const r = recording;
  recording = null;
  return r ? r.steps : null;
}

export function currentRecording(): MacroRecorder | null {
  return recording;
}

/**
 * The editor's side of recording: keys as they go down (before any keymap takes them), text as
 * it is typed, composed or pasted.
 */
export function macroRecording(): Extension {
  return EditorView.domEventObservers({
    keydown(e) {
      const r = recording;
      if (!r || e.isComposing || e.keyCode === 229) return;
      const plain = e.key.length === 1 && !e.ctrlKey && !e.metaKey;
      if (plain) {
        // Alt with a letter on a Mac types a character; elsewhere it is a key
        if (!e.altKey || mac) r.text(e.key);
        else {
          const k = keyName(e);
          if (k) r.key(k);
        }
        return;
      }
      if (NAMED.has(e.key) || e.ctrlKey || e.metaKey || e.altKey) {
        const k = keyName(e);
        if (k) r.key(k);
      }
    },
    compositionend(e) {
      if (recording && e.data) recording.text(e.data);
    },
    paste(e) {
      const t = e.clipboardData?.getData('text/plain');
      if (recording && t) recording.text(t);
    },
  });
}

export interface ReplayOptions {
  /** Run a command step (the window's runner). */
  command?: (id: string) => Promise<boolean> | boolean;
  /** Wait until code snippets started by the step have expanded. */
  settle?: () => Promise<void>;
}

/** Type text as if from the keyboard: input handlers (closing brackets), then auto-expansion. */
export async function typeText(view: EditorView, text: string, settle?: () => Promise<void>): Promise<void> {
  for (const ch of text) {
    const sel = view.state.selection.main;
    const handlers = view.state.facet(EditorView.inputHandler);
    const def = () => view.state.update(view.state.replaceSelection(ch), { userEvent: 'input.type', scrollIntoView: true });
    if (!handlers.some((h) => h(view, sel.from, sel.to, ch, def))) view.dispatch(def());
    // auto-expansion runs in a microtask after the transaction
    await Promise.resolve();
    await Promise.resolve();
    if (settle) await settle();
  }
}

/** One step, on the editor as it is now. */
async function runStep(view: EditorView, step: MacroStep, o: ReplayOptions): Promise<void> {
  if ('text' in step) return typeText(view, step.text, o.settle);
  if ('key' in step) {
    const ev = keyEvent(step.key);
    if (!runScopeHandlers(view, ev, 'editor') && ev.key.length === 1 && !ev.ctrlKey && !ev.metaKey) await typeText(view, ev.key, o.settle);
    await Promise.resolve();
    if (o.settle) await o.settle();
    return;
  }
  if (o.command) await o.command(step.command);
}

/** Replay the steps `times` times, as one undo step. */
export async function replay(view: EditorView, steps: readonly MacroStep[], times = 1, o: ReplayOptions = {}): Promise<void> {
  await asOneStep(view, async () => {
    for (let n = 0; n < times; n++) for (const s of steps) await runStep(view, s, o);
  });
}

/** Replay the steps once on each line the selection covers, from the line's start; one undo step. */
export async function replayOnLines(view: EditorView, steps: readonly MacroStep[], o: ReplayOptions = {}): Promise<number> {
  const sel = view.state.selection.main;
  const first = view.state.doc.lineAt(sel.from).number;
  let last = view.state.doc.lineAt(sel.to).number;
  // a selection that ends at the start of a line does not take that line
  if (last > first && view.state.doc.line(last).from === sel.to) last--;
  const starts: number[] = [];
  for (let i = first; i <= last; i++) starts.push(view.state.doc.line(i).from);
  await asOneStep(view, async () => {
    const id = track(view, starts);
    try {
      for (let i = 0; i < starts.length; i++) {
        const at = tracked(view, id)?.[i];
        if (at === undefined) break;
        view.dispatch({ selection: EditorSelection.cursor(at) });
        for (const s of steps) await runStep(view, s, o);
      }
    } finally {
      untrack(view, id);
    }
  });
  return starts.length;
}

/** A saved macro: the body of a `command` block that does the steps again (`tf.type`, `tf.keys`, `tf.run`). */
export function macroScript(steps: readonly MacroStep[]): string {
  const out: string[] = [];
  let keys: string[] = [];
  const flush = () => {
    if (keys.length) out.push(`await tf.keys(${keys.map((k) => JSON.stringify(k)).join(', ')});`);
    keys = [];
  };
  for (const s of steps) {
    if ('key' in s) {
      keys.push(s.key);
      continue;
    }
    flush();
    if ('text' in s) out.push(`await tf.type(${JSON.stringify(s.text)});`);
    else out.push(`await tf.run(${JSON.stringify(s.command)});`);
  }
  flush();
  return out.join('\n');
}
