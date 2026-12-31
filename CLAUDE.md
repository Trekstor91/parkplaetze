# Mein Haltefinder – Regeln für Claude Code

Web-App (PHP, MySQL, JavaScript ohne Build-Schritt) für Smartphones. Aufbau, Einrichtung und Daten: `README.md`.

**Stand 31.12.2026: Es gibt nur die Web-App.** Alle Regeln zu Windows, macOS und iOS ruhen, solange das Feld in `version.json` auf `0.0.0.0` steht und es keine solche App gibt:
kein Neubau, keine Klammer im Changelog-Titel, keine Plattform-Workflows. Kommt eine App dazu, zuerst die fehlenden Angaben beim Nutzer erfragen.

## 1. Versionierung

- Format X.X.X.X in `version.json`:
  - `version`: Web/Server, jedes Release
  - `windows`, `macos`: Version des zuletzt gebauten Programms, `0.0.0.0` = nie gebaut
  - `ios`: eigene Zählung, erster Build `1.0.0.0`
  - `iosRelease`: Web-Version, mit der die iOS-App zuletzt gebaut wurde
- `package.json` trägt die ersten drei Stellen.
- 1. Stelle nur auf ausdrückliche Anweisung, 2. = neue Funktionen, 3. = kleine Änderungen, 4. = Korrekturen.
- Die Nummer wird erst beim Release erhöht.

## 2. Changelog

- `CHANGELOG.md` hat ganz oben den Abschnitt `## Unveröffentlicht`.
- Jede Änderung bekommt einen kurzen Eintrag mit `Neu`, `Geändert` oder `Korrigiert` und dem Bereich in Klammern, z. B. `- Korrigiert (Mobil): …`.

| Bereich | Was | Windows-Neubau | macOS-Neubau | iOS-Neubau |
|---|---|---|---|---|
| Mobil | nur Smartphone-Ansicht/-Funktionen, PWA, Service Worker, Web-Push | nein | nein | ja, wenn gemeinsame Oberfläche betroffen; sonst nein |
| Web | nur Web-App im Browser | nein | nein | nein |
| Server | nur Server-Code | nein | nein | nein |
| Windows | nur Windows-App | ja | nein | nein |
| macOS | nur Mac-App | nein | ja | nein |
| Desktop | Windows- und Mac-App gemeinsam | ja | ja | nein |
| iOS | nur iOS-App | nein | nein | ja |
| Alle | gemeinsame Oberfläche oder Logik | ja | ja | ja |

- Maßgeblich ist das geänderte Verhalten in der jeweiligen App, nicht die angefasste Datei. Im Zweifel nachfragen.
- Ein Server-Release darf installierte Apps nie unbrauchbar machen: API rückwärtskompatibel halten. Sonst ist ein Neubau Pflicht und vorher anzukündigen.
  Das gilt auch für die Web-App: Handys starten nach einem Update noch einmal mit der gespeicherten alten Fassung (`sw.js`).

## 3. Prüfungen vor jeder Abgabe

1. `npm run check` und `php -l api.php` (Syntax; Typecheck und Lint gibt es hier nicht)
2. `npm test` (braucht `php` mit `pdo_mysql` und MySQL/MariaDB, siehe README)
3. `scripts/build.sh v0.0.0.0 <neuer Ordner>` (Paket)
4. Geänderte Oberfläche per Playwright in Handy-Größe (390 × 844) ansehen und bedienen
5. Nach dem Push den Lauf „CI“ in GitHub Actions abwarten (PHP 7.4 und 8.4)

Bei Änderungen an Plattform-Code zusätzlich die Plattform-Läufe in GitHub Actions verfolgen.

## 4. Release-Regel

Nur wenn der Nutzer „Release“ sagt. Dann ohne weitere Rückfrage alles Nötige durchführen; ohne dieses Kommando nur auf dem Arbeitsbranch committen und pushen, nie nach `main`.

1. **Version** aus `## Unveröffentlicht`: mindestens ein `Neu` → 2. Stelle +1 (3. und 4. auf 0); sonst ein `Geändert` → 3. Stelle +1 (4. auf 0); sonst nur `Korrigiert` → 4. Stelle +1.
   1. Stelle nur auf ausdrückliche Anweisung. Ohne Einträge: nachfragen.
2. **Neubau je Plattform** (ruht, siehe oben):
   - Windows: offen sind Einträge mit Bereich Windows, Desktop oder Alle seit dem letzten Windows-Build. Neubau, wenn es offene Einträge gibt **und** die 1. oder 2. Stelle steigt, oder wenn er aus Kompatibilitätsgründen Pflicht ist.
     Bei kleinem Release verschieben, außer der Nutzer will Windows jetzt mit dabei. Neubau → `windows` = neue `version`, sonst unverändert.
   - macOS: gleiche Regeln mit Bereich macOS, Desktop oder Alle; Neubau → `macos` = neue `version`.
   - iOS: offen sind Einträge mit Bereich iOS, Alle oder Mobil (mit Oberflächen-Änderung) seit dem letzten iOS-Build. Neubau bei jedem Release mit offenen iOS-Einträgen und wenn der letzte Build älter als 80 Tage ist
     (TestFlight-Builds laufen nach 90 Tagen ab; ohne offene Einträge dann `ios` 4. Stelle +1). Neue iOS-Version aus den offenen iOS-Einträgen wie oben. Neubau → `ios` = neue iOS-Version, `iosRelease` = neue `version`.
