/**
 * Writing in a `.bib` buffer, on editor states (no DOM; bib/write.ts): a template written in the
 * file's layout with its fields, the key made when the fields end with it empty (not taken in
 * the project; Tab, Return or Escape), a paste laid out with keys kept or made, Make Key's plan, the project's `.bib`
 * files read once.
 */

import { EditorSelection, EditorState, type Transaction, type TransactionSpec } from '@codemirror/state';
import { undo } from '@codemirror/commands';
import { history } from '@codemirror/commands';
import { beforeAll, describe, expect, it } from 'vitest';
import { bibtex } from '../../src/bib/editor.ts';
import { BibProject, bibProjectHost } from '../../src/bib/project.ts';
import { bibPasteSpec, makeKeyPlan, newEntryCommand, placeAt, templateSpec } from '../../src/bib/write.ts';
import type { EditorView } from '@codemirror/view';
import { enterInsertField, fieldMove, insertFields, insertSupport, newlineInInsertField, setFields } from '../../src/insert.ts';

const OTHER = `@article{skyrms2010signals,
  author = {Skyrms, Brian},
  title = {Signals},
  year = {2010},
}
`;

const FILE = `@article{nash1950equilibrium,
  author  = {Nash, John F.},
  title   = {Equilibrium Points in n-Person Games},
  journal = {Proceedings of the National Academy of Sciences},
  year    = {1950},
}

`;

let project: BibProject;

beforeAll(async () => {
  project = new BibProject({
    api: { project: { current: async () => null, files: async () => [{ path: 'other.bib', size: OTHER.length }] }, fs: { read: async () => ({ text: OTHER }) } },
    buffers: () => [],
    packages: async () => ['natbib'],
  });
  await project.data();
});

function stateOf(doc: string, cursor = doc.length): EditorState {
  return EditorState.create({ doc, selection: EditorSelection.cursor(cursor), extensions: [history(), bibtex(), insertSupport(), bibProjectHost.of(project)] });
}

/** Type text at the cursor, as the keyboard would. */
const type = (s: EditorState, text: string): EditorState => s.update(s.replaceSelection(text), { userEvent: 'input.type' }).state;
const tab = (s: EditorState): EditorState => s.update(fieldMove(s, 1)!).state;
/** Return or Shift-Return in a field, through the little of a view its command uses. */
const key = (command: (view: EditorView) => boolean, s: EditorState): EditorState => {
  let state = s;
  command({ get state() { return state; }, dispatch: (spec: TransactionSpec) => { state = state.update(spec).state; } } as unknown as EditorView);
  return state;
};

