/**
 * Edit → BibTeX → Make Key (shared/commands/bib-file.ts; docs/09 §7, "Bibliography files"): the
 * entry at the cursor of a `.bib` file gets the key made from it (`nash1950equilibrium`, not taken
 * by another entry of the project's `.bib` files; the editor's `makeKeyPlan`). When the old key is
 * cited somewhere in the project (a `\cite` in a source, a `crossref` in a `.bib`), the key is not
 * changed silently: the Rename dialog opens with the new key in its field, so that the citations
 * change with it after its preview. Otherwise the key is changed in place, one undo step.
 */

import { makeKeyPlan } from '@texforge/editor';
import { BIB_FILE, keySites, TEX_SOURCE } from '@texforge/editor/key-sites';

import type { WindowCommandFn } from '../commands/handlers.ts';
import { currentProjectTools } from './controller.ts';
import { keySearch } from './rename.ts';

/** Whether `key` is cited in the project: a reference to it (not its definition) in a source or a `.bib` file, open files as they stand. */
async function cited(c: Parameters<WindowCommandFn>[0], key: string): Promise<boolean> {
  const editor = currentProjectTools()?.editor;
  if (!editor) return false;
  const buffers = editor.buffers().map((b) => ({ path: b.file, text: b.text }));
  const response = await c.api.projectTools.search({ options: keySearch(key), buffers }).catch(() => null);
  // not known: Rename, which searches again and says what it finds
  if (!response || !response.ok || response.truncated) return true;
  for (const f of response.files) {
    if (f.matches.length === 0 || (!TEX_SOURCE.test(f.path) && !BIB_FILE.test(f.path))) continue;
    const text = editor.textOf(f.path) ?? (await c.api.fs.read(f.path).catch(() => null))?.text ?? null;
    if (text === null) return true;
    if (keySites(text, f.path).some((s) => s.kind === 'cite' && s.key === key && s.role === 'reference')) return true;
  }
  return false;
}

export const makeBibKey: WindowCommandFn = async (c) => {
  const tools = currentProjectTools();
  const editor = tools?.editor ?? null;
  const file = editor?.active ?? null;
  const view = editor?.view ?? null;
  if (!tools || !editor || !file || !view) {
    c.ui.notice('Open a .bib file and put the cursor in an entry to make its key.');
    return;
  }
  const plan = await makeKeyPlan(view.state);
  if (!plan.ok) {
    c.ui.notice(plan.reason);
    return;
  }
  if (plan.same) {
    c.ui.notice(`The entry’s key is ${plan.key} already.`);
    return;
  }
  if (plan.old !== '' && (await cited(c, plan.old))) {
    tools.rename.offer('cite', plan.old, plan.key);
    return;
  }
  // the text may have changed while the project was searched: the key must still be where it was
  const now = editor.textOf(file);
  if (editor.active !== file || now === null || now.slice(plan.from, plan.to) !== plan.old || (plan.old === '' && plan.from !== plan.to)) {
    c.ui.notice('Make Key: the entry changed meanwhile; try again.');
    return;
  }
  editor.replaceIn(file, [{ from: plan.from, to: plan.to, insert: plan.key }], 'input.bib-key');
  c.ui.notice(plan.old === '' ? `Key made: ${plan.key}.` : `Key changed: ${plan.old} → ${plan.key}.`);
};
