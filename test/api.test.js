import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CATEGORIES } from '../js/search.js';

const root = new URL('..', import.meta.url).pathname;
const port = 20000 + (process.pid % 20000), url = `http://127.0.0.1:${port}/api.php`;
const id = n => 'neu-' + String(n).padStart(32, '0');
const place = { name: 'Test', category: 'Tank&Rast', list: '', note: 'ä "x" <b>', lat: 50.5, lng: 9 };
// Braucht eine Testdatenbank auf 127.0.0.1, siehe README. Ihre haltefinder_-Tabellen werden gelöscht!
const db = { database: process.env.TEST_DB || 'haltefinder_test', user: process.env.TEST_DB_USER || 'test', password: process.env.TEST_DB_PASSWORD || 'test' };
const first = { name: 'Änna', pin: '0123' };
const seed = JSON.parse(readFileSync(join(root, 'data/stops.json')));
let dir, server, cookie = '';

// Nachgestellter Tankerkönig: merkt sich die Anfragen, antwortet mit fuelAnswer
const fuelCalls = [];
let fuelAnswer = () => ({ ok: false, message: 'nicht vorbereitet' });
const fuelServer = createServer((q, r) => {
  const u = new URL(q.url, 'http://x'), call = { method: u.pathname.slice(1), ...Object.fromEntries(u.searchParams) };
  fuelCalls.push(call);
  r.end(JSON.stringify(fuelAnswer(call)));
});

async function post(body, headers = {}) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie, ...headers }, body: JSON.stringify(body) });
  return { status: r.status, data: await r.json(), cookie: r.headers.get('set-cookie') };
}
const get = async () => (await fetch(url, { headers: { Cookie: cookie } })).json();
const login = (user, pin) => post({ action: 'login', user, pin });

const sql = code => execFileSync('php', ['-r', `$db = new PDO('mysql:host=127.0.0.1;dbname=${db.database}', '${db.user}', '${db.password}', [PDO::ATTR_ERRMODE => 2]); ${code}`]).toString();

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'haltefinder-'));
  cpSync(join(root, 'data'), join(dir, 'data'), { recursive: true });
  const php = readFileSync(join(root, 'api.php'), 'utf8'), host = "const SETUP_HOST = 'localhost';";
  assert.ok(php.includes(host));
  const fuel = "const FUEL_API = 'https://creativecommons.tankerkoenig.de/json/';";
  assert.ok(php.includes(fuel));
  await new Promise(r => fuelServer.listen(0, '127.0.0.1', r));
  writeFileSync(join(dir, 'api.php'), php.replace(host, "const SETUP_HOST = '127.0.0.1';").replace(fuel, `const FUEL_API = 'http://127.0.0.1:${fuelServer.address().port}/';`));
  sql(`foreach (['users', 'places', 'logins', 'invites', 'schema', 'fuel', 'stations', 'favorites', 'resets'] as $t) $db->exec("DROP TABLE IF EXISTS haltefinder_$t");`);
  server = spawn('php', ['-d', 'opcache.enable=0', '-S', `127.0.0.1:${port}`, '-t', dir], { stdio: 'ignore', env: { ...process.env, PHP_CLI_SERVER_WORKERS: '4' }, detached: true });
  for (let i = 0; i < 50; i++) { try { await fetch(url); return; } catch { await new Promise(r => setTimeout(r, 100)); } }
  throw new Error('PHP-Server startet nicht');
});
after(() => { process.kill(-server.pid); fuelServer.close(); fuelServer.closeAllConnections(); rmSync(dir, { recursive: true, force: true }); });

test('vor der Einrichtung geht nur die Einrichtung', async () => {
  assert.deepEqual(await get(), { setup: true });
  assert.equal((await login('Änna', '0123')).status, 503);
  assert.equal((await post({ action: 'setup', ...db, password: 'falsch', ...first })).status, 503);
  assert.equal((await post({ action: 'setup', ...db, database: 'x;host=evil', ...first })).status, 422);
  assert.equal((await post({ action: 'setup', ...db, ...first, pin: '12' })).status, 422);
  assert.ok(!existsSync(join(dir, 'config.php')));
});

