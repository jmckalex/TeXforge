/**
 * Images by drag and paste (docs/09 §7, "Assistance").
 *
 * Dropping a PNG, JPEG or PDF file on the source inserts a `figure` with `\includegraphics`,
 * `\caption` and `\label` where it was dropped (only the `\includegraphics` inside a figure
 * already). The path is relative to the main file's folder when the file is in the project, its
 * full path otherwise; nothing is asked. Pasting an image (a screenshot) saves it as a PNG in
 * the project, in the first `\graphicspath` folder or in `figures` beside the main file, under a
 * dated name that never overwrites anything, and inserts the same figure. Main does the file
 * work, inside the project only (main/assist/images.ts). Text is pasted as it always was.
 *
 * The insertion is one undo step; undoing it leaves a saved file where it is (the notice says
 * so, with Reveal in Finder).
 */

import { isolateHistory } from '@codemirror/commands';
import { EditorSelection, type EditorState, type TransactionSpec } from '@codemirror/state';
import { EditorView, ViewPlugin } from '@codemirror/view';
import { wrapSettings } from '../wrap.ts';
import { openEnvironments } from './completion.ts';

/** The user event of an image insertion: not an input event, so hard wrap leaves it alone. */
export const IMAGE_EVENT = 'assist.image';

export const IMAGE_FILE = /\.(png|jpe?g|pdf)$/i;
const FIGURE_ENVS = /^(figure|figure\*|wrapfigure|subfigure|sidewaysfigure|SCfigure|marginfigure)$/;

export interface ImageRef {
  /** What `\includegraphics` gets: relative to the main file's folder, or a full path. */
  ref: string;
}

/** A label for a file: `fig:` and its base name, made safe, and new in this document. */
export function labelFor(ref: string, doc: string): string {
  const base = ref.split(/[\\/]/).pop()!.replace(/\.[^.]+$/, '');
  const stem = 'fig:' + (base.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'image');
  let key = stem;
  for (let k = 2; doc.includes(`\\label{${key}}`); k++) key = `${stem}-${k}`;
  return key;
}

/**
 * The transaction inserting images at `pos`: a figure for each (on lines of their own), or only
 * `\includegraphics` when `pos` is inside a figure. The cursor goes into the first caption.
 */
/**
 * Where an insertion at `pos` goes: there, unless that would split a word, a command, a brace
 * group or a comment of the line (the rest of a comment would become text): then at the line's end.
 */
export function settledPosition(state: EditorState, pos: number): number {
  const line = state.doc.lineAt(pos);
  const before = state.sliceDoc(line.from, pos);
  const after = state.sliceDoc(pos, line.to);
  if (before.trim() === '' || after.trim() === '') return pos;
  const plain = before.replace(/\\./g, 'xx');
  const inComment = plain.includes('%');
  let depth = 0;
  for (const c of plain) depth += c === '{' ? 1 : c === '}' ? -1 : 0;
  const midToken = /\S$/.test(before) && /^\S/.test(after);
  return midToken || inComment || depth > 0 ? line.to : pos;
}

