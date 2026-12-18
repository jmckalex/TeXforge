"""Fetch arXiv source packages for the compatibility sweep.

  python3 -I fetch_arxiv.py <work> [--plan] [--manifest manifest-arxiv.txt]

With --plan it lists papers through the export.arxiv.org API (a few per category, from several
years) and writes <work>/arxiv-plan.tsv; without it, it fetches each planned (or manifest) paper's
e-print into <work>/docs/arxiv/<id>/src, an empty folder of its own, and records the outcome in
<work>/arxiv-fetched.tsv. One request every 3 s or slower; a generic User-Agent. Downloads are
untrusted: tar members with absolute paths, '..', links or devices are skipped, and nothing in
them is run here.
"""

import gzip
import io
import os
import random
import re
import sys
import tarfile
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET

UA = 'texforge-compat-sweep/0.1'
DELAY = 3.2
MAX_BYTES = 40 * 1024 * 1024
ATOM = '{http://www.w3.org/2005/Atom}'
ARXIV = '{http://arxiv.org/schemas/atom}'

# Category, then the years to draw one paper from each: mostly recent.
CATEGORIES = {
    'math.AG': 5, 'math.PR': 5, 'math.CO': 5, 'math.NT': 5, 'math.AP': 5, 'math.OC': 5, 'math.LO': 4, 'math.ST': 4,
    'cs.LG': 6, 'cs.CL': 6, 'cs.CV': 5, 'cs.DS': 5, 'cs.LO': 4, 'cs.CR': 4, 'cs.PL': 4, 'cs.AI': 4, 'cs.HC': 4,
    'hep-th': 6, 'hep-ph': 6, 'astro-ph.GA': 5, 'astro-ph.CO': 5, 'astro-ph.SR': 4, 'quant-ph': 6,
    'cond-mat.str-el': 5, 'gr-qc': 5, 'physics.optics': 4, 'nucl-th': 4,
    'stat.ME': 5, 'stat.ML': 5, 'stat.AP': 5,
    'econ.TH': 5, 'econ.EM': 5, 'econ.GN': 5,
    'q-bio.PE': 5, 'q-bio.NC': 5, 'q-bio.QM': 5,
    'eess.SP': 5, 'eess.SY': 5, 'eess.IV': 5,
    'q-fin.MF': 3, 'nlin.CD': 3, 'math-ph': 3,
}
YEARS = [2026, 2025, 2025, 2024, 2023, 2021, 2018]

last = [0.0]


def get(url: str) -> tuple[bytes, str]:
    wait = last[0] + DELAY - time.time()
    if wait > 0:
        time.sleep(wait)
    req = urllib.request.Request(url, headers={'User-Agent': UA})
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            ctype = r.headers.get('Content-Type', '')
            chunks, size = [], 0
            while True:
                b = r.read(1 << 16)
                if not b:
                    break
                size += len(b)
                if size > MAX_BYTES:
                    raise ValueError(f'larger than {MAX_BYTES} bytes')
                chunks.append(b)
            return b''.join(chunks), ctype
    finally:
        last[0] = time.time()


