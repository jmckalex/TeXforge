/**
 * Which section a settings window shows (form.ts, one section at a time with a side bar of the
 * sections' titles): pure, so that the tests reach it without a page.
 */

import type { FormModel } from '../shared/settings-window-api.ts';

/**
 * The side bar's sections: the form's, with each section of the page's own (the Themes part) after
 * the one it names, or at the end when the form has none of that id.
 */
export function withExtraSections<T extends { id: string }, X extends { id: string; after: string }>(sections: readonly T[], extra: readonly X[]): Array<T | X> {
  const out: Array<T | X> = [...sections];
  for (const x of extra) {
    const at = out.findIndex((s) => s.id === x.after);
    out.splice(at < 0 ? out.length : at + 1, 0, x);
  }
  return out;
}

/** The section that holds the setting (or line shown) `id`, if any. */
export function sectionOf(model: FormModel, id: string): string | null {
  return model.sections.find((s) => s.fields.some((f) => f.id === id) || (s.notes ?? []).some((n) => n.id === id))?.id ?? null;
}

/**
 * The section to show: the one holding `focus` (the window was opened at that setting), else the
 * one shown now, else the one remembered from the last time the window was open, else the first.
 * A section the model no longer has is passed over.
 */
export function chooseSection(model: FormModel, wanted: { focus?: string | undefined; current?: string | null | undefined; remembered?: string | undefined }): string | null {
  const has = (id: string | null | undefined): id is string => typeof id === 'string' && model.sections.some((s) => s.id === id);
  const fromFocus = wanted.focus ? sectionOf(model, wanted.focus) : null;
  if (has(fromFocus)) return fromFocus;
  if (has(wanted.current)) return wanted.current;
  if (has(wanted.remembered)) return wanted.remembered;
  return model.sections[0]?.id ?? null;
}

/**
 * The section a key moves to in the side bar (a vertical tab list): Up and Down one at a time,
 * stopping at the ends as a list does; Home and End to the ends. Null for any other key.
 */
export function stepSection(ids: readonly string[], current: string, key: string): string | null {
  if (ids.length === 0) return null;
  const at = Math.max(0, ids.indexOf(current));
  switch (key) {
    case 'ArrowUp':
      return ids[Math.max(0, at - 1)]!;
    case 'ArrowDown':
      return ids[Math.min(ids.length - 1, at + 1)]!;
    case 'Home':
      return ids[0]!;
    case 'End':
      return ids[ids.length - 1]!;
    default:
      return null;
  }
}

export type SectionMark = 'error' | 'problem';

/**
 * The sections whose title the side bar marks, so that nothing wrong hides in a section not shown:
 * `error` for a value main refused (`refused`: the settings' ids), `problem` for a value in the
 * file that is ignored until mended (`FormField.problem`). A refusal outweighs a problem.
 */
export function sectionMarks(model: FormModel, refused: ReadonlySet<string>): Map<string, SectionMark> {
  const marks = new Map<string, SectionMark>();
  for (const s of model.sections) {
    if (s.fields.some((f) => refused.has(f.id))) marks.set(s.id, 'error');
    else if (s.fields.some((f) => f.problem)) marks.set(s.id, 'problem');
  }
  return marks;
}
