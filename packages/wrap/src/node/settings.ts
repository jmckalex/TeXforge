// Reading wrap settings from disk (Node only; the rest of the package is pure).
//
// Precedence, highest first: explicit overrides (command-line flags, the editor's own
// settings), the `[wrap]` table of the nearest `.texforge.toml` above the file, the
// `.editorconfig` files above the file (nearest first, up to one with `root = true`),
// the defaults (docs/09-editor.md §2).

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import {
  parseEditorconfig, parseWrapToml, resolveSettings, settingsFromEditorconfig, type WrapSettings,
} from '../settings.ts';

export interface LoadedSettings {
  settings: WrapSettings;
  /** Problems in the settings files; the offending keys were ignored. */
  warnings: string[];
  /** The files that contributed, nearest last. */
  sources: string[];
}

/** The nearest `.texforge.toml` in the directory of `file` or above, or null. */
export function findProjectFile(file: string): string | null {
  let dir = dirname(resolve(file));
  for (;;) {
    const p = join(dir, '.texforge.toml');
    if (existsSync(p)) return p;
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

/** Settings from the `.editorconfig` files that apply to `file`. */
export function editorconfigSettings(file: string): { settings: Partial<WrapSettings>; sources: string[] } {
  const abs = resolve(file);
  const found: Array<{ path: string; props: Record<string, string> }> = [];
  let dir = dirname(abs);
  for (;;) {
    const p = join(dir, '.editorconfig');
    if (existsSync(p)) {
      let text = '';
      try {
        text = readFileSync(p, 'utf8');
      } catch {
        text = '';
      }
      const rel = relative(dir, abs).split(sep).join('/');
      const r = parseEditorconfig(text, rel);
      found.push({ path: p, props: r.props });
      if (r.root) break;
    }
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  // the farthest first, so that nearer files override
  const props: Record<string, string> = {};
  for (const f of found.reverse()) Object.assign(props, f.props);
  return { settings: settingsFromEditorconfig(props), sources: found.map((f) => f.path) };
}

/** The settings for `file`, from its project and `.editorconfig`, with `overrides` on top. */
export function loadSettings(file: string, overrides: Partial<WrapSettings> = {}): LoadedSettings {
  const warnings: string[] = [];
  const ec = editorconfigSettings(file);
  const sources = [...ec.sources];
  let project: Partial<WrapSettings> = {};
  const toml = findProjectFile(file);
  if (toml !== null) {
    try {
      const r = parseWrapToml(readFileSync(toml, 'utf8'));
      project = r.settings;
      for (const w of r.warnings) warnings.push(`${toml}: ${w}`);
      sources.push(toml);
    } catch (e) {
      warnings.push(`${toml}: ${(e as Error).message}`);
    }
  }
  const defined = (o: Partial<WrapSettings>): Partial<WrapSettings> =>
    Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<WrapSettings>;
  return { settings: resolveSettings({ ...defined(ec.settings), ...defined(project), ...defined(overrides) }), warnings, sources };
}
