/**
 * The worker thread that fills XeTeX's font cache (xetex-seed.ts): opens the distribution the
 * session's resources name, checks that it is the one the session asked for (the same cache tree),
 * runs the seeding document and posts an XeSeedResult. Bundled by the application as
 * out/xetex-seed-worker.cjs (packages/app/bin/build.ts).
 */
import { parentPort, workerData } from 'node:worker_threads';
import { openDistribution } from './distribution.ts';
import { engineBuildId } from './format.ts';
import type { XeSeedRequest, XeSeedResult } from './xetex-seed.ts';
import { seedHere } from './xetex-seed.ts';
import { xeVarKey } from './xetex-var.ts';

const req = workerData as XeSeedRequest;

void (async (): Promise<XeSeedResult> => {
  try {
    const d = await openDistribution({ resources: req.resources, engine: 'xetex', prefer: req.prefer });
    if (xeVarKey(d.tree, engineBuildId(req.resources.engineDir, 'xetex')) !== req.key) {
      return { ok: false, ms: 0, where: 'worker', error: 'the font list thread found another cache tree' };
    }
    return await seedHere(d.tree, req.dir, req.resources, req.refresh, req.now);
  } catch (e) {
    return { ok: false, ms: 0, where: 'worker', error: `XeTeX's font list could not be prepared: ${(e as Error).message}` };
  }
})().then((r) => parentPort?.postMessage({ ...r, where: 'worker' }));
