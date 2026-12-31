import test from 'node:test';
import assert from 'node:assert/strict';
import { PLACES, alternatives, fetchDetours, fetchRoutePlans, googleRoute, legs, placesOnRoute, planStops } from '../js/plan.js';

// Gerade Route nach Norden: 100 Punkte, je 6 Minuten, also 10 Stunden
const route = { seconds: 36000, meters: 1e6, points: [...Array(101).keys()].map(i => [48 + i * 0.05, 10]), times: [...Array(101).keys()].map(i => i * 360) };
const place = (row, minutes, category = 'Tank&Rast', more) => ({ row, name: 'Ort ' + row, category, at: minutes * 60, detour: 0, ...more });
const every10 = [...Array(59).keys()].map(i => place(i + 1, (i + 1) * 10));

test('Rastplätze zählen nur rechts der Fahrbahn, Ausfahrten auf beiden Seiten', () => {
  const at = (row, lng, oneSided, lat = 49) => ({ row, lat, lng, oneSided });
  const found = placesOnRoute([at(1, 10.002, true), at(2, 9.998, true), at(3, 9.99, false), at(4, 10.05, false), at(5, 10.002, true, 48.5), at(6, 10.01, true)], route);
  assert.deepEqual(found.map(p => p.row), [5, 1, 3]);
  assert.ok(Math.abs(found[1].at - 7200) < 1);
  assert.equal(found[1].detour, 0);
  assert.equal(found[2].detour, null);
  assert.deepEqual(placesOnRoute([at(3, 9.99, false)], route, new Map([[3, 700]])), []); // über 10 Minuten Umweg
});

test('Nach Fahrzeit: wenige Stopps, keine Etappe zu lang', () => {
  const { stops, kept } = planStops(every10, 366 * 60, { every: 7200 });
  assert.ok(kept);
  assert.equal(stops.length, 3);
  assert.ok(legs(stops, 366 * 60).every(s => s <= 7200));
  assert.deepEqual(planStops(every10, 7200, { every: 7200 }), { stops: [], kept: true });
});

test('Nach Fahrzeit: ein Stopp mehr, wenn die Orte ungünstig liegen, sonst beste Näherung', () => {
  assert.equal(planStops([place(1, 60), place(2, 125), place(3, 180)], 235 * 60, { every: 7200 }).stops.length, 2);
  const gap = planStops([place(1, 30)], 300 * 60, { every: 7200 });
  assert.equal(gap.kept, false);
  assert.deepEqual(gap.stops.map(p => p.row), [1]);
  assert.deepEqual(planStops([], 300 * 60, { every: 7200 }), { stops: [], kept: false });
});

test('Nach Anzahl: genau so viele Stopps, gleichmäßig verteilt', () => {
  const { stops, kept } = planStops(every10, 360 * 60, { count: 5 });
  assert.ok(kept);
  assert.deepEqual(stops.map(p => p.at / 60), [60, 120, 180, 240, 300]);
  assert.equal(planStops([place(1, 50)], 6000, { count: 2 }).kept, false);
});

test('Ausstattung und Umweg entscheiden bei ähnlicher Lage', () => {
  const pick = places => planStops(places, 200 * 60, { count: 1 }).stops[0].row;
  assert.equal(pick([place(1, 100, 'Parkplatz ohne WC'), place(2, 110)]), 2);
  assert.equal(pick([place(1, 100, 'Tank&Rast', { detour: 540 }), place(2, 105)]), 2);
  assert.equal(pick([place(1, 100, 'Parkplatz mit WC'), place(2, 180)]), 1);
});

test('Favoriten gewinnen bei ähnlicher Lage, aber nicht um jeden Preis', () => {
  const pick = places => planStops(places, 200 * 60, { count: 1 }).stops[0].row;
  assert.equal(pick([place(1, 100), place(2, 110, 'Parkplatz mit WC', { favorite: true })]), 2);
  assert.equal(pick([place(1, 100), place(2, 180, 'Tank&Rast', { favorite: true })]), 1);
});

test('Fest eingeplante Orte sind immer dabei, der Rest verteilt sich darum', () => {
  const fix = (...rows) => every10.map(p => ({ ...p, fixed: rows.includes(p.row) }));
  const rows = (places, minutes, strategy) => { const r = planStops(places, minutes * 60, strategy); return [r.kept, ...r.stops.map(p => p.row)]; };
  assert.deepEqual(rows(fix(5), 360, { count: 1 }), [true, 5]);
  assert.deepEqual(rows(fix(5, 6, 30), 360, { count: 2 }), [true, 5, 6, 30]); // mehr feste Orte als gewünschte Stopps
  assert.deepEqual(rows(fix(9), 100, { every: 7200 }), [true, 9]); // auch ohne nötige Pause
  for (const strategy of [{ count: 3 }, { count: 5 }, { every: 7200 }]) {
    const { stops, kept } = planStops(fix(4, 25), 360 * 60, strategy);
    assert.ok(kept && [4, 25].every(r => stops.some(p => p.row === r)), JSON.stringify(strategy));
    if (strategy.every) assert.ok(legs(stops, 360 * 60).every(s => s <= 7200));
    else assert.equal(stops.length, strategy.count);
  }
  const same = [place(1, 60, 'Tank&Rast', { fixed: true }), place(2, 60, 'Tank&Rast', { fixed: true })];
  assert.deepEqual(rows(same, 120, { count: 1 }), [true, 1, 2]);
  assert.deepEqual(rows([place(1, 30, 'Tank&Rast', { fixed: true })], 600, { every: 7200 }), [false, 1]);
});

