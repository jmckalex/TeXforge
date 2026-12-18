/**
 * The computer's own font folders, for LuaLaTeX (docs/10 §5). They are mounted read-only after the
 * TeX trees and named by OSFONTDIR in the generated texmf.cnf (trees.ts), so that luaotfload
 * indexes their fonts with the trees' (TeX Live's OPENTYPEFONTS, TTFONTS, T1FONTS and AFMFONTS all
 * end in `$OSFONTDIR//`) and kpathsea finds their files by name.
 *
 * luaotfload has its own list of system folders (`get_os_dirs`: the Mac's, Windows', or the
 * folders fontconfig's configuration names), but it scans them at their host paths, which the
 * engine's file system does not have; OSFONTDIR is the hook TeX Live gives for fonts outside the
 * trees, and it works the same way on every platform.
 *
 * The folders' paths are fixed for a platform, so the generated texmf.cnf, and with it every
 * format and cache keyed by the trees, does not change when a font is installed or removed. What
 * does change is `fontFilesFingerprint`: the font files in the folders, by name, size and time,
 * which LuaLaTeX's cache tree records so that its names database is brought up to date when the
 * fonts change (core's luatex-var.ts).
 */
import { createHash } from 'node:crypto';
import type { HostEnv } from './platform.ts';

/**
 * Font files by extension: what luaotfload indexes (OpenType, TrueType and their collections),
 * Type 1 fonts with their metrics, which kpathsea finds through the same variables, and macOS's
 * data-fork suitcases (.dfont), which fontconfig lists for XeTeX. The fingerprint (`fontFiles`) is
 * what tells both engines' caches that the computer's fonts changed: fontconfig, given directory
 * times of 0, would not notice by itself (core's xetex-var.ts).
 */
export const FONT_FILE = /\.(otf|ttf|ttc|otc|pfb|pfa|afm|dfont)$/i;

/** Folders under which macOS keeps the fonts it downloads on demand (Font Book, an app asking). */
const MAC_ASSETS = '/System/Library/AssetsV2';
const MAC_FONT_ASSETS = /^com_apple_MobileAsset_Font\d+$/;

/**
 * The platform's font folders, in the order a name is looked up (the user's own first, as the
 * system does). The fixed folders are given whether or not they exist (an absent one is an empty
 * mount), so that the list does not change when one is created; the folders of fonts macOS
 * downloads on demand (`/System/Library/AssetsV2/com_apple_MobileAsset_Font<n>`, a number that
 * changes with the system's version) are given when they exist.
 *
 * Linux: the folders fontconfig's default configuration names; a configuration that adds others
 * is not read.
 */
export function systemFontDirs(host: HostEnv): string[] {
  const p = host.path;
  const env = host.env;
  switch (host.platform) {
    case 'darwin': {
      const assets = (host.fs.readdir(MAC_ASSETS) ?? []).filter((n) => MAC_FONT_ASSETS.test(n)).sort();
      return [
        p.join(host.home, 'Library', 'Fonts'),
        '/Library/Fonts',
        '/Network/Library/Fonts',
        '/System/Library/Fonts',
        ...assets.map((n) => p.join(MAC_ASSETS, n)),
      ];
    }
    case 'win32': {
      const local = env.LOCALAPPDATA || p.join(host.home, 'AppData', 'Local');
      const windir = env.WINDIR || env.SystemRoot || 'C:\\Windows';
      return [p.join(local, 'Microsoft', 'Windows', 'Fonts'), p.join(windir, 'Fonts')];
    }
    default: {
      const data = env.XDG_DATA_HOME || p.join(host.home, '.local', 'share');
      return [p.join(data, 'fonts'), p.join(host.home, '.fonts'), '/usr/local/share/fonts', '/usr/share/fonts'];
    }
  }
}

export interface FontFiles {
  /** The font files found, over all folders. */
  count: number;
  /** `fonts:` and a hash of every font file's folder, relative path, size and time. */
  fingerprint: string;
  /** The walk stopped at `limit` files. */
  truncated: boolean;
}

/**
 * The font files in `dirs` (recursively, symbolic links followed, at most `depth` folders deep and
 * `limit` files), as one fingerprint. A font installed, removed or replaced changes it; anything
 * else in the folders (macOS's asset catalogues, `.DS_Store`) does not.
 */
export function fontFiles(host: HostEnv, dirs: readonly string[], o: { limit?: number; depth?: number } = {}): FontFiles {
  const limit = o.limit ?? 50_000;
  const maxDepth = o.depth ?? 8;
  const lines: string[] = [];
  let truncated = false;
  const walk = (i: number, abs: string, rel: string, depth: number) => {
    for (const n of host.fs.readdir(abs) ?? []) {
      if (lines.length >= limit) {
        truncated = true;
        return;
      }
      const a = host.path.join(abs, n);
      const r = rel ? `${rel}/${n}` : n;
      const st = host.fs.stat(a);
      if (!st) continue;
      if (st.kind === 'dir') {
        if (depth < maxDepth) walk(i, a, r, depth + 1);
      } else if (st.kind === 'file' && FONT_FILE.test(n)) {
        lines.push(`${i}\t${r}\t${st.size}\t${Math.floor(st.mtimeMs)}`);
      }
    }
  };
  dirs.forEach((d, i) => {
    lines.push(`${i}\t${d}`);
    if (host.fs.stat(d)?.kind === 'dir') walk(i, d, '', 0);
  });
  return { count: lines.length - dirs.length, fingerprint: `fonts:${createHash('sha256').update(lines.join('\n') + (truncated ? '\ntruncated' : '')).digest('hex').slice(0, 32)}`, truncated };
}
