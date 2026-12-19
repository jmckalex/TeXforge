#!/usr/bin/env node
// tf-fmt: hard-wrap and indent TeX files (docs/09-editor.md §6).
//
//   node packages/wrap/bin/tf-fmt.ts [--check] [--mode fill|sentence|soft] [--column N]
//                                    [--indent N] [--no-brace-indent]
//                                    [--item-indent nested|hanging] [--unwrap] [--quiet] files…
//
// A file name `-` reads standard input and writes standard output. Settings come from the
// nearest `.texforge.toml` (`[wrap]`) and `.editorconfig`, flags on top. Every result is
// checked against the token oracle before it is written; a file the scanner refuses
// (catcode changes, ConTeXt, plain TeX…) is left alone and reported. `--unwrap` joins each
// paragraph's lines into one instead (a fill with no column limit, whatever the mode: Emacs's
// unfill), keeping every line break a fill keeps.
//
// Exit status: 0 nothing to do or all written; 1 with --check, some file would change;
// 2 an error (unreadable file, bad flag, an oracle failure).

import { readFileSync, writeFileSync } from 'node:fs';
import { applyChanges, formatText, scan, tokenDifference, unwrap, type WrapSettings } from '../src/index.ts';
import { loadSettings } from '../src/node/settings.ts';

const USAGE = `usage: tf-fmt [--check] [--mode fill|sentence|soft] [--column N] [--indent N]
              [--no-brace-indent] [--item-indent nested|hanging] [--unwrap] [--quiet] files…
  --check     report files that would change, change nothing; exit 1 if any
  --mode      fill (greedy, to the column), sentence (one sentence per line), or
              soft (no line breaks put in: nothing changes; off is the same)
  --column N  the fill column (display cells, counting indentation)
  --indent N  spaces per nesting level; 0 keeps the existing indentation
  --no-brace-indent
              no extra level for a line that begins inside braces (a footnote's
              second line); --brace-indent turns it back on
  --item-indent hanging|nested
              \\item at its list's own level, its text one level in (hanging,
              as AUCTeX; the default), or one level inside its list (nested)
  --unwrap    join each paragraph's lines into one line (a fill with no
              column limit, whatever --mode says); breaks after a comment
              or \\\\, blank lines and \\item lines stay
  --quiet     print nothing but errors
  -           read standard input, write standard output`;

interface Options {
  check: boolean;
  quiet: boolean;
  unwrap: boolean;
  overrides: Partial<WrapSettings>;
  files: string[];
}

function parseArgs(argv: readonly string[]): Options | string {
  const o: Options = { check: false, quiet: false, unwrap: false, overrides: {}, files: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const eq = a.indexOf('=');
    const flag = a.startsWith('--') && eq > 0 ? a.slice(0, eq) : a;
    const value = (): string | undefined => (a.startsWith('--') && eq > 0 ? a.slice(eq + 1) : argv[++i]);
    switch (flag) {
      case '--check': o.check = true; break;
      case '--quiet': case '-q': o.quiet = true; break;
      case '--unwrap': o.unwrap = true; break;
      case '--help': case '-h': return '';
      case '--mode': {
        const v = value();
        if (v !== 'fill' && v !== 'sentence' && v !== 'soft' && v !== 'off') return `--mode must be fill, sentence or soft, not ${v}`;
        o.overrides.mode = v === 'off' ? 'soft' : v;
        break;
      }
      case '--brace-indent': o.overrides.braceIndent = true; break;
      case '--no-brace-indent': o.overrides.braceIndent = false; break;
      case '--item-indent': {
        const v = value();
        if (v !== 'nested' && v !== 'hanging') return `--item-indent must be nested or hanging, not ${v}`;
        o.overrides.itemIndent = v;
        break;
      }
      case '--column': case '--indent': {
        const v = value();
        const n = v !== undefined && /^\d+$/.test(v) ? parseInt(v, 10) : NaN;
        if (!Number.isFinite(n) || (flag === '--column' && n < 1)) return `${flag} needs a number, not ${v}`;
        if (flag === '--column') o.overrides.column = n;
        else o.overrides.indent = n;
        break;
      }
      default:
        if (a.startsWith('-') && a !== '-') return `unknown option ${a}`;
        o.files.push(a);
    }
  }
  return o;
}