test('von gleichzeitigen Einrichtungen gewinnt eine; danach ist sie gesperrt', async () => {
  const results = await Promise.all([1, 2, 3].map(() => post({ action: 'setup', ...db, ...first })));
  const won = results.filter(r => r.status === 200);
  assert.equal(won.length, 1);
  assert.deepEqual(won[0].data, { user: 'Änna', settings: null });
  assert.match(won[0].cookie, /HttpOnly/i);
  assert.match(won[0].cookie, /SameSite=Strict/i);
  cookie = won[0].cookie.split(';')[0];
  assert.equal((await post({ action: 'setup', ...db, ...first })).status, 409);
  assert.equal(await (await fetch(url.replace('api.php', 'config.php'))).text(), '');
});

test('Grundbestand liegt unverändert in der Datenbank', async () => {
  const { stops, user } = await get();
  assert.equal(user, 'Änna');
  assert.deepEqual(stops, seed.map(({ url: _, row, ...s }) => ({ ...s, row: String(row) })));
});

test('schreiben nur nach Anmeldung', async () => {
  const anonymous = { Cookie: '' };
  assert.deepEqual(await fetch(url).then(r => r.json()), { user: null, settings: null }); // keine Orte ohne Anmeldung
  for (const action of ['save', 'settings', 'invite', 'pin', 'favorite', 'delete', 'reset-link', 'reset-cancel', 'fuel', 'fuel-near', 'fuel-key']) assert.equal((await post({ action, pin: '1111' }, anonymous)).status, 401);
  const forged = { Cookie: 'haltefinder=' + Buffer.from('änna').toString('hex') + '.99999999999.' + 'a'.repeat(64) };
  assert.equal((await post({ action: 'save', row: id(1), place }, forged)).status, 401);
  assert.equal((await login('Änna', '9999')).status, 403);
  assert.equal((await login('anna', '0123')).status, 403);
  assert.equal((await login(' änna ', '0123')).status, 200);
});

test('jeder kann einladen; ein Link gilt für genau eine Person', async () => {
  const { token } = (await post({ action: 'invite' })).data;
  assert.equal((await post({ action: 'join', token, name: 'ÄNNA', pin: '4711' }, { Cookie: '' })).status, 409);
  const joined = await Promise.all(['Ben', 'Cem'].map(name => post({ action: 'join', token, name, pin: '4711' }, { Cookie: '' })));
  assert.deepEqual(joined.map(r => r.status).sort(), [200, 410]);
  const guest = joined.find(r => r.status === 200);
  const second = await post({ action: 'invite' }, { Cookie: guest.cookie.split(';')[0] });
  assert.equal((await post({ action: 'join', token: second.data.token, name: 'Dora', pin: '4711' }, { Cookie: '' })).status, 200);
  assert.equal((await post({ action: 'join', token: 'x', name: 'Eva', pin: '4711' }, { Cookie: '' })).status, 410);
});

test('Einstellungen gehören zur Person', async () => {
  const settings = { categories: ['Schnellrestaurants', 'Tank&Rast'], navigation: 'waze', theme: 'dark', count: 10, ahead: false, share: true, fuel: 'diesel' };
  const r = await post({ action: 'settings', settings });
  assert.deepEqual(r.data.settings, { ...settings, categories: ['Tank&Rast', 'Schnellrestaurants'] });
  assert.deepEqual((await get()).settings, r.data.settings);
  assert.equal((await post({ action: 'settings', settings: { categories: ['X'] } })).status, 422);
  assert.equal((await login('dora', '4711')).data.settings, null);
  assert.equal((await post({ action: 'settings', settings }, { Cookie: '' })).status, 401);
});

test('hinzufügen, wiederholen, ändern', async () => {
  assert.equal((await post({ action: 'save', row: id(1), place })).status, 200);
  await post({ action: 'save', row: id(1), place: { ...place, oneSided: true } });
  await post({ action: 'save', row: '2', place: { ...place, name: 'Geändert' } });
  const { stops } = await get();
  assert.equal(stops.length, seed.length + 1);
  assert.deepEqual(stops.find(s => s.row === '2').name, 'Geändert');
  assert.deepEqual(stops.at(-1), { row: id(1), ...place, oneSided: true, list: 'Eigene Ergänzungen' });
  assert.equal(stops[0].row, '2');
});

