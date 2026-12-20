/**
 * Completion and hover from the names the engine defined after the preamble
 * (src/assist/engine-names.ts), and what the project scan learns of commands.
 */

import { CompletionContext, type CompletionResult, type CompletionSource } from '@codemirror/autocomplete';
import { history } from '@codemirror/commands';
import { EditorState } from '@codemirror/state';
import type { Names } from '@texforge/protocol';
import { describe, expect, it } from 'vitest';

import { environmentSource, type AssistData } from '../../src/assist/completion.ts';
import { argsDisplay, commandAt, commandOptions, commandTemplate, commandTransaction, engineCommandSource, parseArgs, type ProjectCommands } from '../../src/assist/engine-names.ts';
import { scanFile } from '../../src/assist/project-scan.ts';
import { hasInsertFields, insertFields } from '../../src/insert.ts';
import { editorExtensions } from '../../src/setup.ts';

function stateAt(doc: string): EditorState {
  const pos = doc.indexOf('|');
  const ext = editorExtensions({ wrap: { mode: 'fill', column: 60 }, keymap: 'default', fontSize: 13, completion: { labels: () => [], citations: () => [], files: () => [], current: () => null } });
  return EditorState.create({ doc: doc.replace('|', ''), selection: { anchor: pos }, extensions: [ext, history()] });
}

async function run(source: CompletionSource, state: EditorState, explicit = true): Promise<CompletionResult | null> {
  return (await source(new CompletionContext(state, state.selection.main.head, explicit))) as CompletionResult | null;
}

const NAMES: Names = {
  type: 'names',
  engine: 'pdftex',
  names: [
    { name: 'vect', kind: 'command', origin: 'preamble', how: 'macro', args: 'm' },
    { name: 'pair', kind: 'command', origin: 'preamble', how: 'macro', args: 'O{x} m' },
    { name: 'xcmd', kind: 'command', origin: 'preamble', how: 'document', args: 's O{z} m r()' },
    { name: 'SI', kind: 'command', origin: 'preamble', how: 'document', args: 'O{} m o m' },
    { name: 'textbf', kind: 'command', origin: 'format', how: 'robust', args: 'm' },
    { name: 'vspace', kind: 'command', origin: 'format', how: 'robust' },
    { name: 'theorem', kind: 'environment', origin: 'preamble', how: 'macro' },
    { name: 'tcolorbox', kind: 'environment', origin: 'preamble', how: 'document', args: 'O{}' },
    { name: 'alpha', kind: 'command', origin: 'format', how: 'char' },
  ],
  internal: ['@startsection', '__cmd_start:nNNnnn', 'tl_set:Nn'],
};

const PROJECT: ProjectCommands = { defined: new Set(['vect', 'pair']), counts: new Map([['SI', 12], ['vect', 3]]) };

describe('arguments in xparse’s letters', () => {
  it('read, shown, and made into fields for the arguments that must be given', () => {
    expect(parseArgs('O{x} m')).toEqual([{ type: 'O', open: '[', close: ']', default: 'x' }, { type: 'm' }]);
    expect(parseArgs('s t+ r() D<>{1} m')).toEqual([
      { type: 's' }, { type: 't', open: '+' }, { type: 'r', open: '(', close: ')' }, { type: 'D', open: '<', close: '>', default: '1' }, { type: 'm' },
    ]);
    expect(parseArgs('O{a{b}c} m')![0]!.default).toBe('a{b}c');
    expect(parseArgs('q')).toBeNull();
    expect(argsDisplay(parseArgs('s O{z} m r()')!)).toBe('*[z]{}()');
    expect(commandTemplate('pair', parseArgs('O{x} m')!)).toBe('\\pair{${1}}${0}');
    expect(commandTemplate('xcmd', parseArgs('s O{z} m r()')!)).toBe('\\xcmd{${1}}(${2})${0}');
    expect(commandTemplate('foo', parseArgs('o')!)).toBeNull();
  });
});

describe('the project’s commands', () => {
  it('those it defines, by every common means, and how often it writes each; not from comments', () => {
    const s = scanFile(
      '\\newcommand{\\vect}[1]{\\mathbf{#1}}\n\\renewcommand*\\pair[2][x]{(#1,#2)}\n\\def\\plain#1{#1}\n\\NewDocumentCommand\\xcmd{O{z} m}{#2}\n\\DeclareMathOperator{\\Tr}{Tr}\n\\newcounter{step}\n\\newif\\ifdraft\n% \\newcommand\\hidden{}\n\\vect{a} \\vect{b} \\SI{1}{m}\n',
      'main.tex',
    );
    expect(s.commands).toEqual(['vect', 'pair', 'plain', 'xcmd', 'Tr', 'thestep', 'ifdraft']);
    expect(s.uses.get('vect')).toBe(3);
    expect(s.uses.get('SI')).toBe(1);
    expect(s.uses.has('hidden')).toBe(false);
  });
});

