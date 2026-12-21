#!/usr/bin/env bash
set -euo pipefail

tag=${1:?expected vX.Y.Z}
[[ "$tag" =~ ^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] || { echo 'Invalid release tag' >&2; exit 1; }

# A tag checkout can point the local ref directly at the merge commit.
git fetch --no-tags origin "refs/tags/$tag"
[[ $(git cat-file -t FETCH_HEAD) == tag ]] || { echo 'An annotated tag is required' >&2; exit 1; }
[[ $(git rev-parse 'FETCH_HEAD^{commit}') == "$(git rev-parse HEAD)" ]] || { echo 'Tag target changed' >&2; exit 1; }

git cat-file tag FETCH_HEAD | sed '1,/^$/d; /^-----BEGIN .*SIGNATURE-----$/,$d' | python3 -c '
import re, sys
notes = sys.stdin.buffer.read().decode("utf-8").strip()
if not re.search(r"[\u4e00-\u9fff]", notes) or notes.startswith("Merge pull request"):
    sys.exit("Expected Chinese release notes in the annotated tag")
print(notes)
'
