#!/usr/bin/env python3
"""Apply TeXforge's numbered engine patches to copies of the engine sources.

usage: apply-patches.py --patches DIR --out DIR [--pool FILE [--pool-base N]] NAME=PATH ...

Each NAME=PATH names a source file (NAME is its path relative to --out, for
example `pdftex0.c` or `lib/texmfmp.c`) and the pristine file it is copied
from.  Every `NNNN-*.py` in --patches is then run, in order, with these
functions in scope:

  edit(name, find, replace)        replace the one occurrence of `find`
  insert_after(name, find, text)   insert `text` after the one occurrence
  insert_before(name, find, text)  insert `text` before the one occurrence
  append(name, text)               add `text` at the end of the file
  expect(name, find)               assert that `find` occurs exactly once
  expect_pool(n, text)             assert that pool string n is `text` (the pool's first string
                                   is --pool-base: 256 in pdfTeX, 65536 in XeTeX)

`find` is matched with every run of whitespace in it standing for a run of
one or more whitespace characters in the file, and it must match exactly
once, or the script stops.  The sources are generated deterministically from
pinned TeX Live sources (engines/SOURCES.lock), so a failed match means the
input is not what the patches were written for, and silence would be worse
than a failure.  Matching ignores the width of whitespace so that editors
that trim trailing spaces cannot break a patch.

Each patch file starts with a docstring saying what it does and why.  The
script writes the list of applied patches to OUT/PATCHES.
"""
import argparse, os, re, sys

ap = argparse.ArgumentParser()
ap.add_argument('--patches', required=True)
ap.add_argument('--out', required=True)
ap.add_argument('--pool')
ap.add_argument('--pool-base', type=int, default=256)
ap.add_argument('files', nargs='+')
args = ap.parse_args()

src = {}
for spec in args.files:
    name, _, path = spec.partition('=')
    with open(path, encoding='latin-1') as f:
        src[name] = f.read()

pool = None
if args.pool:
    # web2c's .pool file: one string per line, each prefixed by its two-digit length; the first is
    # string --pool-base (256; XeTeX's strings start at 65536).
    with open(args.pool, encoding='latin-1') as f:
        pool = [line.rstrip('\n')[2:] for line in f if not line.startswith('*')]

current = None   # the patch being applied, for messages


def fail(msg):
    sys.exit(f'apply-patches: {current}: {msg}')


def pattern(find):
    words = find.split()
    if not words:
        fail('empty anchor')
    return re.compile(r'\s+'.join(re.escape(w) for w in words))


def locate(name, find):
    if name not in src:
        fail(f'no source file {name}')
    hits = list(pattern(find).finditer(src[name]))
    if len(hits) != 1:
        fail(f'anchor matched {len(hits)} times in {name}:\n{find}')
    return hits[0]


def edit(name, find, replace):
    # The match runs from the first to the last non-blank character of `find`; the text around it,
    # indentation included, stays, so the replacement is trimmed the same way.
    m = locate(name, find)
    src[name] = src[name][:m.start()] + replace.strip() + src[name][m.end():]


def insert_after(name, find, text):
    m = locate(name, find)
    src[name] = src[name][:m.end()] + text + src[name][m.end():]


def insert_before(name, find, text):
    m = locate(name, find)
    src[name] = src[name][:m.start()] + text + src[name][m.start():]


def append(name, text):
    if name not in src:
        fail(f'no source file {name}')
    src[name] = src[name].rstrip('\n') + '\n' + text


def expect(name, find):
    locate(name, find)


def expect_pool(n, text):
    if pool is None:
        fail('expect_pool needs --pool')
    got = pool[n - args.pool_base] if 0 <= n - args.pool_base < len(pool) else None
    if got != text:
        fail(f'pool string {n} is {got!r}, expected {text!r}')


patches = sorted(p for p in os.listdir(args.patches) if re.match(r'^\d{4}-.*\.py$', p))
if not patches:
    sys.exit(f'apply-patches: no patches in {args.patches}')
applied = []
for p in patches:
    current = p
    path = os.path.join(args.patches, p)
    with open(path) as f:
        code = f.read()
    if not code.lstrip().startswith('"""'):
        fail('a patch must start with a docstring that explains it')
    scope = dict(edit=edit, insert_after=insert_after, insert_before=insert_before,
                 append=append, expect=expect, expect_pool=expect_pool)
    exec(compile(code, path, 'exec'), scope)
    applied.append(p)

for name, text in src.items():
    out = os.path.join(args.out, name)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, 'w', encoding='latin-1') as f:
        f.write(text)
with open(os.path.join(args.out, 'PATCHES'), 'w') as f:
    f.write(''.join(p + '\n' for p in applied))
print(f'apply-patches: {len(applied)} patches applied: {" ".join(a[:4] for a in applied)}')
