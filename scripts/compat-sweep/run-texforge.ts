// One document through TeXforge's session, as the application opens it: the engine chosen as
// the application chooses it (shared/standalone.ts), shell escape off, the bibliography 'auto',
// programs on the computer allowed (biber), reading outside the project allowed. Waits for the
// session to settle or fail, then exports the PDF with the built-in engine.
//
//   node run-texforge.ts choose <dir> [main]                   the main file and its engine, as JSON
//   node run-texforge.ts run <root> <main> <engine> <out.pdf> [settle-timeout-s] [export-timeout-s]
//
// `run` prints one JSON line: what happened, and when (ms from the open).
import fs from 'node:fs';
import path from 'node:path';
import type { Diagnostic, SessionMessage } from '@texforge/protocol';
import { Session, developmentResources } from '@texforge/core';
import { engineFor, texFacts } from '../../packages/app/src/shared/standalone.ts';

type Engine = Parameters<typeof engineFor>[1] & string;

function choose(dir: string, given?: string): void {
  const tex: string[] = [];
  const walk = (d: string, depth: number) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory() && depth < 3 && !e.name.startsWith('.')) walk(p, depth + 1);
      else if (e.isFile() && /\.tex$/i.test(e.name)) tex.push(p);
    }
  };
  walk(dir, 0);
  // arXiv's 00README names the top-level file when there is more than one.
  let named: string | null = null;
  for (const r of ['00README.json', '00README.XXX', '00README']) {
    const p = path.join(dir, r);
    if (!fs.existsSync(p)) continue;
    const t = fs.readFileSync(p, 'utf8');
    if (r.endsWith('.json')) {
      try {
        const j = JSON.parse(t) as { sources?: Array<{ filename: string; usage: string }> };
        named = j.sources?.find((s) => s.usage === 'toplevel')?.filename ?? null;
      } catch {
        // not JSON
      }
    } else {
      named = /^\s*(\S+\.tex)\s+toplevelfile/im.exec(t)?.[1] ?? null;
    }
    if (named) break;
  }
  const texts = new Map(tex.map((p) => [p, fs.readFileSync(p, 'latin1')]));
  const documents = tex.filter((p) => texFacts(texts.get(p)!).kind === 'latex');
  const included = new Set<string>();
  for (const [p, t] of texts) {
    for (const m of t.matchAll(/\\(?:input|include|subfile)\s*\{([^}]+)\}/g)) {
      const base = m[1]!.trim();
      for (const cand of [base, base + '.tex']) included.add(path.resolve(path.dirname(p), cand));
      for (const cand of [base, base + '.tex']) included.add(path.resolve(dir, cand));
    }
  }
  const score = (p: string): number => {
    const rel = path.relative(dir, p);
    let s = 0;
    if (named && rel === named) s += 1000;
    if (!rel.includes(path.sep)) s += 50;
    if (/^(main|ms|paper|article|manuscript|arxiv)\.tex$/i.test(path.basename(p))) s += 20;
    if (included.has(p)) s -= 100;
    if (/\\begin\{document\}/.test(texts.get(p)!)) s += 5;
    return s * 1e7 + texts.get(p)!.length;
  };
  const main = given ? path.join(dir, given) : documents.sort((a, b) => score(b) - score(a))[0];
  if (!main) {
    console.log(JSON.stringify({ main: null, candidates: tex.length }));
    return;
  }
  const facts = texFacts(texts.get(main) ?? fs.readFileSync(main, 'latin1'));
  const choice = engineFor(facts, undefined);
  console.log(JSON.stringify({ main: path.relative(dir, main), root: dir, engine: choice.engine, source: choice.source, found: choice.found ?? null, documents: documents.length }));
}

