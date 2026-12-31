#!/usr/bin/env bash
# Stellt die auslieferbaren Dateien zusammen: scripts/build.sh <version> <zielordner>
set -euo pipefail
version=${1:?Version fehlt} out=${2:?Zielordner fehlt}
[[ $version =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Ungültige Version: $version" >&2; exit 1; }
cd "$(dirname "$0")/.."
mkdir "$out" # bricht ab, falls vorhanden: nichts Altes ausliefern
cp -r .htaccess sw.js index.html api.php manifest.webmanifest icon.svg icon-*.png css js data vendor "$out/"
sed -i "s|<!--version-->.*<!--/version-->|$version|" "$out/index.html"
sed -i "s|haltefinder-Entwicklung|haltefinder-$version|" "$out/sw.js"
grep -q "Version $version<" "$out/index.html"
grep -q "'haltefinder-$version'" "$out/sw.js"