test('Favoriten gehören zur Person und überstehen Wiederholungen', async () => {
  const mark = (row, on, headers) => post({ action: 'favorite', row, on }, headers);
  assert.deepEqual((await get()).favorites, []);
  await mark(id(1), true);
  await mark('3', true);
  assert.deepEqual((await mark('3', true)).data, { notes: {}, shared: [], favorites: ['3', id(1)] });
  assert.equal((await mark('9999', true)).status, 404);
  assert.equal((await mark(null, true)).status, 404);
  assert.deepEqual((await get()).favorites, ['3', id(1)]);
  const dora = { Cookie: (await login('Dora', '4711')).cookie.split(';')[0] };
  assert.deepEqual((await mark('6', true, dora)).data.favorites, ['6']);
  assert.deepEqual((await mark('3', false)).data.favorites, [id(1)]);
  await mark(id(1), false);
  assert.deepEqual((await get()).favorites, []);
});

test('Favoriten anderer mit Kommentar; wer nicht teilen will, bleibt unsichtbar', async () => {
  const dora = { Cookie: (await login('Dora', '4711')).cookie.split(';')[0] };
  const theirs = async () => (await get()).shared;
  assert.deepEqual(await theirs(), [{ row: '6', user: 'Dora', note: '' }]);
  const r = await post({ action: 'favorite', row: '6', on: true, note: ' Toller <b>Spielplatz ' + 'x'.repeat(400) }, dora);
  assert.equal(r.data.notes['6'].length, 300);
  await post({ action: 'favorite', row: '6', on: true, note: 'Spielplatz' }, dora);
  assert.deepEqual((await post({ action: 'favorite', row: '6', on: true }, dora)).data.notes, { 6: 'Spielplatz' }); // ohne note bleibt er
  assert.deepEqual(await theirs(), [{ row: '6', user: 'Dora', note: 'Spielplatz' }]);
  await post({ action: 'settings', settings: { categories: ['Tank&Rast'], share: false } }, dora);
  assert.deepEqual(await theirs(), []);
  await post({ action: 'settings', settings: { categories: ['Tank&Rast'] } }, dora);
  await post({ action: 'favorite', row: '6', on: false }, dora);
  assert.deepEqual(await theirs(), []);
});

test('löschen: für alle weg, samt Favoriten, und kommt nicht zurück', async () => {
  const row = id(77);
  await post({ action: 'save', row, place });
  await post({ action: 'favorite', row, on: true });
  assert.deepEqual((await post({ action: 'delete', row })).data, { deleted: row });
  const after = await get();
  assert.ok(!after.stops.some(s => s.row === row) && !after.favorites.includes(row));
  assert.equal((await post({ action: 'delete', row })).status, 404);
  assert.equal((await post({ action: 'delete', row: ['1'] })).status, 404);
});

test('PIN vergessen: Link gilt einmal, die Person sieht ihn und kann ablehnen', async () => {
  const { people } = await get();
  assert.ok(people.includes('Dora') && !people.includes('Änna'));
  const old = (await login('Dora', '4711')).cookie.split(';')[0], dora = () => fetch(url, { headers: { Cookie: old } }).then(r => r.json());
  const link = async () => (await post({ action: 'reset-link', user: 'dora' })).data.token;
  const reset = (token, pin) => post({ action: 'reset', token, pin }, { Cookie: '' });
  assert.equal((await post({ action: 'reset-link', user: 'Änna' })).status, 422);
  assert.equal((await post({ action: 'reset-link', user: 'Niemand' })).status, 404);
  assert.equal((await reset('', '1234')).status, 410);
  const refused = await link();
  assert.equal((await dora()).reset.by, 'Änna');
  assert.deepEqual((await post({ action: 'reset-cancel' }, { Cookie: old })).data, { reset: null });
  assert.equal((await reset(refused, '1234')).status, 410);
  const first = await link(), token = await link();
  assert.equal((await reset(first, '1234')).status, 410); // der neuere ersetzt den älteren
  assert.equal((await reset(token, '12')).status, 422); // verbraucht den Link nicht
  const both = await Promise.all([reset(token, '4711'), reset(token, '4711')]);
  assert.deepEqual(both.map(r => r.status).sort(), [200, 410]);
  assert.equal(both.find(r => r.status === 200).data.user, 'Dora');
  assert.equal((await dora()).user, null); // alte Anmeldungen gelten nicht mehr
  assert.equal((await login('Dora', '4711')).status, 200);
  const late = await link();
  sql(`$db->exec('UPDATE haltefinder_resets SET expires = 1');`);
  assert.equal((await reset(late, '1234')).status, 410);
});

