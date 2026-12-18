#!/bin/bash
# Publishes the current commit of `main` to the public repository, without the working log.
#
# The public repository (github.com/jmckalex/TeXforge) has a history of its own. Each
# publication is one commit on the local branch `public`, whose tree is main's tree without
# HANDOVER.md, handover/ and CLAUDE.md (which points into handover/); that branch is pushed as the public repository's `main`. The
# development branch `main` is never pushed (a pre-push hook in the development copy refuses
# any commit whose history holds the log).
#
#   scripts/publish.sh [--push] < message      the commit message is read from standard input
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
[ -z "$(git status --porcelain)" ] || { echo "publish: the working tree is not clean" >&2; exit 1; }
tree=$(git ls-tree main | awk -F'\t' '$2 != "HANDOVER.md" && $2 != "handover" && $2 != "CLAUDE.md"' | git mktree)
if git ls-tree -r --name-only "$tree" | grep -q -E '^(HANDOVER\.md|handover/|CLAUDE\.md)'; then echo "publish: the log is in the tree" >&2; exit 1; fi
parent=()
if git rev-parse -q --verify refs/heads/public > /dev/null; then
  if [ "$(git rev-parse 'public^{tree}')" = "$tree" ]; then echo "publish: nothing new ($(git rev-parse --short public))"; [ "${1:-}" = "--push" ] && git push origin public:main; exit 0; fi
  parent=(-p public)
fi
commit=$(git commit-tree "$tree" ${parent[@]+"${parent[@]}"} -F -)   # written so for the bash 3.2 of macOS
git update-ref refs/heads/public "$commit"
echo "publish: public is now $(git rev-parse --short public), the files of main $(git rev-parse --short main)"
if [ "${1:-}" = "--push" ]; then git push origin public:main; fi
