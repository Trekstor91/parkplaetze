#!/usr/bin/env bash
# Nächste Version aus dem höchsten Tag: scripts/next-version.sh <patch|minor|major>
set -euo pipefail
last=$(git tag --list 'v*' --sort=-v:refname | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | head -n1 || true)
[[ -n $last ]] || { echo v1.0.0; exit; }
IFS=. read -r major minor patch <<<"${last#v}"
case ${1:?} in
  major) echo "v$((major + 1)).0.0" ;;
  minor) echo "v$major.$((minor + 1)).0" ;;
  patch) echo "v$major.$minor.$((patch + 1))" ;;
  *) echo "Unbekannte Stufe: $1" >&2; exit 1 ;;
esac