describe('commands from the engine', () => {
  const source = engineCommandSource({ engine: () => NAMES, commands: () => PROJECT });

  it('come with Ctrl-Space only', async () => {
    expect(await run(source, stateAt('\\ve|'), false)).toBeNull();
    expect(await run(source, stateAt('\\ve|'))).not.toBeNull();
    // `\\` is a line break
    expect(await run(source, stateAt('a\\\\|'))).toBeNull();
  });

  it('the table, the engine’s names and the project’s, ranked: the project’s, then packages’, then by use', async () => {
    const r = (await run(source, stateAt('\\|')))!;
    const by = new Map(r.options.map((o) => [o.label, o]));
    expect(by.get('\\vect')!.detail).toBe('{}');
    expect(by.get('\\pair')!.detail).toBe('[x]{}');
    expect(by.get('\\SI')!.detail).toBe('[]{}[]{}');
    // the table's `\textbf` stays, its arguments from the engine
    expect(by.get('\\textbf')!.detail).toBe('{}');
    // the engine knows `\vspace`, not its arguments: the table's
    expect(by.get('\\vspace')!.detail).toBe('{}');
    const boost = (l: string): number => by.get(l)!.boost ?? 0;
    expect(boost('\\vect')).toBeGreaterThan(boost('\\SI'));
    expect(boost('\\SI')).toBeGreaterThan(boost('\\textbf'));
    expect(boost('\\pair')).toBeGreaterThan(boost('\\xcmd'));
    // environments come after \begin{; internals only when asked for
    expect(by.has('\\theorem')).toBe(false);
    expect(by.has('\\tcolorbox')).toBe(false);
    expect(by.has('\\@startsection')).toBe(false);
  });

  it('internal names only when what is typed has `@`, `_` or `:`', async () => {
    const r = (await run(source, stateAt('\\@sta|')))!;
    expect(r.options.map((o) => o.label)).toContain('\\@startsection');
    expect((await run(source, stateAt('\\tl_|')))!.options.map((o) => o.label)).toContain('\\tl_set:Nn');
    expect(r.validFor instanceof Function && r.validFor('\\@startsec', 0, 0, stateAt('|')) === true).toBe(true);
    expect(r.validFor instanceof Function && r.validFor('\\start', 0, 0, stateAt('|')) === true).toBe(false);
  });

  it('without the engine’s names: the table and the project’s commands', async () => {
    const r = (await run(engineCommandSource({ engine: () => null, commands: () => PROJECT }), stateAt('\\|')))!;
    const labels = new Set(r.options.map((o) => o.label));
    expect(labels.has('\\textbf') && labels.has('\\vect') && labels.has('\\section')).toBe(true);
    expect(labels.has('\\xcmd')).toBe(false);
  });

  it('the options are made once for each list of names', async () => {
    const a = await run(source, stateAt('\\|'));
    const b = await run(source, stateAt('\\x|'));
    expect(a!.options).toBe(b!.options);
  });

  it('the chosen command with its arguments as fields', () => {
    const state = stateAt('Let \\pa| be');
    const { user } = commandOptions(NAMES, PROJECT);
    expect(user.find((o) => o.label === '\\pair')).toBeTruthy();
    const tr = commandTransaction(state, '\\pair', commandTemplate('pair', parseArgs('O{x} m')!), 4, 7);
    expect(tr.state.doc.toString()).toBe('Let \\pair{} be');
    expect(tr.state.selection.main.head).toBe(10);
    expect(hasInsertFields(tr.state)).toBe(true);
    expect(tr.state.field(insertFields)!.stops.length).toBe(2);
    const plain = commandTransaction(state, '\\alpha', null, 4, 7);
    expect(plain.state.doc.toString()).toBe('Let \\alpha be');
    expect(plain.state.selection.main.head).toBe(10);
  });
});

describe('environments from the engine', () => {
  it('after \\begin{: those of packages TeXforge has no list for, with their arguments; the project’s first', async () => {
    const assist: AssistData = {
      labels: () => [],
      bibs: { current: () => [], refresh: () => null },
      environments: () => ({ packages: [], defined: ['myenv'], used: [] }),
      engine: () => NAMES,
    };
    const r = (await run(environmentSource(assist), stateAt('\\begin{|'), false))!;
    const by = new Map(r.options.map((o) => [o.label, o]));
    expect(by.get('tcolorbox')!.detail).toBe('[]');
    expect(by.has('theorem')).toBe(true);
    expect(by.get('myenv')!.boost).toBeGreaterThan(by.get('theorem')!.boost ?? 0);
  });
});

describe('the command under the pointer', () => {
  it('its name and place; nothing in a comment, after `\\\\`, or past its end', () => {
    expect(commandAt('See \\vect{a}', 6)).toEqual({ name: 'vect', from: 4, to: 9 });
    expect(commandAt('See \\vect{a}', 4)).toEqual({ name: 'vect', from: 4, to: 9 });
    expect(commandAt('See \\vect{a}', 9)).toEqual({ name: 'vect', from: 4, to: 9 });
    expect(commandAt('See \\vect{a}', 11)).toBeNull();
    expect(commandAt('$\\alpha_1$', 3)).toEqual({ name: 'alpha', from: 1, to: 7 });
    expect(commandAt('\\tl_set:Nn \\l_tmpa_tl', 3)).toEqual({ name: 'tl_set:Nn', from: 0, to: 10 });
    expect(commandAt('\\@startsection', 4)).toEqual({ name: '@startsection', from: 0, to: 14 });
    expect(commandAt('% \\vect{a}', 4)).toBeNull();
    expect(commandAt('a\\\\b', 3)).toBeNull();
    expect(commandAt('plain words', 3)).toBeNull();
  });
});
