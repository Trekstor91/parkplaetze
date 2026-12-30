// Ersetzt die Apps-Script-Funktionen (google.script.run) des Originals.
// Grundbestand: data/stops.json. Eigene Änderungen: localStorage dieses Browsers.

export const CATEGORIES = ['Tank&Rast', 'Raststätte mit WC', 'Parkplatz mit WC', 'Parkplatz ohne WC',
  'Schnellrestaurants', 'WC / Wickeln', 'Baby / Wickelstation', 'Bäckerei & Sonstige Läden'];
export const DEFAULT_LIST = 'Eigene Ergänzungen';

const STORAGE_KEY = 'haltefinder.changes.v1';
const ROUTER = 'https://routing.openstreetmap.de/routed-car/table/v1/driving/';
const CORRIDOR_DEGREES = 75; // am Original gemessen
const RESULT_COUNT = 5;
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

export function mapsUrl(lat, lng) {
  return 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(lat + ',' + lng) + '&travelmode=driving';
}

function cleanPlace(p) {
  const text = (v, max) => String(v ?? '').trim().slice(0, max);
  const coord = v => (v === null || v === undefined || v === '' ? NaN : Number(v));
  const name = text(p?.name, 200), lat = coord(p?.lat), lng = coord(p?.lng);
  if (!name) throw new Error('Name fehlt.');
  if (!CATEGORIES.includes(p.category)) throw new Error('Unbekannte Kategorie.');
  if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) throw new Error('Ungültige Koordinaten.');
  return { name, category: p.category, list: text(p.list, 200) || DEFAULT_LIST, note: text(p.note, 1000), lat, lng,
    url: 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(lat + ',' + lng) };
}

/** Fahrzeiten und Strecken vom Startpunkt zu allen Zielen; wirft bei Ausfall. */
export async function fetchRoutes(lat, lng, places, fetchFn = fetch) {
  const points = [[lng, lat], ...places.map(p => [p.lng, p.lat])].map(c => c.map(v => v.toFixed(5)).join(',')).join(';');
  const response = await fetchFn(ROUTER + points + '?sources=0&annotations=duration,distance', { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error('Routendienst: HTTP ' + response.status);
  const data = await response.json();
  if (data.code !== 'Ok') throw new Error('Routendienst: ' + data.code);
  return places.map((_, i) => ({ seconds: data.durations[0][i + 1], meters: data.distances[0][i + 1] }));
}

export function createBackend({ stops, storage, routes = fetchRoutes }) {
  function readChanges() {
    const raw = storage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : { edited: {}, added: {} };
  }
  const writeChanges = changes => storage.setItem(STORAGE_KEY, JSON.stringify(changes));

  function getMapStops() {
    const { edited, added } = readChanges();
    return [...stops.map(s => (edited[s.row] ? { ...edited[s.row], row: s.row } : s)),
      ...Object.entries(added).map(([row, p]) => ({ ...p, row }))];
  }

  function getSavedLists() {
    const names = new Set(getMapStops().map(s => s.list));
    names.delete(DEFAULT_LIST);
    return [DEFAULT_LIST, ...[...names].sort((a, b) => a.localeCompare(b, 'de'))];
  }

  function addManualPlace(payload) {
    const place = cleanPlace(payload), changes = readChanges();
    changes.added['neu-' + crypto.randomUUID()] = place;
    writeChanges(changes);
    return { ...place, updated: false };
  }

  function updateManualPlace(row, payload) {
    const place = cleanPlace(payload), changes = readChanges();
    if (Object.hasOwn(changes.added, row)) changes.added[row] = place;
    else if (stops.some(s => String(s.row) === String(row))) changes.edited[row] = place;
    else throw new Error('Ort nicht gefunden.');
    writeChanges(changes);
    return { ...place, updated: true };
  }

  async function findNextStops(lat, lng, heading, category) {
    const all = getMapStops(), headingAvailable = Number.isFinite(heading);
    const base = { headingAvailable, geocodedCount: all.length, message: '' };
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
      return { ...s, mapsUrl: mapsUrl(s.lat, s.lng), routeAvailable: ok, durationSeconds: ok ? route.seconds : Infinity,
        distanceText: ok ? number(route.meters / 1000, 1) + ' km' : 'Luftlinie ' + number(s.straightKm, 1) + ' km',
        durationText: ok ? durationText(route.seconds) : 'Fahrzeit über Route nicht verfügbar' };
    });
    // Orte ohne Route stehen hinten, untereinander nach Luftlinie.
    result.sort((a, b) => (a.routeAvailable && b.routeAvailable ? a.durationSeconds - b.durationSeconds
      : b.routeAvailable - a.routeAvailable || a.straightKm - b.straightKm));
    return { ...base, stops: result.slice(0, RESULT_COUNT) };
  }

  const exportChanges = () => JSON.stringify({ app: 'haltefinder', version: 1, ...readChanges() }, null, 2);

  /** Führt eine gesicherte Datei mit dem Bestand zusammen; bei gleichem Ort gewinnt die Datei. */
  function importChanges(text) {
    let data;
    try { data = JSON.parse(text); } catch { throw new Error('Die Datei ist kein gültiges JSON.'); }
    if (data?.app !== 'haltefinder' || data.version !== 1) throw new Error('Das ist keine Haltefinder-Sicherung.');
    const changes = readChanges(), known = new Set(stops.map(s => String(s.row)));
    let count = 0;
    for (const [row, p] of Object.entries(data.edited ?? {})) if (known.has(row)) { changes.edited[row] = cleanPlace(p); count++; }
    for (const [row, p] of Object.entries(data.added ?? {})) if (/^neu-[\w-]+$/.test(row)) { changes.added[row] = cleanPlace(p); count++; }
    writeChanges(changes);
    return count;
  }

  return { getMapStops, getSavedLists, addManualPlace, updateManualPlace, findNextStops, exportChanges, importChanges };
}
