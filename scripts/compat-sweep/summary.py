"""Figures from a sweep's results.jsonl: counts per class and engine, failures, timing and memory.

  python3 -I summary.py <work> [--failures]
"""

import json
import os
import sys


def pct(xs: list[float], p: float) -> float:
    if not xs:
        return float('nan')
    xs = sorted(xs)
    return xs[min(len(xs) - 1, int(round(p / 100 * (len(xs) - 1))))]


def main() -> None:
    work = sys.argv[1]
    rows = [json.loads(l) for l in open(os.path.join(work, 'results.jsonl')) if l.strip()]
    classes = ['pass', 'visible', 'page-count', 'texforge-fails', 'hang', 'crash', 'reference-fails', 'both-fail', 'no-main', 'harness-error']
    engines = sorted({r.get('choose', {}).get('engine') or '-' for r in rows})
    print(f'{len(rows)} documents\n')
    print('| class | ' + ' | '.join(engines) + ' | arXiv | TeX Live | all |')
    print('|---|' + '---|' * (len(engines) + 3))
    for c in classes:
        sel = [r for r in rows if r['class'] == c]
        if not sel:
            continue
        cells = [str(sum(1 for r in sel if (r.get('choose', {}).get('engine') or '-') == e)) for e in engines]
        print(f'| {c} | ' + ' | '.join(cells) + f' | {sum(1 for r in sel if r["set"] == "arxiv")} | {sum(1 for r in sel if r["set"] == "texlive")} | {len(sel)} |')
    print()
    for e in engines:
        sel = [r for r in rows if (r.get('choose', {}).get('engine') or '-') == e and r.get('tf', {}).get('phase') == 'settled']
        st = [r['tf']['settleMs'] / 1000 for r in sel if 'settleMs' in r['tf']]
        fp = [r['tf']['firstPageMs'] / 1000 for r in sel if r['tf'].get('firstPageMs')]
        rss = [r['tf']['peakRssMB'] for r in sel if 'peakRssMB' in r['tf']]
        ex = [r['tf']['exportMs'] / 1000 for r in sel if 'exportMs' in r['tf']]
        ref = [r['ref']['secs'] for r in sel if 'ref' in r]
        if not sel:
            continue
        print(f'{e}: {len(sel)} settled. open to first page p50 {pct(fp, 50):.1f} s p90 {pct(fp, 90):.1f} s; to settled p50 {pct(st, 50):.1f} s p90 {pct(st, 90):.1f} s max {max(st):.1f} s; '
              f'export p50 {pct(ex, 50):.1f} s; latexmk p50 {pct(ref, 50):.1f} s; peak RSS p50 {pct(rss, 50):.0f} MB p90 {pct(rss, 90):.0f} MB max {max(rss) if rss else 0:.0f} MB')
    if '--failures' in sys.argv:
        print()
        for r in rows:
            if r['class'] in ('pass', 'both-fail'):
                continue
            tf = r.get('tf', {})
            print(f"{r['class']:15} {r['set']:7} {r['id'][:48]:48} {r.get('choose', {}).get('engine')} ref {r.get('refPages')} tf {r.get('tfPages')} settled {tf.get('pages')} "
                  f"text {r.get('textMin')} pic {r.get('picMax')}@{r.get('picWorstPage')} exp {tf.get('export')} phase {tf.get('phase')}")
            for e in (tf.get('errors') or [])[:2] + (tf.get('exportErrors') or [])[:1]:
                print(f"    tf: {e.get('k')}: {e.get('m', '')[:150]}")
            for e in (r.get('ref', {}).get('errors') or [])[:1]:
                print(f'    ref: {e[:150]}')


if __name__ == '__main__':
    main()
