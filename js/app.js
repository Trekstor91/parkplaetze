import { CATEGORIES, CATEGORY_HINTS, NAVIGATION, bearing, distanceKm, durationText, findNextStops } from './search.js';
import { FUELS, cheapest, clock, difference, euro, nearLabel, nearbyStations, stationName, stationPlaces } from './fuel.js';
import { forget, packPlan, recall, remember, unpackPlan } from './offline.js';
import { PLACES, alternatives, arrivals, fetchDetours, fetchRoutePlans, googleRoute, legs, placesOnRoute, planStops, planText, whenText } from './plan.js';

const $ = id => document.getElementById(id);
const L = window.L;
const TILES = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const TILE_OPTIONS = { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap-Mitwirkende</a>' };
const GERMANY = [51.2, 10.4];
const DEFAULT_LIST = 'Eigene Ergänzungen';
const DEFAULTS = { categories: CATEGORIES, navigation: 'google', theme: 'auto', count: 5, ahead: true, fuel: 'e5', share: true };
const darkMode = matchMedia('(prefers-color-scheme: dark)');
const SINGLE_ZOOM = 8; // ab hier steht jeder Ort einzeln, als Punkt
const SIGN_ZOOM = 10; // ab hier als Schild

const line = d => `<path d="${d}" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>`;
const letters = (t, size) => `<text x="12" y="${12 + size * 0.36}" text-anchor="middle" font-size="${size}" font-weight="800" fill="currentColor" font-family="Overpass,sans-serif">${t}</text>`;
const STYLES = {
  'Tank&Rast': ['#00539f', line('M5 21V4h9v17M3 21h13M5 10h9M14 12h2.5v5a1.7 1.7 0 0 0 3.5 0V9l-3-3')],
  'Raststätte mit WC': ['#6a3d9a', line('M4 9h12v6a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5zM16 10h2a2.5 2.5 0 0 1 0 6h-2M8 3v2M12 3v2')],
  'Parkplatz mit WC': ['#12734f', letters('P', 23)],
  'Parkplatz ohne WC': ['#5b6770', letters('P', 23)],
  'Schnellrestaurants': ['#b84a0e', line('M4 10a8 6 0 0 1 16 0zM3 14h18M4 18h16a3 3 0 0 1-3 2.5H7A3 3 0 0 1 4 18z')],
  'WC / Wickeln': ['#0b7285', letters('WC', 14)],
  'Baby / Wickelstation': ['#ad2468', line('M8 10h8v9a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2zM7 10h10M10 10V7l2-4 2 4v3M8 15h3')],
  'Bäckerei & Sonstige Läden': ['#7d5a00', line('M5 8h14l1 13H4zM9 11V6a3 3 0 0 1 6 0v5')],
};

const FAVORITES = 'Favoriten', OTHERS = 'Favoriten anderer'; // Filter neben den Kategorien
const STAR = 'M12 3.2l2.7 5.6 6.1.8-4.5 4.2 1.1 6.1L12 17l-5.4 2.9 1.1-6.1L3.2 9.6l6.1-.8z';

let stops = [], version = '', snapshot = '', loaded = false, // version: Stand der Orte auf dem Server; loaded: Server hat schon geantwortet
   user = null, category = 'Alle';
let settings = { ...DEFAULTS, ...JSON.parse(localStorage.getItem('haltefinder.settings') || '{}') };
let current = null, heading = null, watchId = null, previousFix = null, searchId = 0, loadId = 0;
let notes = {}, shared = [], people = []; // eigene Kommentare; Favoriten anderer: { row, user, note }; Namen der anderen
let offlineSince = null, askedReset = null, notedPlace = null;
let favorites = new Set(), pins = new Set(); // Nummern: gemerkte Orte, fest eingeplante Favoriten
const extras = new Map(); // eingeplante Tankstellen, die kein gespeicherter Ort sind
const markers = new Map(); // Nummer → Schild auf der Karte
let map = null, userMarker = null, markerLayer = null, routeLayer = null;
let fuelReady = false, fuelRun = 0, near = null; // near: { point, title, reference, stations, at, all }
const prices = new Map(); // Ort → Preis, null: keine Tankstelle gefunden
let planning = false, plan = null; // plan: { from, to, routes, index, detours, stops, kept }
let pickerMap = null, pickerMarker = null, picked = null, editingRow = null, afterLogin = null, toastTimer;

const coords = (p, digits) => p.lat.toFixed(digits) + ', ' + p.lng.toFixed(digits);
const SIGNED_OUT = 'Melde dich an, um die Orte zu sehen.';
const setStatus = text => { $('status').textContent = text; };

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function pictogram(name) {
  const [color, shape] = STYLES[name] || STYLES['Bäckerei & Sonstige Läden'];
  const node = element('span', 'pict');
  node.style.setProperty('--c', color);
  node.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">' + shape + '</svg>';
  return node;
}

function starPictogram() {
  const node = element('span', 'pict gold');
  node.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + STAR + '" fill="currentColor"/></svg>';
  return node;
}

function navLink(p) {
  const app = NAVIGATION[settings.navigation], a = element('a', 'button', 'Mit ' + app.name + ' navigieren');
  a.href = app.url(encodeURIComponent(p.lat + ',' + p.lng)); a.target = '_blank'; a.rel = 'noopener';
  return a;
}

function toast(text) {
  $('toast').textContent = text;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 4000);
}

