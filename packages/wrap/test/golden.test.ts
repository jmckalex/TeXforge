// Golden files: paragraphs with their expected fill and sentence forms, for review by eye.
//
// Each file in test/golden/ has a header and sections:
//
//   # What the case shows (free text, any number of lines)
//   settings: column=40 indent=2
//   === input
//   …
//   === fill
//   …
//   === sentence
//   …
//   === unwrap
//   …
//
// `settings` applies to every section; a section may add its own (`=== fill column=30`).
// `unwrap` (optional) is the input unwrapped: a fill with no column limit (Unwrap Paragraphs,
// `tf-fmt --unwrap`), checked by the oracle inside `unwrap`.
// UPDATE_GOLDEN=1 npx vitest run packages/wrap/test/golden.test.ts rewrites the expected
// sections from the current output; review the diff before keeping it.

import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { formatText, tokenDifference, unwrap, unwrapSettings, unwrapText, type WrapSettings } from '../src/index.ts';

const DIR = join(import.meta.dirname, 'golden');
const UPDATE = process.env['UPDATE_GOLDEN'] === '1';

interface Section {
  name: string;
  extra: string;
  body: string;
}

function parseSettings(s: string): Partial<WrapSettings> {
  const out: Record<string, unknown> = {};
  for (const kv of s.trim().split(/\s+/)) {
    if (kv === '') continue;
    const [k, v] = kv.split('=') as [string, string];
    out[k] = /^\d+$/.test(v) ? parseInt(v, 10) : v;
  }
  return out as Partial<WrapSettings>;
}

function parse(text: string): { header: string; settings: string; sections: Section[] } {
  const lines = text.split('\n');
  const header: string[] = [];
  let settings = '';
  const sections: Section[] = [];
  let cur: Section | null = null;
  const body: string[] = [];
  const flush = (): void => {
    if (cur) cur.body = body.join('\n');
    body.length = 0;
  };
  for (const line of lines) {
    const m = /^=== (\w+)(.*)$/.exec(line);
    if (m) {
      flush();
      cur = { name: m[1]!, extra: m[2]!.trim(), body: '' };
      sections.push(cur);
    } else if (cur) body.push(line);
    else if (line.startsWith('settings:')) settings = line.slice('settings:'.length).trim();
    else header.push(line);
  }
  flush();
  // a section's body ends with the line before the next marker; the file's last newline is not part of it
  for (const s of sections) s.body = s.body.replace(/\n$/, '');
  return { header: header.join('\n'), settings, sections };
}

function serialize(header: string, settings: string, sections: readonly Section[]): string {
  let out = header + '\n';
  if (settings !== '') out += `settings: ${settings}\n`;
  for (const s of sections) out += `=== ${s.name}${s.extra ? ' ' + s.extra : ''}\n${s.body}\n`;
  return out;
}

const files = readdirSync(DIR).filter((f) => f.endsWith('.txt')).sort();

describe('golden files', () => {
  it('exist', () => expect(files.length).toBeGreaterThan(10));
  for (const file of files) {
    it(file, () => {
      const path = join(DIR, file);
      const { header, settings, sections } = parse(readFileSync(path, 'utf8'));
      const input = sections.find((s) => s.name === 'input');
      if (!input) throw new Error(`${file}: no input section`);
      const src = input.body + '\n';
      let changed = false;
      for (const s of sections) {
        if (s.name === 'input') continue;
        if (s.name !== 'fill' && s.name !== 'sentence' && s.name !== 'unwrap') throw new Error(`${file}: unknown section ${s.name}`);
        let out: string;
        if (s.name === 'unwrap') {
          const st: Partial<WrapSettings> = { ...parseSettings(settings), ...parseSettings(s.extra) };
          const r = unwrap(src, null, st);
          if (r.refused) throw new Error(`${file} unwrap: refused ${JSON.stringify(r.refused)}`);
          out = unwrapText(src, st);
          expect(tokenDifference(src, out, unwrapSettings(st)), `${file} unwrap: equivalent`).toBeNull();
          expect(unwrapText(out, st), `${file} unwrap: idempotent`).toBe(out);
        } else {
          const st: Partial<WrapSettings> = { ...parseSettings(settings), ...parseSettings(s.extra), mode: s.name };
          out = formatText(src, st);
          const d = tokenDifference(src, out, st);
          if (d) throw new Error(`${file} ${s.name}: not equivalent\n${d.context}`);
          expect(formatText(out, st), `${file} ${s.name}: idempotent`).toBe(out);
        }
        const got = out.replace(/\n$/, '');
        if (UPDATE) {
          if (s.body !== got) { s.body = got; changed = true; }
        } else expect(got, `${file} ${s.name}`).toBe(s.body);
      }
      if (UPDATE && changed) writeFileSync(path, serialize(header, settings, sections));
    });
  }
});