describe('templates', () => {
  it('@article in the file’s layout, the key first, then each required value', () => {
    let s = stateOf(FILE);
    s = type(s, '@article');
    const place = placeAt(s, s.doc.length);
    expect(place).toMatchObject({ kind: 'type', template: true });
    s = s.update(templateSpec(s, 'article', FILE.length, s.doc.length)).state;
    expect(s.doc.sliceString(FILE.length)).toBe('@article{,\n  author  = {},\n  title   = {},\n  journal = {},\n  year    = {},\n}');
    expect(s.field(insertFields)!.stops.length).toBe(6);
    // the cursor in the key's place
    expect(s.selection.main.head).toBe(FILE.length + '@article{'.length);
  });

  it('the key is made when the fields end with it empty, not taken in the project', () => {
    let s = stateOf(FILE);
    s = s.update(templateSpec(s, 'article', s.doc.length, s.doc.length)).state;
    s = tab(s); // past the key, left empty
    s = type(s, 'Skyrms, Brian');
    s = tab(s);
    s = type(s, 'Signals and their Meaning');
    s = tab(s);
    s = tab(s);
    s = type(s, '2010');
    s = tab(s); // the last field: the fields end
    expect(s.field(insertFields)).toBeNull();
    // skyrms2010signals is taken in other.bib
    expect(s.doc.sliceString(FILE.length)).toMatch(/^@article\{skyrms2010signalsb,\n/);
    // one undo takes the key back, leaving the template as filled
    const u = (() => {
      let st = s;
      undo({ state: st, dispatch: (tr: Transaction) => (st = tr.state) });
      return st;
    })();
    expect(u.doc.sliceString(FILE.length)).toMatch(/^@article\{,\n  author  = \{Skyrms, Brian\}/);
  });

  it('Return does what Tab does: value to value, and past the last field the empty key is made', () => {
    let s = stateOf(FILE);
    s = s.update(templateSpec(s, 'article', s.doc.length, s.doc.length)).state;
    s = key(enterInsertField, s); // past the key, left empty
    s = type(s, 'Skyrms, Brian');
    s = key(enterInsertField, s);
    s = type(s, 'Signals and their Meaning');
    s = key(enterInsertField, s);
    s = key(enterInsertField, s);
    s = type(s, '2010');
    expect(s.field(insertFields)).not.toBeNull();
    s = key(enterInsertField, s); // the last field: the fields end
    expect(s.field(insertFields)).toBeNull();
    expect(s.doc.sliceString(FILE.length)).toMatch(/^@article\{skyrms2010signalsb,\n  author  = \{Skyrms, Brian\},\n  title   = \{Signals and their Meaning\},\n  journal = \{\},\n  year    = \{2010\},\n\}/);
    expect(s.selection.main.head).toBe(s.doc.length);
  });

  it('Shift-Return makes a second line inside a value; the template goes on', () => {
    let s = stateOf(FILE);
    s = s.update(templateSpec(s, 'article', s.doc.length, s.doc.length)).state;
    s = key(enterInsertField, s);
    s = type(s, 'One');
    s = key(newlineInInsertField, s);
    s = type(s, 'Two');
    expect(s.field(insertFields)).not.toBeNull();
    expect(s.doc.sliceString(FILE.length)).toContain('author  = {One\n  Two},');
  });

  it('a key typed is kept; Escape with the key empty makes it too', () => {
    let s = stateOf(FILE);
    s = s.update(templateSpec(s, 'book', s.doc.length, s.doc.length)).state;
    s = type(s, 'mine');
    s = s.update({ effects: setFields.of(null) }).state;
    expect(s.doc.sliceString(FILE.length)).toMatch(/^@book\{mine,/);
    let t = stateOf(FILE);
    t = t.update(templateSpec(t, 'book', t.doc.length, t.doc.length)).state;
    t = tab(t);
    t = type(t, 'Lewis, David');
    t = t.update({ effects: setFields.of(null) }).state;
    expect(t.doc.sliceString(FILE.length)).toMatch(/^@book\{lewis,/);
  });

  it('@string', () => {
    let s = stateOf(FILE);
    s = s.update(templateSpec(s, 'string', s.doc.length, s.doc.length)).state;
    expect(s.doc.sliceString(FILE.length)).toBe('@string{ = {}}');
  });
});

describe('New Entry', () => {
  const TWO = `${FILE}@book{lewis1969convention,
  author    = {Lewis, David},
  title     = {Convention},
  publisher = {Harvard University Press},
  year      = {1969},
}
`;
  /** A command run on a state, as the editor would (no DOM). */
  const run = (s: EditorState, type: string | null): EditorState => {
    const view = { state: s, dispatch: (spec: TransactionSpec) => (view.state = view.state.update(spec).state), focus: () => undefined };
    expect(newEntryCommand(type)(view as unknown as EditorView)).toBe(true);
    return view.state;
  };
  const undone = (s: EditorState): string => {
    let st = s;
    undo({ state: st, dispatch: (tr: Transaction) => (st = tr.state) });
    return st.doc.toString();
  };

  it('after the entry at the cursor, as @article and Tab writes it; the key from the patterns at the end; one undo', () => {
    const at = FILE.indexOf('Equilibrium');
    let s = run(stateOf(TWO, at), 'article');
    const start = FILE.trimEnd().length + 2;
    const template = '@article{,\n  author  = {},\n  title   = {},\n  journal = {},\n  year    = {},\n}';
    expect(s.doc.toString()).toBe(`${FILE.trimEnd()}\n\n${template}\n\n@book{lewis1969convention${TWO.slice(TWO.indexOf('@book{lewis1969convention') + 25)}`);
    expect(s.selection.main.head, 'the cursor at the key').toBe(start + '@article{'.length);
    expect(s.field(insertFields)!.stops.length).toBe(6);
    expect(undone(s), 'one undo').toBe(TWO);
    project.keyPatterns = { keyPattern: '%A:%y' };
    try {
      s = tab(s);
      s = type(s, 'Skyrms, Brian');
      s = tab(s);
      s = type(s, 'Evolution of the Social Contract');
      s = tab(s);
      s = tab(s);
      s = type(s, '1996');
      s = tab(s);
      expect(s.field(insertFields)).toBeNull();
      expect(s.doc.sliceString(start)).toMatch(/^@article\{Skyrms:1996,\n  author  = \{Skyrms, Brian\},/);
    } finally {
      project.keyPatterns = undefined;
    }
  });

  it('Other Type: @ in the same place; outside a .bib file a notice', () => {
    const s = run(stateOf(TWO, 5), null);
    expect(s.doc.toString()).toBe(TWO.replace('}\n\n@book', '}\n\n@\n\n@book'));
    expect(placeAt(s, s.selection.main.head)).toMatchObject({ kind: 'type', template: true });
    const tex = EditorState.create({ doc: 'x' });
    expect(run(tex, 'book').doc.toString()).toBe('x');
  });
});

describe('pastes', () => {
  const SCHOLAR = '@article{skyrms2010signals,\n  title={Signals: Evolution, learning, and information},\n  author={Skyrms, Brian},\n  year={2010},\n  publisher={Oxford University Press}\n}\n';

  it('between entries: laid out, separated as the file is, a taken key made anew', () => {
    const s = stateOf(FILE);
    const p = bibPasteSpec(s, SCHOLAR)!;
    expect(p.entries).toBe(1);
    const out = s.update(p.spec).state.doc.toString();
    expect(out).toBe(`${FILE.trimEnd()}\n\n@article{skyrms2010signalsb,\n  author    = {Skyrms, Brian},\n  title     = {Signals: Evolution, learning, and information},\n  year      = {2010},\n  publisher = {Oxford University Press},\n}\n`);
    expect(p.notes).toContain('skyrms2010signalsb (skyrms2010signals was taken)');
  });

  it('inside an entry, or text that is not entries: the ordinary paste', () => {
    expect(bibPasteSpec(stateOf(FILE, 40), SCHOLAR)).toBeNull();
    expect(bibPasteSpec(stateOf(FILE), 'Nash, John F.')).toBeNull();
  });
});

describe('Make Key', () => {
  it('plans the entry’s key; the same key when it is right already', async () => {
    const s = stateOf(FILE, 20);
    expect(await makeKeyPlan(s)).toMatchObject({ ok: true, old: 'nash1950equilibrium', key: 'nash1950equilibrium', same: true });
    const t = stateOf(FILE.replace('nash1950equilibrium', 'N50'), 10);
    expect(await makeKeyPlan(t)).toMatchObject({ ok: true, old: 'N50', key: 'nash1950equilibrium', same: false, from: 9, to: 12 });
    expect(await makeKeyPlan(stateOf(FILE, FILE.length))).toMatchObject({ ok: false });
  });
});
