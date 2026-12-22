// The names a document defines after its preamble (names/, docs/03 "Defined names"), worked out by
// the session on side instances, for each engine: the document's own commands and environments
// with their arguments, a package's names only once it is loaded, the list again after the
// preamble changes, definitions (kept ones, and an internal one looked up), and the live
// session's pages byte for byte the same with the work as without it.
//
// LuaTeX instances are large: the file holds the LuaTeX test lock for its run, as luatex.test.ts.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DefinedName, EngineName, Names, SessionMessage } from '@texforge/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defaultResources } from '../../src/host/resources.ts';
import { assemblePage } from '../../../preview/src/assemble/assemble.ts';
import { LUA_LOCK_WAIT_MS, lockLuaTests, unlockLuaTests } from '../../../engine-wasm/test/luatex-helpers.ts';
import { NOW, openSession } from './session-driver.ts';
import { Session } from '../../src/session/session.ts';
import type { Opened } from './session-driver.ts';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-defined-names-'));
process.env.TEXFORGE_DATA_DIR ??= path.join(scratch, 'data');
beforeAll(() => lockLuaTests(), LUA_LOCK_WAIT_MS);
afterAll(() => {
  fs.rmSync(scratch, { recursive: true, force: true });
  unlockLuaTests();
});

const engineDir = defaultResources().engineDir;
const ENGINES: Array<{ name: EngineName; wasm: string }> = [
  { name: 'pdflatex', wasm: 'tfpdftex.wasm' },
  { name: 'xelatex', wasm: 'tfxetex.wasm' },
  { name: 'lualatex', wasm: 'tfluahbtex.wasm' },
];

const OWN = String.raw`\newcommand{\vect}[1]{\mathbf{#1}}
\newcommand{\pair}[2][x]{(#1,#2)}
\DeclareRobustCommand{\robby}[2][a]{#1#2}
\NewDocumentCommand{\xcmd}{O{z} m m}{#1#2#3}
\NewDocumentCommand{\plainx}{m m}{#1#2}
\newenvironment{myenv}[1]{\textbf{#1}}{}
\NewDocumentEnvironment{xenv}{O{q} m}{#1#2}{}
\newtheorem{theorem}{Theorem}
\def\rawdef#1#2{#1#2}`;

function project(name: string, preamble: string): string {
  const dir = path.join(scratch, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'main.tex'), `\\documentclass{article}\n${preamble}\n\\begin{document}\nHello $\\vect{x}$ \\pair{y}.\n\n\\begin{theorem}A claim.\\end{theorem}\n\\end{document}\n`);
  return dir;
}

const namesOf = (o: Opened): Names[] => o.messages.filter((m): m is Names => m.type === 'names');
const lastNames = (o: Opened): Names => {
  const all = namesOf(o);
  expect(all.length).toBeGreaterThan(0);
  return all[all.length - 1]!;
};
const find = (n: Names, name: string): DefinedName | undefined => n.names.find((x) => x.name === name);

/** The client's pages, assembled (preview mode), by index. */
function pages(o: Opened): Map<number, Uint8Array> {
  const out = new Map<number, Uint8Array>();
  for (const [i, b] of o.client.bundles) out.set(i, assemblePage(b.output, (n) => o.shared.get(n)).bytes);
  return out;
}

