import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CATEGORIES } from '../js/search.js';

const root = new URL('..', import.meta.url).pathname;
const port = 20000 + (process.pid % 20000), url = `http://127.0.0.1:${port}/api.php`;
const id = n => 'neu-' + String(n).padStart(32, '0');
const place = { name: 'Test', category: 'Tank&Rast', list: '', note: 'ä "x" <b>', lat: 50.5, lng: 9 };
let dir, server, cookie = '';

async function post(body, headers = {}) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie, ...headers }, body: JSON.stringify(body) });
  return { status: r.status, data: await r.json(), cookie: r.headers.get('set-cookie') };
}
const get = async () => (await fetch(url, { headers: { Cookie: cookie } })).json();
const setUsers = list => writeFileSync(join(dir, 'config.php'), `<?php return ['users' => [${list}]];`);
const login = (user, pin) => post({ action: 'login', user, pin });

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'haltefinder-'));
  for (const f of ['api.php', 'data']) cpSync(join(root, f), join(dir, f), { recursive: true });
  server = spawn('php', ['-d', 'opcache.enable=0', '-S', `127.0.0.1:${port}`, '-t', dir], { stdio: 'ignore', env: { ...process.env, PHP_CLI_SERVER_WORKERS: '4' }, detached: true });
  for (let i = 0; i < 50; i++) { try { await fetch(url); return; } catch { await new Promise(r => setTimeout(r, 100)); } }
  throw new Error('PHP-Server startet nicht');
});
after(() => { process.kill(-server.pid); rmSync(dir, { recursive: true, force: true }); });

test('ohne config.php: lesen ja, anmelden nein', async () => {
  const d = await get();
  assert.equal(d.stops.length, 254);
  assert.equal(d.user, null);
  assert.equal((await login('', '')).status, 503);
  setUsers("'Anna' => '12'");
  const r = await login('Anna', '12');
  assert.equal(r.status, 500);
  assert.match(r.data.error, /4 bis 12 Ziffern/);
});

test('schreiben nur nach Anmeldung mit Benutzername und PIN', async () => {
  setUsers("'Änna' => '0123', 'Ben' => '4711'");
  assert.equal((await post({ action: 'save', row: id(1), place })).status, 401);
  assert.equal((await login('Änna', '4711')).status, 403);
  assert.equal((await login('Niemand', '4711')).status, 403);
  const forged = await post({ action: 'save', row: id(1), place }, { Cookie: 'haltefinder=' + Buffer.from('ben').toString('hex') + '.99999999999.' + 'a'.repeat(64) });
  assert.equal(forged.status, 401);
  const r = await login(' änna ', '0123');
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { user: 'Änna', settings: null });
  assert.match(r.cookie, /HttpOnly/i);
  assert.match(r.cookie, /SameSite=Strict/i);
  cookie = r.cookie.split(';')[0];
  assert.equal((await get()).user, 'Änna');
});

test('Einstellungen gehören zur Person', async () => {
  const settings = { categories: ['Schnellrestaurants', 'Tank&Rast'], navigation: 'waze', theme: 'dark', count: 10, ahead: false };
  const r = await post({ action: 'settings', settings });
  assert.deepEqual(r.data.settings, { ...settings, categories: ['Tank&Rast', 'Schnellrestaurants'] });
  assert.deepEqual((await get()).settings, r.data.settings);
  assert.equal((await post({ action: 'settings', settings: { categories: ['X'] } })).status, 422);
  assert.equal((await login('ben', '4711')).data.settings, null);
  assert.equal((await post({ action: 'settings', settings }, { Cookie: '' })).status, 401);
});

test('hinzufügen, wiederholen, ändern', async () => {
  assert.equal((await post({ action: 'save', row: id(1), place })).status, 200);
  await post({ action: 'save', row: id(1), place });
  await post({ action: 'save', row: '2', place: { ...place, name: 'Geändert' } });
  const { stops } = await get();
  assert.equal(stops.length, 255);
  assert.deepEqual(stops.find(s => s.row === '2').name, 'Geändert');
  assert.deepEqual(stops.at(-1), { row: id(1), ...place, list: 'Eigene Ergänzungen' });
});

test('gleichzeitiges Speichern verliert nichts', async () => {
  const results = await Promise.all(Array.from({ length: 30 }, (_, i) => post({ action: 'save', row: id(100 + i), place })));
  assert.ok(results.every(r => r.status === 200));
  assert.equal((await get()).stops.length, 285);
});

test('alle Kategorien der Oberfläche gelten, ungültige Eingaben nicht', async () => {
  for (const category of CATEGORIES) assert.equal((await post({ action: 'save', row: id(1), place: { ...place, category } })).status, 200);
  for (const bad of [{ name: ' ' }, { category: 'X' }, { lat: 91 }, { lat: null }, { lng: '9' }]) {
    assert.equal((await post({ action: 'save', row: id(2), place: { ...place, ...bad } })).status, 422);
  }
  for (const row of ['9999', '../x', null, id(1) + '\n']) assert.equal((await post({ action: 'save', row, place })).status, 404);
  assert.equal((await post({ action: 'save', row: id(1), place }, { 'Content-Type': 'text/plain' })).status, 415);
});

test('Datendateien geben beim direkten Aufruf nichts preis', async () => {
  assert.equal(await (await fetch(url.replace('api.php', 'storage/places.php'))).text(), '');
});

test('beschädigter Speicher wird nicht überschrieben', async () => {
  const file = join(dir, 'storage/places.php'), good = readFileSync(file);
  writeFileSync(file, 'kaputt');
  assert.equal((await post({ action: 'save', row: id(3), place })).status, 500);
  assert.equal(readFileSync(file, 'utf8'), 'kaputt');
  writeFileSync(file, good);
  assert.ok(!existsSync(join(dir, 'storage/places.tmp')));
});

test('neue PIN meldet ab, Abmelden löscht das Cookie', async () => {
  assert.match((await post({ action: 'logout' })).cookie, /haltefinder=(deleted)?;/);
  setUsers("'Änna' => '9999', 'Ben' => '4711'");
  assert.equal((await get()).user, null);
});

test('Durchprobieren der PIN wird je Benutzer gebremst', async () => {
  const codes = [];
  for (let i = 0; i < 6; i++) codes.push((await login('Ben', '000' + i)).status);
  assert.ok(codes.includes(429));
  assert.equal(codes.at(-1), 429);
  assert.equal((await login('Ben', '4711')).status, 429);
});
