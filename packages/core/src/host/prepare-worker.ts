/**
 * The worker thread of prepare.ts: opens the distribution the session's resources name, checks
 * that it arrives at the format key or cache tree the session asked for, makes it, and posts the
 * outcome. Bundled by the application as out/prepare-worker.cjs (packages/app/bin/build.ts).
 */
import { parentPort, workerData } from 'node:worker_threads';
import { openDistribution } from './distribution.ts';
import { engineBuildId, FormatBuild, FormatCache, formatKey, formatRecipe, mountFormat } from './format.ts';
import type { FormatResult } from './format.ts';
import { buildLuaFaces, LuaVarSeed, luaVarDir, luaVarPrepDisk, luaVarState, prepareLuaVar } from './luatex-var.ts';
import type { PrepareOutcome, PrepareProgress, PrepareRequest } from './prepare.ts';
import type { TexTree } from './tree.ts';
import { CONTEXT_TREES, contextBuildId, contextVarDir, prepareContextVar } from './context-var.ts';
import { formatBuild, formatEngine } from './tree.ts';

const req = workerData as PrepareRequest;
const post = (p: PrepareProgress): void => parentPort?.postMessage(p);

/** The format of `kind` for `tree`: from the cache, else built here and put there. */
async function format(tree: TexTree, kind: FormatResult['kind'], cache: FormatCache, key: string): Promise<{ result: FormatResult; built: boolean }> {
  const name = formatRecipe(kind).name;
  const hit = cache.get(key, name);
  if (hit) return { result: { kind, name, key, bytes: hit, log: '', ms: 0, cached: true }, built: false };
  const b = await FormatBuild.start(tree, kind, { engineDir: req.resources.engineDir });
  let s: ReturnType<FormatBuild['step']>;
  do s = b.step(1 << 16);
  while (s === 'running');
  if (!b.result) {
    const kept = b.failureLog ? cache.putFailed(name, b.failureLog) : null;
    throw Object.assign(new Error(`the format ${name}.fmt could not be built: ${b.error ?? 'no reason given'}${kept ? `\n--- the whole log: ${kept}` : ''}`), { built: true });
  }
  cache.put(b.result, tree);
  return { result: b.result, built: true };
}

/** ConTeXt LMTX's cache tree (context-var.ts), when the trees here lead to the directory the session named. */
async function context(r: Extract<PrepareRequest, { job: 'context' }>, t0: number): Promise<PrepareOutcome> {
  const d = await openDistribution({ resources: r.resources, engine: CONTEXT_TREES, prefer: r.prefer });
  const buildId = contextBuildId(r.resources.engineDir);
  const dir = contextVarDir(r.resources, d.tree, buildId);
  if (dir !== r.dir) return { ok: false, ms: performance.now() - t0, elsewhere: true, error: 'the preparation thread found other trees' };
  const made = await prepareContextVar({ tree: d.tree, dir, buildId, engineDir: r.resources.engineDir });
  return made.ok ? { ok: true, ms: performance.now() - t0, ...(made.ready ? { ready: true } : {}) } : { ok: false, ms: performance.now() - t0, error: made.error ?? 'ConTeXt could not be prepared' };
}

async function run(): Promise<PrepareOutcome> {
  const t0 = performance.now();
  const ms = (): number => performance.now() - t0;
  if (req.job === 'xeseed') return { ok: false, ms: 0, elsewhere: true, error: 'made by xetex-seed.ts' };
  if (req.job === 'context') return context(req, t0);
  const cache = new FormatCache(req.cacheDir);
  if (req.job === 'format') {
    const d = await openDistribution({ resources: req.resources, engine: formatEngine(req.kind), prefer: req.prefer });
    const key = formatKey(d.tree, formatRecipe(req.kind), engineBuildId(req.resources.engineDir, formatBuild(req.kind)));
    if (req.key !== null && key !== req.key) return { ok: false, ms: ms(), elsewhere: true, error: 'the preparation thread found other trees' };
    post({ type: 'alias', id: `format:${key}` });
    try {
      const { result, built } = await format(d.tree, req.kind, cache, key);
      // A session waits for the bytes (transferred); ahead of time they stay in the cache.
      const b = result.bytes;
      const bytes = b.byteOffset === 0 && b.byteLength === b.buffer.byteLength ? b : b.slice();
      return { ok: true, ms: built ? result.ms : 0, ready: !built, key, name: result.name, ...(req.key !== null ? { bytes } : {}) };
    } catch (e) {
      return { ok: false, ms: ms(), error: (e as Error).message };
    }
  }
  // LuaLaTeX (or plain LuaTeX): the trees with its format mounted (built first if it is not made yet).
  const kind = req.format;
  const d = await openDistribution({ resources: req.resources, engine: 'luatex', prefer: req.prefer });
  const buildId = engineBuildId(req.resources.engineDir, formatBuild(kind));
  const key = formatKey(d.tree, formatRecipe(kind), buildId);
  let tree: TexTree;
  try {
    tree = mountFormat(d.tree, (await format(d.tree, kind, cache, key)).result);
  } catch (e) {
    return { ok: false, ms: ms(), error: (e as Error).message };
  }
  const dir = luaVarDir(req.resources, tree, buildId);
  if (req.dir !== null && dir !== req.dir) return { ok: false, ms: ms(), elsewhere: true, error: 'the preparation thread found another cache tree' };
  prepareLuaVar(dir);
  if (req.job === 'luaface') {
    const made = await buildLuaFaces({ tree, dir, engineDir: req.resources.engineDir, now: req.now, faces: req.faces, format: kind });
    return { ok: true, ms: ms(), made };
  }
  post({ type: 'alias', id: `luaseed:${dir}` });
  const state = luaVarState(dir, tree.systemFonts?.fingerprint() ?? null);
  if (state === 'ready') return { ok: true, ms: ms(), ready: true };
  const refresh = req.refresh ?? state === 'fonts-changed';
  const seed = await LuaVarSeed.start({ dir, tree, cache: luaVarPrepDisk(dir, (miss) => post({ type: 'miss', miss })), engineDir: req.resources.engineDir, now: req.now, buildId, refresh, format: kind });
  let s: ReturnType<LuaVarSeed['step']>;
  do s = seed.step(1 << 20);
  while (s === 'running');
  if (s === 'failed') return { ok: false, ms: seed.ms, error: seed.error ?? 'the font cache could not be prepared', namesMissing: seed.namesMissing, refresh };
  return { ok: true, ms: seed.ms, refresh };
}

void run()
  .catch((e: unknown): PrepareOutcome => ({ ok: false, ms: 0, elsewhere: true, error: `the preparation thread failed: ${e instanceof Error ? e.message : String(e)}` }))
  .then((outcome) => parentPort?.postMessage({ type: 'done', outcome }, outcome.bytes ? [outcome.bytes.buffer as ArrayBuffer] : []));