test('gleichzeitiges Speichern verliert nichts', async () => {
  const results = await Promise.all(Array.from({ length: 30 }, (_, i) => post({ action: 'save', row: id(100 + i), place })));
  assert.ok(results.every(r => r.status === 200));
  assert.equal((await get()).stops.length, seed.length + 31);
});

test('alle Kategorien der Oberfläche gelten, ungültige Eingaben nicht', async () => {
  for (const category of CATEGORIES) assert.equal((await post({ action: 'save', row: id(1), place: { ...place, category } })).status, 200);
  for (const bad of [{ name: ' ' }, { category: 'X' }, { lat: 91 }, { lat: null }, { lng: '9' }]) {
    assert.equal((await post({ action: 'save', row: id(2), place: { ...place, ...bad } })).status, 422);
  }
  for (const row of ['9999', '../x', null, id(1) + '\n']) assert.equal((await post({ action: 'save', row, place })).status, 404);
  assert.equal((await post({ action: 'save', row: id(1), place }, { 'Content-Type': 'text/plain' })).status, 415);
});

test('Update von Version 1: neue Orte kommen einmal dazu, Geändertes und Anmeldung bleiben', async () => {
  const before = (await get()).stops;
  sql(`$db->exec('DROP TABLE haltefinder_schema'); $db->exec('ALTER TABLE haltefinder_users DROP COLUMN session'); $db->exec('ALTER TABLE haltefinder_places DROP COLUMN one_sided');
    $db->exec("UPDATE haltefinder_places SET name = 'Eni Tankstelle' WHERE id = '158'"); $db->exec("UPDATE haltefinder_places SET category = 'Raststätte mit WC' WHERE id = '12'");
    $db->exec('DELETE FROM haltefinder_places WHERE id BETWEEN 261 AND 9999 AND id NOT LIKE "neu%"');`);
  const loads = await Promise.all([1, 2, 3, 4].map(get));
  for (const d of loads) {
    assert.equal(d.user, 'Änna');
    assert.equal(d.stops.length, before.length);
    assert.equal(d.stops.find(s => s.row === '2').name, 'Geändert');
    for (const s of seed.filter(s => s.row !== 2)) {
      const { name, category, oneSided } = d.stops.find(x => x.row === String(s.row));
      assert.deepEqual({ name, category, oneSided }, { name: s.name, category: s.category, oneSided: s.oneSided });
    }
  }
  sql(`$db->exec("DELETE FROM haltefinder_places WHERE id = '261'");`);
  assert.equal((await get()).stops.length, before.length - 1); // Gelöschtes kommt nicht zurück
});

test('Update von Version 2: Rückfahrt kommt dazu, Gelöschtes bleibt gelöscht', async () => {
  const before = (await get()).stops.length;
  sql(`$db->exec('UPDATE haltefinder_schema SET version = 2'); $db->exec('ALTER TABLE haltefinder_places DROP COLUMN one_sided');
    $db->exec("DELETE FROM haltefinder_places WHERE id IN ('273', '282')");`);
  const { stops } = await get();
  assert.equal(stops.length, before);
  assert.equal(stops.find(s => s.row === '273').oneSided, true);
  assert.equal(stops.find(s => s.row === '261'), undefined);
});

