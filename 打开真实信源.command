#!/bin/bash
set -eu
cd "$(dirname "$0")"
file=".data/real-sources/index.html"
# Rebuild from current permissions before display, even when a previous snapshot exists.
if [ ! -s "$file" ]; then
  /usr/bin/python3 scripts/real-sources/run.py collect
else
  /usr/bin/python3 scripts/real-sources/run.py status
fi
if [ "${1:-}" = "--no-open" ]; then
  printf '%s\n' "$PWD/$file"
else
  open "$file"
fi
