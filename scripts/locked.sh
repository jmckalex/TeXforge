#!/usr/bin/env bash
# Run a command while holding a named lock, so that only one holder runs at a time.
#
#   scripts/locked.sh npm   npm install -w @texforge/wrap fast-check
#   scripts/locked.sh build bash engines/scripts/build-pdftex.sh
#
# Locks: "npm" for anything that changes node_modules or package-lock.json;
#        "build" for engine builds and other CPU-heavy compiles.
# A lock is a directory under .locks/; a holder that died is detected by its pid.
set -euo pipefail
[ $# -ge 2 ] || { echo "usage: $0 <lock-name> <command…>" >&2; exit 2; }
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LOCK="$ROOT/.locks/$1"; shift
mkdir -p "$ROOT/.locks"
waited=0
until mkdir "$LOCK" 2>/dev/null; do
  holder="$(cat "$LOCK/pid" 2>/dev/null || true)"
  if [ -n "$holder" ] && ! kill -0 "$holder" 2>/dev/null; then
    rm -rf "$LOCK"; continue                      # the holder is gone
  fi
  sleep 2; waited=$((waited + 2))
  [ $((waited % 60)) -eq 0 ] && echo "locked.sh: still waiting for $(basename "$LOCK") (held by pid ${holder:-?})" >&2
done
echo $$ > "$LOCK/pid"
trap 'rm -rf "$LOCK"' EXIT
"$@"
