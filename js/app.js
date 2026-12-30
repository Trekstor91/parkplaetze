import { CATEGORIES, DEFAULT_LIST, bearing, createBackend, distanceKm, mapsUrl } from './backend.js';

const $ = id => document.getElementById(id);
const L = window.L;
const TILES = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const TILE_OPTIONS = { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap-Mitwirkende</a>' };
const GERMANY = [51.2, 10.4];
const SYMBOLS = { 'Tank&Rast': '⛽', 'Raststätte mit WC': '☕', 'Parkplatz mit WC': '🚻', 'Parkplatz ohne WC': '🅿️',
  'Schnellrestaurants': '🍔', 'WC / Wickeln': '🚻', 'Baby / Wickelstation': '👶', 'Bäckerei & Sonstige Läden': 'ℹ️' };

let backend = null, current = null, heading = null, watchId = null, previousFix = null;
let map = null, userMarker = null, markerLayer = null, mapFitted = false;
let pickerMap = null, pickerMarker = null, placeGPS = null, editingRow = null, searchId = 0;

const setStatus = text => { $('status').textContent = text; };
const coords = (p, digits) => p.lat.toFixed(digits) + ', ' + p.lng.toFixed(digits);
const visibleNote = note => String(note || '').split(/\s*\|\s*Auch enthalten in:/i)[0].replace(/^Auch enthalten in:.*$/i, '').trim();

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function navLink(className, href, text) {
  const a = element('a', className, text);
  a.href = href; a.target = '_blank'; a.rel = 'noopener';
  return a;
}

function fillSelect(select, values, first) {
  const previous = select.value;
  select.replaceChildren(...(first ? [first] : []), ...values.map(v => new Option(v, v)));
  if ([...select.options].some(o => o.value === previous)) select.value = previous;
}

// ---------- Seitenbereiche ----------
function showPage(id) {
  $('addPage').classList.toggle('page-hidden', id !== 'addPage');
  $('stopsPage').classList.toggle('page-hidden', id !== 'stopsPage');
  if (!id) { window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
  $(id).scrollIntoView({ behavior: 'smooth', block: 'start' });
  if (id === 'addPage') initPlacePicker();
}

function resetForm(place) {
  editingRow = place ? place.row : null;
  document.querySelector('#quickAddForm h2').textContent = place ? 'Standort bearbeiten' : 'Neuen Ort hinzufügen';
  $('savePlaceButton').textContent = place ? 'Änderungen speichern' : '＋ Platz speichern';
  $('newPlaceName').value = place?.name || '';
  $('newPlaceCategory').value = place?.category || '';
  $('newPlaceList').value = place?.list || DEFAULT_LIST;
  $('newPlaceNote').value = place?.note || '';
  $('newPlaceCoords').textContent = 'Noch kein Standort ausgewählt. Du kannst GPS übernehmen oder direkt auf der Karte tippen.';
  placeGPS = null;
  if (pickerMarker) { pickerMarker.remove(); pickerMarker = null; }
}

function openAddPage() {
  resetForm(null);
  $('savePlaceStatus').textContent = 'Der Platz wird auf diesem Gerät gespeichert und auf der Karte angezeigt.';
  showPage('addPage');
  if (current) pickerMap?.setView([current.lat, current.lng], 14);
}

function openEditPage(place) {
  resetForm(place);
  $('savePlaceStatus').textContent = 'Die Änderung wird auf diesem Gerät gespeichert.';
  showPage('addPage');
  setPickerLocation(place.lat, place.lng, true);
}

// ---------- GPS ----------
function updateHeading(p, now, lat, lng) {
  const moved = previousFix ? distanceKm(previousFix.lat, previousFix.lng, lat, lng) * 1000 : 0;
  const elapsed = previousFix ? (now - previousFix.time) / 1000 : 0;
  if (Number.isFinite(p.coords.heading) && p.coords.speed > 1.2) heading = p.coords.heading;
  else if (moved > 18 && elapsed > 1) heading = bearing(previousFix.lat, previousFix.lng, lat, lng);
  if (!previousFix || moved > 8 || elapsed > 12) previousFix = { lat, lng, time: now };
}

function startGPS() {
  if (!navigator.geolocation) { setStatus('Dieser Browser unterstützt keine Standortbestimmung.'); return; }
  setStatus('GPS wird gesucht …');
  $('gpsButton').disabled = true;
  const success = p => {
    const lat = p.coords.latitude, lng = p.coords.longitude;
    updateHeading(p, Date.now(), lat, lng);
    current = { lat, lng };
    updateUserMarker();
    $('position').textContent = coords(current, 5);
    $('gpsmeta').textContent = 'GPS-Genauigkeit ca. ' + Math.round(p.coords.accuracy || 0) + ' m · ' + (heading === null
      ? 'Fahrtrichtung nicht erkannt · Suche nach Entfernung möglich' : 'Fahrtrichtung erkannt: ' + Math.round(heading) + '°');
    setStatus(heading === null ? 'Standort gefunden. Du kannst Stopps nach Entfernung suchen.'
      : 'Standort und Fahrtrichtung erkannt. Du kannst suchen.');
    $('gpsButton').disabled = false;
  };
  const failure = e => {
    $('gpsButton').disabled = false;
    setStatus('GPS-Fehler: ' + ({ 1: 'Standortfreigabe verweigert. Bitte die Standortberechtigung im Browser erlauben.',
      2: 'Standort derzeit nicht verfügbar. Bitte GPS prüfen.', 3: 'GPS-Zeitüberschreitung. Bitte erneut versuchen.' }[e.code] || e.message));
    // Nach einer Ablehnung liefert die Beobachtung nichts mehr; der nächste Tipp startet sie neu.
    if (e.code === 1 && watchId !== null) { navigator.geolocation.clearWatch(watchId); watchId = null; }
  };
  const options = { enableHighAccuracy: true, timeout: 20000 };
  if (watchId === null) watchId = navigator.geolocation.watchPosition(success, failure, { ...options, maximumAge: 3000 });
  else navigator.geolocation.getCurrentPosition(success, failure, { ...options, maximumAge: 0 });
}

// ---------- Suche ----------
async function searchStops() {
  const root = $('results'), count = $('count'), button = $('nextStopsButton');
  if (!current) {
    root.textContent = 'Bitte zuerst oben „Standort ermitteln / aktualisieren“ antippen.';
    count.textContent = 'Standort fehlt';
    setStatus('Bitte zuerst den Standort ermitteln.');
    return;
  }
  const id = ++searchId; // nur die jüngste Suche darf anzeigen
  root.textContent = 'Suche läuft …'; count.textContent = 'Suche …'; button.disabled = true;
  try {
    const data = await backend.findNextStops(current.lat, current.lng, heading, $('category').value);
    if (id === searchId) renderResults(data);
  } catch (e) {
    if (id !== searchId) return;
    setStatus('Suchfehler: ' + e.message);
    root.textContent = 'Die Suche ist fehlgeschlagen: ' + e.message;
    count.textContent = 'Fehler';
  } finally {
    if (id === searchId) button.disabled = false;
  }
}

function renderResults({ stops, message, headingAvailable, geocodedCount }) {
  const root = $('results');
  root.replaceChildren();
  $('count').textContent = stops.length + ' von 5';
  if (!stops.length) { root.textContent = message; setStatus(message); return; }
  setStatus((headingAvailable ? 'Fahrtrichtung berücksichtigt. ' : 'Fahrtrichtung nicht erkannt – Sortierung nach Entfernung. ')
    + geocodedCount + ' geprüfte Orte.');
  stops.forEach((s, i) => {
    const item = element('div', 'result'), note = visibleNote(s.note);
    item.append(element('h3', '', (i + 1) + '. ' + s.name), element('div', 'meta', s.category),
      element('div', 'metric', s.distanceText + ' · ' + s.durationText));
    if (note) item.append(element('div', 'meta', note));
    item.append(navLink('nav', s.mapsUrl, '🧭 In Google Maps navigieren'));
    root.append(item);
  });
  if (stops.some(s => s.routeAvailable)) {
    const source = element('div', 'small', 'Fahrzeiten ohne Verkehrslage: OSRM / FOSSGIS, ');
    source.append(navLink('', 'https://www.openstreetmap.org/copyright', '© OpenStreetMap-Mitwirkende'));
    root.append(source);
  }
}

// ---------- Übersichtskarte ----------
function initMap() {
  if (!L) { $('mapCount').textContent = 'Karte nicht geladen'; return; }
  map = L.map('haltefinderMap').setView(GERMANY, 6);
  L.tileLayer(TILES, TILE_OPTIONS).addTo(map);
  markerLayer = L.layerGroup().addTo(map);
}

function updateUserMarker() {
  if (!map) return;
  const point = [current.lat, current.lng];
  if (userMarker) userMarker.setLatLng(point);
  else userMarker = L.circleMarker(point, { radius: 9, color: '#fff', weight: 3, fillColor: '#1688ff', fillOpacity: 1 })
    .addTo(map).bindPopup('<b>Dein aktueller Standort</b>');
}

function popupContent(p) {
  const box = element('div'), note = visibleNote(p.note), edit = element('button', 'map-edit', '✏️ Standort bearbeiten');
  edit.type = 'button';
  edit.addEventListener('click', () => openEditPage(p));
  box.append(element('b', '', p.name), element('br'), p.category);
  if (note) box.append(element('br'), note);
  box.append(element('br'), element('small', '', coords(p, 5)), element('br'),
    navLink('map-nav', mapsUrl(p.lat, p.lng), '🧭 Navigation starten'), edit);
  return box;
}

function drawMapMarkers() {
  const category = $('category').value;
  const items = backend.getMapStops().filter(p => category === 'Alle' || p.category === category);
  if (!map) return;
  $('mapCount').textContent = items.length + ' Orte';
  markerLayer.clearLayers();
  for (const p of items) {
    const icon = L.divIcon({ className: '', html: '<div class="map-pin">' + (SYMBOLS[p.category] || 'ℹ️') + '</div>',
      iconSize: [32, 36], iconAnchor: [16, 30], popupAnchor: [0, -28] });
    L.marker([p.lat, p.lng], { icon, title: p.name }).bindPopup(() => popupContent(p)).addTo(markerLayer);
  }
  if (!mapFitted && items.length) {
    const bounds = L.latLngBounds(items.map(p => [p.lat, p.lng]));
    if (current) bounds.extend([current.lat, current.lng]);
    map.fitBounds(bounds, { padding: [22, 22], maxZoom: 12 });
    mapFitted = true;
  }
}

// ---------- Ort hinzufügen / bearbeiten ----------
function initPlacePicker() {
  if (!L) return;
  if (pickerMap) { pickerMap.invalidateSize(); return; }
  pickerMap = L.map('placePickerMap').setView(current ? [current.lat, current.lng] : GERMANY, current ? 14 : 6);
  L.tileLayer(TILES, TILE_OPTIONS).addTo(pickerMap);
  pickerMap.on('click', e => { const p = e.latlng.wrap(); setPickerLocation(p.lat, p.lng, false); });
}

function setPickerLocation(lat, lng, center) {
  placeGPS = { lat, lng };
  $('newPlaceCoords').textContent = 'Ausgewählter Standort: ' + coords(placeGPS, 6);
  if (!pickerMap) return;
  if (pickerMarker) pickerMarker.setLatLng([lat, lng]);
  else {
    pickerMarker = L.marker([lat, lng], { draggable: true }).addTo(pickerMap).bindPopup('Ausgewählter Standort');
    pickerMarker.on('dragend', e => { const p = e.target.getLatLng().wrap(); setPickerLocation(p.lat, p.lng, false); });
  }
  if (center) pickerMap.setView([lat, lng], Math.max(pickerMap.getZoom(), 14));
  pickerMarker.openPopup();
}

function capturePlaceGPS() {
  const out = $('newPlaceCoords');
  if (!navigator.geolocation) { out.textContent = 'GPS wird von diesem Browser nicht unterstützt.'; return; }
  out.textContent = 'GPS wird ermittelt …';
  navigator.geolocation.getCurrentPosition(p => {
    current = { lat: p.coords.latitude, lng: p.coords.longitude };
    updateUserMarker();
    setPickerLocation(current.lat, current.lng, true);
    out.textContent = 'Standort übernommen: ' + coords(current, 6) + ' · Genauigkeit ca. ' + Math.round(p.coords.accuracy || 0) + ' m';
  }, e => { out.textContent = 'GPS-Fehler: ' + (e.code === 1 ? 'Standortfreigabe verweigert.' : e.message || 'Standort nicht verfügbar.'); },
  { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
}

function usePickerCenter() {
  if (!pickerMap) { $('savePlaceStatus').textContent = 'Karte nicht geladen.'; return; }
  const c = pickerMap.getCenter().wrap();
  setPickerLocation(c.lat, c.lng, false);
}

function savePlace() {
  const status = $('savePlaceStatus');
  const payload = { name: $('newPlaceName').value.trim(), category: $('newPlaceCategory').value,
    list: $('newPlaceList').value, note: $('newPlaceNote').value.trim(), ...placeGPS };
  if (!payload.name) { status.textContent = 'Bitte zuerst einen Namen eingeben.'; return; }
  if (!payload.category) { status.textContent = 'Bitte eine Kategorie auswählen.'; return; }
  if (!placeGPS) { status.textContent = 'Bitte zuerst einen Standort auswählen.'; return; }
  try {
    const saved = editingRow === null ? backend.addManualPlace(payload) : backend.updateManualPlace(editingRow, payload);
    status.textContent = (saved.updated ? 'Änderungen gespeichert: ' : 'Gespeichert: ') + saved.name + ' · ' + coords(saved, 5);
    resetForm(null);
    refreshData();
  } catch (e) {
    status.textContent = 'Speichern fehlgeschlagen: ' + e.message;
  }
}

// ---------- Sichern / Einlesen ----------
function exportFile() {
  const a = element('a'), url = URL.createObjectURL(new Blob([backend.exportChanges()], { type: 'application/json' }));
  a.href = url; a.download = 'haltefinder-' + new Date().toISOString().slice(0, 10) + '.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

async function importFile(input) {
  const file = input.files[0];
  if (!file) return;
  try {
    $('transferStatus').textContent = backend.importChanges(await file.text()) + ' Orte übernommen.';
    refreshData();
  } catch (e) {
    $('transferStatus').textContent = 'Einlesen fehlgeschlagen: ' + e.message;
  }
  input.value = '';
}

function refreshData() {
  fillSelect($('newPlaceList'), backend.getSavedLists());
  drawMapMarkers();
}

// ---------- Start ----------
async function start() {
  fillSelect($('category'), CATEGORIES, new Option('Alle Kategorien', 'Alle'));
  fillSelect($('newPlaceCategory'), CATEGORIES, new Option('Kategorie auswählen …', ''));
  initMap();
  try {
    const response = await fetch('data/stops.json');
    if (!response.ok) throw new Error('HTTP ' + response.status);
    backend = createBackend({ stops: await response.json(), storage: localStorage });
    refreshData();
  } catch (e) {
    $('mapCount').textContent = 'Ladefehler';
    setStatus('Kartenorte: ' + e.message);
    return;
  }
  $('gpsButton').addEventListener('click', startGPS);
  $('nextStopsButton').addEventListener('click', searchStops);
  $('category').addEventListener('change', () => { drawMapMarkers(); if (current) searchStops(); });
  $('capturePlaceButton').addEventListener('click', capturePlaceGPS);
  $('pickerCenterButton').addEventListener('click', usePickerCenter);
  $('savePlaceButton').addEventListener('click', savePlace);
  $('exportButton').addEventListener('click', exportFile);
  $('importButton').addEventListener('click', () => $('importFile').click());
  $('importFile').addEventListener('change', e => importFile(e.target));
  const actions = { add: openAddPage, home: () => showPage(null), stops: () => { showPage('stopsPage'); if (current) searchStops(); } };
  document.querySelectorAll('[data-action]').forEach(b => b.addEventListener('click', () => actions[b.dataset.action]()));
  startGPS();
}
start();
