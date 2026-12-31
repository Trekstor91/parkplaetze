# Mein Haltefinder

Rastplätze und Stopps unterwegs finden: Karte, die nächsten 5 Stopps in Fahrtrichtung, geplante Stopps für ganze Strecken, eigene Orte auf allen Geräten.
Nachbau der gleichnamigen Google-Apps-Script-App für normalen Webspace mit PHP (z. B. cPanel). MySQL-Datenbank, kein Build.

Nur für die Nutzung am Handy gestaltet. Über „Zum Home-Bildschirm“ startet sie wie eine App.

## Einmalige Einrichtung

**In cPanel**

1. Unter „FTP-Konten“ ein eigenes Konto anlegen, dessen Verzeichnis der Zielordner ist (z. B. `public_html/haltefinder`).
2. Unter „MySQL-Datenbanken“ eine Datenbank und einen Benutzer anlegen und den Benutzer der Datenbank mit allen Rechten zuordnen.

**In GitHub** unter Settings → Secrets and variables → Actions

| Art | Name | Inhalt |
| --- | --- | --- |
| Secret | `FTP_SERVER` | Servername aus cPanel |
| Secret | `FTP_USERNAME` | vollständiger Name des FTP-Kontos |
| Secret | `FTP_PASSWORD` | Passwort des FTP-Kontos |
| Variable oder Secret | `FTP_DIR` | `.` wenn das Konto direkt im Zielordner landet, sonst der Pfad |
| Variable oder Secret | `APP_URL` | `https://…` der App; optional, prüft nach dem Upload die Live-Seite |
| Variable | `FTP_TLS` | optional: `yes` überträgt verschlüsselt; `FTP_SERVER` muss dann zum TLS-Zertifikat passen |

Ohne `FTP_TLS` gehen FTP-Passwort und Dateien unverschlüsselt durchs Internet. Deshalb ein eigenes FTP-Konto nur für diesen Ordner verwenden.

**Erster Aufruf:** Nach dem ersten Upload die Seite über https:// öffnen. Die App fragt nach Datenbank, erstem Benutzernamen und PIN,
legt die Tabellen an, übernimmt die Standard-Orte und schreibt `config.php`. Danach ist die Einrichtung gesperrt.

**Weitere Personen:** Jeder Angemeldete kann unter „Einstellungen“ → „Person einladen“ einen Link teilen (7 Tage gültig, für eine Person).
Eine Admin-Rolle gibt es nicht. Jedes Handy bleibt angemeldet, solange die App mindestens alle 400 Tage geöffnet wird.
Unter „Einstellungen“ kann sich jeder auf allen eigenen Handys abmelden.

Benötigt PHP 7.4 oder neuer mit `pdo_mysql` und MySQL/MariaDB. Liegt die Datenbank nicht auf demselben Server, nach der Einrichtung `host` in `config.php` ändern.

## Release

Ein Merge nach `main` veröffentlicht die Version aus `version.json`, wenn es ihren Tag noch nicht gibt: Tests → Paket bauen → FTP-Upload mit Zurücklesen → Live-Prüfung → Release mit ZIP und Changelog-Text.
Die nächste Version bestimmt `node scripts/release.mjs prepare` aus den Einträgen unter „Unveröffentlicht“ in `CHANGELOG.md`; die Regeln stehen in `CLAUDE.md`.
Schlägt ein Schritt vor dem Release fehl, entsteht kein Tag, und „Re-run failed jobs“ versucht dieselbe Version noch einmal. Die FTP-Verbindung allein prüft Actions → „FTP prüfen“.

- Der Upload löscht auf dem Server nichts und bricht ab, wenn im Zielordner eine fremde `index.html` liegt. Eigene Zeilen in `.htaccess` bleiben erhalten. `config.php` und die Datenbank bleiben unangetastet.
- **Zurück zu einer alten Version:** die Änderung zurücknehmen und als neue Version veröffentlichen, oder das ZIP eines Releases im cPanel-Dateimanager entpacken.
- **Sicherung der Orte:** in phpMyAdmin die Tabellen `haltefinder_*` exportieren.
- **PIN vergessen:** Jede angemeldete Person erstellt unter Einstellungen einen Link für eine neue PIN (einen Tag gültig, einmal). Wer ihn öffnet, bekommt das Konto; die betroffene Person sieht in der App, wer ihn erstellt hat, und kann ihn ungültig machen.
- **Person entfernen:** in phpMyAdmin die Zeile in `haltefinder_users` löschen.
- **Neu einrichten:** `config.php` löschen und die Seite sofort neu öffnen; vorhandene Orte bleiben erhalten.

## Aufbau

| Pfad | Inhalt |
| --- | --- |
| `index.html`, `css/style.css`, `icon.svg` | Oberfläche |
| `js/app.js`, `js/search.js`, `js/plan.js` | Bedienung, GPS und Karten; Suche; Streckenplaner |
| `api.php` | Einrichtung, Anmeldung, Einladungen, Orte |
| `data/stops.json` | Standard-Orte: Nummern bis 260 aus dem Original (30.12.2026), ab 261 ergänzt |
| `vendor/` | Leaflet 1.9.4, Leaflet.markercluster 1.5.3 (MIT), Schrift Overpass (OFL) |
| `scripts/`, `.github/workflows/` | Bauen, Hochladen, Tests und Release |

## Suche

1. Orte nach Kategorie filtern.
2. Ist die Fahrtrichtung bekannt: nur Orte, deren Luftlinien-Richtung höchstens 75° davon abweicht.
   Rastplätze mit `oneSided` fallen weg, wenn der Hinweg über 400 m länger ist als der Weg von dort zurück auf der Gegenfahrbahn: Dann liegen sie auf der anderen Seite. Fällt der Routendienst aus, entfällt diese Prüfung.
