// Suche der nächsten Stopps: Kategorie, Fahrtrichtung, Fahrzeit.

/** Abgrenzung der ähnlichen Kategorien */
export const CATEGORY_HINTS = {
  'Tank&Rast': 'Tanken, meist auch Essen und WC',
  'Raststätte mit WC': 'Essen und WC, keine Tankstelle',
  'Parkplatz mit WC': 'Nur WC, kein Essen, keine Tankstelle',
};
export const CATEGORIES = ['Tank&Rast', 'Raststätte mit WC', 'Parkplatz mit WC', 'Parkplatz ohne WC',
  'Schnellrestaurants', 'WC / Wickeln', 'Baby / Wickelstation', 'Bäckerei & Sonstige Läden'];

const ROUTER = 'https://routing.openstreetmap.de/routed-car/table/v1/driving/';
const CORRIDOR_DEGREES = 75; // am Original gemessen
const WRONG_SIDE_METERS = 400; // gemessen auf A49/A7/A27: richtige Seite höchstens 100 m Unterschied
const ROUTE_CANDIDATES = 40; // so viele nächste Orte (Luftlinie) bekommen eine echte Fahrzeit

export function distanceKm(a, b, c, d) {
  const R = 6371, r = Math.PI / 180, dl = (c - a) * r, dn = (d - b) * r;
  const x = Math.sin(dl / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin(dn / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}

export function bearing(a, b, c, d) {
  const r = Math.PI / 180, y = Math.sin((d - b) * r) * Math.cos(c * r);
  const x = Math.cos(a * r) * Math.sin(c * r) - Math.sin(a * r) * Math.cos(c * r) * Math.cos((d - b) * r);
  return (Math.atan2(y, x) / r + 360) % 360;
}

const headingDelta = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
export const number = (v, digits) => v.toLocaleString('de-DE', { minimumFractionDigits: digits, maximumFractionDigits: digits });

export function durationText(seconds) {
  const minutes = Math.max(1, Math.round(seconds / 60));
  return minutes < 60 ? minutes + ' Min.' : Math.floor(minutes / 60) + ' Std. ' + (minutes % 60) + ' Min.';
}

export const NAVIGATION = {
  google: { name: 'Google Maps', url: p => 'https://www.google.com/maps/dir/?api=1&destination=' + p + '&travelmode=driving' },
  apple: { name: 'Apple Karten', url: p => 'https://maps.apple.com/?daddr=' + p + '&dirflg=d' },
  waze: { name: 'Waze', url: p => 'https://waze.com/ul?ll=' + p + '&navigate=yes' },
};

let nextRequest = 0;
/** fetch für den Routendienst: höchstens eine Anfrage pro Sekunde, gezählt ab dem Beginn der letzten. */
export async function politeFetch(url, options) {
  const now = Date.now(), start = Math.max(now, nextRequest);
  nextRequest = start + 1000;
  if (start > now) await new Promise(r => setTimeout(r, start - now));
  return fetch(url, options);
}

export async function table(coordinates, query, fetchFn) {
  const points = coordinates.map(p => p.lng.toFixed(5) + ',' + p.lat.toFixed(5)).join(';');
  const response = await fetchFn(ROUTER + points + '?annotations=duration,distance' + query, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error('Routendienst: HTTP ' + response.status);
  const data = await response.json();
  if (data.code !== 'Ok') throw new Error('Routendienst: ' + data.code);
  return data;
}

/**
 * Fahrzeiten und Strecken vom Standort zu allen Orten; wirft bei Ausfall.
 * Mit Fahrtrichtung kommt wrongSide dazu: Der Standort geht doppelt ein, auf der eigenen und auf der Gegenfahrbahn.
 * Liegt ein Rastplatz drüben, ist der Hinweg (Wenden an der nächsten Ausfahrt) länger als der Weg von dort zurück.
 */
export async function fetchRoutes(lat, lng, places, heading, fetchFn = politeFetch) {
  const here = { lat, lng };
  if (Number.isFinite(heading)) {
    const h = Math.round(heading) % 360, none = ';'.repeat(places.length);
    const query = '&bearings=' + h + ',50;' + (h + 180) % 360 + ',50' + none + '&radiuses=100;100' + ';unlimited'.repeat(places.length);
    try {
      const { durations, distances } = await table([here, here, ...places], query, fetchFn);
      return places.map((p, i) => {
        const to = distances[0][i + 2], back = distances[i + 2][1];
        return { seconds: durations[0][i + 2], meters: to,
          wrongSide: Boolean(p.oneSided) && Number.isFinite(to) && Number.isFinite(back) && to - back > WRONG_SIDE_METERS };
      });
    } catch (e) { console.warn(e); } // z. B. keine Straße in dieser Richtung: ohne Seitenprüfung weiter
  }
  const { durations, distances } = await table([here, ...places], '&sources=0', fetchFn);
  return places.map((_, i) => ({ seconds: durations[0][i + 1], meters: distances[0][i + 1] }));
}

export async function findNextStops(all, { lat, lng, heading, category, count = 5 }, routes = fetchRoutes) {
  const headingAvailable = Number.isFinite(heading);
  const base = { headingAvailable, message: '' };
  const candidates = all
    .filter(s => !category || category === 'Alle' || s.category === category)
    .map(s => ({ ...s, straightKm: distanceKm(lat, lng, s.lat, s.lng), bearing: bearing(lat, lng, s.lat, s.lng) }))
    .filter(s => !headingAvailable || headingDelta(s.bearing, heading) <= CORRIDOR_DEGREES)
    .sort((a, b) => a.straightKm - b.straightKm)
    .slice(0, ROUTE_CANDIDATES);
  if (!candidates.length) {
    return { ...base, stops: [], message: headingAvailable
      ? 'Keine passenden Stopps im vorausliegenden ' + CORRIDOR_DEGREES + '°-Korridor gefunden.'
      : 'Keine passenden Stopps gefunden.' };
  }
  let found = [];
  try { found = await routes(lat, lng, candidates, heading); } catch (e) { console.warn(e); }
  const result = candidates.map((s, i) => {
    const route = found[i], ok = Number.isFinite(route?.seconds) && Number.isFinite(route?.meters);
    return { ...s, wrongSide: Boolean(route?.wrongSide), routeAvailable: ok, durationSeconds: ok ? route.seconds : Infinity,
      distanceText: ok ? number(route.meters / 1000, 1) + ' km' : 'Luftlinie ' + number(s.straightKm, 1) + ' km',
      durationText: ok ? durationText(route.seconds) : 'Fahrzeit über Route nicht verfügbar' };
  });
  // Orte ohne Route stehen hinten, untereinander nach Luftlinie.
  result.sort((a, b) => (a.routeAvailable && b.routeAvailable ? a.durationSeconds - b.durationSeconds
    : b.routeAvailable - a.routeAvailable || a.straightKm - b.straightKm));
  const reachable = result.filter(s => !s.wrongSide);
  if (!reachable.length) return { ...base, stops: [], message: 'Voraus liegen nur Rastplätze auf der Gegenfahrbahn.' };
  return { ...base, sideChecked: found.some(r => r.wrongSide !== undefined), stops: reachable.slice(0, count) };
}