test('Update von Version 3: Dubletten verschwinden, geänderte bleiben', async () => {
  const before = (await get()).stops.length;
  sql(`$db->exec('UPDATE haltefinder_schema SET version = 3');
    $db->exec("INSERT INTO haltefinder_places (id, name, category, list, note, lat, lng, changed_by) VALUES
      ('196', 'A', 'Parkplatz mit WC', '', '', 53, 7, NULL), ('197', 'B', 'Parkplatz mit WC', '', '', 53, 7, 'Änna'), ('171', 'C', 'Parkplatz ohne WC', '', '', 53, 7, 'Änna')");`);
  const { stops } = await get();
  assert.equal(stops.length, before + 1);
  assert.equal(stops.find(s => s.row === '197').name, 'B');
  sql(`$db->exec("DELETE FROM haltefinder_places WHERE id = '197'");`);
});

test('Update von Version 5 bis 12: neue Strecken kommen dazu, eigene Orte bleiben', async () => {
  const before = (await get()).stops;
  for (const [version, first] of [[5, 283], [6, 357], [8, 510], [9, 614], [10, 645], [11, 645], [12, 645]]) {
    sql(`$db->exec('UPDATE haltefinder_schema SET version = ${version}'); $db->exec('DELETE FROM haltefinder_places WHERE id BETWEEN ${first} AND 9999 AND id NOT LIKE "neu%"');`);
    assert.equal((await get()).stops.length, before.length);
  }
});

test('Einstellungen von vor den Spritpreisen gelten weiter, mit Super E5', async () => {
  sql(`$db->exec("UPDATE haltefinder_users SET settings = '{\\"categories\\":[\\"Tank&Rast\\"],\\"count\\":3}' WHERE id = 'änna'");`);
  assert.deepEqual((await get()).settings, { categories: ['Tank&Rast'], count: 3, fuel: 'e5', share: true });
});

