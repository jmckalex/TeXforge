/**
 * Where this package's files are (`data/texmf-tl2025.cnf`), found the same way under Node's ES
 * modules and inside a CommonJS bundle (the app's core process is bundled by esbuild, which
 * leaves `import.meta` empty): from `import.meta.url` when there is one, else by walking up from
 * the bundle's file, the working directory or the program to `packages/texdist`.
 * `TEXFORGE_TEXDIST_DIR` overrides (the packaged app, M11). Nothing here throws while loading.
 */
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as nodePath from 'node:path';
import { fileURLToPath } from 'node:url';

let dir: string | undefined;

function findUp(start: string): string | null {
  let d = nodePath.resolve(start);
  for (;;) {
    const c = nodePath.join(d, 'packages', 'texdist');
    if (fs.existsSync(nodePath.join(c, 'data', 'texmf-tl2025.cnf'))) return c;
    const up = nodePath.dirname(d);
    if (up === d) return null;
    d = up;
  }
}

/** The texdist package directory (holding `data/`). */
export function texdistDir(): string {
  if (dir !== undefined) return dir;
  if (process.env.TEXFORGE_TEXDIST_DIR) return (dir = process.env.TEXFORGE_TEXDIST_DIR);
  try {
    const u = import.meta.url as string | undefined;
    if (typeof u === 'string' && u.startsWith('file:')) return (dir = nodePath.resolve(nodePath.dirname(fileURLToPath(u)), '..'));
  } catch {
    // not an ES module
  }
  const starts = [typeof __filename === 'string' ? nodePath.dirname(__filename) : null, process.cwd(), process.argv[1] ? nodePath.dirname(process.argv[1]) : null];
  for (const s of starts) {
    const f = s ? findUp(s) : null;
    if (f) return (dir = f);
  }
  return (dir = nodePath.resolve('packages', 'texdist'));
}

/** A `require` for loading CommonJS dependencies (xz-decompress), from ESM or from a bundle. */
export function requireHere(): NodeJS.Require {
  try {
    const u = import.meta.url as string | undefined;
    if (typeof u === 'string' && u.startsWith('file:')) return createRequire(u);
  } catch {
    // not an ES module
  }
  return createRequire(nodePath.join(texdistDir(), 'src', 'locate.ts'));
}
