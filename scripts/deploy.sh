#!/usr/bin/env bash
# Lädt einen gebauten Ordner per FTPS hoch und liest zur Kontrolle jede Datei zurück: scripts/deploy.sh <ordner>
# Umgebung: FTP_SERVER, FTP_USERNAME, FTP_PASSWORD, FTP_DIR
# Auf dem Server wird nie etwas gelöscht; storage/ und config.php sind nicht Teil des Ordners.
set -euo pipefail
dir=${1:?Ordner fehlt}
for name in FTP_SERVER FTP_USERNAME FTP_PASSWORD FTP_DIR; do
  [[ -n ${!name:-} ]] || { echo "::error::$name ist nicht gesetzt." >&2; exit 1; }
done
for name in FTP_SERVER FTP_DIR; do # stehen im lftp-Skript, daher nur unkritische Zeichen
  [[ ${!name} =~ ^[A-Za-z0-9._/:-]+$ ]] || { echo "::error::$name enthält unerlaubte Zeichen." >&2; exit 1; }
done
[[ ! -e $dir/storage && ! -e $dir/config.php ]] || { echo "::error::Serverdaten dürfen nicht im Paket liegen." >&2; exit 1; }
export LFTP_PASSWORD=$FTP_PASSWORD
cd "$dir"
# Zuerst die Unterordner, zuletzt index.html und api.php: so passt die Startseite zu den übrigen Dateien.
session() {
  lftp --norc --env-password -u "$FTP_USERNAME" "$FTP_SERVER" <<EOF
set cmd:fail-exit yes
set ftp:ssl-force yes
set ftp:ssl-protect-data yes
set ssl:verify-certificate ${FTP_VERIFY:-yes}
set net:timeout 30
set net:max-retries 3
set net:reconnect-interval-base 5
$1
bye
EOF
}
upload="mkdir -p -f $FTP_DIR
mirror --reverse --verbose --no-perms --ignore-time --overwrite --transfer-all --exclude-glob index.html --exclude-glob api.php . $FTP_DIR
put -O $FTP_DIR api.php
put -O $FTP_DIR index.html"

check=$(mktemp -d)
trap 'rm -rf "$check"' EXIT
download=$(find . -type f -printf '%P\n' | while read -r file; do
  mkdir -p "$check/$(dirname "$file")"
  echo "get $FTP_DIR/$file -o $check/$file"
done)
for attempt in 1 2 3; do
  session "$upload"
  find "$check" -type f -delete
  session "$download"
  if diff -rq . "$check"; then echo "Alle Dateien vollständig übertragen."; exit; fi
  echo "::warning::Versuch $attempt: Dateien auf dem Server weichen ab."
done
echo "::error::Der Upload ist unvollständig." >&2
exit 1