async function run(root: string, main: string, engine: Engine, out: string, settleS: number, exportS: number): Promise<void> {
  const t0 = Date.now();
  const r: Record<string, unknown> = { engine };
  let diagnostics: Diagnostic[] = [];
  let firstPage: number | null = null;
  let pagesSeen = 0;
  let settledTotal: number | null = null;
  const phases: string[] = [];
  let resolveDone!: (v: 'settled' | 'failed') => void;
  const done = new Promise<'settled' | 'failed'>((res) => (resolveDone = res));
  let resolveExport!: (m: Extract<SessionMessage, { type: 'export' }>) => void;
  const exported = new Promise<Extract<SessionMessage, { type: 'export' }>>((res) => (resolveExport = res));
  let settledOnce = false;
  const session = new Session(
    {
      emit: (m: SessionMessage) => {
        if (m.type === 'page') {
          pagesSeen++;
          firstPage ??= Date.now() - t0;
        } else if (m.type === 'diagnostics') {
          diagnostics = m.from === 0 ? m.items.slice() : diagnostics.filter((d) => (d.order ?? 0) < m.from).concat(m.items);
        } else if (m.type === 'status') {
          const tag = m.detail ? `${m.phase}:${m.detail}` : m.phase;
          if (phases[phases.length - 1] !== tag && phases.length < 60) phases.push(tag);
          if ((m.phase === 'settled' || m.phase === 'failed') && !settledOnce) {
            settledOnce = true;
            if (m.phase === 'settled') settledTotal = m.current;
            resolveDone(m.phase);
          }
        } else if (m.type === 'export') {
          resolveExport(m);
        }
      },
      cacheDir: path.join(root, '.texforge'),
    },
    { resources: developmentResources() },
  );
  const timeout = <T,>(p: Promise<T>, s: number): Promise<T | 'timeout'> =>
    Promise.race([p, new Promise<'timeout'>((res) => setTimeout(() => res('timeout'), s * 1000).unref())]);
  session.receive({
    type: 'open',
    root,
    main,
    engine,
    settings: { shellEscape: 'off', bibliography: 'auto', date: 'today', nativePrograms: true, outside: 'any' },
  });
  // As the application's preview does: page 1 in view.
  if (process.env.COMPAT_NO_VIEW !== '1') session.receive({ type: 'view', pages: { first: 0, last: 0 }, cursor: null, follow: false });
  const phase = await timeout(done, settleS);
  r.phase = phase;
  r.settleMs = Date.now() - t0;
  r.firstPageMs = firstPage;
  r.pagesSeen = pagesSeen;
  r.pages = settledTotal;
  r.phases = phases;
  const summarise = (ds: Diagnostic[]) =>
    ds.filter((d) => d.severity === 'error' || d.needs || d.kind === 'internal').slice(0, 12).map((d) => ({ s: d.severity, k: d.kind, m: d.message.slice(0, 200), ...(d.needs ? { needs: d.needs } : {}), ...(d.fatal ? { fatal: true } : {}), ...(d.file ? { f: d.file, l: d.line } : {}) }));
  r.errors = summarise(diagnostics);
  r.errorCount = diagnostics.filter((d) => d.severity === 'error').length;
  r.warningCount = diagnostics.filter((d) => d.severity === 'warning').length;
  if (phase === 'settled') {
    // A person exports a while after the preview settles; an export asked for at the very moment
    // the dvips route settles may never start (see the sweep's report), so wait as a person would.
    const delay = Number(process.env.COMPAT_EXPORT_DELAY_MS ?? 3000);
    if (delay > 0) await new Promise((res) => setTimeout(res, delay));
    const e0 = Date.now();
    session.receive({ type: 'export', to: out, engine: 'wasm', id: 1 });
    const e = await timeout(exported, exportS);
    r.exportMs = Date.now() - e0;
    if (e === 'timeout') r.export = 'timeout';
    else {
      r.export = e.ok ? 'ok' : 'failed';
      if (!e.ok) r.exportErrors = summarise(e.diagnostics);
    }
  }
  console.log('RESULT ' + JSON.stringify(r));
  try {
    session.dispose();
  } catch {
    // disposing a stuck session
  }
  process.exit(0);
}

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === 'choose') choose(path.resolve(rest[0]!), rest[1]);
else if (cmd === 'run') await run(path.resolve(rest[0]!), rest[1]!, rest[2] as Engine, path.resolve(rest[3]!), Number(rest[4] ?? 300), Number(rest[5] ?? 300));
else {
  console.error('usage: run-texforge.ts choose <dir> | run <root> <main> <engine> <out.pdf> [settle-s] [export-s]');
  process.exit(2);
}