test('Spritpreise: eine Anfrage je Minute, Zwischenspeicher, richtige Seite, Schlüssel bleibt geheim', async () => {
  const key = 'abcdef01-2345-6789-abcd-ef0123456789', station = n => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
  const later = seconds => sql(`$db->exec("UPDATE haltefinder_fuel SET at = at - ${seconds} WHERE id <> 'key'");`);
  const save = (n, name, lat, oneSided) => post({ action: 'save', row: id(n), place: { ...place, name, lat, lng: 9, oneSided } });
  const at = (n, name, lat, more = {}) => ({ id: station(n), name, brand: 'ARAL', street: 'BAB A7', houseNumber: '', place: 'X', lat, lng: 9, e5: 1.859, e10: 1.799, diesel: 1.709, isOpen: true, ...more });
  await save(501, 'Muster Ost', 50.0, true);
  await save(502, 'Leere Rast', 50.05, true);
  await save(504, 'Zweite Rast', 50.15, true);
  await save(503, 'Weit weg', 45, true);
  const ask = rows => post({ action: 'fuel', rows });
  assert.deepEqual((await ask([id(501)])).data, { prices: {}, wait: 0 }); // ohne Schlüssel
  assert.equal((await post({ action: 'fuel-near', lat: 50, lng: 9 })).status, 409);
  assert.equal((await post({ action: 'fuel-key', key: 'quatsch' })).status, 422);
  assert.equal(fuelCalls.length, 0);
  fuelAnswer = () => ({ ok: false, message: 'Key existiert nicht oder ist deaktiviert' });
  assert.match((await post({ action: 'fuel-key', key })).data.error, /Key existiert nicht/);
  assert.equal((await get()).fuel, false);
  assert.equal((await post({ action: 'fuel-key', key })).status, 429);
  later(61);
  fuelAnswer = () => ({ ok: true, stations: [] });
  assert.deepEqual((await post({ action: 'fuel-key', key })).data, { fuel: true });
  const state = await get();
  assert.equal(state.fuel, true);
  assert.ok(!JSON.stringify(state).includes(key));

  fuelCalls.length = 0;
  const waiting = (await ask([id(501)])).data;
  assert.deepEqual(waiting.prices, {});
  assert.ok(waiting.wait > 50 && waiting.wait <= 60, String(waiting.wait));
  assert.equal(fuelCalls.length, 0);
  later(61);
  // „Muster West“ liegt am Ort, gehört aber zur Gegenseite; „Muster Ost“ ist mit falschen Koordinaten gemeldet
  fuelAnswer = () => ({ ok: true, stations: [at(1, 'Muster West', 50.0, { e5: 9 }), at(2, 'Muster Ost', 50.01, { diesel: false }), at(4, 'Zweite Rast', 50.15, { e5: 1.5 }), at(5, 'Dorf', 50.05, { e5: 1.7, lng: 9.02 }), at(6, 'Dorf zu', 50.05, { e5: 1.1, lng: 9.02, isOpen: false }), { id: 'kaputt' }] });
  const both = await Promise.all([1, 2, 3, 4].map(() => ask([id(501), id(502), '1'])));
  assert.equal(fuelCalls.length, 1); // gleichzeitig, trotzdem eine Anfrage
  assert.equal((await post({ action: 'fuel-near', lat: 50, lng: 9 })).data.stations.length, 5); // dieselbe Antwort dient auch der Umkreissuche
  assert.equal(fuelCalls.length, 1);
  assert.equal(fuelCalls[0].method, 'list.php');
  assert.ok(both.every(r => r.status === 200));
  const { prices, wait } = (await ask([id(501), id(502)])).data;
  assert.equal(wait, 0);
  assert.equal(prices[id(502)], null);
  assert.ok(Math.abs(prices[id(501)].at - Date.now() / 1000) < 30);
  assert.deepEqual({ ...prices[id(501)], at: 0 }, { open: true, e5: 1.859, e10: 1.799, diesel: null, station: 'ARAL, Muster Ost', at: 0, near: { e5: 1.7, e10: 1.799, diesel: 1.709 } }); // 1,50 liegt über 10 km weg, 1,10 ist zu
  assert.equal(fuelCalls.length, 1);

  later(301); // zwei Preise veraltet, Tankstellen bekannt: eine Anfrage ohne Umkreis
  fuelAnswer = () => ({ ok: true, prices: { [station(2)]: { status: 'open', e5: 1.9 }, [station(4)]: { status: 'open', e5: 1.8 } } });
  const two = (await ask([id(501), id(504)])).data.prices;
  assert.deepEqual([two[id(501)].e5, two[id(504)].e5, two[id(501)].near], [1.9, 1.8, null]);
  assert.deepEqual([fuelCalls.at(-1).method, fuelCalls.at(-1).ids], ['prices.php', station(2) + ',' + station(4)]);
  later(301); // nur eine: der Umkreis kommt gleich mit
  fuelAnswer = () => ({ ok: true, stations: [at(2, 'Muster Ost', 50.01, { isOpen: false }), at(5, 'Dorf', 50.05, { e5: 1.7 })] });
  const one = (await ask([id(501), id(502)])).data.prices[id(501)];
  assert.deepEqual([one.open, one.near.e5, fuelCalls.at(-1).method], [false, 1.7, 'list.php']);
  later(301);
  fuelAnswer = () => ({ ok: false, message: 'überlastet' });
  const failed = await ask([id(501)]);
  assert.equal(failed.status, 200);
  assert.match(failed.data.error, /überlastet/);
  assert.equal(failed.data.wait, 0);

  later(61);
  fuelAnswer = () => ({ ok: true, stations: [at(2, 'Muster Ost', 50.001)] });
  const near = (await post({ action: 'fuel-near', lat: 50.001234, lng: 9.001234 })).data;
  assert.equal(near.stations.length, 1);
  assert.equal(near.stations[0].diesel, 1.709);
  assert.deepEqual([fuelCalls.at(-1).lat, fuelCalls.at(-1).lng, fuelCalls.at(-1).rad], ['50', '9', '25']); // Standort gerundet
  const count = fuelCalls.length;
  assert.equal((await post({ action: 'fuel-near', lat: 50.002, lng: 9.002 })).data.stations.length, 1); // aus dem Zwischenspeicher
  assert.equal((await post({ action: 'fuel-near', lat: 52, lng: 9 })).data.stations, null);
  assert.equal((await post({ action: 'fuel-near', lat: 'x', lng: 9 })).status, 422);
  assert.equal(fuelCalls.length, count);
  assert.deepEqual((await post({ action: 'fuel-key', key: '' })).data, { fuel: false });
  assert.equal((await get()).fuel, false);
});

