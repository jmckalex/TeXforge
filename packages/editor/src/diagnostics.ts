/**
 * Diagnostics from the session as lint markers (docs/09 §7). A `Diagnostics` message replaces
 * every diagnostic at or after its `from` in run order (0: all). Each diagnostic names a file,
 * a line (and `lineTo`) and the version of the file the line refers to; the line is found in
 * that version and mapped through the changes made since, so a marker stays on its text while
 * the user types ahead of the typesetter.
 */

import { lintGutter, setDiagnostics, type Diagnostic as LintDiagnostic } from '@codemirror/lint';
import type { EditorState, Extension, TransactionSpec } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import type { Diagnostic, Diagnostics } from '@texforge/protocol';
import type { FileBuffer } from './buffer.ts';

/** The session's diagnostics, merged in run order. */
export class DiagnosticStore {
  private items: Diagnostic[] = [];

  /** Merge a message; returns the files whose diagnostics changed (null: all). */
  apply(m: Diagnostics): Set<string> | null {
    const before = this.items;
    if (m.from === 0) this.items = [...m.items];
    else this.items = [...before.filter((d) => d.order === undefined || d.order < m.from), ...m.items];
    if (m.from === 0) return null;
    const files = new Set<string>();
    for (const d of before) if (d.order !== undefined && d.order >= m.from && d.file !== undefined) files.add(d.file);
    for (const d of m.items) if (d.file !== undefined) files.add(d.file);
    return files;
  }

  forFile(file: string): Diagnostic[] {
    return this.items.filter((d) => d.file === file);
  }

  all(): readonly Diagnostic[] {
    return this.items;
  }
}

/** The range in the editor's document of lines `line`…`lineTo` of version `version`. */
export function rangeOf(buffer: FileBuffer, state: EditorState, d: Diagnostic): { from: number; to: number } | null {
  if (d.line === undefined) return null;
  const doc = state.doc;
  const old = d.version === undefined ? null : buffer.log.docAt(d.version);
  if (old !== null && d.version !== undefined) {
    if (d.line < 1 || d.line > old.lines) return null;
    const a = old.line(d.line);
    const b = old.line(Math.min(old.lines, Math.max(d.line, d.lineTo ?? d.line)));
    const from = buffer.log.mapPos(d.version, a.from, 1);
    const to = buffer.log.mapPos(d.version, b.to, -1);
    if (from === null || to === null) return null;
    // the log maps to the document the session has; the editor may be ahead of it
    const ahead = buffer.pending;
    const f = ahead ? ahead.mapPos(from, 1) : from;
    const t = ahead ? ahead.mapPos(to, -1) : to;
    return { from: Math.min(f, doc.length), to: Math.min(Math.max(f, t), doc.length) };
  }
  // unknown version: the line as it is now
  const n = Math.min(Math.max(1, d.line), doc.lines);
  const m = Math.min(Math.max(n, d.lineTo ?? n), doc.lines);
  return { from: doc.line(n).from, to: doc.line(m).to };
}

/** A fix offered in an error mark's tooltip (the quick fixes, docs/09 §7): its button's name, and what it does. */
export interface DiagnosticAction {
  name: string;
  run(): void;
}

/** The session's diagnostics as marks, with `extra` marks of the editor's own (a `.bib` file's checks: bib/watch.ts). */
export function lintSpec(buffer: FileBuffer, state: EditorState, items: readonly Diagnostic[], fixes?: (d: Diagnostic) => readonly DiagnosticAction[], extra: readonly LintDiagnostic[] = []): TransactionSpec {
  const out: LintDiagnostic[] = [...extra];
  for (const d of items) {
    const r = rangeOf(buffer, state, d);
    if (r === null) continue;
    const actions = fixes?.(d) ?? [];
    out.push({
      from: r.from,
      to: r.to,
      severity: d.severity,
      message: d.message + (d.help ? `\n${d.help}` : ''),
      source: d.kind,
      ...(actions.length > 0 ? { actions: actions.map((a) => ({ name: a.name, apply: () => a.run() })) } : {}),
    });
  }
  out.sort((a, b) => a.from - b.from);
  return setDiagnostics(state, out);
}

/** ChkTeX's hints (lint/watch.ts): a dotted line, quieter than a warning's wave. */
const lintTheme = EditorView.baseTheme({
  '.cm-lintRange-hint.tf-lint': { backgroundImage: 'none', textDecoration: 'underline dotted var(--ed-lint-hint, rgba(90, 90, 210, 0.7))', textUnderlineOffset: '3px' },
  '&dark .cm-lintRange-hint.tf-lint': { textDecoration: 'underline dotted var(--ed-lint-hint, rgba(150, 150, 255, 0.7))' },
});

export function diagnosticsExtension(): Extension {
  return [lintGutter(), lintTheme];
}
