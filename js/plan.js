// Streckenplaner: Orte an der Route finden und Stopps nach Fahrzeit oder Anzahl verteilen.
import { politeFetch, table } from './search.js';

export const PLACES = {
  'Gudensberg': { lat: 51.1768, lng: 9.3669 },
  'Bayreuth': { lat: 49.9456, lng: 11.5783 },
  'Berchtesgaden': { lat: 47.631, lng: 13.0033 },
  'Bremerhaven': { lat: 53.545, lng: 8.581 },
  'Dangast': { lat: 53.446, lng: 8.1194 },
  'Düsseldorf': { lat: 51.2254, lng: 6.7763 },
  'Frankfurt': { lat: 50.1109, lng: 8.6821 },
  'Fulda': { lat: 50.5558, lng: 9.6752 },
  'Großaspach': { lat: 48.9653, lng: 9.3997 },
  'Kappeln': { lat: 54.6642, lng: 9.9318 },
  'Norddeich': { lat: 53.6163, lng: 7.1607 },
};

const ROUTER = 'https://routing.openstreetmap.de/routed-car/route/v1/driving/';
const REST_AREA_METERS = 400; // so weit darf ein Rastplatz neben der Route liegen
const EXIT_METERS = 3000; // Orte an einer Ausfahrt; den echten Umweg misst fetchDetours
const MAX_DETOUR = 600; // Sekunden
const UNKNOWN_DETOUR = 300;
const TABLE_PLACES = 98; // mit Start und Ziel 100 Punkte je Anfrage
// Nachteil einer Kategorie in Minuten: So viel schlechter darf ein Ort mit besserer Ausstattung liegen.
const PENALTY = { 'Tank&Rast': 0, 'Raststätte mit WC': 2, 'Schnellrestaurants': 6, 'Parkplatz mit WC': 8, 'WC / Wickeln': 8,
  'Baby / Wickelstation': 8, 'Bäckerei & Sonstige Läden': 12, 'Parkplatz ohne WC': 40 };
const FAVORITE_BONUS = 60; // Vorteil eines Favoriten in denselben Minuten

/** Routen vom Start zum Ziel, die schnellste zuerst: { meters, seconds, roads, points, times }. */
export async function fetchRoutePlans(from, to, heading, fetchFn = politeFetch) {
  const points = [from, to].map(p => p.lng.toFixed(5) + ',' + p.lat.toFixed(5)).join(';');
  const load = async query => {
    const response = await fetchFn(ROUTER + points + '?overview=full&geometries=polyline&annotations=duration&steps=true&alternatives=true' + query,
      { signal: AbortSignal.timeout(20000) });
    const data = await response.json().catch(() => null);
    if (!response.ok || data?.code !== 'Ok') throw new Error('Routendienst: ' + (data?.code || 'HTTP ' + response.status));
    return data.routes;
  };
  let routes = null;
  if (Number.isFinite(heading)) routes = await load('&bearings=' + Math.round(heading) % 360 + ',60;').catch(() => null);
  routes ??= await load('');
  return routes.map(r => {
    const leg = r.legs[0], times = [0];
    for (const s of leg.annotation.duration) times.push(times.at(-1) + s);
    const scale = times.at(-1) ? r.duration / times.at(-1) : 1; // Abbiegezeiten stehen nur in der Gesamtdauer
    return { meters: r.distance, seconds: r.duration, roads: roadNames(leg.steps), points: decode(r.geometry), times: times.map(t => t * scale) };
  });
}

/** Autobahnen, auf denen man mindestens 10 km fährt. */
function roadNames(steps) {
  const roads = new Map();
  for (const s of steps) {
    const ref = s.ref?.split(';')[0].replace(/\s/g, '');
    if (/^A\d+$/.test(ref)) roads.set(ref, (roads.get(ref) || 0) + s.distance);
  }
  return [...roads].filter(([, meters]) => meters >= 10000).map(([ref]) => ref);
}

function decode(text) {
  const points = [];
  let i = 0, lat = 0, lng = 0;
  const next = () => {
    let shift = 0, value = 0, byte;
    do { byte = text.charCodeAt(i++) - 63; value |= (byte & 31) << shift; shift += 5; } while (byte >= 32);
    return value & 1 ? ~(value >> 1) : value >> 1;
  };
  while (i < text.length) { lat += next(); lng += next(); points.push([lat / 1e5, lng / 1e5]); }
  return points;
}

