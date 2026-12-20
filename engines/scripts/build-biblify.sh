#!/usr/bin/env bash
# build-biblify.sh -- build biblify.wasm: biblify, the bibliography program that runs BibTeX's,
# biber's and citeproc-lua's jobs (texdist tools/biblify.ts, handover/biblify.md), as a
# WebAssembly module (wasm32-unknown-unknown), in Docker.
#
#   scripts/locked.sh build bash engines/scripts/build-biblify.sh
#   engines/scripts/gate-biblify.sh engines/build/biblify/out      # the gate, then engines/dist
#
# The source: biblify at the commit engines/SOURCES.lock pins (`biblify-src`: tree id, commit),
# taken read-only with `git archive` from a git repository that holds it ($BIBLIFY_SRC, default
# ../bibplus beside this repository), which is never written to; its tree id is checked against
# the lock. engines/patches/biblify/NNNN-*.patch are then applied in order (`git apply`): the
# module's crate (biblify-wasm), the WebAssembly fixes, the `embedded-csl` feature and the
# request's options (each patch's message says what it does and why).
#
# The build: in a container of the official Rust image the lock pins by digest (`biblify-rust`),
# with the wasm32-unknown-unknown target added (image texforge-biblify-build:<tag>, made here and
# kept for the next build; `docker rmi` it when done), `cargo build --release --locked
# --no-default-features -p biblify-wasm`: biblify's own Cargo.lock, and no CSL styles or locales
# compiled in (CC BY-SA 3.0; TeXforge reads them from TeX Live's citation-style-language package).
# Crates are fetched once into engines/build/biblify/cargo (the container's CARGO_HOME). At most
# 4 jobs.
#
# Reproducible: the container builds at fixed paths (/build/src, /build/cargo, /build/target), so
# the module's bytes depend only on the source, the patches, the image and the crates. The result
# is checked against the lock's `biblify` line; BIBLIFY_UPDATE_LOCK=1 writes the new sum there
# instead (after a change to the patches or the pins).
#
# Writes engines/build/biblify/ (src: the patched tree; target; cargo) and the module with its
# record to engines/build/biblify/out, or to TF_OUT=<dir>; never to engines/dist, which only
# engines/scripts/gate-biblify.sh writes, after the gate passes:
#   biblify.wasm         the module
#   biblify-notice.txt   biblify's copyright, the third-party material compiled into the module,
#                        and the Rust crates in it with their licence texts (biblify-notice.ts),
#                        which NOTICES reproduces
#   biblify.json         build id (sha256 of the wasm), the notice's sha256, the commit, the
#                        patches, the image, sizes
set -euo pipefail
ENG="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ROOT="$(cd "$ENG/.." && pwd)"
SRC_REPO="${BIBLIFY_SRC:-$ROOT/../bibplus}"
B="$ENG/build/biblify"
OUT="${TF_OUT:-$B/out}"
mkdir -p "$B" "$OUT"
OUT="$(cd "$OUT" && pwd)"
case "$OUT/" in "$ENG/dist/"*) echo "error: build-biblify.sh does not write engines/dist; gate-biblify.sh installs a gated module" >&2; exit 1 ;; esac
LOCK="$ENG/SOURCES.lock"

lock() { awk -v k="$1" '$1 == k { print $2, $3; exit }' "$LOCK"; }
read -r want_tree commit <<< "$(lock biblify-src)"
read -r digest tag <<< "$(lock biblify-rust)"
[ -n "${commit:-}" ] && [ -n "${digest:-}" ] || { echo "error: SOURCES.lock has no biblify-src or biblify-rust line" >&2; exit 1; }
command -v docker >/dev/null || { echo "error: docker is not installed" >&2; exit 1; }

# ---- 0. the source is the pinned commit ---------------------------------------------------------
git -C "$SRC_REPO" cat-file -e "$commit^{commit}" 2>/dev/null || { echo "error: $SRC_REPO does not hold biblify's commit $commit (BIBLIFY_SRC)" >&2; exit 1; }
have_tree="$(git -C "$SRC_REPO" rev-parse "$commit^{tree}")"
[ "$have_tree" = "$want_tree" ] || { echo "error: commit $commit has tree $have_tree, SOURCES.lock wants $want_tree" >&2; exit 1; }

# ---- 1. the patched tree --------------------------------------------------------------------------
rm -rf "$B/src"; mkdir -p "$B/src"
git -C "$SRC_REPO" archive --format=tar "$commit" | tar -x -C "$B/src"
patches=()
for p in "$ENG"/patches/biblify/[0-9][0-9][0-9][0-9]-*.patch; do
  [ -f "$p" ] || continue
  # GIT_CEILING_DIRECTORIES: the tree is plain files inside this repository's ignored build folder,
  # and git must not take this repository for the tree's.
  (cd "$B/src" && GIT_CEILING_DIRECTORIES="$B" git apply --whitespace=nowarn "$p") || { echo "error: $(basename "$p") does not apply" >&2; exit 1; }
  patches+=("$(basename "$p")")