export function imageInsertion(state: EditorState, at: number, images: readonly ImageRef[]): TransactionSpec | null {
  if (images.length === 0) return null;
  const pos = settledPosition(state, at);
  const s = state.facet(wrapSettings);
  const unit = s.indentStyle === 'tab' ? '\t' : ' '.repeat(Math.max(1, s.indent || 2));
  const line = state.doc.lineAt(pos);
  const indent = /^[ \t]*/.exec(line.text)![0];
  const inFigure = openEnvironments(state, pos).some((e) => FIGURE_ENVS.test(e));
  const doc = state.doc.toString();
  if (inFigure) {
    // on a line of its own too, at the figure's indentation
    const text = images.map((i) => `\\includegraphics[width=\\linewidth]{${i.ref}}`).join(`\n${indent}`);
    const prefix = state.sliceDoc(line.from, pos).trim() === '' ? '' : '\n' + indent;
    const suffix = state.sliceDoc(pos, line.to).trim() === '' ? '' : '\n' + indent;
    const insert = prefix + text + suffix;
    return { changes: { from: pos, insert }, selection: EditorSelection.cursor(pos + prefix.length + text.length), userEvent: IMAGE_EVENT, annotations: isolateHistory.of('full'), scrollIntoView: true };
  }
  const blocks: string[] = [];
  let used = doc;
  for (const img of images) {
    const label = labelFor(img.ref, used);
    used += `\\label{${label}}`;
    const lines = ['\\begin{figure}[htbp]', `${unit}\\centering`, `${unit}\\includegraphics[width=\\linewidth]{${img.ref}}`, `${unit}\\caption{}`, `${unit}\\label{${label}}`, '\\end{figure}'];
    blocks.push(lines.join('\n' + indent));
  }
  const body = blocks.join('\n\n' + indent);
  const caret = body.indexOf('\\caption{') + '\\caption{'.length;
  // on lines of their own: the line where the drop was is broken if there is text on either side
  const before = state.sliceDoc(line.from, pos);
  const after = state.sliceDoc(pos, line.to);
  let from: number;
  let to: number;
  let prefix: string;
  let suffix: string;
  if (before.trim() === '' && after.trim() === '') {
    [from, to, prefix, suffix] = [line.from, line.to, indent, ''];
  } else if (before.trim() === '') {
    [from, to, prefix, suffix] = [line.from, line.from, indent, '\n'];
  } else if (after.trim() === '') {
    [from, to, prefix, suffix] = [line.from + before.trimEnd().length, line.to, '\n' + indent, ''];
  } else {
    [from, to, prefix, suffix] = [line.from + before.trimEnd().length, pos + (after.length - after.trimStart().length), '\n' + indent, '\n' + indent];
  }
  return {
    changes: { from, to, insert: prefix + body + suffix },
    selection: EditorSelection.cursor(from + prefix.length + caret),
    userEvent: IMAGE_EVENT,
    annotations: isolateHistory.of('full'),
    scrollIntoView: true,
  };
}

// ---------------------------------------------------------------- the DOM side

export interface ImageNotice {
  id: string;
  tone: 'info' | 'warning' | 'error';
  text: string;
  detail?: string;
  actions?: Array<{ label: string; run(): void; testId?: string }>;
  timeoutMs?: number;
}

/** What the pane gives the handlers: main's file work and the window's notices. */
export interface ImageHost {
  /** The absolute path of a dropped file (Electron's `webUtils.getPathForFile`). */
  pathForFile(file: File): string;
  /** What `\includegraphics` gets for each absolute path (null: not an image main accepts). */
  describe(paths: string[]): Promise<Array<{ path: string; ref: string | null; reason?: string }>>;
  /** Save PNG bytes in the project; the saved file (project-relative) and its reference. */
  save(bytes: Uint8Array, type: string): Promise<{ file: string; ref: string } | { error: string }>;
  reveal(file: string): void;
  notify(n: ImageNotice): void;
  /** The label of the platform's file manager command ("Reveal in Finder"). */
  revealLabel: string;
}

function imageFiles(list: FileList | null | undefined): File[] {
  return [...(list ?? [])].filter((f) => IMAGE_FILE.test(f.name) || /^image\/(png|jpeg)$|^application\/pdf$/.test(f.type));
}

/** Whether a drag carries files (its file list is empty until the drop). */
const carriesFiles = (e: DragEvent): boolean => [...(e.dataTransfer?.types ?? [])].includes('Files');

/**
 * Drops: on the whole editor, the empty space beside the text included (CodeMirror listens on
 * its content only), in the capture phase so that CodeMirror's own drop (which would insert a
 * file's bytes as text) never sees an image.
 */
