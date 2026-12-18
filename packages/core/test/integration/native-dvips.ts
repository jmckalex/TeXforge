/**
 * A stand-in for the `latex` route's converter in tests: TeX Live's own `dvips` and Ghostscript's
 * `gs`, run as programs on this computer, in the project folder (figures are read from the disk,
 * not through the session's file view). The same arguments as the converter's page and document
 * calls, and the same date, so pages come out the same for the same DVI.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DvipsOutcome } from '../../src/conductor/dvi-delivery.ts';
import type { SessionConverter } from '../../src/session/dvips-route.ts';

const EPOCH = '1735689600';
const GS_PAGE = ['-q', '-dSAFER', '-dBATCH', '-dNOPAUSE', '-sDEVICE=pdfwrite', '-dCompatibilityLevel=1.4', '-dWriteXRefStm=false', '-dWriteObjStms=false', '-dOmitInfoDate=true', '-dOmitID=true', '-dOmitXMP=true', '-dALLOWPSTRANSPARENCY'];

/** Where TeX Live's programs are, if they are. */
export function nativeDvipsAvailable(): boolean {
  return ['/Library/TeX/texbin/dvips', '/usr/local/texlive/2025/bin/universal-darwin/dvips'].some((p) => fs.existsSync(p)) && ['/opt/homebrew/bin/gs', '/usr/local/bin/gs'].some((p) => fs.existsSync(p));
}

function run(cmd: string, args: string[], cwd: string, signal?: AbortSignal): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, env: { ...process.env, SOURCE_DATE_EPOCH: EPOCH, FORCE_SOURCE_DATE: '1' }, ...(signal ? { signal } : {}), maxBuffer: 64 << 20 }, (e, stdout, stderr) => {
      resolve({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, out: `${stdout}${stderr}` });
    });
  });
}

export interface NativeDvips extends SessionConverter {
  /** Conversions run, page and document. */
  readonly counts: { page: number; document: number };
}

/** A converter that runs in `projectDir`. */
export function nativeDvips(projectDir: string): NativeDvips {
  const dvips = fs.existsSync('/Library/TeX/texbin/dvips') ? '/Library/TeX/texbin/dvips' : 'dvips';
  const gs = fs.existsSync('/opt/homebrew/bin/gs') ? '/opt/homebrew/bin/gs' : 'gs';
  const counts = { page: 0, document: 0 };
  const convert = async (dvi: Uint8Array, page: number | null, signal?: AbortSignal): Promise<DvipsOutcome> => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-native-dvips-'));
    try {
      const d = path.join(tmp, 'doc.dvi');
      const ps = path.join(tmp, 'doc.ps');
      const pdf = path.join(tmp, 'doc.pdf');
      fs.writeFileSync(d, dvi);
      const a = await run(dvips, ['-q', ...(page !== null ? ['-p', `=${page}`, '-l', `=${page}`] : []), '-o', ps, d], projectDir, signal);
      if (signal?.aborted) return { status: 'cancelled', pdf: null, diagnostics: [], log: a.out, reads: [], denied: [] };
      if (a.code !== 0 || !fs.existsSync(ps)) return { status: 'error', pdf: null, diagnostics: [{ severity: 'error', source: 'dvips', message: a.out.trim() || `exit ${a.code}` }], log: a.out, reads: [], denied: [] };
      const b = await run(gs, [...(page !== null ? GS_PAGE : GS_PAGE.filter((x) => !x.startsWith('-dOmit'))), `-sOutputFile=${pdf}`, ps], projectDir, signal);
      if (signal?.aborted) return { status: 'cancelled', pdf: null, diagnostics: [], log: a.out + b.out, reads: [], denied: [] };
      if (b.code !== 0 || !fs.existsSync(pdf)) return { status: 'error', pdf: null, diagnostics: [{ severity: 'error', source: 'ghostscript', message: b.out.trim() || `exit ${b.code}` }], log: a.out + b.out, reads: [], denied: [] };
      return { status: 'ok', pdf: new Uint8Array(fs.readFileSync(pdf)), diagnostics: [], log: a.out + b.out, reads: [], denied: [] };
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  };
  return {
    counts,
    page: (r) => {
      counts.page++;
      return convert(r.dvi, r.page, r.signal);
    },
    document: (r) => {
      counts.document++;
      return convert(r.dvi, null, r.signal);
    },
    close: async () => {},
  };
}
