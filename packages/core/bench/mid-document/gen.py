# The mid-document benchmark's documents (handover/perf-mid-document.md), into DIR:
#   article-long/  2,434 lines, 74 pages: amsmath, graphicx, natbib, hyperref, four PDF figures,
#                  \bibliography{../shared/refs} (1,500 entries, outside the project)
#   floats/        4,016 lines, 89 pages: a figure every third paragraph, a table every fourth,
#                  \ref and \pageref, contents and lists of figures and tables
#   book/          the corpus's book-300 (twelve \include'd chapters, 300 pages)
#
#   python3 packages/core/bench/mid-document/gen.py DIR
#
# Deterministic (seeded). book-300 is copied from corpus/.cache/book-300, which the corpus writes
# when a test or `node packages/core/bench/mid-document/book.ts` asks for it.
import os, random, shutil, sys
base = sys.argv[1]
repo = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', '..', '..'))
figs = os.path.join(repo, 'corpus', 'pdf-figures', 'figures')
rng = random.Random(63)
syl = ['ka','lo','mi','ne','tra','vel','son','ar','is','ent','pro','ces','dom','in','an','ce','tion','sub','grou','pa','ri','ty','men','sta','ble','con','ver','gen','al','re','de','ex','per','ment','ic','ous']
words = sorted({''.join(rng.choice(syl) for _ in range(rng.choice([1,1,2,2,2,3,3,4]))) for _ in range(900)})
common = ['the','of','and','a','to','in','is','that','for','it','as','with','be','on','not','this','by','are','we','an']
def sentence():
    n = rng.randint(8, 22)
    w = [rng.choice(common) if rng.random() < 0.35 else rng.choice(words) for _ in range(n)]
    s = ' '.join(w)
    if rng.random() < 0.25:
        s += f' $x_{{{rng.randint(1,9)}}} + \\alpha y$'
    return s[0].upper() + s[1:] + '.'
def para(cites, nbib):
    out = []
    for _ in range(rng.randint(4, 8)):
        s = sentence()
        if cites and rng.random() < 0.3:
            s = s[:-1] + f' \\citep{{k{rng.randint(1,nbib):03d}}}.'
        if rng.random() < 0.05:
            s = s[:-1] + f'\\footnote{{{sentence()}}}.'
        out.append(s)
    # One sentence per line, wrapped to about 75 columns like a real source.
    lines = []
    for s in out:
        cur = ''
        for w in s.split(' '):
            if len(cur) + len(w) + 1 > 75:
                lines.append(cur)
                cur = w
            else:
                cur = (cur + ' ' + w).strip()
        lines.append(cur)
    return '\n'.join(lines)

def bib(path, n):
    with open(path, 'w') as f:
        for i in range(1, n + 1):
            a = rng.choice(words).capitalize()
            f.write(f'@article{{k{i:03d}, author = {{{a}, {rng.choice(words).capitalize()} and {rng.choice(words).capitalize()}, {rng.choice(words).capitalize()}}}, title = {{{sentence()[:-1]}}}, journal = {{Journal of {rng.choice(words).capitalize()}}}, volume = {{{rng.randint(1,80)}}}, pages = {{{rng.randint(1,300)}--{rng.randint(301,600)}}}, year = {{{rng.randint(1950,2025)}}}}}\n\n')

