"""Choose documentation sources from TeX Live for the compatibility sweep, and copy them.

  python3 -I pick_texlive.py <work> [--texmf /usr/local/texlive/2025/texmf-dist] [--manifest file]

Without --manifest it looks through texmf-dist/doc for LaTeX documents (a class before
\\begin{document}) and picks a seeded sample by what their preambles use: beamer, TikZ, pgfplots,
biblatex, fontspec, unicode-math, memoir, KOMA-Script, PSTricks, and others. Each chosen file's
folder is copied (read-only source: copied, never changed) into <work>/docs/texlive/<slug>/src,
and the list written to <work>/texlive-plan.tsv (path relative to texmf-dist, then the group).
"""

import os
import random
import re
import shutil
import sys

QUOTAS = [
    ('beamer', 12, re.compile(r'\\documentclass(\[[^\]]*\])?\{beamer\}')),
    ('pstricks', 12, re.compile(r'\\usepackage(\[[^\]]*\])?\{[^}]*\b(pstricks|pst-[a-z0-9-]+)\b')),
    ('pgfplots', 8, re.compile(r'\\usepackage(\[[^\]]*\])?\{[^}]*\bpgfplots\b')),
    ('tikz', 14, re.compile(r'\\usepackage(\[[^\]]*\])?\{[^}]*\btikz\b')),
    ('biblatex', 10, re.compile(r'\\usepackage(\[[^\]]*\])?\{biblatex\}')),
    ('unicode-math', 6, re.compile(r'\\usepackage(\[[^\]]*\])?\{unicode-math\}')),
    ('fontspec', 12, re.compile(r'\\usepackage(\[[^\]]*\])?\{[^}]*\bfontspec\b')),
    ('memoir', 6, re.compile(r'\\documentclass(\[[^\]]*\])?\{memoir\}')),
    ('koma', 8, re.compile(r'\\documentclass(\[[^\]]*\])?\{scr(artcl|book|reprt)\}')),
    ('other', 14, re.compile(r'')),
]
MAX_DIR_BYTES = 25 * 1024 * 1024


def uncommented(text: str) -> str:
    return '\n'.join(re.sub(r'(?<!\\)%.*', '', l) for l in text.split('\n'))


def candidates(doc: str) -> list[tuple[str, str]]:
    out = []
    for d, _dirs, files in os.walk(doc):
        for f in files:
            if not f.endswith('.tex'):
                continue
            p = os.path.join(d, f)
            try:
                if os.path.getsize(p) > 2_000_000:
                    continue
                t = open(p, encoding='latin-1').read()
            except OSError:
                continue
            u = uncommented(t)
            c = re.search(r'\\documentclass', u)
            b = u.find('\\begin{document}')
            if c is None or b < 0 or b < c.start():
                continue
            out.append((p, u[:b]))
    return out


def dir_bytes(d: str) -> int:
    n = 0
    for dd, _x, files in os.walk(d):
        for f in files:
            try:
                n += os.path.getsize(os.path.join(dd, f))
            except OSError:
                pass
    return n


def main() -> None:
    work = sys.argv[1]
    texmf = '/usr/local/texlive/2025/texmf-dist'
    if '--texmf' in sys.argv:
        texmf = sys.argv[sys.argv.index('--texmf') + 1]
    doc = os.path.join(texmf, 'doc')
    chosen: list[tuple[str, str]] = []
    if '--manifest' in sys.argv:
        src = sys.argv[sys.argv.index('--manifest') + 1]
        for l in open(src):
            if l.strip() and not l.startswith('#'):
                rel, group = l.rstrip('\n').split('\t')[:2]
                chosen.append((os.path.join(texmf, rel), group))
    else:
        rng = random.Random(20261217)
        cands = candidates(doc)
        rng.shuffle(cands)
        used_dirs: set[str] = set()
        for group, quota, rx in QUOTAS:
            n = 0
            for p, pre in cands:
                if n >= quota:
                    break
                d = os.path.dirname(p)
                if d in used_dirs:
                    continue
                if group == 'other':
                    if any(r.search(pre) for g, _q, r in QUOTAS if g != 'other'):
                        continue
                elif not rx.search(pre):
                    continue
                if dir_bytes(d) > MAX_DIR_BYTES:
                    continue
                used_dirs.add(d)
                chosen.append((p, group))
                n += 1
    with open(os.path.join(work, 'texlive-plan.tsv'), 'w') as f:
        for p, group in chosen:
            f.write(f'{os.path.relpath(p, texmf)}\t{group}\n')
    for p, group in chosen:
        rel = os.path.relpath(p, doc)
        slug = re.sub(r'[^A-Za-z0-9._-]+', '_', rel[:-4])
        dest = os.path.join(work, 'docs', 'texlive', slug, 'src')
        if os.path.exists(dest):
            continue
        shutil.copytree(os.path.dirname(p), dest, symlinks=False)
        with open(os.path.join(work, 'docs', 'texlive', slug, 'main.txt'), 'w') as f:
            f.write(os.path.basename(p) + '\n')
    print(f'{len(chosen)} documents', file=sys.stderr)


if __name__ == '__main__':
    main()
