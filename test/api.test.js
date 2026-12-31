import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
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
  writeFileSync(join(dir, 'api.php'), php.replace(host, "const SETUP_HOST = '127.0.0.1';"));
  sql(`foreach (['users', 'places', 'logins', 'invites', 'schema'] as $t) $db->exec("DROP TABLE IF EXISTS haltefinder_$t");`);
  server = spawn('php', ['-d', 'opcache.enable=0', '-S', `127.0.0.1:${port}`, '-t', dir], { stdio: 'ignore', env: { ...process.env, PHP_CLI_SERVER_WORKERS: '4' }, detached: true });
  for (let i = 0; i < 50; i++) { try { await fetch(url); return; } catch { await new Promise(r => setTimeout(r, 100)); } }
  throw new Error('PHP-Server startet nicht');
});
after(() => { process.kill(-server.pid); rmSync(dir, { recursive: true, force: true }); });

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
  for (const action of ['save', 'settings', 'invite', 'pin']) assert.equal((await post({ action, pin: '1111' }, anonymous)).status, 401);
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
  const settings = { categories: ['Schnellrestaurants', 'Tank&Rast'], navigation: 'waze', theme: 'dark', count: 10, ahead: false };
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

test('Update von Version 5, 6, 8 und 9: neue Strecken kommen dazu, eigene Orte bleiben', async () => {
  const before = (await get()).stops;
  for (const [version, first] of [[5, 283], [6, 357], [8, 510], [9, 614]]) {
    sql(`$db->exec('UPDATE haltefinder_schema SET version = ${version}'); $db->exec('DELETE FROM haltefinder_places WHERE id BETWEEN ${first} AND 9999 AND id NOT LIKE "neu%"');`);
    assert.equal((await get()).stops.length, before.length);
  }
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