const PART = 32;
const partsOf = new WeakMap(); // Punkte einer Route → Rahmen je 32 Abschnitte, um ferne Teile zu überspringen
function boxes(points) {
  let list = partsOf.get(points);
  if (!list) {
    list = [];
    for (let from = 1; from < points.length; from += PART) {
      const to = Math.min(points.length, from + PART), box = { from, to, south: 90, north: -90, west: 180, east: -180 };
      for (let i = from - 1; i < to; i++) {
        const [lat, lng] = points[i];
        if (lat < box.south) box.south = lat;
        if (lat > box.north) box.north = lat;
        if (lng < box.west) box.west = lng;
        if (lng > box.east) box.east = lng;
      }
      list.push(box);
    }
    partsOf.set(points, list);
  }
  return list;
}

/**
 * Orte an der Route in Fahrtreihenfolge, mit Fahrzeit ab Start (at) und Umweg.
 * Rastplätze an der Autobahn zählen nur rechts der Fahrbahn; links liegen sie auf der Gegenseite.
 */
export function placesOnRoute(places, route, detours = new Map()) {
  const { points, times } = route, found = [];
  for (const p of places) {
    const kx = 111320 * Math.cos(p.lat * Math.PI / 180), ky = 110574, limit = p.oneSided ? REST_AREA_METERS : EXIT_METERS;
    let best = null;
    const dLat = limit / ky, dLng = limit / kx;
    for (const box of boxes(points)) if (p.lat > box.south - dLat && p.lat < box.north + dLat && p.lng > box.west - dLng && p.lng < box.east + dLng) for (let i = box.from; i < box.to; i++) {
      const ay = (points[i - 1][0] - p.lat) * ky, by = (points[i][0] - p.lat) * ky;
      if ((ay > limit && by > limit) || (ay < -limit && by < -limit)) continue;
      const ax = (points[i - 1][1] - p.lng) * kx, dx = (points[i][1] - p.lng) * kx - ax, dy = by - ay;
      const length = dx * dx + dy * dy, t = length ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / length)) : 0;
      const meters = Math.hypot(ax + t * dx, ay + t * dy);
      if (meters <= limit && (!best || meters < best.meters)) {
        best = { meters, left: dy * ax - dx * ay > 0, at: times[i - 1] + t * (times[i] - times[i - 1]) };
      }
    }
    if (!best || (p.oneSided && best.left && best.meters > 10)) continue;
    const detour = p.oneSided ? 0 : detours.get(p.row) ?? null;
    if (detour > MAX_DETOUR) continue;
    found.push({ ...p, meters: best.meters, at: best.at, detour });
  }
  return found.sort((a, b) => a.at - b.at);
}

/** Echter Umweg in Sekunden für Orte an Ausfahrten, als Map Nummer → Sekunden. */
export async function fetchDetours(from, to, places, route, fetchFn = politeFetch) {
  const exits = places.filter(p => !p.oneSided).sort((a, b) => a.meters - b.meters).slice(0, TABLE_PLACES);
  if (!exits.length) return new Map();
  const { durations } = await table([from, to, ...exits], '', fetchFn);
  return new Map(exits.map((p, i) => [p.row, Math.max(0, durations[0][i + 2] + durations[i + 2][1] - route.seconds)])
    .filter(([, seconds]) => Number.isFinite(seconds)));
}

const detourOf = p => p.detour ?? UNKNOWN_DETOUR;
const between = (a, b) => b.at - a.at + (detourOf(a) + detourOf(b)) / 2;

/** Etappen in Sekunden: Start → Stopps → Ziel. */
export function legs(stops, total) {
  const all = [{ at: 0, detour: 0 }, ...stops, { at: total, detour: 0 }];
  return all.slice(1).map((p, i) => between(all[i], p));
}

const placeCost = p => (PENALTY[p.category] ?? 12) + detourOf(p) / 60 - (p.favorite ? FAVORITE_BONUS : 0);
const legCost = (seconds, ideal) => ((seconds - ideal) / 60) ** 2 / 20;

/** Beste Verteilung von n Stopps: gleichmäßige Etappen, Favoriten, gute Ausstattung, wenig Umweg. Orte mit fixed sind immer dabei. */
function distribute(places, total, n, limit) {
  const ideal = total / (n + 1), start = { at: 0, detour: 0 }, end = { at: total, detour: 0 };
  const step = (a, b) => {
    const s = between(a, b);
    return s > limit || b.at < a.at || (b.at === a.at && !(a.fixed && b.fixed)) ? Infinity : legCost(s, ideal);
  };
  const fixed = places.flatMap((p, i) => (p.fixed ? i : [])), last = fixed.at(-1) ?? 0;
  const from = places.map((_, i) => fixed.findLast(f => f < i) ?? 0); // davor darf kein Stopp liegen, sonst fehlt ein fester
  let row = places.map((p, i) => ({ cost: fixed[0] < i ? Infinity : step(start, p) + placeCost(p), stops: [p] }));
  for (let k = 1; k < n; k++) {
    row = places.map((p, i) => {
      let best = { cost: Infinity };
      for (let j = from[i]; j < i; j++) {
        const cost = row[j].cost + step(places[j], p);
        if (cost < best.cost) best = { cost, stops: row[j].stops };
      }
      return best.stops ? { cost: best.cost + placeCost(p), stops: [...best.stops, p] } : best;
    });
  }
  let best = { cost: Infinity };
  row.forEach((r, i) => { if (i < last) return; const cost = r.cost + step(places[i], end); if (cost < best.cost) best = { cost, stops: r.stops }; });
  return best.stops || null;
}