3. Für die 40 nächsten (Luftlinie) Fahrzeit und Strecke abrufen, die schnellsten anzeigen (3, 5 oder 10).
4. Ohne Routendienst: Sortierung nach Luftlinie.

## Strecke planen

1. Route und Alternativen vom Routendienst holen. Ziele stehen in `PLACES` in `js/plan.js`.
2. Orte an der Route: Rastplätze (`oneSided`) bis 400 m daneben und nur rechts der Fahrbahn, Orte an Ausfahrten bis 3 km und höchstens 10 Minuten Umweg.
3. Favoriten an der Strecke werden bevorzugt (`FAVORITE_BONUS`). Fest eingeplante sind immer dabei, die übrigen Stopps verteilen sich darum.
4. „Nach Fahrzeit“ nimmt so wenige Stopps wie möglich, ohne dass eine Etappe länger wird. „Nach Anzahl“ verteilt genau so viele Stopps.
   Unter allen Kombinationen gewinnt die mit gleichmäßigen Etappen, guter Ausstattung (`PENALTY`) und wenig Umweg.

Die Auswahl auf der Karte (alle Orte, ohne Tankstellen, nur Stopps, nur Strecke) ändert nur die Anzeige und bleibt auf dem Handy gemerkt.

## Spritpreise

Preise für Tank&Rast und „Günstig tanken in der Nähe“ kommen von [Tankerkönig](https://creativecommons.tankerkoenig.de/) (Daten der MTS-K, CC BY 4.0, nur Deutschland).

- Eine angemeldete Person beantragt den kostenlosen Schlüssel unter <https://onboarding.tankerkoenig.de/> und trägt ihn in den Einstellungen der App ein.
  Er steht nur in der Datenbank. **Nie ins Repository schreiben**, das verbieten die Nutzungsbedingungen.
- Erlaubt ist eine Anfrage pro Minute (`FUEL_PAUSE`), und nur, wenn jemand sucht oder plant. Preise gelten 5 Minuten für alle Personen (`FUEL_FRESH`).
- „Günstigste Tankstelle“ im Streckenplaner fragt auf Knopfdruck nacheinander die Umgebung der geplanten Stopps ab (25 km), behält Tankstellen bis 3 km neben der Route und misst den Umweg.
- Ist nur eine Tankstelle fällig, lädt der Server ihren Umkreis mit („Ab … in der Nähe“, 10 km); mehrere bekannte holt er in einer Anfrage ohne Umkreis.
- Die passende Tankstelle findet `matchStation()` über Lage, Himmelsrichtung und Name; die Zuordnung wird nach 30 Tagen erneuert.
- Tankerkönig erhält vom Server den auf etwa 1 km gerundeten Standort oder die Koordinaten des Ortes, keine Angaben zur Person.

## Daten

- Orte sehen, suchen, hinzufügen und ändern geht nur mit Anmeldung. Nach 5 falschen PINs ist die Anmeldung 15 Minuten gesperrt, nach 20 einen Tag.
- Persönliche Einstellungen (Kategorien, Navigations-App, Anzahl, Darstellung, Fahrtrichtung, Kraftstoff) und Favoriten hängen am Benutzer, ohne Anmeldung am Handy. Bearbeiten zwei Geräte denselben Ort, gilt die letzte Fassung.
- Favoriten und Kommentare sehen alle Angemeldeten; abschalten lässt sich das je Person in den Einstellungen.
- „Ort löschen“ gilt für alle und lässt sich in der App nicht zurücknehmen. Ein gelöschter Standard-Ort kommt durch ein Update nicht wieder; der Inhalt steht im PHP-Fehlerprotokoll.
- Ohne Netz zeigt die App die zuletzt geladenen Orte und den letzten Plan. Sie liegen auf dem Handy, bis man sich abmeldet. Kartenkacheln und neue Routen brauchen Netz.
- `sw.js` hält die App-Dateien je Version auf dem Handy. Neue Dateien in `js/` oder `vendor/` gehören dort in die Liste.
- Bei jeder Suche und bei einer Planung ab „Mein Standort“ geht der Standort an `routing.openstreetmap.de` (FOSSGIS, höchstens 1 Anfrage pro Sekunde, keine starke Nutzung).
  Kartenkacheln kommen von `tile.openstreetmap.org`.

### Kategorien

- Tank&Rast: Tankstelle vorhanden, meist auch Essen und WC
- Raststätte mit WC: Essen und WC, keine Tankstelle
- Parkplatz mit WC: nur WC

### Standard-Orte ergänzen

Neue Orte mit fortlaufender Nummer in `data/stops.json` eintragen. Damit vorhandene Installationen sie erhalten, `SCHEMA` in `api.php`
erhöhen und in `upgrade()` die bisher höchste Nummer ergänzen. Das Update übernimmt auch Korrekturen an vorhandenen Orten; von Nutzern Geändertes behält seinen Inhalt.

Orte ab 261 (Gudensberg–Bremerhaven, –Düsseldorf, –Fulda, –Frankfurt, –Bayreuth, –Berchtesgaden und –Großaspach, jeweils mit Rückweg; Ausfahrten der A49), Fahrbahnseiten und Korrekturen am Bestand (12/2026): Daten von [OpenStreetMap-Mitwirkenden](https://www.openstreetmap.org/copyright), ODbL.

## Entwicklung

    npm start      # http://localhost:8080, braucht MySQL auf localhost
    npm test       # Suche und api.php (Node 20+, PHP; Datenbank haltefinder_test, Benutzer und Passwort „test“ auf 127.0.0.1)
