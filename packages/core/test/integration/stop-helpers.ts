// Helpers for the tests of engine stops and logs (stops.test.ts, luatex-stops.test.ts).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Diagnostic, SessionMessage, Status } from '@texforge/protocol';
import { afterAll } from 'vitest';
import { Session } from '../../src/session/session.ts';
import type { SessionOptions } from '../../src/session/session.ts';
import type { LogIndex } from '../../src/session/logs.ts';

const NOW = 1735732800;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-stops-'));
process.env.TEXFORGE_DATA_DIR ??= path.join(scratch, 'data');
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

/** A JPEG that ends after its first marker: "reading JPEG image failed (no marker found)". */
export const BAD_JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]);
export const STOP_MAIN = `\\documentclass{article}
\\usepackage{graphicx}
\\begin{document}
First page, with a few words on it.
\\newpage
Second page.

\\includegraphics{bad.jpg}

After the figure.
\\end{document}
`;

export function project(name: string, files: Record<string, string | Uint8Array>): string {
  const dir = path.join(scratch, name);
  fs.mkdirSync(dir, { recursive: true });
  for (const [f, t] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), t);
  return dir;
}

export interface Run {
  session: Session;
  msgs: SessionMessage[];
  quiet: () => Promise<void>;
  /** `resource` for numbers below zero: the objects of the reply. */
  ask: (nums: number[]) => Map<number, Uint8Array>;
  index: () => LogIndex;
  text: (num: number) => string;
  diagnostics: () => Diagnostic[];
  status: () => Status;
}

export async function open(dir: string, engine: 'pdflatex' | 'lualatex' = 'pdflatex', options: SessionOptions = {}): Promise<Run> {
  const msgs: SessionMessage[] = [];
  const session = new Session({ emit: (m) => void msgs.push(m), cacheDir: scratch }, { autoRun: false, ...options });
  const quiet = async () => {
    for (let i = 0; i < 1_000_000; i++) {
      if (i % 100 === 99) await new Promise((res) => setImmediate(res));
      const r = await session.step();
      if (r.busy) continue;
      if (r.wakeAt !== undefined) {
        await new Promise((res) => setTimeout(res, Math.max(0, r.wakeAt! - session.clock.now())));
        continue;
      }
      return;
    }
  };
  session.receive({ type: 'open', root: dir, main: 'main.tex', engine, settings: { shellEscape: 'off', bibliography: 'auto', date: { fixed: NOW } } });
  await quiet();
  const ask = (nums: number[]) => {
    const n = msgs.length;
    session.receive({ type: 'resource', objects: nums });
    const r = msgs.slice(n).find((m) => m.type === 'resources');
    return new Map(r && r.type === 'resources' ? r.objects.map((o) => [o.num, o.bytes] as const) : []);
  };
  return {
    session,
    msgs,
    quiet,
    ask,
    index: () => JSON.parse(new TextDecoder().decode(ask([-1]).get(-1)!)) as LogIndex,
    text: (num) => new TextDecoder().decode(ask([num]).get(num) ?? new Uint8Array(0)),
    diagnostics: () => {
      const d = msgs.filter((m) => m.type === 'diagnostics').at(-1);
      return d && d.type === 'diagnostics' ? d.items : [];
    },
    status: () => msgs.filter((m): m is Status => m.type === 'status').at(-1)!,
  };
}

