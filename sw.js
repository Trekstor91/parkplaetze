// Hält die App-Dateien für unterwegs ohne Netz bereit, je Version als Ganzes: So laufen nie alte und neue Dateien zusammen.
// Eine neue Version lädt im Hintergrund, danach startet die Seite neu, wenn gerade nichts offen ist (js/app.js).
// Daten (api.php) und Kartenkacheln laufen nicht hierüber; Orte und Plan merkt sich js/offline.js.
const CACHE = 'haltefinder-Entwicklung'; // die Version setzt scripts/build.sh
const FILES = ['./', 'css/style.css', 'js/app.js', 'js/fuel.js', 'js/offline.js', 'js/plan.js', 'js/search.js', 'icon.svg', 'icon-180.png', 'icon-192.png', 'manifest.webmanifest',
  'vendor/leaflet/leaflet.css', 'vendor/leaflet/leaflet.js', 'vendor/leaflet/images/marker-icon.png', 'vendor/leaflet/images/marker-icon-2x.png', 'vendor/leaflet/images/marker-shadow.png',
  'vendor/markercluster/MarkerCluster.css', 'vendor/markercluster/leaflet.markercluster.js', 'vendor/overpass/overpass-latin-wght-normal.woff2'];

self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(cache => cache.addAll(FILES.map(f => new Request(f, { cache: 'no-cache' })))));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('haltefinder-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url), scope = new URL(self.registration.scope).pathname;
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  const home = e.request.mode === 'navigate' && [scope, scope + 'index.html'].includes(url.pathname);
  if (!home && !FILES.some(f => scope + f === url.pathname)) return;
  e.respondWith(caches.open(CACHE).then(cache => cache.match(home ? './' : url.origin + url.pathname)).then(saved => saved || fetch(e.request)));
});
