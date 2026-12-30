import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CATEGORIES, fetchRoutes, findNextStops } from '../js/search.js';

const stops = JSON.parse(readFileSync(new URL('../data/stops.json', import.meta.url)));
const original = stops.filter(s => s.row <= 260); // Bestand aus der Original-App
const KASSEL = [51.3127, 9.4797];
const offline = async () => { throw new Error('offline'); };
const make = (routes = offline) => ({ findNextStops: (lat, lng, heading, category) => findNextStops(original, { lat, lng, heading, category }, routes) });
const names = r => r.stops.map(s => s.name).sort();
console.warn = () => {};

test('Datenbestand ist vollständig und gültig', () => {
  assert.equal(original.length, 250);
  assert.equal(new Set(stops.map(s => s.row)).size, stops.length);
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
  const r = await fetchRoutes(1, 2, [{ lat: 3, lng: 4 }], null, async u => { url = u; return { ok: true, json: async () => ({ code: 'Ok', durations: [[0, 60]], distances: [[0, 900]] }) }; });
  assert.match(url, /\/2\.00000,1\.00000;4\.00000,3\.00000\?annotations=duration,distance&sources=0$/);
  assert.deepEqual(r, [{ seconds: 60, meters: 900 }]);
});

test('Rastplätze auf der Gegenfahrbahn fallen weg, andere Orte nicht', async () => {
  const here = { lat: 52, lng: 10 };
  const places = ['richtig', 'drüben', 'Autohof'].map((name, i) => ({ row: i, name, category: 'Parkplatz mit WC', lat: 52.1 + i / 100, lng: 10, oneSided: i < 2 }));
  const hin = [5000, 14000, 14000], back = [14000, 5000, 5000];
  const fetchFn = async url => {
    assert.match(url, /driving\/10\.00000,52\.00000;10\.00000,52\.00000;/);
    assert.match(url, /&bearings=0,50;180,50;;;&radiuses=100;100;unlimited;unlimited;unlimited$/);
    const n = [0, 0, 0, 0, 0];
    return { ok: true, json: async () => ({ code: 'Ok', durations: [[0, 0, 60, 90, 95], n, n, n, n], distances: [[0, 0, ...hin], n, ...back.map(b => [0, b, 0, 0, 0])] }) };
  };
  const search = (list, fn) => findNextStops(list, { ...here, heading: 0, category: '', count: 5 }, (a, b, c, h) => fetchRoutes(a, b, c, h, fn));
  const result = await search(places, fetchFn);
  assert.equal(result.sideChecked, true);
  assert.deepEqual(result.stops.map(s => s.name), ['richtig', 'Autohof']);

  // Kein Weg in dieser Richtung: ohne Seitenprüfung weitersuchen und es kenntlich machen
  const noSegment = async url => url.includes('bearings') ? { ok: false, status: 400 }
    : { ok: true, json: async () => ({ code: 'Ok', durations: [[0, 60, 90, 95]], distances: [[0, ...hin]] }) };
  const plain = await search(places, noSegment);
  assert.equal(plain.sideChecked, false);
  assert.equal(plain.stops.length, 3);
});