3. `node scripts/release.mjs prepare` (1. Stelle: `prepare major`) setzt `version.json` und `package.json`, macht aus `## Unveröffentlicht` den Abschnitt `## X.X.X.X – TT.MM.JJJJ` und legt einen leeren darüber an.
   Gibt es Plattform-Apps, im Titel ergänzen: `(ohne Windows-Programm, ohne macOS-Programm, iOS-App Y.Y.Y.Y)` bzw. `ohne iOS-App`.
4. Prüfungen aus Abschnitt 3 ausführen. Schlägt etwas fehl: abbrechen und berichten.
5. Commit „Release X.X.X.X“, Push auf den Arbeitsbranch, Pull Request nach `main` erstellen und mergen.
6. Release-Workflow verfolgen und melden: Ergebnis, Release-Link, neu gebaute oder verschobene Programme, ggf. fehlende Secrets.

Upload-Ziel ist nur die App, ein FTP-Konto. Kommen weitere Ziele dazu: je ein eigenes Konto und Teil-Upload über
`"deployOnly": {"version": "<neue version>", "targets": ["APP"]}` in `version.json` (gilt nur für genau diese Version, beim nächsten Release entfernen). Der Workflow kann das noch nicht.

## 5. Workflows

- `ci.yml`: Prüfungen bei jedem Push außer auf `main`
- `release.yml`: bei Push auf `main`, nur wenn der Tag `v<version>` fehlt: Prüfungen, FTP-Upload, Live-Prüfung, GitHub-Release mit Changelog-Text
- `ftp-check.yml`: Verbindungstest, von Hand zu starten
- Benötigte Secrets stehen in den Kommentaren der Workflows. Keine Secrets ins Repo, es ist öffentlich.

## 6. Skills und Plugins

- **ponytail** (Pflicht, eingetragen in `.claude/settings.json`): nur so viel Code schreiben, wie die Aufgabe braucht, dabei nie an Validierung, Fehlerbehandlung, Sicherheit oder Barrierefreiheit sparen;
  erst den Code lesen und den Ablauf nachvollziehen; Logik mit Verzweigung, Schleife, Parser, Geldbeträgen oder Sicherheitsbezug bekommt einen kleinen Test.
  - Falls nicht automatisch angeboten, als zwei getrennte Eingaben: `/plugin marketplace add DietrichGebert/ponytail`, dann `/plugin install ponytail@ponytail`
  - Nur aus `DietrichGebert/ponytail` (GitHub) bzw. `@dietrichgebert/ponytail` (npm) installieren.
  - Befehle: `/ponytail [lite|full|ultra|off]`, `/ponytail-review`, `/ponytail-audit`, `/ponytail-debt`, `/ponytail-gain`, `/ponytail-help`; nur Claude Code: `/ponytail band [on|off]`, `/ponytail band import`
  - `ledger` darf an bleiben (schreibt nur lokal nach `~/.config/ponytail/band/`). `webhookUrl` leer lassen, keinen Webhook ohne Rückfrage setzen.
  - Bei Widerspruch gilt diese CLAUDE.md.
- **web-asset-generator** (Favicons, App-Icons, Open-Graph-Bilder): noch nicht übernommen, die Quelle fehlt.
- **Apple-Skills** (erst bei einer iOS-/macOS-App): https://github.com/rshankras/claude-code-apple-skills mit `ios/ui-review`, `macos/ui-review-tahoe`, `design/liquid-glass`, `security/privacy-manifests`, `release-review`.
  Vor Änderungen an iOS/macOS neu klonen (`git clone --depth 1`) und prüfen. Wären gegen das Corporate Design neue Werte nötig: nachfragen.

## 7. Allgemeine Arbeitsregeln

- Nur verifizierte Angaben; fehlende Werte erfragen, nichts erfinden.
- Neue Regeln, die der Nutzer festlegt, mit Datum hier festhalten.

### Festgelegt vom Nutzer

- 31.12.2026: Release nur auf Kommando.
- 31.12.2026: Nur für Smartphones, keine Desktop-Ansicht.
- 31.12.2026: Jeder kann jeden einladen, keine Admin-Rolle.
- 31.12.2026: Upload über reines FTP.
- 31.12.2026: Orte erst nach der Anmeldung zeigen.
- 31.12.2026: Versionszählung setzt bei `1.1.4.0` fort; Plattform-Apps nur als Regeln; einziges Upload-Ziel ist die App.