# (a) the long article
d = os.path.join(base, 'article-long'); shutil.rmtree(d, ignore_errors=True); os.makedirs(d)
os.makedirs(os.path.join(base, 'shared'), exist_ok=True)
bib(os.path.join(base, 'shared', 'refs.bib'), 1500)
pdfs = ['bars17.pdf', 'curve.pdf', 'flow15.pdf', 'plot13.pdf']
for p in pdfs: shutil.copy(os.path.join(figs, p), d)
body = []
eq = 0; fig = 0
for s in range(1, 9):
    body.append(f'\\section{{{sentence()[:-1][:40]}}}\\label{{sec:{s}}}\n')
    for ss in range(1, 6):
        body.append(f'\\subsection{{{sentence()[:-1][:30]}}}\\label{{sub:{s}.{ss}}}\n')
        for p in range(rng.randint(3, 5)):
            body.append(para(True, 1500) + '\n')
            if rng.random() < 0.25:
                eq += 1
                body.append(f'\\begin{{equation}}\\label{{eq:{eq}}}\n  f_{{{eq}}}(x) = \\sum_{{i=1}}^{{n}} \\frac{{a_i x^i}}{{1 + b_i}}\n\\end{{equation}}\nAs (\\ref{{eq:{eq}}}) shows, see Section~\\ref{{sec:{max(1, s-1)}}}.\n')
        if rng.random() < 0.3:
            fig += 1
            body.append(f'\\begin{{figure}}[tbp]\n\\centering\n\\includegraphics[width=0.6\\textwidth]{{{pdfs[fig % len(pdfs)]}}}\n\\caption{{{sentence()[:-1][:60]}}}\\label{{fig:{fig}}}\n\\end{{figure}}\n')
open(os.path.join(d, 'main.tex'), 'w').write('\\documentclass[11pt]{article}\n\\usepackage{amsmath}\n\\usepackage{graphicx}\n\\usepackage{natbib}\n\\usepackage{hyperref}\n\\title{A Long Article}\\author{Measurement}\n\\begin{document}\n\\maketitle\n\\begin{abstract}\n' + para(False, 0) + '\n\\end{abstract}\n' + '\n'.join(body) + '\n\\bibliographystyle{plainnat}\n\\bibliography{../shared/refs}\n\\end{document}\n')

# (c) floats and cross-references
d = os.path.join(base, 'floats'); shutil.rmtree(d, ignore_errors=True); os.makedirs(d)
for p in pdfs: shutil.copy(os.path.join(figs, p), d)
body = []; nf = 0; nt = 0
for s in range(1, 25):
    body.append(f'\\section{{{sentence()[:-1][:40]}}}\\label{{sec:{s}}}\n')
    for p in range(9):
        body.append(para(False, 0))
        refs = []
        if nf: refs.append(f'Figure~\\ref{{fig:{rng.randint(1, nf)}}} on page~\\pageref{{fig:{rng.randint(1, nf)}}}')
        if nt: refs.append(f'Table~\\ref{{tab:{rng.randint(1, nt)}}}')
        if refs: body.append('Compare ' + ' and '.join(refs) + f', and Section~\\ref{{sec:{rng.randint(1, s)}}}.\n')
        else: body.append('\n')
        if p % 3 == 0:
            nf += 1
            body.append(f'\\begin{{figure}}[tbp]\n\\centering\n\\includegraphics[width=0.4\\textwidth,height=0.18\\textheight,keepaspectratio]{{{pdfs[nf % len(pdfs)]}}}\n\\caption{{{sentence()[:-1][:50]}}}\\label{{fig:{nf}}}\n\\end{{figure}}\n')
        if p % 4 == 1:
            nt += 1
            rows = '\n'.join(f'{rng.choice(words)} & {rng.randint(1,999)} & {rng.randint(1,99)}.{rng.randint(0,9)} \\\\' for _ in range(5))
            body.append(f'\\begin{{table}}[tbp]\n\\centering\n\\begin{{tabular}}{{lrr}}\\hline\nName & Count & Share \\\\\\hline\n{rows}\n\\hline\\end{{tabular}}\n\\caption{{{sentence()[:-1][:50]}}}\\label{{tab:{nt}}}\n\\end{{table}}\n')
open(os.path.join(d, 'main.tex'), 'w').write('\\documentclass[11pt]{article}\n\\usepackage{graphicx}\n\\begin{document}\n\\tableofcontents\n\\listoffigures\n\\listoftables\n' + '\n'.join(body) + '\n\\end{document}\n')

# (b) the generated book, copied
d = os.path.join(base, 'book'); shutil.rmtree(d, ignore_errors=True)
shutil.copytree(os.path.join(repo, 'corpus', '.cache', 'book-300'), d)
print('ok', len(words))
