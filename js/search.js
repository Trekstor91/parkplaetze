// Suche der nächsten Stopps: Kategorie, Fahrtrichtung, Fahrzeit.

export const CATEGORIES = ['Tank&Rast', 'Raststätte mit WC', 'Parkplatz mit WC', 'Parkplatz ohne WC',
  'Schnellrestaurants', 'WC / Wickeln', 'Baby / Wickelstation', 'Bäckerei & Sonstige Läden'];

const ROUTER = 'https://routing.openstreetmap.de/routed-car/table/v1/driving/';
const CORRIDOR_DEGREES = 75; // am Original gemessen
const ROUTE_CANDIDATES = 25; // so viele nächste Orte (Luftlinie) bekommen eine echte Fahrzeit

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
const number = (v, digits) => v.toLocaleString('de-DE', { minimumFractionDigits: digits, maximumFractionDigits: digits });

function durationText(seconds) {
  const minutes = Math.max(1, Math.round(seconds / 60));
  return minutes < 60 ? minutes + ' Min.' : Math.floor(minutes / 60) + ' Std. ' + (minutes % 60) + ' Min.';
}

export const NAVIGATION = {
  google: { name: 'Google Maps', url: p => 'https://www.google.com/maps/dir/?api=1&destination=' + p + '&travelmode=driving' },
  apple: { name: 'Apple Karten', url: p => 'https://maps.apple.com/?daddr=' + p + '&dirflg=d' },
  waze: { name: 'Waze', url: p => 'https://waze.com/ul?ll=' + p + '&navigate=yes' },
};

/** Fahrzeiten und Strecken vom Startpunkt zu allen Zielen; wirft bei Ausfall. */
export async function fetchRoutes(lat, lng, places, fetchFn = fetch) {
  const points = [[lng, lat], ...places.map(p => [p.lng, p.lat])].map(c => c.map(v => v.toFixed(5)).join(',')).join(';');
  const response = await fetchFn(ROUTER + points + '?sources=0&annotations=duration,distance', { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error('Routendienst: HTTP ' + response.status);
  const data = await response.json();
  if (data.code !== 'Ok') throw new Error('Routendienst: ' + data.code);
  return places.map((_, i) => ({ seconds: data.durations[0][i + 1], meters: data.distances[0][i + 1] }));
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
  try { found = await routes(lat, lng, candidates); } catch (e) { console.warn(e); }
  const result = candidates.map((s, i) => {
    const route = found[i], ok = Number.isFinite(route?.seconds) && Number.isFinite(route?.meters);
    return { ...s, routeAvailable: ok, durationSeconds: ok ? route.seconds : Infinity,
      distanceText: ok ? number(route.meters / 1000, 1) + ' km' : 'Luftlinie ' + number(s.straightKm, 1) + ' km',
      durationText: ok ? durationText(route.seconds) : 'Fahrzeit über Route nicht verfügbar' };
  });
  // Orte ohne Route stehen hinten, untereinander nach Luftlinie.
  result.sort((a, b) => (a.routeAvailable && b.routeAvailable ? a.durationSeconds - b.durationSeconds
    : b.routeAvailable - a.routeAvailable || a.straightKm - b.straightKm));
  return { ...base, stops: result.slice(0, count) };
}
