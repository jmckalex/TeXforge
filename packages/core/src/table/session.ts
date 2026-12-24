/**
 * The table session (docs/25 §5.1–5.2, stage 3): a region session (region/session.ts) whose kind is
 * a table. The candidate's table is marked (macros.ts) so that its box is shipped as a page of its
 * own (a longtable: its pages are the paper's), and the run's SyncTeX for those pages is read back
 * from the instance's overlay and sent with the result, for the window to find the cells' boxes
 * (packages/tables sync.ts). LaTeX formats only: pdfLaTeX, LuaLaTeX, XeLaTeX, and LaTeX by dvips.
 */
import type { FileChange, SessionContext, TableDiagnostic, TableLink, TablePlace, TableResult } from '@texforge/protocol';
import type { EngineHost } from '../host/engine-host.ts';
import { RegionSession, type RegionKind, type RegionMarker, type RegionRequest, type RegionRun, type RegionSessionOptions } from '../region/session.ts';
import type { Session } from '../session/session.ts';
import { LONG_ENVS, markedTable, readTableMarker, tableMarkerFile, withPackages } from './macros.ts';
import { checkTableMessage } from './messages.ts';
import { syncSheets } from './sync.ts';

/** What a table candidate keeps besides its bytes. */
export interface TableExtra {
  text: string;
  place: TablePlace;
  packages: readonly string[];
}

const FORMATS = new Set(['latex', 'lualatex', 'xelatex', 'dvilatex']);
const enc = new TextEncoder();
const dec = new TextDecoder();

/** Bytes as a string of one character each (0–255), and back: text that is not UTF-8 goes through unchanged. */
function binary(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return s;
}
function unbinary(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}

/** The SyncTeX the engine has written so far, in the instance's overlay. */
function synctexOf(h: EngineHost): string | null {
  const b = h.vfs.overlayFile(`/p/${h.jobname}.synctex(busy)`) ?? h.vfs.overlayFile(`/p/${h.jobname}.synctex`);
  return b ? dec.decode(b) : null;
}

export const tableKind: RegionKind<TableExtra, TableLink | TableResult> = {
  noun: 'table',
  formats: FORMATS,
  formatWords: 'tables are edited in their paper with pdfLaTeX, LuaLaTeX, XeLaTeX and LaTeX by dvips in this version',
  files: (): FileChange[] => [],
  // before the first candidate the paper's text, unmarked (nothing is typeset then)
  mark: (body, extra) => (extra ? enc.encode(markedTable(extra.text, extra.place)) : body),
  main: (main, _body, extra) => (extra && extra.packages.length > 0 ? unbinary(withPackages(binary(main), extra.packages)) : main),
  marker(h): RegionMarker {
    const m = readTableMarker(h.vfs.overlayFile(tableMarkerFile(h.jobname)));
    if (!m || m.kind === 'begin') return null;
    if (m.kind === 'page') return { kind: 'page', shipped: m.shipped };
    if (m.kind === 'long') return { kind: 'pages', shipped: m.shipped };
    return { kind: 'done', shipped: m.shipped };
  },
  check(data): RegionRequest<TableExtra> | string {
    const m = checkTableMessage(data);
    if (typeof m === 'string') return m;
    switch (m.type) {
      case 'table-open':
        return { type: 'open', file: m.file, version: m.version, from: m.from, to: m.to };
      case 'table-text':
        return { type: 'text', id: m.id, bytes: enc.encode(m.text), extra: { text: m.text, place: m.table, packages: m.packages ?? [] } };
      case 'table-view':
        return { type: 'view', visible: m.visible };
      case 'resource':
        return { type: 'resource', objects: m.objects };
    }
  },
  link: (state, l): TableLink => ({ type: 'table-link', state, file: l.file, version: l.version, from: l.from, to: l.to, text: l.gone ? '' : dec.decode(l.paper.subarray(l.from, l.to)) }),
  result(run: RegionRun<TableExtra>) {
    // a run is of a candidate (the kind does not typeset the paper's text first)
    const long = LONG_ENVS.has(run.extra!.place.env);
    const sync = run.outcome === 'ok' ? syncSheets(synctexOf(run.host), run.pages, run.file, !long) : null;
    const message: TableResult = {
      type: 'table',
      id: run.id,
      epoch: run.epoch,
      outcome: run.outcome,
      pages: run.pages.length,
      long,
      boxes: run.boxes,
      sync: sync?.text ?? null,
      tag: sync?.tag ?? null,
      line: run.line,
      diagnostics: run.diagnostics.map((d): TableDiagnostic => ({ ...d, at: d.at === 'region' ? 'table' : 'paper' })),
      format: run.format,
      ms: run.ms,
    };
    return { message };
  },
  again: (m, id) => ({ ...m, id }) as TableLink | TableResult,
};

export type TableSession = RegionSession<TableExtra, TableLink | TableResult>;

/** A table session derived from `parent` (the host names the parent, never the client). */
export function createTableSession(context: SessionContext, parent: Session, o: RegionSessionOptions = {}): TableSession {
  return new RegionSession(context, parent, tableKind, o);
}