done
[ ${#patches[@]} -gt 0 ] || { echo "error: no patches in engines/patches/biblify" >&2; exit 1; }
printf '%s\n' "${patches[@]}" > "$B/src/PATCHES"
echo "==> biblify $commit with ${#patches[@]} patches"

# ---- 2. the build image: the pinned Rust image with the target -----------------------------------
image="texforge-biblify-build:${tag#rust:}"
if ! docker image inspect "$image" >/dev/null 2>&1; then
  echo "==> making $image from rust@$digest"
  printf 'FROM rust@%s\nRUN rustup target add wasm32-unknown-unknown\n' "$digest" | docker build -q -t "$image" - >/dev/null
fi
rustc_version="$(docker run --rm "$image" rustc --version)"

# ---- 3. build -----------------------------------------------------------------------------------
mkdir -p "$B/cargo" "$B/target"
echo "==> cargo build ($rustc_version)"
docker run --rm \
  -v "$B/src:/build/src:ro" -v "$B/cargo:/build/cargo" -v "$B/target:/build/target" \
  -e CARGO_HOME=/build/cargo -e CARGO_TARGET_DIR=/build/target -e CARGO_TERM_COLOR=never \
  -w /build/src "$image" \
  nice -n 10 cargo build --release --locked -j 4 --target wasm32-unknown-unknown -p biblify-wasm --no-default-features 2>&1 \
  | grep -vE '^\s+(Compiling|Downloaded|Downloading|Locking|Updating)' || true
built="$B/target/wasm32-unknown-unknown/release/biblify_wasm.wasm"
[ -f "$built" ] || { echo "error: the build made no $built" >&2; exit 1; }
cp "$built" "$OUT/biblify.wasm"

# ---- 3a. the notice: the crates compiled into the module (proc-macro crates run only at build
# time), with the licence files the cargo cache holds -----------------------------------------------
docker run --rm \
  -v "$B/src:/build/src:ro" -v "$B/cargo:/build/cargo" \
  -e CARGO_HOME=/build/cargo -e CARGO_TERM_COLOR=never \
  -w /build/src "$image" \
  cargo tree --locked --offline -p biblify-wasm --target wasm32-unknown-unknown --no-default-features \
  -e normal,no-proc-macro --prefix none -f '{p}|{l}' > "$B/crates.txt"
node "$ENG/scripts/biblify-notice.ts" "$B/src" "$B/crates.txt" "$B/cargo" "$OUT/biblify-notice.txt"

# ---- 4. check against the lock, and the record --------------------------------------------------
sum="$(shasum -a 256 "$OUT/biblify.wasm" | cut -c1-64)"
locked="$(awk '$1 == "biblify" { print $2; exit }' "$LOCK")"
if [ "${BIBLIFY_UPDATE_LOCK:-0}" = 1 ]; then
  if [ -n "$locked" ]; then
    sed -i '' -e "s/^biblify  *$locked  *biblify.wasm$/biblify       $sum  biblify.wasm/" "$LOCK"
  else
    printf 'biblify       %s  biblify.wasm\n' "$sum" >> "$LOCK"
  fi
  echo "==> SOURCES.lock: biblify $sum"
elif [ "$sum" != "$locked" ]; then
  echo "error: biblify.wasm is $sum, SOURCES.lock wants ${locked:-nothing} (BIBLIFY_UPDATE_LOCK=1 after a change to the patches or the pins)" >&2
  exit 1
fi
notice_sum="$(shasum -a 256 "$OUT/biblify-notice.txt" | cut -c1-64)"
size="$(wc -c < "$OUT/biblify.wasm" | tr -d ' ')"
gz="$(gzip -9 -c "$OUT/biblify.wasm" | wc -c | tr -d ' ')"
cargo_lock="$(shasum -a 256 "$B/src/Cargo.lock" | cut -c1-64)"
list="$(sed 's/.*/"&"/' "$B/src/PATCHES" | paste -sd, -)"
cat > "$OUT/biblify.json" <<EOF
{
  "tool": "biblify",
  "buildId": "$sum",
  "noticeSha256": "$notice_sum",
  "commit": "$commit",
  "tree": "$want_tree",
  "patches": [$list],
  "image": "$tag@$digest",
  "rustc": "$rustc_version",
  "target": "wasm32-unknown-unknown",
  "features": "no default features (no CSL styles or locales compiled in)",
  "cargoLockSha256": "$cargo_lock",
  "bytes": $size,
  "gzipBytes": $gz
}
EOF
ls -l "$OUT/biblify.wasm"
echo "build id $sum ($size bytes, $gz gzipped)"