test('Anmeldung verlängert sich; überall abmelden trifft nur die eigene Person', async () => {
  const fresh = await fetch(url, { headers: { Cookie: cookie } });
  assert.equal(fresh.headers.get('set-cookie'), null); // höchstens einmal täglich
  const old = sql(`$c = require '${join(dir, 'config.php')}'; $u = $db->query("SELECT * FROM haltefinder_users WHERE id = 'änna'")->fetch();
    $t = time() + 1000; echo 'haltefinder=' . bin2hex($u['id']) . ".$t." . hash_hmac('sha256', "{$u['id']}|{$u['pin_hash']}|$t", $c['secret']);`);
  const renewed = await fetch(url, { headers: { Cookie: old } });
  assert.equal((await renewed.json()).user, 'Änna');
  assert.match(renewed.headers.get('set-cookie'), /Max-Age=34560000/i);
  const dora = (await login('Dora', '4711')).cookie.split(';')[0];
  assert.equal((await post({ action: 'logout-all' })).status, 200);
  assert.equal((await get()).user, null);
  assert.equal((await post({ action: 'invite' }, { Cookie: old })).status, 401);
  assert.equal((await post({ action: 'invite' }, { Cookie: dora })).status, 200);
  cookie = (await login('Änna', '0123')).cookie.split(';')[0];
  assert.equal((await get()).user, 'Änna');
});

test('neue PIN meldet andere Handys ab, Abmelden löscht das Cookie', async () => {
  const other = cookie;
  const r = await post({ action: 'pin', pin: '555555' });
  cookie = r.cookie.split(';')[0];
  assert.equal((await get()).user, 'Änna');
  assert.equal((await post({ action: 'invite' }, { Cookie: other })).status, 401);
  assert.equal((await post({ action: 'pin', pin: 'abcd' })).status, 422);
  assert.match((await post({ action: 'logout' })).cookie, /haltefinder=(deleted)?;/);
});

test('Durchprobieren der PIN wird je Benutzer gebremst', async () => {
  const codes = [];
  for (let i = 0; i < 6; i++) codes.push((await login('Dora', '000' + i)).status);
  assert.equal(codes[0], 403);
  assert.equal(codes.at(-1), 429);
  assert.equal((await login('Dora', '4711')).status, 429);
});

test('Orte kommen nur, wenn das Handy sie noch nicht kennt', async () => {
  const load = async (query, headers = {}) => { const r = await fetch(url + query, { headers: { Cookie: cookie, ...headers } }); return { data: await r.json(), encoding: r.headers.get('content-encoding') }; };
  const { data, encoding } = await load('', { 'Accept-Encoding': 'gzip' });
  assert.equal(encoding, 'gzip');
  assert.equal((await load('', { 'Accept-Encoding': 'identity' })).encoding, null);
  assert.match(data.version, /^[0-9a-f]{16}$/);
  const { stops, ...rest } = data;
  assert.deepEqual((await load('?stops=' + data.version)).data, rest);
  assert.ok((await load('?stops[]=x')).data.stops.length);
  await post({ action: 'save', row: id(88), place });
  const next = (await load('?stops=' + data.version)).data;
  assert.equal(next.stops.length, stops.length + 1);
  assert.notEqual(next.version, data.version);
  await post({ action: 'delete', row: id(88) });
  assert.equal((await load('')).data.version, data.version);
  assert.equal((await fetch(url + '?stops=' + data.version).then(r => r.json())).version, undefined); // ohne Anmeldung nichts
});

test('eine selbst geänderte PIN macht einen offenen Link ungültig', async () => {
  const invite = (await post({ action: 'invite' })).data.token;
  const mine = (await post({ action: 'join', token: invite, name: 'Emil', pin: '4711' }, { Cookie: '' })).cookie.split(';')[0];
  const { token } = (await post({ action: 'reset-link', user: 'Emil' })).data;
  const changed = await post({ action: 'pin', pin: '4712' }, { Cookie: mine });
  assert.equal(changed.status, 200);
  assert.equal((await post({ action: 'reset', token, pin: '1234' }, { Cookie: '' })).status, 410);
});
