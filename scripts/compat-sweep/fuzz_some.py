"""Edits on real documents: the existing `tf fuzz`, unchanged, on documents the sweep passed.

  python3 -I fuzz_some.py <work> [--count 20] [--edits 15] [--jobs 2]

Chooses documents that passed, settled within 5 s and have at most 20 pages, spread over the
engines, copies each into <work>/fuzz/<id>/src, and runs `tf fuzz` on the copy with a fixed seed;
the fuzzer's own output (failures and their minimised scripts) goes to <work>/fuzz/<id>/out. One
JSON line per document goes to <work>/fuzz-results.jsonl.
"""

import json
import os
import random
import re
import shutil
import signal
import subprocess
import sys
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
NODE = shutil.which('node') or 'node'
TIMEOUT = 900


def main() -> None:
    work = sys.argv[1]
    count = int(sys.argv[sys.argv.index('--count') + 1]) if '--count' in sys.argv else 20
    edits = sys.argv[sys.argv.index('--edits') + 1] if '--edits' in sys.argv else '15'
    jobs = int(sys.argv[sys.argv.index('--jobs') + 1]) if '--jobs' in sys.argv else 2
    rows = [json.loads(l) for l in open(os.path.join(work, 'results.jsonl')) if l.strip()]
    ok = [r for r in rows if r['class'] == 'pass' and r['tf'].get('settleMs', 1e9) < 5000 and (r.get('tfPages') or 99) <= 20
          and not any(e.get('needs') for e in r['tf'].get('errors', []))]
    rng = random.Random(20261217)
    rng.shuffle(ok)
    quota = {'pdflatex': count - 8, 'lualatex': 4, 'latex': 3, 'xelatex': 1}
    chosen = []
    for r in ok:
        e = r['choose']['engine']
        if quota.get(e, 0) > 0:
            quota[e] -= 1
            chosen.append(r)
    out_path = os.path.join(work, 'fuzz-results.jsonl')
    lock = threading.Lock()
    sem = threading.Semaphore(jobs)

    def one(r: dict) -> None:
        with sem:
            base = os.path.join(work, 'fuzz', r['id'])
            src = os.path.join(base, 'src')
            if os.path.exists(base):
                shutil.rmtree(base)
            shutil.copytree(os.path.join(work, 'docs', r['set'], r['id'], 'src'), src, symlinks=False, ignore_dangling_symlinks=True)
            main_rel = r['choose']['main']
            root = os.path.join(src, os.path.dirname(main_rel))
            cmd = [NODE, '--no-warnings', 'packages/cli/src/main.ts', 'fuzz', root, os.path.basename(main_rel), '--edits', edits, '--seed', '1',
                   '--engine', r['choose']['engine'], '--out', os.path.join(base, 'out')]
            t0 = time.time()
            log = os.path.join(base, 'fuzz.log')
            with open(log, 'wb') as f:
                p = subprocess.Popen(cmd, cwd=REPO, stdout=f, stderr=subprocess.STDOUT, start_new_session=True)
                try:
                    code: int | str = p.wait(timeout=TIMEOUT)
                except subprocess.TimeoutExpired:
                    os.killpg(p.pid, signal.SIGKILL)
                    p.wait()
                    code = 'timeout'
            text = open(log, encoding='utf-8', errors='replace').read()
            last = [l for l in text.split('\n') if l.strip()][-1:] or ['']
            fail = re.findall(r'FAIL at event \d+ \((\w+)\): (.*)', text)
            res = {'id': r['id'], 'set': r['set'], 'engine': r['choose']['engine'], 'exit': code, 'secs': round(time.time() - t0),
                   'summary': last[0][:240], 'failures': [f'{a}: {b[:120]}' for a, b in fail[:3]]}
            with lock:
                with open(out_path, 'a') as f:
                    f.write(json.dumps(res) + '\n')

    threads = [threading.Thread(target=one, args=(r,)) for r in chosen]
    for t in threads:
        t.start()
    for t in threads:
        t.join()


if __name__ == '__main__':
    main()
