"""The compatibility sweep: each document typeset by TeX Live and by TeXforge, and compared.

  python3 -I sweep.py <work> [--only arxiv|texlive] [--limit N] [--jobs-high N] [--jobs-low N]
                     [--ids file] [--results name.jsonl]
  python3 -I sweep.py <work> --recompare

<work>/docs/<set>/<id>/src holds each document as fetched or copied (untrusted: never changed,
never run from). For each, in <work>/runs/<set>/<id>:

  ref/   a copy typeset natively with latexmk (-norc, so no latexmkrc of the document's is read),
         shell escape off, BibTeX or Biber as needed, at most 5 runs, with the engine TeXforge
         chooses for the document;
  tf/    a copy opened in TeXforge's session (run-texforge.ts), settled, and exported;

then the two PDFs compared: page count, the words of each page, and a coarse picture of each page.
One JSON line per document goes to <work>/results.jsonl; a document already there is skipped, so
the sweep can be stopped and started again. At most --jobs-high documents run at once while the
1-minute load average is above 8, --jobs-low below it.
"""

import difflib
import glob
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import threading
import time
import unicodedata

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
NODE = shutil.which('node') or 'node'
REF_TIMEOUT = 300
TF_SETTLE = 300
TF_EXPORT = 300
TF_KILL = 720
MAX_COMPARE_PAGES = 300

LATEXMK = {
    'pdflatex': ['-pdf'],
    'lualatex': ['-pdflua'],
    'xelatex': ['-pdfxe'],
    'latex': ['-pdfps'],
    'pdftex': ['-pdf', '-pdflatex=pdftex %O %S'],
    'luatex': ['-pdf', '-pdflatex=luatex %O %S'],
    'xetex': ['-pdfxe', '-xelatex=xetex -no-pdf %O %S'],
}


ENGINE_OVERRIDE: dict[tuple[str, str], str] = {}


def env() -> dict:
    e = dict(os.environ)
    # mp-tikz-wasm's checkout, beside this repository unless MPTIKZ_DIR says otherwise.
    repo = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    e.setdefault('MPTIKZ_DIR', os.path.join(os.path.dirname(repo), 'mp-tikz-wasm'))
    return e


def copy_tree(src: str, dst: str) -> None:
    if os.path.exists(dst):
        shutil.rmtree(dst)
    shutil.copytree(src, dst, symlinks=False, ignore_dangling_symlinks=True)


def run(cmd: list[str], cwd: str, timeout: int, log: str, wrap_time: str | None = None) -> tuple[int | str, float]:
    t0 = time.time()
    if wrap_time:
        cmd = ['/usr/bin/time', '-l', '-o', wrap_time] + cmd
    with open(log, 'wb') as out:
        p = subprocess.Popen(cmd, cwd=cwd, stdout=out, stderr=subprocess.STDOUT, env=env(), start_new_session=True)
        try:
            code: int | str = p.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            os.killpg(p.pid, signal.SIGKILL)
            p.wait()
            code = 'timeout'
    return code, time.time() - t0


def choose(src: str, main_hint: str | None) -> dict:
    cmd = [NODE, '--no-warnings', os.path.join(HERE, 'run-texforge.ts'), 'choose', src] + ([main_hint] if main_hint else [])
    out = subprocess.run(cmd, capture_output=True, text=True, env=env(), timeout=120)
    try:
        return json.loads(out.stdout.strip().splitlines()[-1])
    except Exception:  # noqa: BLE001
        return {'main': None, 'error': (out.stderr or '')[-300:]}


def pdf_pages(pdf: str) -> int | None:
    if not os.path.exists(pdf):
        return None
    out = subprocess.run(['pdfinfo', pdf], capture_output=True, text=True, timeout=60)
    m = re.search(r'^Pages:\s+(\d+)', out.stdout, re.M)
    return int(m.group(1)) if m else None


def page_words(pdf: str, n: int) -> list[list[str]]:
    out = subprocess.run(['pdftotext', '-l', str(n), '-enc', 'UTF-8', pdf, '-'], capture_output=True, timeout=300)
    text = unicodedata.normalize('NFKC', out.stdout.decode('utf-8', 'replace'))
    return [re.findall(r'\w+', p) for p in text.split('\f')][:n]