for (const e of ENGINES) {
  const have = fs.existsSync(path.join(engineDir, e.wasm));
  describe.skipIf(!have)(`defined names: ${e.name}`, () => {
    const open = (dir: string, on: boolean): Promise<Opened> =>
      openSession(dir, { cacheDir: path.join(scratch, 'cache'), engine: e.name, options: on ? { definedNames: 0 } : {} });

    it("the document's commands and environments, with their arguments; the packages' names; definitions", { timeout: 600_000 }, async () => {
      const dir = project(`full-${e.name}`, `\\usepackage{amsmath}\n\\usepackage{siunitx}\n\\usepackage{tcolorbox}\n${OWN}`);
      const o = await open(dir, true);
      try {
        const n = lastNames(o);
        expect(n.engine).toBe(e.name === 'pdflatex' ? 'pdftex' : e.name === 'xelatex' ? 'xetex' : 'luatex');
        expect(find(n, 'vect')).toEqual({ name: 'vect', kind: 'command', origin: 'preamble', how: 'macro', args: 'm' });
        expect(find(n, 'pair')).toMatchObject({ kind: 'command', how: 'macro', args: 'O{x} m' });
        expect(find(n, 'robby')).toMatchObject({ kind: 'command', how: 'robust', args: 'O{a} m' });
        expect(find(n, 'xcmd')).toMatchObject({ kind: 'command', how: 'document', args: 'O{z} m m' });
        expect(find(n, 'plainx')).toMatchObject({ kind: 'command', how: 'document', args: 'm m' });
        expect(find(n, 'rawdef')).toMatchObject({ kind: 'command', args: 'm m' });
        expect(find(n, 'myenv')).toMatchObject({ kind: 'environment', args: 'm' });
        expect(find(n, 'xenv')).toMatchObject({ kind: 'environment', how: 'document', args: 'O{q} m' });
        expect(find(n, 'theorem')).toMatchObject({ kind: 'environment', origin: 'preamble' });
        expect(find(n, 'endmyenv')).toBeUndefined();
        // the packages', loaded
        expect(find(n, 'SI')).toMatchObject({ kind: 'command', origin: 'preamble', how: 'document' });
        expect(find(n, 'tcolorbox')).toMatchObject({ kind: 'environment', origin: 'preamble' });
        expect(find(n, 'align*')).toMatchObject({ kind: 'environment', origin: 'preamble' });
        // LaTeX's own
        expect(find(n, 'textbf')).toMatchObject({ kind: 'command', origin: 'format', how: 'robust', args: 'm' });
        expect(find(n, 'itemize')).toMatchObject({ kind: 'environment', origin: 'format' });
        expect(n.internal).toContain('@startsection');
        expect(n.internal.some((x) => x.startsWith('__'))).toBe(false);

        // definitions: kept, and an internal one looked up
        const def = async (name: string, id: number) => (await o.request({ type: 'definition', name, id }, 'definition', id)).definition;
        expect(await def('vect', 1)).toEqual({ name: 'vect', how: 'macro', origin: 'preamble', meaning: '\\long macro:#1->\\mathbf {#1}', args: 'm' });
        expect(await def('xcmd', 2)).toMatchObject({ how: 'document', spec: 'O{z} m m', inner: { name: 'xcmd code', meaning: '\\protected\\long macro:#1#2#3->#1#2#3' } });
        expect(await def('pair', 3)).toMatchObject({ args: 'O{x} m', inner: { name: '\\pair', meaning: '\\long macro:[#1]#2->(#1,#2)' } });
        expect(await def('robby', 4)).toMatchObject({ how: 'robust', inner: { name: '\\robby ', meaning: '\\long macro:[#1]#2->#1#2' } });
        const internal = await def('@startsection', 5);
        expect(internal).toMatchObject({ name: '@startsection', how: 'macro', origin: 'format' });
        expect(internal!.meaning).toMatch(/^macro:#1#2#3#4#5#6->/);
        expect(await def('nosuchcommandhere', 6)).toBeNull();
        expect(await o.session.definition('theorem')).toMatchObject({ meaning: 'macro:->\\@thm {theorem}{Theorem}' });
        expect(o.session.definedNames()).toBe(n);
      } finally {
        o.session.dispose();
      }
    });

    it("a package's names once it is loaded: the list again after the preamble changes", { timeout: 600_000 }, async () => {
      const dir = project(`edit-${e.name}`, OWN);
      const o = await open(dir, true);
      try {
        const before = lastNames(o);
        expect(find(before, 'vect')).toBeDefined();
        expect(find(before, 'SI')).toBeUndefined();
        expect(find(before, 'tcolorbox')).toBeUndefined();
        const count = namesOf(o).length;
        // a body edit: the preamble checkpoint stays, no new list
        const body = o.text('main.tex').indexOf('Hello');
        o.edit('main.tex', body, body, 'Again. ');
        await o.quiet();
        expect(namesOf(o).length).toBe(count);
        // a preamble edit: a new list, with the packages' names
        const at = o.text('main.tex').indexOf('\\newcommand');
        o.edit('main.tex', at, at, '\\usepackage{siunitx}\n\\usepackage{tcolorbox}\n');
        await o.quiet();
        expect(namesOf(o).length).toBe(count + 1);
        const after = lastNames(o);
        expect(find(after, 'SI')).toMatchObject({ kind: 'command', args: 'O{} m o m' });
        expect(find(after, 'tcolorbox')).toMatchObject({ kind: 'environment' });
        expect(find(after, 'vect')).toBeDefined();
        // a line added at the very end of the preamble (the preamble checkpoint's own line): a new list with it
        const end = o.text('main.tex').indexOf('\\begin{document}');
        o.edit('main.tex', end, end, '\\newcommand{\\atend}[1]{#1}\n');
        await o.quiet();
        expect(namesOf(o).length).toBe(count + 2);
        expect(find(lastNames(o), 'atend')).toMatchObject({ kind: 'command', origin: 'preamble', args: 'm' });
        // an edit in the body after it: no new list
        const body2 = o.text('main.tex').indexOf('Again.');
        o.edit('main.tex', body2, body2, 'Once more. ');
        await o.quiet();
        expect(namesOf(o).length).toBe(count + 2);
      } finally {
        o.session.dispose();
      }
    });

    it('a run that stops in the body still lists the names; one that stops in the preamble keeps the last list', { timeout: 600_000 }, async () => {
      const dir = path.join(scratch, `fails-${e.name}`);
      fs.mkdirSync(dir, { recursive: true });
      // no \end{document}: the run stops at the end of the file (a fatal error)
      fs.writeFileSync(path.join(dir, 'main.tex'), `\\documentclass{article}\n${OWN}\n\\begin{document}\nHello $\\vect{x}$.\n`);
      const o = await open(dir, true);
      try {
        expect(o.messages.some((m) => m.type === 'status' && m.phase === 'failed')).toBe(true);
        expect(find(lastNames(o), 'vect')).toMatchObject({ args: 'm' });
        const count = namesOf(o).length;
        // a preamble that does not typeset: no new list, the last one stands
        const at = o.text('main.tex').indexOf('\\newcommand');
        o.edit('main.tex', at, at, '\\usepackage{nosuchpackagehere}\n');
        await o.quiet();
        expect(namesOf(o).length).toBe(count);
        expect(o.session.definedNames()).toBe(lastNames(o));
      } finally {
        o.session.dispose();
      }
    });

    it('an edit to the preamble before the first run reaches its end: the names of the preamble as edited', { timeout: 600_000 }, async () => {
      const dir = project(`early-${e.name}`, '\\usepackage{amsmath}');
      const messages: SessionMessage[] = [];
      const session = new Session({ emit: (m) => messages.push(m), cacheDir: path.join(scratch, 'cache') }, { autoRun: false, definedNames: 0 });
      try {
        session.receive({ type: 'open', root: dir, main: 'main.tex', engine: e.name, settings: { shellEscape: 'off', bibliography: 'auto', date: { fixed: NOW } } });
        // the edit comes while the session boots: the line `\begin{document}` was on is now another
        const at = fs.readFileSync(path.join(dir, 'main.tex'), 'latin1').indexOf('\\begin{document}');
        session.receive({ type: 'files', changes: [{ file: 'main.tex', version: 1, edits: [{ from: at, to: at, insert: new TextEncoder().encode('\\newcommand{\\early}[1]{#1}\n') }] }] });
        for (let i = 0; ; i++) {
          const r = await session.step();
          if (r.busy) continue;
          if (r.wakeAt === undefined) break;
          await new Promise((res) => setTimeout(res, Math.max(0, r.wakeAt! - session.clock.now())));
        }
        const n = messages.filter((m): m is Names => m.type === 'names').at(-1);
        expect(n).toBeDefined();
        expect(find(n!, 'early')).toMatchObject({ kind: 'command', origin: 'preamble', args: 'm' });
        expect(find(n!, 'align')).toMatchObject({ kind: 'environment', origin: 'preamble' });
      } finally {
        session.dispose();
      }
    });

    it('saved typesetting: a document read back lists its names, and a line added at the end of its preamble a new list', { timeout: 600_000 }, async () => {
      const dir = project(`saved-${e.name}`, `\\usepackage{amsmath}\n${OWN}`);
      const saved = { dir: path.join(scratch, `saved-cache-${e.name}`), idleMs: 0 };
      const opts = { cacheDir: path.join(scratch, 'cache'), engine: e.name, options: { definedNames: 0, saved } };
      const a = await openSession(dir, opts);
      expect(find(lastNames(a), 'vect')).toBeDefined();
      expect(a.session.saver?.last, 'saved when quiet').not.toBeNull();
      a.session.dispose();
      const b = await openSession(dir, opts);
      try {
        expect(b.session.adoption?.outcome, b.session.adoption?.error ?? b.session.adoption?.cause).toBe('adopted');
        expect(find(lastNames(b), 'pair')).toMatchObject({ args: 'O{x} m' });
        const count = namesOf(b).length;
        const end = b.text('main.tex').indexOf('\\begin{document}');
        b.edit('main.tex', end, end, '\\newcommand{\\later}[2]{#1#2}\n');
        await b.quiet();
        expect(namesOf(b).length).toBe(count + 1);
        expect(find(lastNames(b), 'later')).toMatchObject({ args: 'm m' });
      } finally {
        b.session.dispose();
      }
    });

    it('the pages are the same, byte for byte, with the work as without it', { timeout: 600_000 }, async () => {
      const dir = project(`same-${e.name}`, `\\usepackage{amsmath}\n${OWN}`);
      const off = await open(dir, false);
      const offPages = pages(off);
      const at = off.text('main.tex').indexOf('Hello');
      off.edit('main.tex', at, at, 'More text. ');
      await off.quiet();
      const offAfter = pages(off);
      off.session.dispose();
      const on = await open(dir, true);
      try {
        expect(namesOf(on).length).toBe(1);
        expect(on.client.violations).toEqual([]);
        const onPages = pages(on);
        on.edit('main.tex', at, at, 'More text. ');
        await on.quiet();
        const onAfter = pages(on);
        expect(onPages.size).toBeGreaterThan(0);
        expect([...onPages.keys()]).toEqual([...offPages.keys()]);
        for (const [i, b] of offPages) expect(Buffer.compare(Buffer.from(onPages.get(i)!), Buffer.from(b))).toBe(0);
        expect([...onAfter.keys()]).toEqual([...offAfter.keys()]);
        for (const [i, b] of offAfter) expect(Buffer.compare(Buffer.from(onAfter.get(i)!), Buffer.from(b))).toBe(0);
        // without the option, nothing is sent
        expect(off.messages.some((m: SessionMessage) => m.type === 'names')).toBe(false);
      } finally {
        on.session.dispose();
      }
    });
  });
}
