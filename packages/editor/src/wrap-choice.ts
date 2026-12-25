/**
 * Words for wrapping, one choice of hard or soft (docs/09 §4): the editor header's menu, and the
 * notices the pane shows about it (the first-wrap question, the offer to unwrap on switching to
 * soft wrap, what Unwrap Paragraphs did). The pane (pane.ts) decides when; this module says what.
 */

import type { UnwrapResult, WrapSettings } from '@texforge/wrap';

export type WrapMode = WrapSettings['mode'];

/** Where the mode in force comes from: the user's settings, the project's `.texforge.toml`, the header's menu for this session. */
export type WrapSource = 'user' | 'project' | 'session';

/** The help's section on wrapping (docs/help 04-hard-wrap.md), for the notices' "About Wrapping". */
export const WRAP_HELP_ANCHOR = 'wrap-modes';

/** A mode in a few words: "Hard wrap at 80", "Hard wrap: one sentence per line", "Soft wrap at 80", "Soft wrap at window width". */
export function wrapLabel(mode: WrapMode, column: number, toWindow = false): string {
  if (mode === 'soft') return toWindow ? 'Soft wrap at window width' : `Soft wrap at ${column}`;
  if (mode === 'sentence') return 'Hard wrap: one sentence per line';
  return `Hard wrap at ${column}`;
}

/** The header menu's choices: the mode as set (by the user's settings or the project), then this session's. */
export function headerChoices(setMode: WrapMode, column: number, project: boolean, toWindow = false): Array<{ value: 'project' | WrapMode; label: string; group: string }> {
  const set = project ? 'As the project sets it (.texforge.toml)' : 'As in Settings';
  const session = 'For this session only';
  return [
    { value: 'project', label: `${wrapLabel(setMode, column, toWindow)}${project ? ' (project)' : ''}`, group: set },
    { value: 'fill', label: `${wrapLabel('fill', column)} (this session)`, group: session },
    { value: 'sentence', label: `${wrapLabel('sentence', column)} (this session)`, group: session },
    { value: 'soft', label: `${wrapLabel('soft', column, toWindow)} (this session)`, group: session },
  ];
}

/** The header menu's tooltip: what the two ways of wrapping do, and where the mode comes from. */
export function headerTitle(mode: WrapMode, column: number, source: WrapSource, toWindow = false): string {
  const what = mode === 'soft'
    ? toWindow
      ? 'Soft wrap at window width: TeXforge puts no line breaks into the file; a line longer than the window is shown on several rows.'
      : `Soft wrap: TeXforge puts no line breaks into the file; a line longer than ${column} characters (or the pane) is shown on several rows.`
    : mode === 'sentence'
      ? 'Hard wrap: TeXforge puts a line break into the file after each sentence as you type.'
      : `Hard wrap: TeXforge puts line breaks into the file as you type, so that lines end before column ${column}.`;
  const from = source === 'session'
    ? 'Chosen here for this session.'
    : source === 'project'
      ? 'Set by the project’s .texforge.toml (Project → Wrap).'
      : 'Your setting (Settings → Wrapping; Project → Wrap sets it for a project).';
  return `${what} ${from}`;
}

/** The first-wrap question's words. */
export function questionText(column: number): { text: string; detail: string } {
  return {
    text: `Hard wrap just started a new line: TeXforge puts real line breaks into the file as you type, so that lines end before column ${column}.`,
    detail: 'Keep hard wrap, or switch to soft wrap, which leaves the file’s lines as you type them and shows long lines on several rows. Settings → Wrapping changes it later.',
  };
}

/** The words of the offer made on switching to soft wrap: `lines` line breaks the open file has that unwrapping would take out. */
export function softSwitchText(lines: number): { text: string; detail: string } {
  return {
    text: 'Soft wrap is on: TeXforge puts no more line breaks into the file, and long lines are shown on several rows.',
    detail: `This file still has ${lines} line break${lines === 1 ? '' : 's'} inside paragraphs, from hard wrap or typed; they stay until you unwrap the paragraphs.`,
  };
}

/** What Unwrap Paragraphs did, in words: the notice's tone and text. */
export function unwrapOutcome(r: UnwrapResult, hard: boolean): { tone: 'info' | 'warning'; text: string; detail?: string } {
  const refused = r.refused;
  if (refused?.kind === 'file') return { tone: 'warning', text: `Unwrap Paragraphs leaves this file alone, as hard wrap does (${refused.reason}).` };
  if (refused?.kind === 'oracle') {
    return { tone: 'warning', text: 'Unwrap Paragraphs changed nothing: joining these lines would change what TeX reads.', detail: refused.difference.context };
  }
  if (r.changes.length === 0) return { tone: 'info', text: 'Nothing to unwrap: each paragraph here is already on one line.' };
  const done = `Unwrapped ${r.paragraphs} paragraph${r.paragraphs === 1 ? '' : 's'} (${r.joined} line break${r.joined === 1 ? '' : 's'} taken out).`;
  if (!hard) return { tone: 'info', text: done };
  return { tone: 'info', text: `${done} Hard wrap is on, so typing in them will break their lines again.` };
}