const decoder = new TextDecoder('utf-8', { fatal: true });

type Outcome = 'unchanged' | 'changed' | 'skipped' | 'error';

function formatOne(name: string, bytes: Uint8Array, opts: Options, settingsFile: string): { outcome: Outcome; out?: string; message?: string } {
  let text: string;
  try {
    text = decoder.decode(bytes);
  } catch {
    return { outcome: 'error', message: 'not UTF-8' };
  }
  const bom = text.charCodeAt(0) === 0xfeff ? '﻿' : '';
  if (bom) text = text.slice(1);
  const crlf = text.includes('\r\n');
  if (crlf) text = text.replace(/\r\n/g, '\n');
  const loaded = loadSettings(settingsFile, opts.overrides);
  for (const w of loaded.warnings) process.stderr.write(`tf-fmt: warning: ${w}\n`);
  const settings = loaded.settings;
  if (settings.mode === 'soft' && !opts.unwrap) return { outcome: 'unchanged' };
  const sc = scan(text, settings);
  if (!sc.accepted) return { outcome: 'skipped', message: sc.reason ?? 'refused' };
  let formatted: string;
  if (opts.unwrap) {
    // checked with the oracle inside: a result that would change the document is refused
    const r = unwrap(text, null, settings);
    if (r.refused?.kind === 'oracle') {
      return { outcome: 'error', message: `internal error, the result would change the document; nothing written\n${r.refused.difference.context}` };
    }
    formatted = applyChanges(text, r.changes);
  } else {
    formatted = formatText(text, settings);
    const d = formatted === text ? null : tokenDifference(text, formatted, settings);
    if (d) {
      return { outcome: 'error', message: `internal error, the result would change the document; nothing written\n${d.context}` };
    }
  }
  if (formatted === text) return { outcome: 'unchanged' };
  const out = bom + (crlf ? formatted.replace(/\n/g, '\r\n') : formatted);
  return { outcome: 'changed', out };
}

function main(): number {
  const parsed = parseArgs(process.argv.slice(2));
  if (typeof parsed === 'string') {
    if (parsed !== '') process.stderr.write(`tf-fmt: ${parsed}\n`);
    process.stderr.write(USAGE + '\n');
    return parsed === '' ? 0 : 2;
  }
  if (parsed.files.length === 0) {
    process.stderr.write(USAGE + '\n');
    return 2;
  }
  let status = 0;
  for (const file of parsed.files) {
    const stdin = file === '-';
    let bytes: Uint8Array;
    try {
      bytes = readFileSync(stdin ? 0 : file);
    } catch (e) {
      process.stderr.write(`tf-fmt: ${file}: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}\n`);
      status = 2;
      continue;
    }
    const r = formatOne(file, bytes, parsed, stdin ? 'stdin.tex' : file);
    const label = stdin ? '<stdin>' : file;
    switch (r.outcome) {
      case 'error':
        process.stderr.write(`tf-fmt: ${label}: ${r.message}\n`);
        status = 2;
        if (stdin && !parsed.check) process.stdout.write(bytes);
        break;
      case 'skipped':
        if (!parsed.quiet) process.stderr.write(`tf-fmt: ${label}: left alone (${r.message})\n`);
        if (stdin && !parsed.check) process.stdout.write(bytes);
        break;
      case 'unchanged':
        if (stdin && !parsed.check) process.stdout.write(bytes);
        break;
      case 'changed':
        if (parsed.check) {
          if (!parsed.quiet) process.stdout.write(`${label}\n`);
          if (status === 0) status = 1;
        } else if (stdin) process.stdout.write(r.out!);
        else {
          writeFileSync(file, r.out!);
          if (!parsed.quiet) process.stderr.write(`tf-fmt: formatted ${label}\n`);
        }
        break;
    }
  }
  return status;
}

process.exitCode = main();
