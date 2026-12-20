/**
 * biblify-notice.ts -- the notice that ships with biblify.wasm (biblify-notice.txt), written by
 * build-biblify.sh after the module is built; NOTICES reproduces it (packages/app/packaging/
 * notices.ts, section 7b).
 *
 *   node engines/scripts/biblify-notice.ts <src> <crates.txt> <cargo-home> <out-file>
 *
 * <src>         the patched tree (engines/build/biblify/src): biblify's COPYRIGHT and THIRD-PARTY.md
 * <crates.txt>  `cargo tree -e normal,no-proc-macro -f '{p}|{l}'` for the module: the crates
 *               compiled into it, with their licences (proc-macro crates run only at build time)
 * <cargo-home>  the build's CARGO_HOME, whose registry holds each crate's licence files
 *
 * What it says: biblify's copyright and licence; the rows of THIRD-PARTY.md for material that is
 * compiled into the module (the crates in it; not the command-line program's, not test data, and
 * not the CSL styles and locales, which this build leaves out); every Rust crate in the module
 * with its version and licence; and the crates' licence files, each distinct text once.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const [src, cratesFile, cargoHome, outFile] = process.argv.slice(2);
if (!src || !cratesFile || !cargoHome || !outFile) {
  console.error('usage: biblify-notice.ts <src> <crates.txt> <cargo-home> <out-file>');
  process.exit(2);
}

/** The crates of biblify itself compiled into the module (biblify-wasm's dependencies). */
const MODULE_CRATES = ['biblify-bib', 'biblify-bib2csl', 'biblify-biber', 'biblify-bst', 'biblify-btx', 'biblify-core', 'biblify-csl', 'biblify-csl-driver', 'biblify-text', 'biblify-uca', 'biblify-wasm'];

const crates: Array<{ name: string; version: string; licence: string }> = [];
const own: string[] = [];
for (const line of readFileSync(cratesFile, 'utf8').split('\n')) {
  const m = /^(\S+) v(\S+)(?: \([^)]*\))?(?: \(\*\))?\|(.*)$/.exec(line.trim());
  if (!m) continue;
  if (m[1]!.startsWith('biblify-')) {
    if (!own.includes(m[1]!)) own.push(m[1]!);
    continue;
  }
  if (!crates.some((c) => c.name === m[1] && c.version === m[2])) crates.push({ name: m[1]!, version: m[2]!, licence: m[3]!.trim() || '(none stated)' });
}
crates.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
const unexpected = own.filter((c) => !MODULE_CRATES.includes(c));
if (unexpected.length > 0) {
  console.error(`biblify-notice: crates of biblify not known to be in the module: ${unexpected.join(', ')} (update MODULE_CRATES)`);
  process.exit(1);
}

const registry = path.join(cargoHome, 'registry', 'src');
const indexDirs = existsSync(registry) ? readdirSync(registry).map((d) => path.join(registry, d)) : [];
function crateDir(name: string, version: string): string | null {
  for (const d of indexDirs) {
    const p = path.join(d, `${name}-${version}`);
    if (existsSync(p)) return p;
  }
  return null;
}

// THIRD-PARTY.md's table: the rows for material compiled into the module.
const table = readFileSync(path.join(src, 'THIRD-PARTY.md'), 'utf8').split('\n').filter((l) => l.startsWith('| `'));
const inModule = (row: string): boolean => {
  const cells = row.split(' | ');
  const where = cells[0]!.slice(2);
  const nature = cells[cells.length - 1] ?? '';
  if (/not part of the binary|test data|Test data|Test input|Test reference|Test-only/.test(row) || where.includes('/tests/')) return false;
  // This build leaves the CSL styles and locales out (the embedded-csl feature is off).
  if (/`crates\/biblify-csl\/locales\/`|`crates\/biblify-csl-driver\/styles\/`/.test(where)) return false;
  const crate = /`crates\/(biblify-[a-z0-9-]+)\//.exec(where)?.[1];
  return crate !== undefined && MODULE_CRATES.includes(crate) && nature !== '';
};
const rows = table.filter(inModule);

const out: string[] = [];
const p = (s = ''): void => void out.push(s);
p(readFileSync(path.join(src, 'COPYRIGHT'), 'utf8').trim());
p();
p('Third-party material compiled into this module, as biblify\'s THIRD-PARTY.md lists it');
p('(path in biblify\'s source | where it comes from | its licence | what was taken):');
p();
for (const r of rows) p(r.replace(/^\| /, '').replace(/ \|$/, '').replace(/`|\*\*/g, ''));
p();
p('The CSL styles and locales (CC BY-SA 3.0) are not in this module: TeXforge reads them from');
p('the citation-style-language package of the TeX Live installed on the computer.');
p();
p(`Rust crates compiled into this module (${crates.length}), with the licences they state:`);
p();
const width = Math.max(...crates.map((c) => `${c.name} ${c.version}`.length)) + 2;
for (const c of crates) p(`  ${`${c.name} ${c.version}`.padEnd(width)}${c.licence}`);
p();
p('A crate offered under several licences is used under the MIT licence where that is among');
p('them, else under the first named. The licence files of the crates follow, for the licence');
p('each is used under (with any file that names no licence, such as a NOTICE), each distinct');
p('text once with the crates that ship it.');

const texts = new Map<string, { text: string; owners: string[] }>();
const missing: string[] = [];
for (const c of crates) {
  const dir = crateDir(c.name, c.version);
  const offered = c.licence.split(/\s+OR\s+/).map((x) => x.replace(/[()]/g, '').trim());
  const used = offered.includes('MIT') ? 'MIT' : offered[0]!;
  // A file named for a licence (LICENSE-APACHE, UNLICENSE) is kept only for the licence used.
  const named = (f: string): string | null =>
    /^UNLICENSE/i.test(f) ? 'Unlicense' : /MIT/i.test(f) ? 'MIT' : /APACHE/i.test(f) ? 'Apache-2.0' : /ZLIB/i.test(f) ? 'Zlib' : /0BSD/i.test(f) ? '0BSD' : /BSD/i.test(f) ? 'BSD' : null;
  const files = dir
    ? readdirSync(dir)
        .filter((f) => /^(LICEN[CS]E|COPYING|UNLICENSE|NOTICE)/i.test(f))
        .filter((f) => named(f) === null || named(f) === used || (used === 'BSD' && named(f) === 'BSD'))
        .sort()
    : [];
  if (files.length === 0) {
    missing.push(`${c.name} ${c.version}`);
    continue;
  }
  for (const f of files) {
    const text = readFileSync(path.join(dir!, f), 'utf8').replace(/\r\n/g, '\n').trim();
    const key = createHash('sha256').update(text).digest('hex');
    const e = texts.get(key) ?? { text, owners: [] };
    e.owners.push(`${c.name} ${c.version} (${f})`);
    texts.set(key, e);
  }
}
for (const e of texts.values()) {
  p();
  p(`---- ${e.owners.join(', ')}`);
  p();
  p(e.text);
}
if (missing.length > 0) {
  p();
  p(`---- ${missing.join(', ')}: no licence file in the published crate; the licence named above applies, whose`);
  p('text is among those above.');
}
writeFileSync(outFile, `${out.join('\n')}\n`);
console.log(`${path.basename(outFile)}: ${rows.length} rows of THIRD-PARTY.md, ${crates.length} crates, ${texts.size} licence texts${missing.length ? `, ${missing.length} crates without a licence file` : ''}`);