def page_pictures(pdf: str, n: int, prefix: str) -> list[np.ndarray]:
    subprocess.run(['pdftoppm', '-gray', '-r', '12', '-l', str(n), pdf, prefix], capture_output=True, timeout=600)
    pics = []
    for f in sorted(glob.glob(prefix + '-*.pgm'), key=lambda s: int(re.search(r'-(\d+)\.pgm$', s).group(1))):
        data = open(f, 'rb').read()
        parts = data.split(maxsplit=4)
        w, h = int(parts[1]), int(parts[2])
        pics.append(np.frombuffer(parts[4][-w * h:], dtype=np.uint8).reshape(h, w))
        os.remove(f)
    return pics


def shifted_difference(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    """Per pixel, the smallest difference from b's pixels one step around it: a page whose
    content sits a fraction of a pixel away, or is drawn with other anti-aliasing, is not a
    different page."""
    a, b = a.astype(int), b.astype(int)
    h, w = a.shape
    pb = np.pad(b, 1, mode='edge')
    best = np.full(a.shape, 255)
    for dy in (0, 1, 2):
        for dx in (0, 1, 2):
            best = np.minimum(best, np.abs(a - pb[dy:dy + h, dx:dx + w]))
    return best


def compare(ref_pdf: str, tf_pdf: str, scratch: str) -> dict:
    a_n, b_n = pdf_pages(ref_pdf), pdf_pages(tf_pdf)
    r: dict = {'refPages': a_n, 'tfPages': b_n}
    if not a_n or not b_n:
        return r
    n = min(a_n, b_n, MAX_COMPARE_PAGES)
    wa, wb = page_words(ref_pdf, n), page_words(tf_pdf, n)
    ratios = []
    for i in range(n):
        x, y = (wa[i] if i < len(wa) else []), (wb[i] if i < len(wb) else [])
        if not x and not y:
            ratios.append(1.0)
            continue
        ratios.append(round(difflib.SequenceMatcher(None, x, y, autojunk=False).ratio(), 4))
    r['textMin'] = min(ratios)
    r['textWorstPage'] = ratios.index(r['textMin']) + 1
    r['textPagesBelow98'] = sum(1 for x in ratios if x < 0.98)
    pa = page_pictures(ref_pdf, n, os.path.join(scratch, 'a'))
    pb = page_pictures(tf_pdf, n, os.path.join(scratch, 'b'))
    diffs, sizes = [], 0
    for i in range(min(len(pa), len(pb))):
        if pa[i].shape != pb[i].shape:
            sizes += 1
            diffs.append(1.0)
            continue
        diffs.append(round(float(np.mean(shifted_difference(pa[i], pb[i]) > 48)), 4))
    if diffs:
        r['picMax'] = max(diffs)
        r['picWorstPage'] = diffs.index(r['picMax']) + 1
        r['picPagesAbove1pc'] = sum(1 for x in diffs if x > 0.01)
        r['pageSizeDiffers'] = sizes
    return r


def log_errors(log: str) -> list[str]:
    try:
        t = open(log, encoding='latin-1').read()
    except OSError:
        return []
    return [l[:160] for l in t.split('\n') if l.startswith('! ')][:5]


def classify(r: dict) -> str:
    ref_ok = bool(r.get('refPages'))
    tf = r.get('tf', {})
    if tf.get('crash'):
        return 'crash'
    if tf.get('phase') == 'timeout' or tf.get('export') == 'timeout' or tf.get('killed'):
        return 'hang' if ref_ok else 'both-fail'
    tf_ok = bool(r.get('tfPages'))
    if not ref_ok and not tf_ok:
        return 'both-fail'
    if ref_ok and not tf_ok:
        return 'texforge-fails'
    if tf_ok and not ref_ok:
        return 'reference-fails'
    if r['refPages'] != r['tfPages']:
        return 'page-count'
    if r.get('textMin', 1) < 0.97 or r.get('picPagesAbove1pc', 0) > 0:
        return 'visible'
    return 'pass'


def one(work: str, kind: str, doc_id: str) -> dict:
    base = os.path.join(work, 'docs', kind, doc_id)
    src = os.path.join(base, 'src')
    hint = None
    if os.path.exists(os.path.join(base, 'main.txt')):
        hint = open(os.path.join(base, 'main.txt')).read().strip()
    rdir = os.path.join(work, 'runs', kind, doc_id)
    os.makedirs(rdir, exist_ok=True)
    r: dict = {'set': kind, 'id': doc_id}
    c = choose(src, hint)
    r['choose'] = c
    if not c.get('main'):
        r['class'] = 'no-main'
        return r
    main_rel, engine = c['main'], ENGINE_OVERRIDE.get((kind, doc_id), c['engine'])
    if (kind, doc_id) in ENGINE_OVERRIDE:
        r['engineOverride'] = engine
    sub = os.path.dirname(main_rel)
    main = os.path.basename(main_rel)

    # TeX Live.
    ref = os.path.join(rdir, 'ref')
    copy_tree(src, ref)
    stem = os.path.splitext(main)[0]
    # A PDF shipped with the sources (TeX Live's documentation folders hold the built manual) is
    # not this run's: take it away, so that a run that makes none is seen as such.
    for ext in ('.pdf', '.dvi', '.ps', '.xdv'):
        for d in (os.path.join(ref, sub),):
            if os.path.exists(os.path.join(d, stem + ext)):
                os.remove(os.path.join(d, stem + ext))
    cmd = ['latexmk', '-norc', '-f', '-interaction=nonstopmode', '-latexoption=-no-shell-escape', *LATEXMK[engine], main]
    code, secs = run(cmd, os.path.join(ref, sub), REF_TIMEOUT, os.path.join(rdir, 'ref.out'))
    ref_pdf = os.path.join(ref, sub, stem + '.pdf')
    r['ref'] = {'exit': code, 'secs': round(secs, 1), 'errors': log_errors(os.path.join(ref, sub, stem + '.log'))}

    # TeXforge.
    tf = os.path.join(rdir, 'tf')
    copy_tree(src, tf)
    # The document's own PDF, if it came with one, is not TeXforge's.
    tf_pdf = os.path.join(rdir, 'texforge.pdf')
    if os.path.exists(tf_pdf):
        os.remove(tf_pdf)
    cmd = [NODE, '--no-warnings', os.path.join(HERE, 'run-texforge.ts'), 'run', os.path.join(tf, sub), main, engine, tf_pdf, str(TF_SETTLE), str(TF_EXPORT)]
    tf_out = os.path.join(rdir, 'tf.out')
    code, secs = run(cmd, REPO, TF_KILL, tf_out, wrap_time=os.path.join(rdir, 'tf.time'))
    t: dict = {'exit': code, 'secs': round(secs, 1)}
    try:
        tm = open(os.path.join(rdir, 'tf.time')).read()
        m = re.search(r'(\d+)\s+maximum resident set size', tm)
        if m:
            t['peakRssMB'] = round(int(m.group(1)) / 1e6)
    except OSError:
        pass
    result_line = None
    for line in open(tf_out, encoding='utf-8', errors='replace'):
        if line.startswith('RESULT '):
            result_line = line[7:]
    if result_line:
        t.update(json.loads(result_line))
    elif code == 'timeout':
        t['killed'] = True
    else:
        t['crash'] = True
        t['tail'] = open(tf_out, encoding='utf-8', errors='replace').read()[-1200:]
    r['tf'] = t
    r.update(compare(ref_pdf, tf_pdf, rdir))
    r['class'] = classify(r)
    # Keep the PDFs and logs of a document that did not pass; a pass keeps only its result.
    if r['class'] == 'pass':
        shutil.rmtree(rdir, ignore_errors=True)
    else:
        if os.path.exists(ref_pdf):
            shutil.copy(ref_pdf, os.path.join(rdir, 'reference.pdf'))
        lg = os.path.join(ref, sub, stem + '.log')
        if os.path.exists(lg):
            shutil.copy(lg, os.path.join(rdir, 'reference.log'))
        shutil.rmtree(ref, ignore_errors=True)
    return r


def progress(work: str, results: str) -> str:
    rows = [json.loads(l) for l in open(results) if l.strip()]
    by: dict[str, int] = {}
    for x in rows:
        by[x['class']] = by.get(x['class'], 0) + 1
    return f'{len(rows)} done; ' + ', '.join(f'{k} {v}' for k, v in sorted(by.items(), key=lambda kv: -kv[1]))


def recompare(work: str) -> None:
    results = os.path.join(work, 'results.jsonl')
    rows = [json.loads(l) for l in open(results) if l.strip()]
    for r in rows:
        rdir = os.path.join(work, 'runs', r['set'], r['id'])
        ref_pdf, tf_pdf = os.path.join(rdir, 'reference.pdf'), os.path.join(rdir, 'texforge.pdf')
        if os.path.exists(ref_pdf) and os.path.exists(tf_pdf):
            r.update(compare(ref_pdf, tf_pdf, rdir))
            r['class'] = classify(r)
    with open(results + '.new', 'w') as f:
        f.write(''.join(json.dumps(r) + '\n' for r in rows))
    os.replace(results + '.new', results)


def main() -> None:
    work = sys.argv[1]
    if '--recompare' in sys.argv:
        recompare(work)
        return
    only = sys.argv[sys.argv.index('--only') + 1] if '--only' in sys.argv else None
    limit = int(sys.argv[sys.argv.index('--limit') + 1]) if '--limit' in sys.argv else None
    high = int(sys.argv[sys.argv.index('--jobs-high') + 1]) if '--jobs-high' in sys.argv else 2
    low = int(sys.argv[sys.argv.index('--jobs-low') + 1]) if '--jobs-low' in sys.argv else 4
    # --results: another results file (a rerun of some documents); --ids: a file of "set id" lines.
    results = os.path.join(work, sys.argv[sys.argv.index('--results') + 1] if '--results' in sys.argv else 'results.jsonl')
    only_ids = None
    if '--ids' in sys.argv:
        only_ids = {tuple(l.split()[:2]) for l in open(sys.argv[sys.argv.index('--ids') + 1]) if l.strip()}
        # A third column names the engine to use instead of the one the application would choose.
        for l in open(sys.argv[sys.argv.index('--ids') + 1]):
            f = l.split()
            if len(f) >= 3 and f[2] in LATEXMK:
                ENGINE_OVERRIDE[(f[0], f[1])] = f[2]
    done = set()
    if os.path.exists(results):
        done = {(j['set'], j['id']) for j in (json.loads(l) for l in open(results) if l.strip())}
    todo = []
    for kind in ('texlive', 'arxiv'):
        if only and kind != only:
            continue
        for d in sorted(os.listdir(os.path.join(work, 'docs', kind)) if os.path.isdir(os.path.join(work, 'docs', kind)) else []):
            if only_ids is not None and (kind, d) not in only_ids:
                continue
            if (kind, d) not in done and os.path.isdir(os.path.join(work, 'docs', kind, d, 'src')):
                todo.append((kind, d))
    # Interleave the two sets, so that early figures cover both.
    tl = [x for x in todo if x[0] == 'texlive']
    ax = [x for x in todo if x[0] == 'arxiv']
    todo = [x for pair in zip(tl, ax) for x in pair] + tl[len(ax):] + ax[len(tl):]
    if limit:
        todo = todo[:limit]
    lock = threading.Lock()
    running = [0]
    finished = [0]
    last_note = [time.time()]

    def worker(kind: str, d: str) -> None:
        try:
            r = one(work, kind, d)
        except Exception as e:  # noqa: BLE001
            r = {'set': kind, 'id': d, 'class': 'harness-error', 'error': repr(e)[:300]}
        with lock:
            with open(results, 'a') as f:
                f.write(json.dumps(r) + '\n')
            running[0] -= 1
            finished[0] += 1
            line = f'{time.strftime("%H:%M")} {progress(work, results)}; load {os.getloadavg()[0]:.1f}, running {running[0]}'
            with open(os.path.join(work, 'sweep.progress'), 'a') as f:
                f.write(line + '\n')
            if finished[0] % 50 == 0 or time.time() - last_note[0] > 1800:
                last_note[0] = time.time()
                with open(os.path.join(work, 'MILESTONES'), 'a') as f:
                    f.write(line + '\n')

    threads = []
    for kind, d in todo:
        while True:
            with lock:
                cap = high if os.getloadavg()[0] > 8 else low
                if running[0] < cap:
                    running[0] += 1
                    break
            time.sleep(5)
        th = threading.Thread(target=worker, args=(kind, d), daemon=True)
        th.start()
        threads.append(th)
    for th in threads:
        th.join()
    with open(os.path.join(work, 'MILESTONES'), 'a') as f:
        f.write(f'{time.strftime("%H:%M")} finished: {progress(work, results)}\n')


if __name__ == '__main__':
    main()
