/**
 * Driving a Session from a test as the application does (autoRun off, the steps run here), with
 * the oracle's ClientView on its messages; and the PDF helpers the session tests share
 * (beta.test.ts, luatex.test.ts).
 */
import fs from 'node:fs';
import path from 'node:path';
import * as mupdf from 'mupdf';
import type { EngineName, OpenProject, PdfObject, SessionMessage } from '@texforge/protocol';
import { Session } from '../../src/session/session.ts';
import type { SessionOptions } from '../../src/session/session.ts';
import type { PdfObjectsOutput } from '../../src/objects/index.ts';
import { ClientView } from '../../src/conductor/oracle/compare.ts';
import { assemblePage } from '../../../preview/src/assemble/assemble.ts';

mupdf.setLog({ warning: () => {}, error: () => {} });

export const NOW = 1735732800;
const enc = new TextEncoder();

export function which(cmd: string): string | null {
  for (const d of (process.env.PATH ?? '').split(path.delimiter)) {
    const p = path.join(d, cmd);
    if (d && fs.existsSync(p)) return p;
  }
  return null;
}

export interface Opened {
  session: Session;
  client: ClientView;
  shared: Map<number, PdfObject>;
  messages: SessionMessage[];
  quiet: () => Promise<void>;
  /** Send a change to `file` (not saved: the session's buffers only). */
  edit: (file: string, from: number, to: number, insert: string) => void;
  view: (file: string, offset: number, follow: boolean) => void;
  text: (file: string) => string;
  request: <T extends SessionMessage['type']>(m: Parameters<Session['receive']>[0], type: T, id: number) => Promise<Extract<SessionMessage, { type: T }>>;
}

export async function openSession(
  dir: string,
  o: {
    cacheDir: string;
    main?: string;
    engine?: EngineName;
    options?: SessionOptions;
    settings?: Partial<OpenProject['settings']>;
    /** Called after the open message, before the session's first step (an edit typed at once). */
    early?: (edit: (file: string, from: number, to: number, insert: string) => void) => void;
  },
): Promise<Opened> {
  const client = new ClientView();
  const shared = new Map<number, PdfObject>();
  const messages: SessionMessage[] = [];
  const emit = (m: SessionMessage) => {
    messages.push(m);
    client.receive(m);
    if (m.type === 'resources') for (const x of m.objects) shared.set(x.num, x);
  };
  const session = new Session({ emit, cacheDir: o.cacheDir }, { autoRun: false, ...o.options });
  const quiet = async () => {
    for (let i = 0; ; i++) {
      if (i % 100 === 99) await new Promise((res) => setImmediate(res));
      const s = await session.step();
      if (s.busy) continue;
      if (s.wakeAt !== undefined) {
        await new Promise((res) => setTimeout(res, Math.max(0, s.wakeAt! - session.clock.now())));
        continue;
      }
      return;
    }
  };
  const texts = new Map<string, string>();
  const versions = new Map<string, number>();
  const text = (f: string) => texts.get(f) ?? fs.readFileSync(path.join(dir, f), 'latin1');
  const edit = (file: string, from: number, to: number, insert: string) => {
    const t = text(file);
    texts.set(file, t.slice(0, from) + insert + t.slice(to));
    const version = (versions.get(file) ?? 0) + 1;
    versions.set(file, version);
    client.sentChange();
    session.receive({ type: 'files', changes: [{ file, version, edits: [{ from, to, insert: enc.encode(insert) }] }] });
  };
  const view = (file: string, offset: number, follow: boolean) => {
    client.sentView({ file, offset }, follow);
    session.receive({ type: 'view', pages: null, cursor: { file, offset }, follow });
  };
  const request = async <T extends SessionMessage['type']>(m: Parameters<Session['receive']>[0], type: T, id: number) => {
    const from = messages.length;
    session.receive(m);
    for (let k = 0; k < 1_000_000; k++) {
      const got = messages.slice(from).find((x) => x.type === type && 'id' in x && x.id === id);
      if (got) return got as Extract<SessionMessage, { type: T }>;
      const s = await session.step();
      if (!s.busy && s.wakeAt === undefined && k > 0 && !messages.slice(from).some((x) => x.type === type)) await new Promise((res) => setTimeout(res, 5));
      if (k % 100 === 99) await new Promise((res) => setImmediate(res));
    }
    throw new Error(`no ${type} reply`);
  };
  session.receive({ type: 'open', root: dir, main: o.main ?? 'main.tex', engine: o.engine ?? 'pdflatex', settings: { shellEscape: 'off', bibliography: 'auto', date: { fixed: NOW }, ...o.settings } });
  o.early?.(edit);
  await quiet();
  return { session, client, shared, messages, quiet, edit, view, text, request };
}

export function bundleDoc(out: PdfObjectsOutput, shared: Map<number, PdfObject>): mupdf.Document {
  return mupdf.Document.openDocument(assemblePage(out, (n) => shared.get(n)).bytes, 'application/pdf');
}

export function pixmap(doc: mupdf.Document, i: number): Uint8ClampedArray {
  const p = doc.loadPage(i);
  const pix = p.toPixmap(mupdf.Matrix.scale(2, 2), mupdf.ColorSpace.DeviceRGB, false);
  const px = pix.getPixels().slice();
  pix.destroy();
  p.destroy();
  return px;
}

export function pageText(doc: mupdf.Document, i: number): string {
  const p = doc.loadPage(i);
  const t = p.toStructuredText('').asText();
  p.destroy();
  return t;
}

export function same(a: Uint8ClampedArray, b: Uint8ClampedArray): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
