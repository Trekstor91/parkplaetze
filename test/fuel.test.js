import test from 'node:test';
import assert from 'node:assert/strict';
import { cheapest, difference, euro, nearLabel, nearbyStations, stationName, stationPlaces } from '../js/fuel.js';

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

test('Strecke: nur offene mit Preis; günstigste zuerst, dann kleiner Umweg', () => {
  const s = (id, e5, open = true) => ({ id, name: id, brand: '', street: 'Weg 1', place: 'Ort', e5, lat: 50, lng: 9, open });
  const places = stationPlaces([s('a', 1.8), s('zu', 1.5, false), s('ohne', null), s('b', 1.7), s('c', 1.7), s('d', 1.7), s('e', 1.9)], 'e5', 77);
  assert.deepEqual(places.map(p => p.name), ['a', 'b', 'c', 'd', 'e']);
  assert.deepEqual([places[0].row, places[0].note, places[0].oneSided, places[0].station.at], ['tank-a', 'Weg 1, Ort', false, 77]);
  const detour = { a: 0, b: 300, c: 60, d: null, e: 0 };
  assert.deepEqual(cheapest(places.map(p => ({ ...p, at: 1, detour: detour[p.name] })), 'e5').map(p => p.name), ['c', 'b', 'd']);
});

test('Knopf nennt den günstigsten Preis der Umgebung nur, wenn er günstiger ist', () => {
  assert.equal(nearLabel(2.409, 1.819), 'Ab 1,819 € in der Nähe');
  assert.equal(nearLabel(undefined, 1.819), 'Ab 1,819 € in der Nähe');
  assert.equal(nearLabel(1.819, 1.819), 'Tankstellen in der Nähe');
  assert.equal(nearLabel(1.819, null), 'Günstiger in der Nähe');
  assert.equal(nearLabel(1.819, undefined), 'Günstiger in der Nähe');
});

test('Marke steht nur einmal im Namen', () => {
  assert.equal(stationName({ name: 'Aral Tankstelle', brand: 'ARAL' }), 'Aral Tankstelle');
  assert.equal(stationName({ name: 'Rhön West', brand: 'ESSO' }), 'ESSO, Rhön West');
  assert.equal(stationName({ name: '', brand: '' }), 'Tankstelle');
});
