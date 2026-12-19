#!/bin/bash
# Publishes the current commit of `main` (or of another branch, such as a release branch whose
# version commit is not on main) to the public repository, without the working log.
#
# The public repository (github.com/jmckalex/TeXforge) has a history of its own. Each
# publication is one commit on the local branch `public`, whose tree is main's tree without
# HANDOVER.md, handover/ and CLAUDE.md (which points into handover/); that branch is pushed as the public repository's `main`. The
# development branch `main` is never pushed (a pre-push hook in the development copy refuses
# any commit whose history holds the log).
#
#   scripts/publish.sh [--push] [--from <ref>] < message      the message is read from standard input
set -euo pipefail
push=; from=main
while [ $# -gt 0 ]; do
  case "$1" in
    --push) push=1 ;;
    --from) from="${2:?publish: --from needs a ref}"; shift ;;
    *) echo "publish: unknown argument $1" >&2; exit 2 ;;
  esac
  shift
done
cd "$(git rev-parse --show-toplevel)"
# Untracked files cannot reach the publication (it is made from a commit), so only changes count.
[ -z "$(git status --porcelain --untracked-files=no)" ] || { echo "publish: the working tree has uncommitted changes" >&2; exit 1; }
tree=$(git ls-tree "$from" | awk -F'\t' '$2 != "HANDOVER.md" && $2 != "handover" && $2 != "CLAUDE.md"' | git mktree)
if git ls-tree -r --name-only "$tree" | grep -q -E '^(HANDOVER\.md|handover/|CLAUDE\.md)'; then echo "publish: the log is in the tree" >&2; exit 1; fi
parent=()
if git rev-parse -q --verify refs/heads/public > /dev/null; then
  if [ "$(git rev-parse 'public^{tree}')" = "$tree" ]; then echo "publish: nothing new ($(git rev-parse --short public))"; [ -n "$push" ] && git push origin public:main; exit 0; fi
  parent=(-p public)
fi
commit=$(git commit-tree "$tree" ${parent[@]+"${parent[@]}"} -F -)   # written so for the bash 3.2 of macOS
git update-ref refs/heads/public "$commit"
echo "publish: public is now $(git rev-parse --short public), the files of $from $(git rev-parse --short "$from")"
if [ -n "$push" ]; then git push origin public:main; fi
