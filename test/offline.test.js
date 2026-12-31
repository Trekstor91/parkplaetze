import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { packPlan, unpackPlan } from '../js/offline.js';

test('sw.js kennt alle Dateien, die die Startseite braucht', () => {
  const files = [...readFileSync('sw.js', 'utf8').match(/const FILES = \[([^\]]+)\]/)[1].matchAll(/'([^']+)'/g)].map(m => m[1]);
  for (const f of files) assert.ok(existsSync(f), f);
  const used = [...readFileSync('index.html', 'utf8').matchAll(/(?:href|src)="([^"#:]+\.\w+)"/g)].map(m => m[1]);
  assert.ok(used.length > 8);
  for (const f of [...used, ...readdirSync('js').map(f => 'js/' + f)]) assert.ok(files.includes(f), f);
});

test('Plan übersteht das Speichern', () => {
  const route = seconds => ({ seconds, meters: 5, via: 'A7', points: [[50, 9], [51, 9]], times: [0, 9.6] });
  const plan = { routes: [route(1), route(2)], index: 1, detours: [new Map(), new Map([['7', 60]])], stops: [{ row: '7' }], from: { lat: 50 }, to: { lat: 51 }, fromName: 'A', toName: 'B', kept: [] };
  const back = unpackPlan(JSON.parse(JSON.stringify(packPlan(plan, { strategy: 'count-1' }))));
  assert.deepEqual([back.index, back.routes.length, back.routes[0].seconds, back.routes[0].times, back.detours[0].get('7'), back.strategy], [0, 1, 2, [0, 10], 60, 'count-1']);
});
