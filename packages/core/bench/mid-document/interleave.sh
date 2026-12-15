#!/bin/zsh
# Before-and-after numbers from one batch (handover/perf-mid-document.md): for each line of BATCH,
# run it on another copy of the core and on this tree, one after the other, alternating which goes
# first, so that both see the same machine load.
#
#   BEFORE=<copy>/packages/core/src packages/core/bench/mid-document/interleave.sh BATCH OUT
#
# Results go to OUT/before/<label>.json and OUT/after/<label>.json (summary.mjs reads either).
# DOCS, PAPER_ROOT, PAPER_MAIN and TF_CPU_LOG are passed on to run.sh.
set -u
B=${0:A:h}
: ${BEFORE:?set BEFORE to the other copy of packages/core/src}
mkdir -p $2/before $2/after
n=0
while IFS= read -r line; do
  [[ -z "$line" || "$line" == \#* ]] && continue
  n=$((n+1))
  print -r -- "$line" > $2/one.txt
  if (( n % 2 )); then order=(before after); else order=(after before); fi
  for which in $order; do
    echo "== $which ${line%%|*}"
    if [[ $which == before ]]; then TF_CORE=$BEFORE $B/run.sh $2/one.txt $2/before; else env -u TF_CORE $B/run.sh $2/one.txt $2/after; fi
  done
done < $1
rm -f $2/one.txt