test('Alternativen liegen zwischen den Nachbarn und halten die Fahrzeit ein', () => {
  const total = 240 * 60, stops = [place(12, 120)];
  assert.deepEqual(alternatives(every10, stops, 0, total, { every: 7200 }), []);
  const free = alternatives(every10, stops, 0, total, { count: 1 });
  assert.equal(free.length, 3);
  assert.ok(free.every(p => p.row !== 12 && Math.abs(p.at - 7200) <= 1500));
});

test('Alternativen: Favoriten des Abschnitts stehen oben, auch weit entfernte', () => {
  const total = 360 * 60, stops = [place(12, 120), place(24, 240)], mark = (...rows) => every10.filter(p => rows.includes(p.row));
  const rows = favorites => alternatives(every10, stops, 0, total, { every: 7200 }, favorites).map(p => p.row);
  assert.deepEqual(rows(mark(2, 11, 12, 20, 24, 30)), [11, 20, 2]); // ohne den Stopp selbst und ohne andere Abschnitte
  const free = alternatives(every10, stops, 0, total, { count: 2 }, mark(11)).map(p => p.row);
  assert.equal(free[0], 11);
  assert.equal(free.length, 4);
  assert.equal(new Set(free).size, 4);
});

test('Routen und Umwege werden richtig gelesen', async () => {
  const urls = [];
  const reply = json => async url => { urls.push(url); return { ok: true, json: async () => json }; };
  const [r] = await fetchRoutePlans(PLACES.Gudensberg, PLACES.Fulda, null, reply({ code: 'Ok', routes: [{ distance: 30000, duration: 110, geometry: '_p~iF~ps|U_ulLnnqC_mqNvxq`@',
    legs: [{ annotation: { duration: [40, 60] }, steps: [{ ref: 'A 7; E 45', distance: 20000 }, { ref: 'B 3', distance: 10000 }] }] }] }));
  assert.deepEqual(r.points, [[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]);
  assert.deepEqual(r.times.map(Math.round), [0, 44, 110]);
  assert.deepEqual(r.roads, ['A7']);
  assert.match(urls[0], /9\.36690,51\.17680;9\.67520,50\.55580/);
  const detours = await fetchDetours(PLACES.Gudensberg, PLACES.Fulda, [{ row: 7, lat: 51, lng: 9, meters: 5 }, { row: 8, oneSided: true }], { seconds: 100 },
    reply({ code: 'Ok', durations: [[0, 100, 60], [100, 0, 50], [60, 70, 0]] }));
  assert.deepEqual([...detours], [[7, 30]]);
});

test('Google Maps bekommt alle Stopps', () => {
  const url = new URL(googleRoute(null, PLACES.Fulda, [{ lat: 51, lng: 9 }, { lat: 50.5, lng: 9.5 }]));
  assert.equal(url.searchParams.get('waypoints'), '51,9|50.5,9.5');
  assert.equal(url.searchParams.has('origin'), false);
});

test('Ankunftszeiten mit Pausen, gerundet und mit Tag', async () => {
  const { arrivals, planText, whenText } = await import('../js/plan.js');
  const start = new Date(2026, 5, 5, 23, 0).getTime(), times = arrivals([1800, 3600, 600], start, 1200);
  assert.deepEqual(times.map(t => (t - start) / 60000), [30, 110, 140]);
  assert.deepEqual(times.map(t => whenText(t, start)), ['gegen 23:30 Uhr', 'morgen gegen 00:50 Uhr', 'morgen gegen 01:20 Uhr']);
  assert.equal(whenText(new Date(2026, 5, 7, 8, 2).getTime(), start), 'Sonntag gegen 08:00 Uhr');
  assert.equal(planText('A', 'B', [{ name: 'X', note: 'A7' }, { name: 'Y' }], times, start),
    'Von A nach B\n1. X (A7), gegen 23:30 Uhr\n2. Y, morgen gegen 00:50 Uhr\nAnkunft morgen gegen 01:20 Uhr');
  assert.match(planText('', 'B', [], [start], start), /^Fahrt nach B\n/);
});
