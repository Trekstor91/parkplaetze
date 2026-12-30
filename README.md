# Mein Haltefinder

Rastplätze und Stopps unterwegs finden: Karte, die nächsten 5 Stopps in Fahrtrichtung, eigene Orte.
Nachbau der gleichnamigen Google-Apps-Script-App als statische Web-App – ohne Build, ohne Server-Code, ohne Google-Konto.

## Starten

    npm start      # http://localhost:8080 (braucht Python 3)
    npm test       # Tests der Suchlogik (Node 20+)

Zum Veröffentlichen genügt jeder statische Webspace mit **HTTPS** (sonst geben Browser den Standort nicht frei),
z. B. GitHub Pages: Settings → Pages → „Deploy from a branch“.

## Aufbau

| Pfad | Inhalt |
| --- | --- |
| `index.html`, `css/style.css` | Oberfläche |
| `js/app.js` | Bedienung, GPS, Karten |
| `js/backend.js` | Suche, Speichern, Sichern (ersetzt die Apps-Script-Funktionen) |
| `data/stops.json` | Grundbestand, 254 Orte, Export aus dem Original vom 30.12.2026 |
| `vendor/leaflet` | Leaflet 1.9.4 |

## Suche

1. Orte nach Kategorie filtern.
2. Ist die Fahrtrichtung bekannt: nur Orte, deren Luftlinien-Richtung höchstens 75° davon abweicht.
3. Für die 25 nächsten (Luftlinie) Fahrzeit und Strecke abrufen, die 5 schnellsten anzeigen.
4. Ohne Routendienst: Sortierung nach Luftlinie.

## Daten

- Neue und geänderte Orte liegen im `localStorage` des Browsers, nicht im Repository und nicht in der Google-Tabelle.
  Übertragung auf andere Geräte über „Datei sichern“ / „Datei einlesen“.
- Bei jeder Suche geht der Standort an `routing.openstreetmap.de` (FOSSGIS, höchstens 1 Anfrage pro Sekunde, keine starke Nutzung).
  Kartenkacheln kommen von `tile.openstreetmap.org`.
