// Spritpreise: Anzeige und Sortierung. Die Daten holt api.php bei Tankerkönig.
import { distanceKm, number } from './search.js';

export const FUELS = { e5: 'Super E5', e10: 'Super E10', diesel: 'Diesel' };

export const euro = price => number(price, 3) + ' €';
export const clock = seconds => new Date(seconds * 1000).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });

/** „12 Cent günstiger“ gegenüber dem Vergleichspreis; leer ohne Vergleich oder Unterschied. */
export function difference(price, reference) {
  if (!Number.isFinite(reference) || !Number.isFinite(price)) return '';
  const cents = Math.round((reference - price) * 100);
  return cents ? Math.abs(cents) + ' Cent ' + (cents > 0 ? 'günstiger' : 'teurer') : '';
}

/** Tankstellen im Umkreis: offene nach Preis, danach geschlossene und solche ohne Preis nach Entfernung. */
export function nearbyStations(stations, point, fuel, radiusKm) {
  return stations
    .map(s => ({ ...s, price: s.open && Number.isFinite(s[fuel]) ? s[fuel] : null, km: distanceKm(point.lat, point.lng, s.lat, s.lng) }))
    .filter(s => s.km <= radiusKm)
    .sort((a, b) => (a.price === null) - (b.price === null) || (a.price ?? 0) - (b.price ?? 0) || a.km - b.km);
}

/** Beschriftung für die Umkreissuche an einem Stopp; near: günstigster Preis im Umkreis oder nichts, wenn er nicht bekannt ist. */
export function nearLabel(price, near) {
  if (!Number.isFinite(near)) return 'Günstiger in der Nähe';
  return Number.isFinite(price) && near >= price ? 'Tankstellen in der Nähe' : 'Ab ' + euro(near) + ' in der Nähe';
}

/** Tankstellen als Orte für den Streckenplaner: nur offene mit Preis. */
export const stationPlaces = (stations, fuel, at) => stations.filter(s => s.open && Number.isFinite(s[fuel]))
  .map(s => ({ row: 'tank-' + s.id, name: stationName(s), category: 'Tank&Rast', note: [s.street, s.place].filter(Boolean).join(', '), lat: s.lat, lng: s.lng, oneSided: false,
    station: { station: stationName(s), open: true, e5: s.e5, e10: s.e10, diesel: s.diesel, at } }));

/** Die günstigsten zuerst, bei gleichem Preis die mit dem kleineren Umweg. */
export const cheapest = (places, fuel, count = 3) => [...places]
  .sort((a, b) => a.station[fuel] - b.station[fuel] || (a.detour ?? Infinity) - (b.detour ?? Infinity) || a.at - b.at).slice(0, count);

export const stationName = s => (s.brand && !s.name.toLowerCase().includes(s.brand.toLowerCase()) ? s.brand + ', ' : '') + (s.name || 'Tankstelle');