// ---------- Server ----------
async function api(body, query = '') {
  let response;
  try {
    response = await fetch('api.php' + query, { cache: 'no-store', signal: AbortSignal.timeout(15000),
      ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
  } catch { throw Object.assign(new Error('Keine Verbindung zum Server. Bitte erneut versuchen.'), { offline: true }); }
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw Object.assign(new Error(data?.error || 'Serverfehler (' + response.status + ').'), { status: response.status });
  return data;
}

async function loadStops() {
  const id = ++loadId;
  let data;
  try { data = await api(null, version && '?stops=' + version); } catch (e) {
    if (id !== loadId || (e.offline && useSaved())) return;
    throw e;
  }
  showOffline(null);
  if (id !== loadId) return; // inzwischen neu geladen, an- oder abgemeldet
  if (data.setup) { openSetup(); return; }
  if (!data.user) {
    const expired = Boolean(user);
    signedOut();
    if (expired && !document.querySelector('dialog[open]')) withLogin(() => {});
    return;
  }
  fuelReady = Boolean(data.fuel);
  useAccount(data);
  showFuelButton();
  people = data.people;
  if ($('settingsDialog').open) fillSettings();
  loaded = true;
  if (data.stops || data.version === version) showData({ stops, ...data });
  saveData();
  askReset(data.reset);
}

/** Übernimmt Orte und Favoriten und zeichnet nur, wenn sich etwas geändert hat. */
function showData(data) {
  const next = JSON.stringify([data.version, [...data.favorites].sort(), data.notes, data.shared]);
  if (next === snapshot) return;
  const first = !snapshot;
  snapshot = next;
  ({ stops, notes, shared, version = '' } = data);
  favorites = new Set(data.favorites);
  drawCategories();
  if (plan) refreshPlan();
  else drawMarkers();
  if (first && !plan) fitMap();
  if ($('status').textContent === SIGNED_OUT) setStatus(planning ? planPrompt() : current ? 'Standort gefunden.' : 'Dein Standort fehlt noch.');
}

// ---------- Ohne Netz ----------
const saveData = () => remember('data', { user, version, stops, favorites: [...favorites], notes, shared });

function showOffline(at) {
  offlineSince = at;
  $('offline').hidden = !at;
  if (at) $('offline').textContent = 'Offline, Stand ' + new Date(at).toLocaleString('de-DE', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/** sw.js hält die App ohne Netz startbereit. Ist eine neue Version geladen, startet die Seite neu, sofern gerade nichts offen ist. */
function startOffline() {
  const worker = navigator.serviceWorker;
  if (!worker) return;
  const update = Boolean(worker.controller);
  worker.addEventListener('controllerchange', () => {
    if (update && !plan && !searchId && !document.querySelector('dialog[open]')) location.reload();
  });
  worker.register('sw.js').catch(e => console.warn(e));
}

/** Zeigt sofort die gemerkten Orte; der Server bestätigt oder ersetzt sie danach. */
function showSaved() {
  const data = recall('data');
  if (!data || user) return;
  user = data.user;
  showData(data);
}

/** Zeigt ohne Netz die zuletzt geladenen Orte; false, wenn es keine gibt. */
function useSaved() {
  const data = recall('data');
  if (!data) return false;
  showOffline(data.at);
  showSaved();
  if (!loaded && !plan) {
    loaded = true;
    // Der Plan der laufenden Fahrt ist unterwegs wichtiger als die Suche, die ohne Netz nicht geht.
    if (planning) restorePlan();
    else if (recall('plan')?.at > Date.now() - 86400000) setMode(true);
  }
  return true;
}

/** Zeigt den gemerkten Plan, wenn er zu Start und Ziel passt. */
function restorePlan() {
  const saved = recall('plan');
  if (!user || !saved || saved.fromName !== $('planFrom').value || saved.toName !== $('planTo').value) return false;
  plan = unpackPlan(saved);
  plan.start ??= saved.at;
  $('planStart').value = '';
  pins = new Set(saved.pins);
  extras.clear();
  for (const p of saved.extras) extras.set(p.row, p);
  $('planStrategy').value = saved.strategy;
  plan.places = onRoute([...stops, ...extras.values()]);
  renderPlan();
  fitMap();
  return true;
}

/** Nimmt nach dem Abmelden alle Orte vom Bildschirm. */
function signedOut() {
  user = null;
  loadId++;
  searchId = searchId && searchId + 1; // eine laufende Suche zeigt nichts mehr an
  fuelReady = false;
  prices.clear();
  favorites.clear();
  notes = {};
  shared = [];
  people = [];
  forget();
  showOffline(null);
  if (category === OTHERS) category = 'Alle';
  drawCategories();
  clearPins();
  closeNear();
  showFuelButton();
  stops = [];
  version = snapshot = '';
  map?.closePopup();
  clearBoard();
  setStatus(SIGNED_OUT);
  if ($('settingsDialog').open) fillSettings();
}

// ---------- GPS ----------
function updateHeading(p, now, lat, lng) {
  const moved = previousFix ? distanceKm(previousFix.lat, previousFix.lng, lat, lng) * 1000 : 0;
  const elapsed = previousFix ? (now - previousFix.time) / 1000 : 0;
  if (Number.isFinite(p.coords.heading) && p.coords.speed > 1.2) heading = p.coords.heading;
  else if (moved > 18 && elapsed > 1) heading = bearing(previousFix.lat, previousFix.lng, lat, lng);
  if (!previousFix || moved > 8 || elapsed > 12) previousFix = { lat, lng, time: now };
}

const compass = degrees => ['Nord', 'Nordost', 'Ost', 'Südost', 'Süd', 'Südwest', 'West', 'Nordwest'][Math.round(degrees / 45) % 8];

function onPosition(p) {
  const first = !current, lat = p.coords.latitude, lng = p.coords.longitude;
  updateHeading(p, Date.now(), lat, lng);
  current = { lat, lng };
  drawUser();
  $('position').textContent = coords(current, 5) + ' (auf ca. ' + Math.round(p.coords.accuracy || 0) + ' m genau)';
  $('gpsmeta').textContent = heading === null ? 'Fahrtrichtung noch nicht erkannt' : 'Fahrtrichtung ' + compass(heading) + ', ' + Math.round(heading) + '°';
  $('gpsButton').disabled = false;
  if (first && !planning) setStatus('Standort gefunden.');
}

function onPositionError(e) {
  $('gpsButton').disabled = false;
  const text = { 1: 'Standortfreigabe verweigert. Bitte die Standortberechtigung im Browser erlauben.',
    2: 'Standort derzeit nicht verfügbar. Bitte GPS prüfen.', 3: 'GPS-Zeitüberschreitung. Bitte erneut versuchen.' }[e.code] || e.message;
  $('gpsmeta').textContent = text;
  if (!current && !planning) setStatus(text);
  // Nach einer Ablehnung liefert die Beobachtung nichts mehr; der nächste Tipp startet sie neu.
  if (e.code === 1 && watchId !== null) { navigator.geolocation.clearWatch(watchId); watchId = null; }
}

function startGPS() {
  if (!window.isSecureContext) { setStatus('Der Standort funktioniert nur, wenn die Seite über https:// geöffnet wird.'); return; }
  if (!navigator.geolocation) { setStatus('Dieser Browser unterstützt keine Standortbestimmung.'); return; }
  $('gpsButton').disabled = true;
  const options = { enableHighAccuracy: true, timeout: 20000 };
  if (watchId === null) watchId = navigator.geolocation.watchPosition(onPosition, onPositionError, { ...options, maximumAge: 3000 });
  else navigator.geolocation.getCurrentPosition(onPosition, onPositionError, { ...options, maximumAge: 0 });
}

// ---------- Suche ----------
async function search() {
  if (!stops.length) {
    try { await loadStops(); } catch (e) { setStatus('Die Orte konnten nicht geladen werden. ' + e.message); return; }
  }
  if (!user) { withLogin(search); return; }
  if (planning) { makePlan(); return; }
  if (!current) { setStatus('Dein Standort fehlt noch. Bitte die Standortfreigabe erlauben.'); startGPS(); return; }
  const id = searchId = Date.now(); // nur die jüngste Suche darf anzeigen
  setStatus('Suche läuft …');
  $('searchButton').disabled = true;
  $('board').setAttribute('aria-busy', 'true');
  try {
    const result = await findNextStops(chosenStops(), { ...current, heading: settings.ahead ? heading : null, category: 'Alle', count: settings.count });
    if (id === searchId) { renderResults(result); showBoard(); }
  } catch (e) {
    if (id === searchId) setStatus('Die Suche ist fehlgeschlagen: ' + e.message);
  } finally {
    if (id === searchId) { $('searchButton').disabled = false; $('board').removeAttribute('aria-busy'); }
  }
}

function renderResults(result) {
  const where = result.headingAvailable ? 'In Fahrtrichtung ' + compass(heading) + (result.sideChecked ? '' : ', Fahrbahnseite nicht geprüft') : settings.ahead ? 'In alle Richtungen, weil die Fahrtrichtung noch nicht erkannt ist' : 'In alle Richtungen';
  setStatus(result.stops.length ? where + (category === 'Alle' ? '' : ', nur ' + category) + '.' : noFavorites() || result.message);
  $('searchButton').textContent = 'Neu suchen';
  $('source').hidden = !result.stops.some(s => s.routeAvailable);
  $('results').replaceChildren(...result.stops.map(s => {
    const item = element('li', 'stop'), head = element('div', 'stop-head');
    head.append(pictogram(s.category), element('h3', '', s.name));
    if (s.routeAvailable) head.append(element('span', 'distance', s.distanceText), element('span', 'about', s.category), element('span', 'time', s.durationText));
    else head.append(element('span'), element('span', 'about', s.category), element('span', 'air', s.distanceText + ', Fahrzeit nicht verfügbar'));
    if (s.note) head.append(element('span', 'note', s.note));
    item.append(head, favoriteNotes(s), ...priceSlot(s), stopActions(s));
    return item;
  }));
  loadPrices(result.stops);
}

const showBoard = () => $('board').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });

/** Leert Tafel, Route und laufende Anfrage. */
function clearBoard() {
  plan = null;
  fuelRun++;
  $('results').replaceChildren();
  $('source').hidden = $('planRoutes').hidden = $('planGoogle').hidden = $('planShare').hidden = $('planFavorites').hidden = $('planFuel').hidden = true;
  $('searchButton').disabled = false;
  $('searchButton').textContent = planning ? 'Stopps planen' : 'Stopps suchen';
  $('board').removeAttribute('aria-busy');
  drawMarkers();
}

// ---------- Strecke planen ----------
const HERE = 'Mein Standort';
const STRATEGIES = {
  'Nach Fahrzeit': [[1, 'Spätestens nach 1 Stunde'], [1.5, 'Spätestens nach 1½ Stunden'], [2, 'Spätestens nach 2 Stunden'], [2.5, 'Spätestens nach 2½ Stunden'], [3, 'Spätestens nach 3 Stunden']]
    .map(([hours, text]) => ['every-' + hours * 3600, text]),
  'Nach Anzahl': [1, 2, 3, 4, 5, 6].map(n => ['count-' + n, n === 1 ? '1 Stopp' : n + ' Stopps']),
};

function strategy() {
  const [key, value] = $('planStrategy').value.split('-');
  return { [key]: Number(value) };
}

function setMode(plans) {
  if (plans === planning) return;
  planning = plans;
  searchId = 0;
  $('modeNow').setAttribute('aria-pressed', !plans);
  $('modePlan').setAttribute('aria-pressed', plans);
  $('planner').hidden = !plans;
  $('positionArea').hidden = plans;
  showFuelButton();
  fillStart();
  $('boardTitle').textContent = plans ? 'Geplante Stopps' : 'Nächste Stopps';
  clearBoard();
  fitMap();
  setStatus(!user ? SIGNED_OUT : plans ? planPrompt() : current ? 'Standort gefunden.' : 'Dein Standort fehlt noch.');
  if (plans && offlineSince) restorePlan();
}

const planPrompt = () => ($('planTo').value ? 'Bereit zum Planen.' : 'Wähle ein Ziel.');

function planChanged(event) {
  localStorage.setItem('haltefinder.plan', JSON.stringify({ from: $('planFrom').value, to: $('planTo').value, strategy: $('planStrategy').value, pause: $('planPause').value }));
  if ([$('planStart'), $('planPause')].includes(event?.target)) {
    if (plan?.stops && event.target.value === '') plan.start = Date.now();
    if (plan?.stops) renderPlan();
    return;
  }
  if (event?.target === $('planStrategy')) { if (plan) choosePlan(); return; }
  searchId = 0;
  clearPins();
  clearBoard();
  setStatus(user ? planPrompt() : SIGNED_OUT);
}

function swapPlan() {
  const from = $('planFrom').value;
  $('planFrom').value = $('planTo').value || 'Gudensberg';
  $('planTo').value = from === HERE ? '' : from;
  planChanged();
}

async function makePlan() {
  const fromName = $('planFrom').value, toName = $('planTo').value;
  if (!toName) { setStatus('Wähle ein Ziel.'); $('planTo').focus(); return; }
  if (fromName === toName) { setStatus('Start und Ziel sind gleich.'); return; }
  if (offlineSince && restorePlan()) return;
  if (fromName === HERE && !current) { setStatus('Dein Standort fehlt noch. Bitte die Standortfreigabe erlauben.'); startGPS(); return; }
  const id = searchId = Date.now();
  const from = fromName === HERE ? { ...current } : PLACES[fromName], to = PLACES[toName];
  setStatus('Route wird berechnet …');
  $('searchButton').disabled = true;
  $('board').setAttribute('aria-busy', 'true');
  try {
    const routes = await fetchRoutePlans(from, to, fromName === HERE ? heading : null);
    if (id !== searchId) return;
    plan = { from, to, fromName, toName, start: Date.now(), routes, index: 0, detours: routes.map(() => null) };
    await showRoute(0);
    if (id === searchId) showBoard();
  } catch (e) {
    console.warn(e);
    if (id === searchId && !restorePlan()) setStatus('Die Route konnte nicht berechnet werden. Bitte gleich noch einmal versuchen.');
  } finally {
    if (id === searchId) { $('searchButton').disabled = false; $('board').removeAttribute('aria-busy'); }
  }
}

/** Zeigt eine der Routen; den Umweg zu Orten an Ausfahrten fragt sie einmal je Route ab. */
async function showRoute(index) {
  const own = plan, route = own.routes[index];
  if (own.index !== index) own.fuel = null;
  own.index = index;
  if (!own.detours[index]) {
    setStatus('Stopps werden ausgewählt …');
    const detours = await fetchDetours(own.from, own.to, placesOnRoute([...stops, ...extras.values()], route), route).catch(e => { console.warn(e); return null; });
    if (plan !== own) return;
    own.detours[index] = detours;
    if (own.index !== index) return;
  }
  choosePlan();
  fitMap();
}

const onRoute = places => placesOnRoute(places, plan.routes[plan.index], plan.detours[plan.index] || undefined);

const planPlaces = list => onRoute([...list, ...extras.values()].map(p => ({ ...p, favorite: favorites.has(p.row), fixed: pins.has(p.row) })));

function chosenPlaces() {
  const chosen = new Set(chosenStops());
  return planPlaces(stops.filter(p => chosen.has(p) || pins.has(p.row)));
}

/** Verteilt die Stopps neu. */
function choosePlan() {
  const places = chosenPlaces();
  plan.at = null; // neu berechnet, nicht mehr der gemerkte
  Object.assign(plan, { places }, planStops(places, plan.routes[plan.index].seconds, strategy()));
  renderPlan();
}

/** Übernimmt geänderte Daten; die gewählten Stopps bleiben, solange es sie noch an der Strecke gibt. */
function refreshPlan() {
  if (!plan.stops) return; // wird gerade berechnet
  const rows = new Set(plan.stops.map(p => p.row)), known = new Map(planPlaces(stops.filter(p => rows.has(p.row))).map(p => [p.row, p]));
  if (known.size < rows.size) { choosePlan(); return; }
  plan.places = chosenPlaces();
  plan.stops = [...known.values()];
  renderPlan();
}

const planStart = () => Number($('planStart').value) || plan.start; // „Jetzt“ ist der Moment der Planung

function renderPlan() {
  const route = plan.routes[plan.index], parts = legs(plan.stops, route.seconds), n = plan.stops.length;
  const km = meters => Math.round(meters / 1000) + ' km';
  const times = arrivals(parts, planStart(), n ? Number($('planPause').value) * 60 : 0);
  const text = [km(route.meters) + ', ' + durationText(route.seconds) + ' reine Fahrzeit.'];
  if (n) text.push((n === 1 ? '1\u00a0Stopp' : n + '\u00a0Stopps') + ', längste Etappe ' + durationText(Math.max(...parts)).replace(/\.$/, '') + '.');
  text.push('Ankunft ' + whenText(times.at(-1)) + (n ? ' mit Pausen.' : '.'));
  if (plan.at) text.unshift('Gemerkter Plan von ' + new Date(plan.at).toLocaleString('de-DE', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }) + ' Uhr.');
  if (noFavorites()) text.push(noFavorites());
  else if (!plan.kept) text.push(category === FAVORITES ? 'Deine Favoriten allein reichen dafür nicht.' : strategy().count ? 'Mehr passende Stopps gibt es auf dieser Strecke nicht.' : 'Mit diesen Kategorien geht es nicht kürzer.');
  else if (!n) text.push('Dafür brauchst du keine Pause.');
  setStatus(text.join(' '));
  $('searchButton').textContent = 'Neu planen';
  $('source').hidden = false;

  $('planRoutes').hidden = plan.routes.length < 2;
  $('planRoutes').replaceChildren(...plan.routes.map((r, i) => {
    const button = element('button', '', r.roads.length ? 'Über ' + r.roads.join(', ') : 'Route ' + (i + 1));
    button.type = 'button';
    button.setAttribute('aria-pressed', i === plan.index);
    button.append(element('span', '', durationText(r.seconds) + ', ' + km(r.meters)));
    button.addEventListener('click', () => showRoute(i));
    return button;
  }));

  const leg = (i, to) => {
    const item = element('li', 'leg', durationText(parts[i]) + ' bis ' + to);
    item.append(element('small', '', 'Ankunft ' + whenText(times[i])));
    return item;
  };
  const marked = favoritesOnRoute();
  $('results').replaceChildren(...plan.stops.flatMap((s, i) => [leg(i, 'zum ' + (i + 1) + '. Stopp'), planStop(s, i, marked)]),
    leg(n, plan.toName));
  loadPrices(plan.stops);
  renderPlanFavorites(marked);
  renderPlanFuel();

  $('planShare').hidden = false;
  if (!plan.at) remember('plan', packPlan(plan, { pins: [...pins], extras: [...extras.values()], strategy: $('planStrategy').value, start: planStart() }));
  $('planGoogle').hidden = settings.navigation !== 'google';
  $('planGoogle').href = googleRoute(plan.fromName === HERE ? null : plan.from, plan.to, plan.stops);
  drawMarkers();
}

const favoritesOnRoute = () => onRoute(stops.filter(p => favorites.has(p.row)));

/** Favoriten an der Strecke, die noch kein Stopp sind; Antippen plant sie fest ein. */
function renderPlanFavorites(marked) {
  const used = new Set(plan.stops.map(p => p.row)), list = marked.filter(p => !used.has(p.row));
  $('planFavorites').hidden = !list.length;
  $('planFavoritesList').replaceChildren(...list.map(p => {
    const button = element('button', 'other'), text = element('span', '', p.name);
    button.type = 'button';
    button.setAttribute('aria-label', p.name + ' als Stopp einplanen');
    text.append(element('small', '', 'Nach ' + durationText(p.at) + (p.detour >= 60 ? ', Umweg ' + durationText(p.detour) : '')));
    button.append(pictogram(p.category), text, element('strong', '', 'Einplanen'));
    button.addEventListener('click', () => pin(p, true));
    return button;
  }));
}

function unpin(row) {
  pins.delete(row);
  extras.delete(row);
}

function clearPins() {
  pins.clear();
  extras.clear();
}

function pin(place, on) {
  if (on) pins.add(place.row);
  else unpin(place.row);
  choosePlan();
  const card = $('results').querySelectorAll('.stop')[plan.stops.findIndex(p => p.row === place.row)];
  toast(on ? place.name + ' ist fest eingeplant' : 'Stopps neu verteilt');
  (card?.querySelector('a') || $('searchButton')).focus({ preventScroll: true });
  if (on) card?.scrollIntoView({ block: 'center' });
}

async function sharePlan() {
  const parts = legs(plan.stops, plan.routes[plan.index].seconds), here = plan.fromName === HERE;
  const times = arrivals(parts, planStart(), Number($('planPause').value) * 60);
  const text = planText(here ? '' : plan.fromName, plan.toName, plan.stops, times), url = googleRoute(here ? null : plan.from, plan.to, plan.stops);
  if (navigator.share) await navigator.share({ title: 'Fahrt nach ' + plan.toName, text, url }).catch(() => {});
  else await navigator.clipboard.writeText(text + '\n' + url).then(() => toast('Plan kopiert'), () => toast('Teilen klappt in diesem Browser nicht.'));
}

/** Abfahrt: jetzt oder eine halbe Stunde der nächsten 24 Stunden; eine schon gewählte Zeit bleibt, solange sie nicht vorbei ist. */
function fillStart() {
  const chosen = Number($('planStart').value), half = 1800000, first = Math.ceil(Date.now() / half) * half;
  $('planStart').replaceChildren(new Option('Jetzt', ''), ...Array.from({ length: 48 }, (_, i) => first + i * half).map(time => {
    const date = new Date(time), clockTime = date.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
    return new Option((date.getDate() === new Date().getDate() ? '' : 'Morgen ') + clockTime, time);
  }));
  $('planStart').value = chosen >= first ? chosen : '';
}

function planStop(s, index, marked) {
  const item = element('li', 'stop'), head = element('div', 'stop-head');
  head.append(pictogram(s.category), element('h3', '', s.name), element('span'), element('span', 'about', s.category));
  if (s.note) head.append(element('span', 'note', s.note));
  if (s.detour === null) head.append(element('span', 'note', 'An der Ausfahrt, Umweg nicht geprüft'));
  else if (s.detour >= 60) head.append(element('span', 'note', 'Umweg ' + durationText(s.detour)));
  item.append(head, favoriteNotes(s), ...priceSlot(s), stopActions(s));
  if (pins.has(s.row)) {
    const row = element('p', 'pinned', 'Fest eingeplant.'), button = element('button', '', 'Freigeben');
    button.type = 'button';
    button.setAttribute('aria-label', s.name + ' nicht mehr fest einplanen');
    button.addEventListener('click', () => pin(s, false));
    row.append(' ', button);
    item.append(row);
  }
  const more = element('details');
  more.append(element('summary', '', 'Anderen Stopp wählen'), element('div', 'others'));
  item.append(more);
  fillOthers(item, s, index, marked);
  return item;
}

/** Auswahl unter „Anderen Stopp wählen“: Favoriten zuerst, mit Stern. */
function fillOthers(item, s, index, marked) {
  const others = alternatives(plan.places, plan.stops, index, plan.routes[plan.index].seconds, strategy(), marked);
  item.querySelector('details').hidden = !others.length;
  item.querySelector('.others').replaceChildren(...others.map(p => {
    const button = element('button', 'other'), minutes = Math.round((p.at - s.at) / 60), text = element('span', '', p.name);
    button.type = 'button';
    const fans = shared.filter(f => f.row === p.row).map(f => f.user);
    text.append(element('small', '', (favorites.has(p.row) ? 'Favorit, ' : fans.length ? 'Favorit von ' + fans.join(', ') + ', ' : '') + p.category + ', '
      + (Math.abs(minutes) < 1 ? 'an gleicher Stelle' : durationText(Math.abs(minutes) * 60) + (minutes < 0 ? ' früher' : ' später'))));
    button.append(pictogram(p.category), text);
    if (favorites.has(p.row)) button.append(starPictogram());
    button.addEventListener('click', () => {
      unpin(s.row);
      plan.stops = plan.stops.map((old, i) => (i === index ? p : old));
      renderPlan();
      $('results').querySelectorAll('.stop')[index].querySelector('a').focus({ preventScroll: true });
    });
    return button;
  }));
}

function initPlanner() {
  const names = Object.keys(PLACES);
  $('planFrom').replaceChildren(new Option(HERE, HERE), ...names.map(n => new Option(n, n)));
  $('planTo').replaceChildren(new Option('Ziel wählen …', ''), ...names.map(n => new Option(n, n)));
  $('planStrategy').replaceChildren(...Object.entries(STRATEGIES).map(([label, options]) => {
    const group = element('optgroup');
    group.label = label;
    group.append(...options.map(([value, text]) => new Option(text, value)));
    return group;
  }));
  $('planPause').replaceChildren(...[10, 15, 20, 30, 45, 60].map(n => new Option(n + ' Minuten', n)));
  fillStart();
  const saved = { from: 'Gudensberg', to: '', strategy: 'every-7200', pause: 20, ...JSON.parse(localStorage.getItem('haltefinder.plan') || '{}') };
  $('planFrom').value = saved.from;
  $('planTo').value = saved.to;
  $('planStrategy').value = saved.strategy;
  $('planPause').value = saved.pause;
  $('planShare').addEventListener('click', sharePlan);
  $('modeNow').addEventListener('click', () => setMode(false));
  $('modePlan').addEventListener('click', () => setMode(true));
  $('planner').addEventListener('change', planChanged);
  $('planner').addEventListener('submit', e => e.preventDefault());
  $('planSwap').addEventListener('click', swapPlan);
}

// ---------- Favoriten ----------
const isChosen = p => category === 'Alle' || (category === FAVORITES ? favorites.has(p.row) : p.category === category);
const chosenStops = () => {
  if (category !== OTHERS) return visibleStops().filter(isChosen);
  const rows = new Set(shared.map(f => f.row));
  return stops.filter(p => rows.has(p.row));
};
const noFavorites = () => (category === FAVORITES && !favorites.size ? 'Du hast noch keine Favoriten. Tippe bei einem Ort auf den Stern.' : '');

/** Eigener Kommentar und die Favoriten anderer an einem Ort */
function favoriteNotes(p) {
  const box = element('div', 'fav-notes');
  box.dataset.notes = p.row;
  fillNotes(box, p);
  return box;
}

function fillNotes(box, p) {
  const line = (name, note) => element('p', '', note ? name + ': „' + note + '“' : 'Favorit von ' + name);
  box.replaceChildren(...shared.filter(f => f.row === p.row).map(f => line(f.user, f.note)));
  if (!favorites.has(p.row)) return;
  if (notes[p.row]) box.append(line('Du', notes[p.row]));
  const button = element('button', '', notes[p.row] ? 'Kommentar ändern' : 'Kommentar hinzufügen');
  button.type = 'button';
  button.setAttribute('aria-label', button.textContent + ': ' + p.name);
  button.addEventListener('click', () => {
    notedPlace = p;
    $('notePlace').textContent = p.name;
    $('noteText').value = notes[p.row] || '';
    $('noteHint').textContent = settings.share ? 'Alle Angemeldeten sehen deinen Kommentar.' : 'Nur du siehst ihn, weil du deine Favoriten nicht teilst.';
    $('noteMessage').textContent = '';
    $('noteDialog').showModal();
  });
  box.append(button);
}

async function saveNote(event) {
  event.preventDefault();
  $('noteSave').disabled = true;
  try {
    const p = notedPlace;
    loadId++;
    const answer = await api({ action: 'favorite', row: p.row, on: true, note: $('noteText').value });
    loadId++;
    ({ notes, shared } = answer);
    favorites = new Set(answer.favorites);
    $('noteDialog').close();
    showFavorite(p);
    saveData();
    toast('Kommentar gespeichert');
  } catch (e) {
    $('noteMessage').textContent = e.message;
  } finally {
    $('noteSave').disabled = false;
  }
}

function star(p) {
  const button = element('button', 'button star');
  button.type = 'button';
  button.dataset.star = p.row;
  button.setAttribute('aria-label', p.name + ' als Favorit');
  button.setAttribute('aria-pressed', favorites.has(p.row));
  button.innerHTML = '<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><path d="' + STAR + '" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>';
  button.addEventListener('click', () => withLogin(() => toggleFavorite(p)));
  return button;
}

function stopActions(p) {
  const row = element('div', 'stop-actions');
  row.append(navLink(p));
  if (!p.station) row.append(star(p));
  return row;
}

function showFavorite(p) {
  document.querySelectorAll('[data-star]').forEach(b => { if (b.dataset.star === p.row) b.setAttribute('aria-pressed', favorites.has(p.row)); });
  document.querySelectorAll('[data-notes]').forEach(box => { if (box.dataset.notes === p.row) fillNotes(box, p); });
  markers.get(p.row)?.setIcon(markerIcon(p));
  if (!plan?.stops) return;
  const marked = favoritesOnRoute();
  renderPlanFavorites(marked);
  $('results').querySelectorAll('.stop').forEach((item, i) => fillOthers(item, plan.stops[i], i, marked));
}

/** Zeigt den Stern sofort und nimmt ihn zurück, wenn der Server nicht speichert. */
async function toggleFavorite(p) {
  const on = !favorites.has(p.row), set = value => { if (value) favorites.add(p.row); else favorites.delete(p.row); showFavorite(p); };
  loadId++; // ein gerade laufendes Laden kennt den neuen Stand noch nicht
  set(on);
  try {
    ({ notes, shared } = await api({ action: 'favorite', row: p.row, on }));
    loadId++;
    showFavorite(p);
    saveData();
    toast(on ? 'Als Favorit gemerkt: ' + p.name : 'Kein Favorit mehr: ' + p.name);
  } catch (e) {
    set(!on);
    toast('Nicht gespeichert. ' + e.message);
  }
}

// ---------- Spritpreise ----------
const fuelOn = () => fuelReady && Boolean(settings.fuel);
const hasFuel = p => p.category === 'Tank&Rast';
const inSeconds = n => n + (n === 1 ? ' Sekunde' : ' Sekunden');
const pause = seconds => new Promise(r => setTimeout(r, seconds * 1000));

function showFuelButton() { $('fuelButton').hidden = !fuelOn() || planning; }

/** Platz für den Preis an einem Stopp; leer, wenn es dort nichts zu tanken gibt. */
function priceSlot(p) {
  if (!fuelOn() || !hasFuel(p)) return [];
  const slot = element('div', 'price');
  slot.dataset.row = p.row;
  return [slot];
}

const FRESH = 300; // Sekunden, so lange behält auch der Server einen Preis
const isFresh = data => data === null || Boolean(data) && Date.now() / 1000 - data.at < FRESH;

/** message: was statt eines fehlenden oder neben einem alten Preis steht; busy: ein Abruf läuft noch. */
function fillPrices(places, message, busy) {
  for (const slot of $('results').querySelectorAll('.price')) {
    const place = places.find(p => String(p.row) === slot.dataset.row);
    if (!place) continue;
    const data = prices.get(String(place.row)), price = data?.[settings.fuel];
    const text = element('p'), top = element('div', 'price-top');
    top.append(text);
    if (data && data.open !== false && Number.isFinite(price)) {
      text.append(element('strong', '', euro(price)), ' ' + FUELS[settings.fuel]);
      text.append(element('small', '', data.station + ', Stand ' + clock(data.at) + ' Uhr'));
      if (!place.station && !isFresh(data)) text.append(element('small', 'waiting', message));
    } else if (data === undefined) text.append(element('span', 'waiting', message));
    else {
      text.append(data === null ? 'Für diese Tankstelle gibt es keinen Preis.'
        : data.open === false ? 'Tankstelle gerade geschlossen.' : 'Kein Preis für ' + FUELS[settings.fuel] + ' gemeldet.');
    }
    if (!busy && data !== null && !place.station) {
      const refresh = element('button', 'refresh');
      refresh.type = 'button';
      refresh.setAttribute('aria-label', 'Preis aktualisieren: ' + place.name);
      refresh.innerHTML = '<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true">' + line('M20 5v5h-5M19.5 10A8 8 0 1 0 20 14') + '</svg>';
      refresh.addEventListener('click', () => {
        if (places.every(p => p.station || isFresh(prices.get(String(p.row))))) toast('Der Preis ist noch aktuell. Neue gibt es alle 5 Minuten.');
        else loadPrices(places);
      });
      top.append(refresh);
    }
    const own = data?.open === false ? undefined : price, around = data?.near?.[settings.fuel];
    if (Number.isFinite(own) && around >= own) text.append(element('small', '', 'Günstigster Preis im Umkreis von 10 km'));
    const near = element('button', '', nearLabel(own, around));
    near.type = 'button';
    near.addEventListener('click', () => openNear(place, place.name, own));
    slot.replaceChildren(top, near);
  }
}

/** Holt die Preise der angezeigten Stopps. Tankerkönig erlaubt eine Anfrage je Minute; bis alle da sind, läuft ein Countdown. */
async function loadPrices(shown) {
  const run = ++fuelRun, places = shown.filter(hasFuel), rows = places.filter(p => !p.station).map(p => String(p.row));
  $('fuelSource').hidden = !fuelOn() || !places.length;
  if (!fuelOn() || !places.length) return;
  $('source').hidden = false;
  fillPrices(places, 'Preis wird geladen …', rows.length > 0);
  if (!rows.length) return;
  for (let round = rows.length + 2; round >= 0; round--) { // jede neue Tankstelle kann eine eigene Anfrage brauchen
    let answer;
    try { answer = await api({ action: 'fuel', rows }); } catch (e) { answer = { prices: {}, wait: 0, error: e.message }; }
    if (run !== fuelRun) return;
    for (const [row, data] of Object.entries(answer.prices)) prices.set(row, data);
    if (plan?.fuel) renderPlanFuel();
    const again = answer.wait > 0 && round > 0, until = Date.now() + (answer.wait + 1) * 1000;
    const left = () => 'Preis folgt in ' + inSeconds(Math.max(1, Math.ceil((until - Date.now()) / 1000))) + ', automatisch.';
    fillPrices(places, again ? left() : answer.error || 'Preis gerade nicht verfügbar.', again);
    if (!again) return;
    while (Date.now() < until) { // nur den Text ändern, damit kein Knopf unter dem Finger verschwindet
      await pause(1);
      if (run !== fuelRun) return;
      const text = left();
      $('results').querySelectorAll('.price .waiting').forEach(node => { node.textContent = text; });
    }
    $('results').querySelectorAll('.price .waiting').forEach(node => { node.textContent = 'Preis wird geladen …'; });
  }
}

/**
 * Sucht rund um die geplanten Stopps die günstigsten Tankstellen an der Route, nacheinander, weil nur eine Abfrage pro Minute erlaubt ist.
 * Jeder fertige Abschnitt erscheint sofort.
 */
async function findCheapest() {
  const own = plan, route = own.routes[own.index], fuel = settings.fuel;
  const middle = route.points[route.times.findIndex(t => t >= route.seconds / 2)] || route.points[0];
  const points = own.stops.length ? own.stops : [{ lat: middle[0], lng: middle[1] }];
  const search = own.fuel = { fuel, total: points.length, done: 0, found: [], running: true, text: '' };
  const active = () => plan === own && own.fuel === search;
  const say = text => { search.text = text; renderPlanFuel(); };
  try {
    for (const point of points) {
      say('');
      let answer;
      while (!(answer = await api({ action: 'fuel-near', lat: point.lat, lng: point.lng })).stations) {
        for (let left = answer.wait + 1; left > 0; left--) {
          if (!active()) return;
          say('weiter in ' + inSeconds(left));
          await pause(1);
        }
        if (!active()) return;
      }
      if (!active()) return;
      const near = placesOnRoute(stationPlaces(answer.stations, fuel, answer.at), route);
      const detours = near.length ? await fetchDetours(own.from, own.to, near, route).catch(e => { console.warn(e); return undefined; }) : undefined;
      if (!active()) return;
      const known = new Map([...search.found, ...placesOnRoute(near, route, detours)].map(p => [p.row, p]));
      search.found = cheapest(known.values(), fuel);
      search.done++;
    }
  } catch (e) {
    if (active()) search.error = e.message;
  }
  if (!active()) return;
  search.running = false;
  say('');
}

function renderPlanFuel() {
  $('planFuel').hidden = !fuelOn();
  if (!fuelOn()) return;
  if (plan.fuel && plan.fuel.fuel !== settings.fuel) plan.fuel = null; // anderer Kraftstoff gewählt
  const search = plan.fuel, name = FUELS[settings.fuel];
  $('fuelSource').hidden = false;
  $('planFuelButton').hidden = Boolean(search?.running);
  $('planFuelButton').textContent = search ? 'Neu suchen' : 'Günstigste suchen';
  const status = [];
  if (!search) {
    const n = plan.stops.length;
    status.push('Vergleicht ' + name + ' an der Strecke, im Umkreis von 25 km um ' + (n > 1 ? 'deine ' + n + ' Stopps' : n ? 'deinen Stopp' : 'die Mitte der Strecke') + '.'
      + (n > 1 ? ' Dauert bis zu ' + n + ' Minuten.' : ''));
  } else {
    if (search.running) status.push('Abschnitt ' + (search.done + 1) + ' von ' + search.total + ' wird geprüft' + (search.text ? ', ' + search.text : '') + ' …');
    else if (!search.found.length && !search.error) status.push('Keine offene Tankstelle mit Preis für ' + name + ' an der Strecke gefunden.');
    else if (search.found.length) status.push(name + ', mit höchstens 10 Minuten Umweg.');
    if (search.error) status.push(search.error);
  }
  $('planFuelStatus').textContent = status.join(' ');
  const compare = plan.stops.filter(p => !p.station).map(p => prices.get(p.row)).filter(d => d && d.open !== false && Number.isFinite(d[settings.fuel])).map(d => d[settings.fuel]);
  const reference = compare.length ? Math.min(...compare) : undefined;
  const key = JSON.stringify([search?.found.map(p => p.row + p.station.at), plan.stops.map(p => p.row), reference]);
  if ($('planFuelList').dataset.key === key) return; // der Countdown soll die Knöpfe nicht unter dem Finger austauschen
  $('planFuelList').dataset.key = key;
  $('planFuelList').replaceChildren(...(search?.found || []).map(p => {
    const button = element('button', 'other'), price = p.station[settings.fuel], text = element('span');
    text.append(element('b', 'price-line', euro(price)), p.name);
    const planned = plan.stops.some(s => s.row === p.row || (s.category === 'Tank&Rast' && distanceKm(s.lat, s.lng, p.lat, p.lng) < 0.15));
    const saving = reference > price ? difference(price, reference) + ' als an deinen Stopps' : '';
    button.type = 'button';
    button.disabled = planned;
    text.append(element('small', '', [p.note, 'nach ' + durationText(p.at), p.detour === null ? 'Umweg nicht geprüft' : p.detour >= 60 ? 'Umweg ' + durationText(p.detour) : 'kaum Umweg', saving,
      'Stand ' + clock(p.station.at) + ' Uhr'].filter(Boolean).join(', ')));
    button.append(pictogram(p.category), text, element('strong', '', planned ? 'Geplant' : 'Einplanen'));
    button.addEventListener('click', () => {
      extras.set(p.row, p);
      prices.set(p.row, p.station);
      if (p.detour !== null) (plan.detours[plan.index] ??= new Map()).set(p.row, p.detour);
      pin(p, true);
    });
    return button;
  }));
}

function closeNear() {
  near = null;
  if ($('fuelDialog').open) $('fuelDialog').close();
}

async function openNear(point, title, reference) {
  const own = near = { point: { lat: point.lat, lng: point.lng }, reference, stations: null, all: false };
  $('fuelTitle').textContent = 'Günstig tanken';
  $('fuelList').replaceChildren();
  $('fuelMore').hidden = true;
  $('fuelStatus').textContent = 'Preise werden geladen …';
  own.title = title;
  if (!$('fuelDialog').open) $('fuelDialog').showModal();
  $('fuelDialog').scrollTop = 0;
  try {
    for (let round = 0; round < 3; round++) {
      const answer = await api({ action: 'fuel-near', ...own.point });
      if (near !== own) return;
      if (answer.stations) { Object.assign(own, answer); drawNear(); return; }
      for (let left = answer.wait + 1; left > 0; left--) {
        $('fuelStatus').textContent = 'Preise kommen in ' + inSeconds(left) + '. Tankerkönig erlaubt eine Abfrage pro Minute.';
        await pause(1);
        if (near !== own) return;
      }
    }
    $('fuelStatus').textContent = 'Gerade sind keine Preise abrufbar. Bitte später noch einmal versuchen.';
  } catch (e) {
    if (near === own) $('fuelStatus').textContent = e.message;
  }
}

function drawNear() {
  if (!near?.stations) return;
  const list = nearbyStations(near.stations, near.point, settings.fuel, Number($('fuelRadius').value)), shown = near.all ? list : list.slice(0, 15);
  $('fuelStatus').textContent = (list.length ? FUELS[settings.fuel] + ' rund um ' : 'Keine Tankstelle rund um ') + near.title + ', Stand ' + clock(near.at) + ' Uhr.'
    + (list.length && Number.isFinite(near.reference) ? ' Dort kostet der Liter ' + euro(near.reference) + '.' : '');
  $('fuelList').replaceChildren(...shown.map(s => {
    const item = element('li'), head = element('div', 'station');
    const compare = difference(s.price, near.reference);
    head.append(element('strong', '', s.price === null ? (s.open ? 'Kein Preis' : 'Geschlossen') : euro(s.price)), element('span', '', stationName(s)),
      element('small', '', [compare, s.km.toLocaleString('de-DE', { maximumFractionDigits: 1 }) + ' km', [s.street, s.place].filter(Boolean).join(', ')].filter(Boolean).join(', ')));
    item.append(head, navLink(s));
    return item;
  }));
  $('fuelMore').hidden = shown.length === list.length;
  $('fuelMore').textContent = 'Alle ' + list.length + ' Tankstellen zeigen';
}

async function saveFuelKey(event) {
  event.preventDefault();
  $('fuelMessage').textContent = '';
  if (!$('fuelKey').value.trim() && !(fuelReady && confirm('Schlüssel entfernen? Dann zeigt die App keine Preise mehr.'))) return;
  $('fuelSave').disabled = true;
  try {
    fuelReady = (await api({ action: 'fuel-key', key: $('fuelKey').value })).fuel;
    $('fuelKey').value = '';
    toast(fuelReady ? 'Schlüssel gespeichert' : 'Schlüssel entfernt');
    fillSettings();
    showFuelButton();
  } catch (e) {
    $('fuelMessage').textContent = e.message;
  } finally {
    $('fuelSave').disabled = false;
  }
}

function initFuel() {
  $('settingFuel').replaceChildren(...Object.entries(FUELS).map(([key, name]) => new Option(name, key)), new Option('Keine Preise anzeigen', ''));
  $('fuelForm').addEventListener('submit', saveFuelKey);
  $('fuelButton').addEventListener('click', () => {
    if (current) openNear(current, 'deinen Standort');
    else { setStatus('Dein Standort fehlt noch. Bitte die Standortfreigabe erlauben.'); startGPS(); }
  });
  $('planFuelButton').addEventListener('click', findCheapest);
  $('fuelRadius').addEventListener('change', drawNear);
  $('fuelMore').addEventListener('click', () => { near.all = true; drawNear(); });
  $('fuelNearForm').addEventListener('submit', e => e.preventDefault());
  $('fuelDialog').addEventListener('close', () => { near = null; });
}

// ---------- Kategorien ----------
function drawCategories() {
  $('categories').replaceChildren(...['Alle', FAVORITES, ...(shared.length ? [OTHERS] : []), ...settings.categories].map(name => {
    const chip = element('button', 'chip');
    chip.type = 'button';
    chip.setAttribute('aria-pressed', name === category);
    if (name === FAVORITES || name === OTHERS) chip.append(starPictogram());
    else if (name !== 'Alle') chip.append(pictogram(name));
    chip.append(name);
    chip.addEventListener('click', () => {
      category = name;
      [...$('categories').children].forEach(c => c.setAttribute('aria-pressed', c === chip));
      if (plan) { choosePlan(); return; }
      drawMarkers();
      if (searchId && user) search();
    });
    return chip;
  }));
}

// ---------- Übersichtskarte ----------
function initMap() {
  if (!L) { $('mapCount').textContent = 'Karte nicht geladen'; return; }
  map = L.map('map').setView(GERMANY, 6);
  L.tileLayer(TILES, TILE_OPTIONS).addTo(map);
  routeLayer = L.layerGroup().addTo(map);
  markerLayer = L.markerClusterGroup({ maxClusterRadius: 38, disableClusteringAtZoom: SINGLE_ZOOM, spiderfyOnMaxZoom: false, showCoverageOnHover: false, iconCreateFunction: clusterIcon }).addTo(map);
  const size = () => map.getContainer().classList.toggle('far', map.getZoom() < SIGN_ZOOM);
  $('mapView').addEventListener('change', e => { localStorage.setItem('haltefinder.map', e.target.value); drawMarkers(); });
  map.on('zoomend', size);
  size();
}

/** Nahe Orte als ein Schild mit Anzahl; Antippen zoomt hinein. */
function clusterIcon(cluster) {
  const n = cluster.getChildCount(), size = n < 10 ? 34 : n < 50 ? 40 : 46;
  return L.divIcon({ className: 'cluster', html: element('span', '', n), iconSize: [size, size] });
}

function drawUser() {
  if (!map) return;
  const point = [current.lat, current.lng];
  if (userMarker) userMarker.setLatLng(point);
  else userMarker = L.circleMarker(point, { radius: 10, color: '#17232c', weight: 3, fillColor: '#ffcc00', fillOpacity: 1 }).addTo(map).bindPopup('Dein Standort');
}

function popup(p) {
  const box = document.createDocumentFragment(), edit = element('button', 'button', 'Ort bearbeiten');
  edit.type = 'button';
  edit.addEventListener('click', () => withLogin(() => openPlace(p)));
  box.append(element('h3', '', p.name), element('span', '', p.category));
  if (p.note) box.append(element('span', '', p.note));
  if (!p.station) box.append(favoriteNotes(p));
  box.append(stopActions(p));
  if (!p.station) box.append(edit);
  const content = element('div');
  content.style.display = 'contents';
  content.append(box);
  return content;
}

const icons = new Map(); // ein Schild je Kategorie, einmal mit und einmal ohne Stern
function markerIcon(p) {
  const favorite = favorites.has(p.row), key = p.category + favorite;
  if (!icons.has(key)) icons.set(key, L.divIcon({ className: 'marker' + (favorite ? ' favorite' : ''), html: pictogram(p.category).outerHTML, iconSize: [30, 30], popupAnchor: [0, -12] }));
  return icons.get(key);
}

// Was die Karte zeigt; Suche und Planung bleiben davon unberührt.
const MAP_VIEWS = { all: 'Alle Orte', nofuel: 'Ohne Tankstellen', stops: 'Nur Stopps', route: 'Nur Strecke' };

/** Stopps und Strecke gibt es nur mit einem Plan; ohne ihn gilt „Alle Orte“, die Wahl bleibt aber gemerkt. */
function mapView() {
  const wanted = localStorage.getItem('haltefinder.map'), keys = Object.keys(MAP_VIEWS).slice(0, plan ? 4 : 2), select = $('mapView');
  if (select.options.length !== keys.length) select.replaceChildren(...keys.map(key => new Option(MAP_VIEWS[key], key)));
  select.hidden = !user;
  select.value = keys.includes(wanted) ? wanted : 'all';
  return select.value;
}

function drawMarkers() {
  const view = mapView();
  const items = view === 'stops' ? plan.stops || [] : view === 'route' ? [] : (plan?.places || chosenStops()).filter(p => view === 'all' || !hasFuel(p));
  if (!map) return;
  $('mapCount').textContent = !user ? 'Nicht angemeldet' : view === 'route' ? 'Nur Strecke' : view === 'stops' ? items.length + (items.length === 1 ? ' Stopp' : ' Stopps') : items.length + (items.length === 1 ? ' Ort' : ' Orte') + (plan?.places ? ' an der Strecke' : '');
  const marker = (p, icon, options) => L.marker([p.lat, p.lng], { icon, title: p.name, alt: p.name, ...options }).bindPopup(() => popup(p), { maxHeight: 250 });
  const chosen = view === 'route' ? [] : plan?.stops || [], rows = new Set(chosen.map(p => p.row));
  markerLayer.clearLayers();
  markers.clear();
  for (const p of items) if (!rows.has(p.row)) markers.set(p.row, marker(p, markerIcon(p)));
  markerLayer.addLayers([...markers.values()]);
  routeLayer.clearLayers();
  if (!plan) return;
  const line = plan.routes[plan.index].points;
  L.polyline(line, { color: '#fff', weight: 9, interactive: false }).addTo(routeLayer);
  L.polyline(line, { color: '#00539f', weight: 5, interactive: false }).addTo(routeLayer);
  chosen.forEach((p, i) => marker(p, L.divIcon({ className: 'chosen', html: element('span', '', i + 1), iconSize: [38, 38], popupAnchor: [0, -16] }), { zIndexOffset: 1000 }).addTo(routeLayer));
}

function fitMap() {
  const points = plan ? plan.routes[plan.index].points : stops.map(p => [p.lat, p.lng]);
  if (map && points.length) map.fitBounds(L.latLngBounds(points), { padding: [22, 22], maxZoom: 12 });
}

// ---------- Anmelden ----------
function withLogin(action) {
  if (user) { action(); return; }
  afterLogin = action;
  $('loginMessage').textContent = '';
  $('loginUser').value = localStorage.getItem('haltefinder.user') || '';
  $('loginPin').value = '';
  if (!$('loginDialog').open) $('loginDialog').showModal();
  $($('loginUser').value ? 'loginPin' : 'loginUser').focus();
}

async function login(event) {
  event.preventDefault();
  const button = event.submitter;
  if (button) button.disabled = true;
  try {
    useAccount(await api({ action: 'login', user: $('loginUser').value, pin: $('loginPin').value }));
    localStorage.setItem('haltefinder.user', user);
    $('loginDialog').close();
    await loadStops().catch(e => toast(e.message));
    afterLogin?.();
  } catch (e) {
    $('loginMessage').textContent = e.message;
    $('loginPin').value = '';
    $('loginPin').focus();
  } finally {
    if (button) button.disabled = false;
  }
}

// ---------- Erster Aufruf ----------
function openSetup() {
  if ($('setupDialog').open) return;
  $('mapCount').textContent = 'Noch nicht eingerichtet';
  $('setupDialog').showModal();
  if (!window.isSecureContext) {
    $('setupMessage').textContent = 'Bitte öffne die Seite über https://, damit deine Zugangsdaten geschützt sind.';
    $('setupSave').disabled = true;
  }
}

async function setup(event) {
  event.preventDefault();
  $('setupMessage').textContent = '';
  $('setupSave').disabled = true;
  try {
    useAccount(await api({ action: 'setup', database: $('setupDatabase').value, user: $('setupDbUser').value,
      password: $('setupDbPassword').value, name: $('setupName').value, pin: $('setupPin').value }));
    localStorage.setItem('haltefinder.user', user);
    $('setupForm').reset();
    $('setupDialog').close();
    toast('Eingerichtet. Willkommen, ' + user + '!');
    await loadStops();
  } catch (e) {
    if ($('setupDialog').open) $('setupMessage').textContent = e.message;
    else toast(e.message);
  } finally {
    $('setupSave').disabled = false;
  }
}

// ---------- Einladung annehmen ----------
function openInvite() {
  if (!/^#einladung=[0-9a-f]{32}$/.test(location.hash) || $('setupDialog').open) return;
  if (user) { clearInvite(); toast('Du bist schon als ' + user + ' angemeldet.'); return; }
  $('joinMessage').textContent = '';
  if (!$('joinDialog').open) $('joinDialog').showModal();
}

const clearInvite = () => history.replaceState(null, '', location.pathname);

async function join(event) {
  event.preventDefault();
  $('joinMessage').textContent = '';
  $('joinSave').disabled = true;
  try {
    useAccount(await api({ action: 'join', token: location.hash.split('=')[1], name: $('joinName').value, pin: $('joinPin').value }));
    localStorage.setItem('haltefinder.user', user);
    clearInvite();
    $('joinForm').reset();
    $('joinDialog').close();
    toast('Willkommen, ' + user + '!');
    await loadStops().catch(e => toast(e.message));
  } catch (e) {
    $('joinMessage').textContent = e.message;
  } finally {
    $('joinSave').disabled = false;
  }
}

// ---------- Persönliche Einstellungen ----------
const visibleStops = () => stops.filter(s => settings.categories.includes(s.category) || favorites.has(s.row));

function applyTheme() {
  const theme = settings.theme === 'auto' ? (darkMode.matches ? 'dark' : 'light') : settings.theme;
  document.documentElement.dataset.theme = theme;
}

function applySettings(next) {
  const before = String(settings.categories);
  settings = { ...DEFAULTS, ...next };
  localStorage.setItem('haltefinder.settings', JSON.stringify(settings));
  localStorage.setItem('haltefinder.theme', settings.theme);
  if (category !== FAVORITES && category !== OTHERS && !settings.categories.includes(category)) category = 'Alle';
  applyTheme();
  drawCategories();
  showFuelButton();
  if (plan?.stops) (before === String(settings.categories) ? refreshPlan : choosePlan)();
  else drawMarkers();
}

/** Übernimmt Anmeldestand und Einstellungen vom Server. */
function useAccount(account) {
  user = account.user;
  if (account.settings) {
    if (JSON.stringify(account.settings) !== JSON.stringify(settings)) applySettings(account.settings);
  } else if (user) storeSettings(); // erste Anmeldung: Einstellungen dieses Handys mitnehmen
  if ($('settingsDialog').open) fillSettings();
}

async function storeSettings() {
  if (!user) return;
  try {
    await api({ action: 'settings', settings });
    $('settingsMessage').textContent = '';
  } catch (e) {
    $('settingsMessage').textContent = 'Nur auf diesem Handy gespeichert. ' + e.message;
  }
}

function fillSettings() {
  $('accountText').textContent = user ? 'Angemeldet als ' + user + '. Die Einstellungen gelten auf allen deinen Handys.'
    : 'Nicht angemeldet. Die Einstellungen gelten nur auf diesem Handy.';
  $('accountButton').textContent = user ? 'Abmelden' : 'Anmelden';
  document.querySelectorAll('#settingsCategories input').forEach(i => { i.checked = settings.categories.includes(i.value); });
  $('settingNavigation').value = settings.navigation;
  $('settingFuel').value = settings.fuel;
  $('settingCount').value = settings.count;
  $('settingTheme').value = settings.theme;
  $('settingAhead').checked = settings.ahead;
  $('settingShare').checked = settings.share;
  $('resetArea').hidden = !people.length;
  const person = $('resetPerson').value;
  $('resetPerson').replaceChildren(...people.map(name => new Option(name, name)));
  if (people.includes(person)) $('resetPerson').value = person;
  $('pinForm').hidden = $('fuelForm').hidden = !user;
  $('fuelKeyText').textContent = fuelReady ? 'Ein Schlüssel ist eingetragen und gilt für alle Personen. Hier kannst du ihn ersetzen.'
    : 'Dafür braucht die App einen kostenlosen Schlüssel von onboarding.tankerkoenig.de. Er gilt für alle Personen und bleibt auf dem Server.';
}

async function shareInvite() {
  $('memberMessage').textContent = '';
  $('inviteButton').disabled = true;
  try {
    const { token } = await api({ action: 'invite' });
    const url = location.origin + location.pathname + '#einladung=' + token;
    $('inviteLink').value = url;
    $('inviteBox').hidden = false; // bleibt sichtbar, falls das Teilen nicht klappt
    if (navigator.share) await navigator.share({ title: 'Mein Haltefinder', text: 'Einladung zum Haltefinder', url }).catch(() => {});
    else await navigator.clipboard.writeText(url).then(() => toast('Link kopiert'), () => {});
  } catch (e) {
    $('memberMessage').textContent = e.message;
  } finally {
    $('inviteButton').disabled = false;
  }
}

async function shareReset() {
  const name = $('resetPerson').value;
  if (!confirm('Link für eine neue PIN von ' + name + ' erstellen? Schick ihn nur an ' + name + ' selbst.')) return;
  $('resetMessage').textContent = '';
  $('resetButton').disabled = true;
  try {
    const { token } = await api({ action: 'reset-link', user: name });
    const url = location.origin + location.pathname + '#pin=' + token;
    $('resetLink').value = url;
    $('resetBox').hidden = false;
    if (navigator.share) await navigator.share({ title: 'Mein Haltefinder', text: 'Neue PIN für den Haltefinder', url }).catch(() => {});
    else await navigator.clipboard.writeText(url).then(() => toast('Link kopiert'), () => {});
  } catch (e) {
    $('resetMessage').textContent = e.message;
  } finally {
    $('resetButton').disabled = false;
  }
}

/** Fragt einmal je Link nach, wenn jemand für das eigene Konto eine neue PIN angefordert hat. */
async function askReset(reset) {
  if (!reset || askedReset === reset.expires) return;
  askedReset = reset.expires;
  await pause(0); // erst die Seite zeigen
  if (confirm(reset.by + ' hat einen Link erstellt, mit dem sich deine PIN ändern lässt. Hast du darum gebeten?\n\n„Abbrechen“ macht den Link ungültig.')) return;
  try {
    await api({ action: 'reset-cancel' });
    toast('Der Link ist ungültig. Deine PIN bleibt.');
  } catch (e) {
    askedReset = null; // beim nächsten Laden erneut fragen
    toast(e.message);
  }
}

function openReset() {
  if (!/^#pin=[0-9a-f]{32}$/.test(location.hash) || $('setupDialog').open) return;
  $('resetDialogMessage').textContent = '';
  if (!$('resetDialog').open) $('resetDialog').showModal();
}

async function savePin(event) {
  event.preventDefault();
  $('resetDialogMessage').textContent = '';
  $('resetSave').disabled = true;
  try {
    const account = await api({ action: 'reset', token: location.hash.split('=')[1], pin: $('resetNewPin').value });
    if (user) signedOut();
    useAccount(account);
    localStorage.setItem('haltefinder.user', user);
    clearInvite();
    $('resetForm').reset();
    $('resetDialog').close();
    toast('Neue PIN gespeichert. Hallo ' + user + '!');
    await loadStops().catch(e => toast(e.message));
  } catch (e) {
    $('resetDialogMessage').textContent = e.message;
  } finally {
    $('resetSave').disabled = false;
  }
}

async function logoutAll() {
  if (!confirm('Dich auf allen Handys abmelden?')) return;
  try {
    await api({ action: 'logout-all' });
    signedOut();
    toast('Auf allen Handys abgemeldet');
  } catch (e) { $('memberMessage').textContent = e.message; }
}

async function changePin(event) {
  event.preventDefault();
  $('memberMessage').textContent = '';
  $('pinSave').disabled = true;
  try {
    await api({ action: 'pin', pin: $('newPin').value });
    $('newPin').value = '';
    toast('PIN geändert');
  } catch (e) {
    $('memberMessage').textContent = e.message;
  } finally {
    $('pinSave').disabled = false;
  }
}

function openSettings() {
  $('settingsMessage').textContent = $('memberMessage').textContent = $('newPin').value = $('fuelMessage').textContent = $('fuelKey').value = '';
  $('inviteBox').hidden = $('resetBox').hidden = true;
  $('resetMessage').textContent = '';
  fillSettings();
  $('settingsDialog').showModal();
  $('settingsDialog').scrollTop = 0;
}

function changeSettings() {
  const categories = [...document.querySelectorAll('#settingsCategories input:checked')].map(i => i.value);
  if (!categories.length) {
    fillSettings();
    $('settingsMessage').textContent = 'Mindestens eine Kategorie muss ausgewählt sein.';
    return;
  }
  $('settingsMessage').textContent = '';
  applySettings({ categories, navigation: $('settingNavigation').value, count: Number($('settingCount').value),
    theme: $('settingTheme').value, ahead: $('settingAhead').checked, share: $('settingShare').checked, fuel: $('settingFuel').value });
  storeSettings();
}

async function switchAccount() {
  if (!user) { withLogin(() => {}); return; }
  try {
    await api({ action: 'logout' });
    signedOut();
  } catch (e) { $('settingsMessage').textContent = e.message; }
}

function initSettings() {
  $('settingsCategories').append(...CATEGORIES.map(name => {
    const label = element('label', 'check'), input = element('input');
    input.type = 'checkbox'; input.value = name;
    const text = element('span', '', name);
    if (CATEGORY_HINTS[name]) text.append(element('small', '', CATEGORY_HINTS[name]));
    label.append(input, pictogram(name), text);
    return label;
  }));
  $('settingNavigation').replaceChildren(...Object.entries(NAVIGATION).map(([key, app]) => new Option(app.name, key)));
  $('settingsButton').addEventListener('click', openSettings);
  $('settingsForm').addEventListener('change', changeSettings);
  $('settingsForm').addEventListener('submit', e => e.preventDefault());
  $('settingsDialog').addEventListener('close', () => { if (searchId && user && !planning) search(); });
  $('accountButton').addEventListener('click', switchAccount);
  $('inviteButton').addEventListener('click', shareInvite);
  $('resetButton').addEventListener('click', shareReset);
  $('resetForm').addEventListener('submit', savePin);
  $('resetLink').addEventListener('focus', e => e.target.select());
  $('inviteLink').addEventListener('focus', e => e.target.select());
  $('logoutAllButton').addEventListener('click', logoutAll);
  $('pinForm').addEventListener('submit', changePin);
  darkMode.addEventListener('change', applyTheme);
}

// ---------- Ort hinzufügen / bearbeiten ----------
const newRow = () => 'neu-' + [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');

const showCategoryHint = () => { $('placeCategoryHint').textContent = CATEGORY_HINTS[$('placeCategory').value] || ''; };

function openPlace(place) {
  editingRow = place?.row || newRow();
  $('placeTitle').textContent = place ? 'Ort bearbeiten' : 'Ort hinzufügen';
  $('placeDelete').hidden = !place;
  $('placeSave').textContent = place ? 'Änderungen speichern' : 'Ort speichern';
  const lists = new Set(stops.map(s => s.list));
  lists.delete(DEFAULT_LIST);
  $('placeList').replaceChildren(...[DEFAULT_LIST, ...[...lists].sort((a, b) => a.localeCompare(b, 'de'))].map(v => new Option(v, v)));
  $('placeName').value = place?.name || '';
  $('placeCategory').value = place?.category || '';
  showCategoryHint();
  $('placeList').value = place?.list || DEFAULT_LIST;
  $('placeNote').value = place?.note || '';
  $('placeOneSided').checked = Boolean(place?.oneSided);
  $('placeCoords').textContent = 'Noch kein Standort ausgewählt.';
  $('placeMessage').textContent = '';
  picked = null;
  $('placeDialog').showModal();
  $('placeDialog').scrollTop = 0;
  initPicker();
  pickerMarker?.remove();
  pickerMarker = null;
  if (place) pick(place.lat, place.lng, true);
  else if (current) pickerMap?.setView([current.lat, current.lng], 14);
}

function initPicker() {
  if (!L) return;
  if (pickerMap) { pickerMap.invalidateSize(); return; }
  pickerMap = L.map('pickerMap').setView(GERMANY, 6);
  L.tileLayer(TILES, TILE_OPTIONS).addTo(pickerMap);
  pickerMap.on('click', e => { const p = e.latlng.wrap(); pick(p.lat, p.lng, false); });
}

function pick(lat, lng, center) {
  picked = { lat, lng };
  $('placeCoords').textContent = 'Ausgewählt: ' + coords(picked, 5);
  if (!pickerMap) return;
  if (pickerMarker) pickerMarker.setLatLng([lat, lng]);
  else {
    pickerMarker = L.marker([lat, lng], { draggable: true, alt: 'Ausgewählter Standort' }).addTo(pickerMap);
    pickerMarker.on('dragend', e => { const p = e.target.getLatLng().wrap(); pick(p.lat, p.lng, false); });
  }
  if (center) pickerMap.setView([lat, lng], Math.max(pickerMap.getZoom(), 14));
}

function pickGPS() {
  if (!navigator.geolocation) { $('placeCoords').textContent = 'GPS wird von diesem Browser nicht unterstützt.'; return; }
  $('placeCoords').textContent = 'GPS wird ermittelt …';
  const row = editingRow;
  navigator.geolocation.getCurrentPosition(p => {
    onPosition(p);
    if (row === editingRow && $('placeDialog').open) pick(p.coords.latitude, p.coords.longitude, true);
  }, e => { $('placeCoords').textContent = e.code === 1 ? 'Standortfreigabe verweigert.' : 'Standort nicht verfügbar. Bitte auf der Karte auswählen.'; },
  { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
}

async function savePlace(event) {
  event.preventDefault();
  const message = $('placeMessage');
  const place = { name: $('placeName').value.trim(), category: $('placeCategory').value, list: $('placeList').value, note: $('placeNote').value.trim(), oneSided: $('placeOneSided').checked, ...picked };
  message.textContent = !place.name ? 'Bitte einen Namen eingeben.' : !place.category ? 'Bitte eine Kategorie auswählen.'
    : !picked ? 'Bitte einen Standort auswählen.' : '';
  if (message.textContent) return;
  $('placeSave').disabled = true;
  try {
    const { stop } = await api({ action: 'save', row: editingRow, place });
    $('placeDialog').close();
    toast('Gespeichert: ' + stop.name);
    map?.closePopup();
    loadId++; // ein gerade laufendes Laden kennt die Änderung noch nicht
    version = '';
    const known = stops.some(s => s.row === stop.row);
    stops = known ? stops.map(s => (s.row === stop.row ? stop : s)) : [...stops, stop];
    saveData();
    if (plan) refreshPlan();
    else drawMarkers();
  } catch (e) {
    message.textContent = e.message;
    if (e.status === 401) { user = null; withLogin(() => {}); }
  } finally {
    $('placeSave').disabled = false;
  }
}

async function deletePlace() {
  const row = editingRow, place = stops.find(s => s.row === row);
  if (!place || !confirm(place.name + ' für alle löschen? Das lässt sich nicht rückgängig machen.')) return;
  $('placeDelete').disabled = true;
  try {
    await api({ action: 'delete', row });
    loadId++;
    $('placeDialog').close();
    map?.closePopup();
    version = '';
    stops = stops.filter(s => s.row !== row);
    favorites.delete(row);
    delete notes[row];
    shared = shared.filter(f => f.row !== row);
    unpin(row);
    saveData();
    drawCategories();
    if (plan) refreshPlan();
    else {
      drawMarkers();
      $('results').querySelectorAll('[data-star]').forEach(b => { if (b.dataset.star === row) b.closest('.stop')?.remove(); });
    }
    toast('Gelöscht: ' + place.name);
  } catch (e) {
    $('placeMessage').textContent = e.message;
  } finally {
    $('placeDelete').disabled = false;
  }
}

// ---------- Start ----------
async function start() {
  initSettings();
  initPlanner();
  initFuel();
  drawCategories();
  $('placeCategory').replaceChildren(new Option('Kategorie auswählen …', ''), ...CATEGORIES.map(v => new Option(v, v)));
  initMap();
  $('gpsButton').addEventListener('click', startGPS);
  $('searchButton').addEventListener('click', search);
  $('addButton').addEventListener('click', () => withLogin(() => openPlace(null)));
  $('pickerCenterButton').addEventListener('click', () => { const c = pickerMap?.getCenter().wrap(); if (c) pick(c.lat, c.lng, false); });
  $('pickerGpsButton').addEventListener('click', pickGPS);
  $('placeForm').addEventListener('submit', savePlace);
  $('placeDelete').addEventListener('click', deletePlace);
  $('noteForm').addEventListener('submit', saveNote);
  $('placeCategory').addEventListener('change', showCategoryHint);
  $('loginForm').addEventListener('submit', login);
  $('setupForm').addEventListener('submit', setup);
  $('joinForm').addEventListener('submit', join);
  window.addEventListener('hashchange', () => { openInvite(); openReset(); });
  window.addEventListener('online', () => loadStops().catch(() => {}));
  startOffline();
  $('setupDialog').addEventListener('cancel', e => e.preventDefault());
  document.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => b.closest('dialog').close()));
  // Änderungen anderer Geräte übernehmen, sobald die App wieder in den Vordergrund kommt.
  document.addEventListener('visibilitychange', () => { if (document.hidden) return; fillStart(); loadStops().catch(() => {}); });
  startGPS();
  showSaved();
  try {
    await loadStops();
    openInvite();
    openReset();
    if (!user && !document.querySelector('dialog[open]')) withLogin(() => {});
  } catch (e) {
    $('mapCount').textContent = 'Orte nicht geladen';
    toast(e.message);
  }
}
start();
