import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CATEGORIES, createBackend, fetchRoutes } from '../js/backend.js';

const stops = JSON.parse(readFileSync(new URL('../data/stops.json', import.meta.url)));
const KASSEL = [51.3127, 9.4797];
const memory = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }; };
const offline = async () => { throw new Error('offline'); };
const make = (routes = offline, storage = memory()) => createBackend({ stops, storage, routes });
const place = { name: 'Test', category: 'Tank&Rast', list: '', note: '', lat: 50, lng: 9 };
const names = r => r.stops.map(s => s.name).sort();
console.warn = () => {};

test('Datenbestand ist vollständig und gültig', () => {
  assert.equal(stops.length, 254);
  assert.equal(new Set(stops.map(s => s.row)).size, 254);
  assert.ok(stops.every(s => s.name && CATEGORIES.includes(s.category) && Number.isFinite(s.lat) && Number.isFinite(s.lng)));
});

// Erwartungswerte: Antworten der Original-App vom 30.12.2026
test('Fahrtrichtungskorridor liefert dieselben Orte wie das Original', async () => {
  const b = make(), c = 'Parkplatz ohne WC';
  assert.deepEqual(names(await b.findNextStops(...KASSEL, 210, c)), ['Parkplatz Rohrberg', 'Rastplatz Hundsberg', 'Rastplatz Roterrain']);
  assert.deepEqual(names(await b.findNextStops(...KASSEL, 215, c)), ['Parkplatz Bärenberg', 'Parkplatz Rohrberg', 'Rastplatz Hundsberg', 'Rastplatz Roterrain']);
  const none = await b.findNextStops(...KASSEL, 90, c);
  assert.equal(none.message, 'Keine passenden Stopps im vorausliegenden 75°-Korridor gefunden.');
  assert.deepEqual(names(await b.findNextStops(...KASSEL, 180, 'Alle')),
    ['Aral Edermünde Ost', 'Aral Edermünde West', 'Bürger Kind Rengershausen', 'Mc Donalds Lohfeldener Rüssel']);
});

test('ohne Route: Luftlinie wie im Original', async () => {
  const r = await make().findNextStops(40, -30, null, 'Alle');
  assert.equal(r.stops[0].name, 'Aral Ems-Vechte-West');
  assert.match(r.stops[0].distanceText, /^Luftlinie 3\.134,7 km$/);
  assert.equal(r.stops.length, 5);
});

test('sortiert nach Fahrzeit, Orte ohne Route zuletzt', async () => {
  const b = make(async (_a, _b, p) => p.map((_, i) => (i === 0 ? { seconds: null, meters: null } : { seconds: 6000 - i * 60, meters: 1000 })));
  const r = await b.findNextStops(...KASSEL, 210, 'Parkplatz ohne WC');
  assert.deepEqual(r.stops.map(s => s.routeAvailable), [true, true, false]);
  assert.ok(r.stops[0].durationSeconds < r.stops[1].durationSeconds);
  assert.equal(r.stops[1].durationText, '1 Std. 39 Min.');
});

test('Routenanfrage: Reihenfolge lng,lat und Zuordnung', async () => {
  let url;
  const r = await fetchRoutes(1, 2, [{ lat: 3, lng: 4 }], async u => { url = u; return { ok: true, json: async () => ({ code: 'Ok', durations: [[0, 60]], distances: [[0, 900]] }) }; });
  assert.match(url, /\/2\.00000,1\.00000;4\.00000,3\.00000\?sources=0/);
  assert.deepEqual(r, [{ seconds: 60, meters: 900 }]);
});

test('hinzufügen, ändern, sichern und einlesen', () => {
  const a = make(), b = make();
  a.addManualPlace(place);
  const row = a.getMapStops().at(-1).row;
  assert.equal(a.updateManualPlace(row, { ...place, name: 'Neu' }).updated, true);
  a.updateManualPlace(2, { ...place, name: 'Geändert' });
  assert.equal(a.getMapStops().length, 255);
  const file = a.exportChanges();
  assert.equal(b.importChanges(file), 2);
  assert.equal(b.importChanges(file), 2); // doppelt einlesen erzeugt keine Dubletten
  assert.deepEqual(b.getMapStops(), a.getMapStops());
  assert.equal(b.getMapStops()[0].name, 'Geändert');
});

test('ungültige Eingaben werden abgelehnt', () => {
  const b = make();
  for (const bad of [{ name: ' ' }, { category: 'X' }, { lat: 99 }, { lng: undefined }, { lat: null }]) assert.throws(() => b.addManualPlace({ ...place, ...bad }));
  assert.throws(() => b.updateManualPlace(9999, place));
  assert.throws(() => b.importChanges('{}'));
  assert.throws(() => b.importChanges('x'));
  assert.equal(b.getMapStops().length, 254);
});
