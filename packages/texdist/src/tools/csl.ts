/**
 * CSL bibliographies (the `citation-style-language` package) as a rerun-loop tool: biblify's
 * `citeproc-lua` (biblify.ts) reads the `.aux` file's `\csl@aux@…` lines, the style
 * (`\csl@aux@style`, a `.csl` file in the project or TeX Live's), its locale and the data files
 * (`\csl@aux@data`: `.bib`, `.json`, `.yaml`) through the world and writes `<job>.bbl` into the
 * generation, as `citeproc-lua <job>.aux` does. The styles and locales come from the TeX trees
 * (the package ships them in tex/latex/citation-style-language); none is built into TeXforge.
 *
 * Its fingerprint follows BibTeX's: the package's lines of the aux files (following `\@input`),
 * and the data and style files they name as found in the project.
 */
import type { generation } from '@texforge/core';
import { fingerprintOf } from '../hash.ts';
import { projectRelative, searchedPath, text } from './aux.ts';
import { BiblifyFailure, departureDiagnostics } from './biblify.ts';
import type { Biblify } from './biblify.ts';
import type { ToolWorld } from './wasm.ts';

type Tool = generation.Tool;
type ToolContext = generation.ToolContext;
type ToolResult = generation.ToolResult;

export interface CslToolOptions {
  biblify: Biblify;
  args?: string[];
}

export interface CslAuxLines {
  /** `\csl@aux@…` and `\citation` lines, in reading order. */
  lines: string[];
  style: string | null;
  data: string[];
}

/** The `citation-style-language` package's lines of the aux files, following `\@input`. */
export function cslAuxLines(world: ToolWorld, top: string): CslAuxLines | null {
  const first = text(world.read(top));
  if (first === null) return null;
  const out: CslAuxLines = { lines: [], style: null, data: [] };
  const visit = (content: string, depth: number) => {
    for (const line of content.split(/\r\n|\r|\n/)) {
      const input = /^\\@input\{(.*)\}\s*$/.exec(line);
      if (input) {
        const p = projectRelative(input[1]!);
        const c = p && depth < 20 ? text(world.read(p)) : null;
        out.lines.push(`\\@input{${input[1]}}${c === null ? ' (absent)' : ''}`);
        if (c !== null) visit(c, depth + 1);
        continue;
      }
      if (!line.startsWith('\\csl@aux@') && !line.startsWith('\\citation{')) continue;
      out.lines.push(line);
      // \csl@aux@style{<refsection>}{<style>}
      const style = /^\\csl@aux@style\s*\{[^}]*\}\{([^}]*)\}/.exec(line);
      if (style && out.style === null) out.style = style[1]!.trim();
      // \csl@aux@data{<refsection>}{<files>}{<options>}
      const data = /^\\csl@aux@data\s*\{[^}]*\}\{([^}]*)\}/.exec(line);
      if (data) out.data.push(...data[1]!.split(',').map((s) => s.trim()).filter(Boolean));
    }
  };
  visit(first, 0);
  return out;
}

/** The inputs the CSL run depends on, as a fingerprint; null when the document has no CSL bibliography. */
export function cslFingerprint(ctx: ToolContext, options: Pick<CslToolOptions, 'args'> = {}): string | null {
  const aux = cslAuxLines(ctx, `/p/${ctx.jobname}.aux`);
  if (!aux || aux.style === null) return null;
  const parts: Array<string | Uint8Array | null> = ['csl/1', (options.args ?? []).join(' '), aux.lines.join('\n')];
  for (const d of aux.data) {
    const p = searchedPath(ctx, d);
    parts.push(`data:${d}`, p ? ctx.read(p) : null);
  }
  const style = searchedPath(ctx, aux.style.endsWith('.csl') ? aux.style : `${aux.style}.csl`);
  parts.push(`style:${aux.style}`, style ? ctx.read(style) : null);
  return fingerprintOf(...parts);
}

/** citeproc-lua's `Warning: …` and `Error: …` lines as diagnostics. */
export function parseCiteprocLog(log: string): string[] {
  const out: string[] = [];
  for (const line of log.split(/\r?\n/)) {
    const m = /^(Warning|Error): (.*)$/.exec(line);
    if (m) out.push(`${m[1] === 'Error' ? 'error' : 'warning'}: ${m[2]!.trim()}`);
  }
  return out;
}

export function cslTool(options: CslToolOptions): Tool {
  return {
    name: 'citeproc',
    fingerprint: (ctx) => cslFingerprint(ctx, options),
    async run(ctx): Promise<ToolResult> {
      const job = ctx.jobname;
      let r;
      try {
        r = await options.biblify.run(ctx, { mode: 'csl', job, ...(options.args?.length ? { args: options.args } : {}) });
      } catch (e) {
        if (!(e instanceof BiblifyFailure)) throw e;
        return { outputs: [], diagnostics: [`error: the CSL bibliography stopped: ${e.message}`] };
      }
      const diagnostics: Array<string | generation.ToolDiagnostic> = [];
      for (const path of r.denied) diagnostics.push({ severity: 'warning', message: `${path} is outside the project folder`, needs: 'outside-file', path });
      diagnostics.push(...parseCiteprocLog(r.log), ...departureDiagnostics(r.departures));
      if (r.status !== 0 && !diagnostics.some((d) => typeof d === 'string' && d.startsWith('error'))) diagnostics.push(`error: the CSL bibliography failed (exit ${r.status})`);
      for (const x of r.refused) diagnostics.push(`warning: citeproc output not taken: ${x}`);
      // what it wrote as it was is still this run's (ToolResult.unchanged)
      return { outputs: r.outputs, unchanged: [...r.files.keys()].filter((p) => !r.outputs.has(p)), diagnostics };
    },
  };
}