function dropPlugin(host: () => ImageHost | null) {
  return ViewPlugin.fromClass(
    class {
      readonly #over = (e: DragEvent): void => {
        if (!carriesFiles(e) || host() === null) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      };
      readonly #drop = (e: DragEvent): void => {
        if (dropImages(e, this.view, host)) e.stopPropagation();
      };
      readonly view: EditorView;
      constructor(view: EditorView) {
        this.view = view;
        view.dom.addEventListener('dragover', this.#over, true);
        view.dom.addEventListener('drop', this.#drop, true);
      }
      destroy(): void {
        this.view.dom.removeEventListener('dragover', this.#over, true);
        this.view.dom.removeEventListener('drop', this.#drop, true);
      }
    },
  );
}

/** Insert the images a drop carries; false (and nothing done) when it carries none. */
function dropImages(event: DragEvent, view: EditorView, host: () => ImageHost | null): boolean {
  const h = host();
  const files = imageFiles(event.dataTransfer?.files);
  if (!h || files.length === 0) return false;
  event.preventDefault();
  // beside the text (or below it): the nearest position
  const at = view.posAtCoords({ x: event.clientX, y: event.clientY }, false);
  const startDoc = view.state.doc;
  let paths: string[];
  try {
    paths = files.map((f) => h.pathForFile(f)).filter((p) => p !== '');
  } catch {
    paths = [];
  }
  if (paths.length === 0) return true;
  void h.describe(paths).then((refs) => {
    const ok = refs.filter((r) => r.ref !== null).map((r) => ({ ref: r.ref! }));
    const refused = refs.filter((r) => r.ref === null);
    if (refused.length > 0) h.notify({ id: 'assist-image', tone: 'warning', text: `Not inserted: ${refused.map((r) => r.path.split(/[\\/]/).pop()).join(', ')}`, detail: refused[0]!.reason ?? 'not a PNG, JPEG or PDF file', timeoutMs: 8000 });
    // typed into meanwhile: where the cursor is now
    const pos = view.state.doc === startDoc ? at : view.state.selection.main.head;
    const spec = imageInsertion(view.state, pos, ok);
    if (spec) {
      view.dispatch(spec);
      view.focus();
    }
  });
  return true;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/**
 * A pasted image as PNG bytes, converted here in the sandboxed window when it is another format
 * (JPEG, TIFF, GIF …): main writes PNG only and never decodes an image itself. Null when the
 * window cannot decode it either.
 */
export async function pngBytes(file: Blob): Promise<Uint8Array | null> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (PNG_SIGNATURE.every((x, i) => bytes[i] === x)) return bytes;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return null;
  }
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0);
    return new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
  } finally {
    bitmap.close();
  }
}

/** Drop and paste handlers for a host; inert (null host) in tests and without main. */
export function imageHandlers(host: () => ImageHost | null) {
  return [dropPlugin(host), pasteHandler(host)];
}

function pasteHandler(host: () => ImageHost | null) {
  return EditorView.domEventHandlers({
    paste(event, view) {
      const h = host();
      const data = event.clipboardData;
      if (!h || !data) return false;
      // text is pasted as text, whatever else the clipboard holds (formatted text too: RTF comes as HTML alone)
      if ((data.getData('text/plain') ?? '') !== '') return false;
      if (/>[^<]*[^\s<\u00a0][^<]*</.test((data.getData('text/html') ?? '').replace(/<(script|style|title|head)\b[\s\S]*?<\/\1\s*>|<!--[\s\S]*?-->/gi, ''))) return false;
      const file = [...data.files].find((f) => /^image\//.test(f.type)) ?? [...data.items].find((i) => i.kind === 'file' && /^image\//.test(i.type))?.getAsFile() ?? null;
      if (!file) return false;
      event.preventDefault();
      const at = view.state.selection.main.head;
      const startDoc = view.state.doc;
      void pngBytes(file)
        .then((png) => (png ? h.save(png, 'image/png') : { error: 'the clipboard holds an image this window cannot read' }))
        .catch((err: unknown) => ({ error: String((err as Error)?.message ?? err) }))
        .then((r) => {
          if ('error' in r) {
            h.notify({ id: 'assist-image', tone: 'error', text: 'The pasted image was not saved', detail: r.error, timeoutMs: 10000 });
            return;
          }
          const pos = view.state.doc === startDoc ? at : view.state.selection.main.head;
          const spec = imageInsertion(view.state, pos, [{ ref: r.ref }]);
          if (spec) view.dispatch(spec);
          h.notify({
            id: 'assist-image',
            tone: 'info',
            text: `Saved the pasted image as ${r.file}`,
            detail: 'Undo removes the figure from the text; the file stays.',
            actions: [{ label: h.revealLabel, run: () => h.reveal(r.file), testId: 'assist-image-reveal' }],
            timeoutMs: 15000,
          });
        });
      return true;
    },
  });
}