def plan(work: str) -> None:
    rng = random.Random(20261217)
    rows, seen = [], set()
    for cat, n in CATEGORIES.items():
        years = YEARS[:n]
        for year in years:
            month = rng.randint(1, 12)
            day = rng.randint(1, 18)
            lo = f'{year}{month:02d}{day:02d}0000'
            hi = f'{year}{month:02d}{day + 9:02d}2359'
            if year == 2026 and month > 11:
                lo, hi = '202611010000', '202611102359'
            q = f'cat:{cat} AND submittedDate:[{lo} TO {hi}]'
            url = 'http://export.arxiv.org/api/query?' + urllib.parse.urlencode({'search_query': q, 'start': 0, 'max_results': 15})
            try:
                body, _ = get(url)
            except Exception as e:  # noqa: BLE001
                print(f'plan {cat} {year}: {e}', file=sys.stderr)
                continue
            entries = ET.fromstring(body).findall(f'{ATOM}entry')
            rng.shuffle(entries)
            for e in entries:
                aid = e.findtext(f'{ATOM}id', '').rsplit('/abs/', 1)[-1]
                aid = re.sub(r'v\d+$', '', aid)
                comment = (e.findtext(f'{ARXIV}comment') or '').lower()
                primary = e.find(f'{ARXIV}primary_category')
                if not aid or aid in seen or 'withdrawn' in comment:
                    continue
                if primary is not None and primary.get('term') != cat:
                    continue
                seen.add(aid)
                rows.append(f'{aid}\t{cat}\t{year}')
                break
            print(f'plan {cat} {year}: {len(entries)} listed, {len(rows)} so far', file=sys.stderr)
    with open(os.path.join(work, 'arxiv-plan.tsv'), 'w') as f:
        f.write('\n'.join(rows) + '\n')


def safe_extract(data: bytes, dest: str) -> int:
    n = 0
    with tarfile.open(fileobj=io.BytesIO(data), mode='r:*') as t:
        for m in t.getmembers():
            name = m.name.lstrip('./') if m.name.startswith('./') else m.name
            parts = name.split('/')
            if not name or name.startswith('/') or '..' in parts or not (m.isfile() or m.isdir()):
                continue
            target = os.path.join(dest, *parts)
            if m.isdir():
                os.makedirs(target, exist_ok=True)
                continue
            os.makedirs(os.path.dirname(target), exist_ok=True)
            src = t.extractfile(m)
            if src is None:
                continue
            with open(target, 'wb') as out:
                out.write(src.read())
            n += 1
    return n


def fetch(work: str, ids: list[str]) -> None:
    done_path = os.path.join(work, 'arxiv-fetched.tsv')
    done = set()
    if os.path.exists(done_path):
        done = {l.split('\t')[0] for l in open(done_path) if l.strip()}
    with open(done_path, 'a') as log:
        for aid in ids:
            if aid in done:
                continue
            dest = os.path.join(work, 'docs', 'arxiv', aid.replace('/', '_'), 'src')
            os.makedirs(dest, exist_ok=True)
            try:
                data, ctype = get(f'https://arxiv.org/e-print/{aid}')
            except Exception as e:  # noqa: BLE001
                log.write(f'{aid}\terror\t{str(e)[:120]}\n')
                log.flush()
                continue
            outcome = 'ok'
            if data[:4] == b'%PDF' or 'pdf' in ctype:
                outcome = 'pdf-only'
            else:
                raw = data
                if data[:2] == b'\x1f\x8b':
                    try:
                        raw = gzip.decompress(data)
                    except Exception:  # noqa: BLE001
                        raw = data
                try:
                    n = safe_extract(raw, dest)
                    outcome = f'ok\t{n} files'
                except tarfile.TarError:
                    if raw[:4] == b'%PDF':
                        outcome = 'pdf-only'
                    else:
                        with open(os.path.join(dest, 'main.tex'), 'wb') as f:
                            f.write(raw)
                        outcome = 'ok\tsingle file'
            log.write(f'{aid}\t{outcome}\n')
            log.flush()
            print(aid, outcome, file=sys.stderr)


def main() -> None:
    work = sys.argv[1]
    os.makedirs(work, exist_ok=True)
    if '--plan' in sys.argv:
        plan(work)
        return
    if '--manifest' in sys.argv:
        src = sys.argv[sys.argv.index('--manifest') + 1]
        ids = [l.split()[0] for l in open(src) if l.strip() and not l.startswith('#')]
    else:
        ids = [l.split('\t')[0] for l in open(os.path.join(work, 'arxiv-plan.tsv')) if l.strip()]
    fetch(work, ids)


if __name__ == '__main__':
    main()
