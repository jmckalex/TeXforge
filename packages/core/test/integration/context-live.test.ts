// A ConTeXt document typeset live (context-live.ts), with a tfluametatex that has the live mode
// ($TEXFORGE_ENGINE_DIR or engines/dist) and the ConTeXt of the TeX Live installed: pages as PDF
// objects as they are made, an edit typeset from the checkpoint before its line, the Outline,
// search both ways, an error at its line with the run going on, export as a whole run. Skipped
// without either.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Diagnostic, SessionMessage, Status } from '@texforge/protocol';
import { afterAll, describe, expect, it } from 'vitest';
import { Session } from '../../src/session/session.ts';
import { defaultResources } from '../../src/host/resources.ts';
import { contextLiveEngine } from '../../src/session/context-live.ts';
import { pdfPages } from '../../src/session/pdf-pages.ts';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-context-live-'));
process.env.TEXFORGE_DATA_DIR ??= path.join(scratch, 'data');
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

const live = contextLiveEngine(defaultResources().engineDir);
const context = fs.existsSync('/usr/local/texlive/2025/texmf-dist/tex/context/base/mkxl/cont-en.mkxl');

const MAIN = `\\setuppapersize[A5]
\\starttext
\\startsection[title={First}]
Hello world, on the first page.
\\stopsection
\\page
\\startsection[title={Second}]
More text, on the second page.
\\stopsection
\\stoptext
`;

const enc = new TextEncoder();

describe.skipIf(!live || !context)('a ConTeXt document typeset live', () => {
  it('pages as objects, an edit from its checkpoint, Outline, search, an error, export', { timeout: 300_000 }, async () => {
    const dir = path.join(scratch, 'doc');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'main.tex'), MAIN);
    const msgs: SessionMessage[] = [];
    const session = new Session({ emit: (m) => void msgs.push(m), cacheDir: scratch }, {});
    const last = <T extends SessionMessage['type']>(type: T) => msgs.filter((m) => m.type === type).at(-1) as Extract<SessionMessage, { type: T }> | undefined;
    const reply = <T extends SessionMessage['type']>(type: T, ask: () => void) => {
      const k = msgs.length;
      ask();
      return msgs.slice(k).find((m) => m.type === type) as Extract<SessionMessage, { type: T }>;
    };
    session.receive({ type: 'open', root: dir, main: 'main.tex', engine: 'context', settings: { shellEscape: 'off', bibliography: 'auto', date: { fixed: 1735732800 } } });
    await session.idle();
    expect(last('status')).toMatchObject({ phase: 'settled', total: 2 } satisfies Partial<Status>);
    const pages = msgs.filter((m) => m.type === 'page');
    expect(new Set(pages.map((p) => p.type === 'page' && p.output.kind))).toEqual(new Set(['pdf-objects']));
    // labelled with the number ConTeXt prints (\userpageno)
    expect(pages.slice(0, 2).map((p) => p.type === 'page' && p.label)).toEqual(['1', '2']);
    expect(last('structure')?.outline).toEqual([
      { level: 1, title: 'First', page: 0, file: 'main.tex', line: 3 },
      { level: 1, title: 'Second', page: 1, file: 'main.tex', line: 7 },
    ]);
    expect(last('names')).toMatchObject({ engine: 'luametatex' });

    // forward: the second section's text is on page 1; inverse: there, back to its line
    const at = MAIN.indexOf('More text');
    const fwd = reply('forward', () => session.receive({ type: 'forward', file: 'main.tex', offset: at, id: 1 }));
    expect(fwd.hits[0]?.page).toBe(1);
    const [x0, y0, x1, y1] = fwd.hits[0]!.rect;
    const inv = reply('inverse', () => session.receive({ type: 'inverse', page: 1, x: (x0 + x1) / 2, y: (y0 + y1) / 2, id: 2 }));
    expect(inv).toMatchObject({ file: 'main.tex', line: 8 });

    // an edit on the second page: typeset from the checkpoint before its line, so the first page
    // is not made again, and the second comes with the new text
    let n = msgs.length;
    const edited = MAIN.replace('More text', 'More and changed text');
    session.receive({ type: 'files', changes: [{ file: 'main.tex', version: 1, text: enc.encode(edited) }] });
    await session.idle();
    expect(last('status')).toMatchObject({ phase: 'settled', total: 2 });
    const after = msgs.slice(n).filter((m) => m.type === 'page');
    expect(after.map((m) => m.type === 'page' && m.index)).toEqual([1]);

    // an error: at its line, with TeX's message; the run goes on past it (system.quitonerror=no)
    n = msgs.length;
    const broken = edited.replace('More and', 'More \\undefinedthing and');
    session.receive({ type: 'files', changes: [{ file: 'main.tex', version: 2, text: enc.encode(broken) }] });
    await session.idle();
    const items = last('diagnostics')!.items;
    expect(items.filter((d: Diagnostic) => d.severity === 'error')).toMatchObject([{ kind: 'tex', file: 'main.tex', line: 8 }]);
    expect(items.find((d: Diagnostic) => d.severity === 'error')!.message).toMatch(/[Uu]ndefined control sequence/);
    expect(last('status')).toMatchObject({ phase: 'settled', total: 2 });

    // fixed again: no error
    session.receive({ type: 'files', changes: [{ file: 'main.tex', version: 3, text: enc.encode(edited) }] });
    await session.idle();
    expect(last('diagnostics')!.items.filter((d) => d.severity === 'error')).toEqual([]);

    // export: a whole run, as `context` makes it
    const to = path.join(scratch, 'out.pdf');
    session.receive({ type: 'export', id: 7, to, engine: 'wasm' });
    await session.idle();
    expect(last('export')).toMatchObject({ id: 7, ok: true, path: to });
    expect(pdfPages(new Uint8Array(fs.readFileSync(to)))?.length).toBe(2);
    session.dispose();
  });
});
