import test from 'node:test';
import assert from 'node:assert/strict';
import { difference, euro, nearbyStations, stationName } from '../js/fuel.js';

test('Preis und Unterschied', () => {
  assert.equal(euro(1.7), '1,700 €');
  assert.equal(difference(1.739, 1.859), '12 Cent günstiger');
  assert.equal(difference(1.859, 1.739), '12 Cent teurer');
  assert.equal(difference(1.739, 1.739), '');
  assert.equal(difference(1.739, undefined), '');
  assert.equal(difference(null, 1.739), '');
});

test('Umkreis: günstigste zuerst, geschlossene und preislose zuletzt', () => {
  const s = (name, e5, lat, open = true) => ({ name, brand: '', e5, lat, lng: 9, open });
  const list = nearbyStations([s('teuer', 1.9, 50.01), s('zu', 1.5, 50.02, false), s('billig', 1.7, 50.03), s('ohne', null, 50.001), s('fern', 1.6, 50.2)], { lat: 50, lng: 9 }, 'e5', 10);
  assert.deepEqual(list.map(x => x.name), ['billig', 'teuer', 'ohne', 'zu']);
  assert.equal(list[3].price, null);
});

test('Marke steht nur einmal im Namen', () => {
  assert.equal(stationName({ name: 'Aral Tankstelle', brand: 'ARAL' }), 'Aral Tankstelle');
  assert.equal(stationName({ name: 'Rhön West', brand: 'ESSO' }), 'ESSO, Rhön West');
  assert.equal(stationName({ name: '', brand: '' }), 'Tankstelle');
});
