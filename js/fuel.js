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

export const stationName = s => (s.brand && !s.name.toLowerCase().includes(s.brand.toLowerCase()) ? s.brand + ', ' : '') + (s.name || 'Tankstelle');