/**
 * strategy: { every: Sekunden } hält spätestens nach dieser Fahrzeit, mit möglichst wenigen Stopps;
 *           { count: n } verteilt genau n Stopps.
 * Orte mit fixed sind immer dabei, auch wenn es dadurch mehr Stopps werden.
 * kept: false, wenn die Vorgabe mit diesen Orten nicht aufgeht; dann kommt die beste Näherung.
 */
export function planStops(places, total, strategy) {
  const fixed = places.filter(p => p.fixed).length;
  if (strategy.count) {
    const wanted = Math.max(strategy.count, fixed);
    for (let n = wanted; n > 0; n--) {
      const stops = distribute(places, total, n, Infinity);
      if (stops) return { stops, kept: n === wanted };
    }
    return { stops: [], kept: false };
  }
  const least = Math.max(Math.ceil(total / strategy.every) - 1, fixed);
  if (least < 1) return { stops: [], kept: true };
  for (let n = least; n <= least + 3; n++) {
    const stops = distribute(places, total, n, strategy.every);
    if (stops) return { stops, kept: true };
  }
  return { stops: planStops(places, total, { count: least }).stops, kept: false };
}

/**
 * Andere Orte für den Stopp an Stelle index: zuerst bis zu fünf Favoriten zwischen den Nachbarstopps, die nächsten zuerst,
 * auch wenn eine Etappe dadurch länger wird; danach die drei besten übrigen in der Nähe.
 */
export function alternatives(places, stops, index, total, strategy, favorites = []) {
  const before = stops[index - 1] || { at: 0, detour: 0 }, after = stops[index + 1] || { at: total, detour: 0 }, now = stops[index];
  const inside = p => p.row !== now.row && p.at > before.at && p.at < after.at;
  const first = favorites.filter(inside).sort((a, b) => Math.abs(a.at - now.at) - Math.abs(b.at - now.at)).slice(0, 5);
  const shown = new Set(first.map(p => p.row));
  const limit = strategy.every ? Math.max(strategy.every, between(before, now), between(now, after)) : Infinity;
  const others = places
    .filter(p => inside(p) && !shown.has(p.row) && Math.abs(p.at - now.at) <= 1500
      && between(before, p) <= limit && between(p, after) <= limit)
    .map(p => ({ p, cost: placeCost(p) + legCost(p.at, now.at) }))
    .sort((a, b) => a.cost - b.cost).slice(0, 3).map(x => x.p);
  return [...first, ...others];
}

/** Ankunft an jedem Stopp und am Ziel in Millisekunden; pause in Sekunden je Stopp. */
export function arrivals(parts, start, pause) {
  let time = start;
  return parts.map((seconds, i) => (time += (seconds + (i ? pause : 0)) * 1000));
}

/** „gegen 14:20 Uhr“, auf 5 Minuten gerundet, bei einem anderen Tag mit „morgen“ oder dem Wochentag. */
export function whenText(time, now = Date.now()) {
  const date = new Date(Math.round(time / 300000) * 300000), midnight = ms => new Date(ms).setHours(0, 0, 0, 0);
  const days = Math.round((midnight(date) - midnight(now)) / 86400000);
  const day = days === 0 ? '' : days === 1 ? 'morgen ' : date.toLocaleDateString('de-DE', { weekday: 'long' }) + ' ';
  return day + 'gegen ' + date.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) + ' Uhr';
}

/** Der Plan als Nachricht. */
export function planText(fromName, toName, stops, times, now) {
  return [(fromName ? 'Von ' + fromName + ' nach ' : 'Fahrt nach ') + toName,
    ...stops.map((s, i) => (i + 1) + '. ' + s.name + (s.note ? ' (' + s.note + ')' : '') + ', ' + whenText(times[i], now)),
    'Ankunft ' + whenText(times.at(-1), now)].join('\n');
}

/** Ganze Strecke mit allen Stopps in Google Maps; ohne from startet sie am Standort. */
export function googleRoute(from, to, stops) {
  const at = p => p.lat + ',' + p.lng;
  const query = new URLSearchParams({ api: 1, ...(from && { origin: at(from) }), destination: at(to), travelmode: 'driving' });
  if (stops.length) query.set('waypoints', stops.map(at).join('|'));
  return 'https://www.google.com/maps/dir/?' + query;
}
