import { test } from 'node:test';
import assert from 'node:assert/strict';
import { placesOnRoute } from '../js/plan.js';
import { politeFetch } from '../js/search.js';

test('Streckensuche findet auf langen Routen dieselben Orte wie auf kurzen Stücken', () => {
  // Zickzack nach Süden, dazu Orte in wechselndem Abstand
  const points = Array.from({ length: 1000 }, (_, i) => [54 - i * 0.006, 9 + Math.sin(i / 7) * 0.3]), times = points.map((_, i) => i * 20);
  const places = Array.from({ length: 300 }, (_, i) => ({ row: String(i), lat: 54.05 - i * 0.0205, lng: 9 + Math.sin(i * 1.7) * 0.35, oneSided: i % 3 === 0 }));
  const all = placesOnRoute(places, { points, times }).map(p => [p.row, p.at.toFixed(3)]);
  // Vergleich: jedes Stück einzeln, das nächste Stück gewinnt
  const best = new Map();
  for (let i = 1; i < points.length; i++) {
    for (const p of placesOnRoute(places.map(p => ({ ...p, side: p.oneSided, oneSided: false })), { points: points.slice(i - 1, i + 1), times: times.slice(i - 1, i + 1) })) {
      if (!(best.get(p.row)?.meters <= p.meters)) best.set(p.row, p);
    }
  }
  const open = all.filter(([row]) => row % 3), expected = [...best.values()].filter(p => !p.side).sort((a, b) => a.at - b.at).map(p => [p.row, p.at.toFixed(3)]);
  assert.ok(expected.length > 50);
  assert.deepEqual(open, expected);
});

test('Routendienst: höchstens eine Anfrage pro Sekunde, die erste sofort', async () => {
  const real = globalThis.fetch, at = [];
  globalThis.fetch = async () => { at.push(Date.now()); };
  try {
    const start = Date.now();
    await Promise.all([politeFetch('a'), politeFetch('b')]);
    assert.ok(at[0] - start < 200);
    assert.ok(at[1] - at[0] >= 990);
  } finally { globalThis.fetch = real; }
});
