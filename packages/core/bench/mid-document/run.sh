#!/bin/zsh
# One measurement batch (handover/perf-mid-document.md): each line of BATCH is "label|arguments"
# for keys.ts (or "label|rerun arguments" for rerun.ts); runs one at a time, prints the last line
# of $TF_CPU_LOG (if set) before each, writes OUT/<label>.json.
#
#   packages/core/bench/mid-document/run.sh BATCH OUT
#
# TF_CORE=<copy>/packages/core/src runs another copy of the core (before-and-after comparisons).
set -u
B=${0:A:h}
mkdir -p $2
while IFS='|' read -r label rest; do
  [[ -z "$label" || "$label" == \#* ]] && continue
  [[ -n "${TF_CPU_LOG:-}" ]] && echo "cpu: $(tail -1 $TF_CPU_LOG)"
  script=keys.ts
  if [[ "$rest" == rerun\ * ]]; then script=rerun.ts; rest=${rest#rerun }; fi
  eval "timeout 1200 node $B/$script $rest --label '$label' --out $2/$label.json" 2>&1 | grep -v "ExperimentalWarning\|trace-warnings"
done < $1
