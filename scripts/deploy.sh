#!/usr/bin/env bash
# Lädt einen gebauten Ordner per FTP hoch und liest zur Kontrolle jede Datei zurück: scripts/deploy.sh <ordner>
# Nur die Verbindung prüfen, ohne etwas zu ändern: scripts/deploy.sh --check
# Umgebung: FTP_SERVER, FTP_USERNAME, FTP_PASSWORD, FTP_DIR
# Überträgt unverschlüsselt. FTP_TLS=yes erzwingt TLS mit Zertifikatsprüfung.
# Auf dem Server wird nie etwas gelöscht; config.php ist nicht Teil des Ordners.
set -euo pipefail
dir=${1:?Ordner fehlt}
for name in FTP_SERVER FTP_USERNAME FTP_PASSWORD FTP_DIR; do
  [[ -n ${!name:-} ]] || { echo "::error::$name ist nicht gesetzt." >&2; exit 1; }
done
for name in FTP_SERVER FTP_DIR; do # stehen im lftp-Skript, daher nur unkritische Zeichen
  [[ ${!name} =~ ^[A-Za-z0-9._/:-]+$ ]] || { echo "::error::$name enthält unerlaubte Zeichen." >&2; exit 1; }
done
[[ $dir == --check || -d $dir ]] || { echo "::error::Ordner $dir fehlt." >&2; exit 1; }
[[ ! -e $dir/config.php ]] || { echo "::error::config.php darf nicht im Paket liegen." >&2; exit 1; }
tls=no
[[ ${FTP_TLS:-} != yes ]] || tls=yes
export LFTP_PASSWORD=$FTP_PASSWORD
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
# Zuerst die Unterordner, zuletzt api.php, index.html und sw.js: so passt die Startseite zu den übrigen Dateien,
# und Handys laden die neue Version erst, wenn sie vollständig ist.
session() {
  lftp --norc --env-password -u "$FTP_USERNAME" "$FTP_SERVER" <<EOF
set cmd:fail-exit yes
set ftp:ssl-allow $tls
set ftp:ssl-force $tls
set ftp:ssl-protect-data $tls
set ssl:verify-certificate ${FTP_VERIFY:-yes}
set net:timeout 30
set net:max-retries 3
set net:reconnect-interval-base 5
$1
bye
EOF
}
if [[ $dir == --check ]]; then
  session "cd $FTP_DIR
cls -1" > "$work/list"
  echo "Anmeldung klappt, der Zielordner ist erreichbar."
  exit
fi
cp -r "$dir" "$work/site" # die .htaccess wird für den Server angepasst
cd "$work/site"
upload="mkdir -p -f $FTP_DIR
mirror --reverse --verbose --no-perms --ignore-time --overwrite --transfer-all --exclude-glob index.html --exclude-glob api.php --exclude-glob sw.js . $FTP_DIR
put -O $FTP_DIR api.php
put -O $FTP_DIR index.html
put -O $FTP_DIR sw.js"

# Vorhandenes auf dem Server schützen
files=$(session "mkdir -p -f $FTP_DIR
cd $FTP_DIR
cls -1a")
has() { grep -qE "^(\./)?$1/?$" <<<"$files"; }
if has index.html; then
  session "get $FTP_DIR/index.html -o $work/index.html"
  grep -q '<title>Mein Haltefinder</title>' "$work/index.html" || {
    echo "::error::Im Zielordner liegt schon eine fremde index.html. Bitte FTP_DIR prüfen oder die Datei entfernen." >&2; exit 1; }
fi
if has '\.htaccess'; then # z. B. die von cPanel eingetragene PHP-Version behalten
  session "get $FTP_DIR/.htaccess -o $work/htaccess"
  { sed '/^# BEGIN Haltefinder/,/^# END Haltefinder/d' "$work/htaccess"; cat .htaccess; } > "$work/merged"
  mv "$work/merged" .htaccess
fi

check=$work/check
mkdir "$check"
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
