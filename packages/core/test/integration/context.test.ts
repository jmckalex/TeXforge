// A ConTeXt document through the session (context-session.ts), with the tfluametatex of
// engines/dist and the ConTeXt of the TeX Live installed: pages, the Outline, forward and inverse
// search, an error at its line, completion's names, export. Skipped without either. Whole runs,
// as an engine without the live mode has them (context-live.test.ts has the live session).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Diagnostic, SessionMessage, Status } from '@texforge/protocol';
import { afterAll, describe, expect, it } from 'vitest';
import { Session } from '../../src/session/session.ts';
import { defaultResources } from '../../src/host/resources.ts';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-context-'));
process.env.TEXFORGE_DATA_DIR ??= path.join(scratch, 'data');
process.env.TEXFORGE_CONTEXT_LIVE = '0';
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

const engine = fs.existsSync(path.join(defaultResources().engineDir, 'tfluametatex.wasm'));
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

describe.skipIf(!engine || !context)('a ConTeXt document', () => {
  it('pages, Outline, search both ways, an error at its line, names, export', { timeout: 300_000 }, async () => {
    const dir = path.join(scratch, 'doc');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'main.tex'), MAIN);
    const msgs: SessionMessage[] = [];
    const session = new Session({ emit: (m) => void msgs.push(m), cacheDir: scratch }, {});
    const last = <T extends SessionMessage['type']>(type: T) => msgs.filter((m) => m.type === type).at(-1) as Extract<SessionMessage, { type: T }> | undefined;
    const reply = <T extends SessionMessage['type']>(type: T, ask: () => void) => {
      const n = msgs.length;
      ask();
      return msgs.slice(n).find((m) => m.type === type) as Extract<SessionMessage, { type: T }>;
    };
    session.receive({ type: 'open', root: dir, main: 'main.tex', engine: 'context', settings: { shellEscape: 'off', bibliography: 'auto', date: { fixed: 1735732800 } } });
    await session.idle();

    expect(last('status')).toMatchObject({ phase: 'settled', total: 2 } satisfies Partial<Status>);
    const pages = msgs.filter((m) => m.type === 'page');
    expect(pages.map((p) => p.type === 'page' && p.output.kind)).toEqual(['pdf-file', 'pdf-file']);
    expect(last('structure')?.outline).toEqual([
      { level: 1, title: 'First', page: 0, file: 'main.tex', line: 3 },
      { level: 1, title: 'Second', page: 1, file: 'main.tex', line: 7 },
    ]);
    expect(last('names')).toMatchObject({ engine: 'luametatex' });
    expect(last('names')!.names.some((n) => n.name === 'startsection')).toBe(true);

    // forward: the second section's text is on page 1; inverse: there, back to its line
    const at = MAIN.indexOf('More text');
    const fwd = reply('forward', () => session.receive({ type: 'forward', file: 'main.tex', offset: at, id: 1 }));
    expect(fwd.hits[0]?.page).toBe(1);
    const [x0, y0, x1, y1] = fwd.hits[0]!.rect;
    const inv = reply('inverse', () => session.receive({ type: 'inverse', page: 1, x: (x0 + x1) / 2, y: (y0 + y1) / 2, id: 2 }));
    expect(inv).toMatchObject({ file: 'main.tex', line: 8 });

    // an error: at its line, with TeX's message; the pages are those of the run
    const broken = MAIN.replace('More text', 'More \\undefinedthing and changed text');
    session.receive({ type: 'files', changes: [{ file: 'main.tex', version: 1, text: enc.encode(broken) }] });
    await session.idle();
    const items = last('diagnostics')!.items;
    expect(items.find((d: Diagnostic) => d.severity === 'error')).toMatchObject({ kind: 'tex', message: 'Undefined control sequence', file: 'main.tex', line: 8, version: 1 });
    // the run went on past it (carryOn): its pages are shown, the second with the text after the error, changed
    expect(last('status')).toMatchObject({ phase: 'settled', total: 2 });
    expect(msgs.filter((m) => m.type === 'page' && m.epoch === last('status')!.epoch).map((m) => m.type === 'page' && m.index)).toContain(1);

    // fixed again: no error
    session.receive({ type: 'files', changes: [{ file: 'main.tex', version: 2, text: enc.encode(MAIN) }] });
    await session.idle();
    expect(last('diagnostics')!.items.filter((d) => d.severity === 'error')).toEqual([]);
    expect(last('status')).toMatchObject({ phase: 'settled' });

    // export: the last run's PDF
    const to = path.join(scratch, 'out.pdf');
    session.receive({ type: 'export', to, engine: 'wasm', id: 3 });
    await session.idle();
    expect(last('export')).toMatchObject({ ok: true, path: to });
    expect(fs.readFileSync(to).subarray(0, 5).toString('latin1')).toBe('%PDF-');
    session.dispose();
  });

  it('a tree without ConTeXt: a message saying what is missing', async () => {
    const { contextLayout } = await import('../../src/host/context-var.ts');
    const r = contextLayout({ disks: [], fingerprints: [], fingerprint: 'x', label: 'test', kind: 'texlive' } as never);
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) expect(r.message).toMatch(/ConTeXt/);
  });
});
