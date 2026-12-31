<?php
// Schnittstelle: GET = Orte und Anmeldestand (mit ?stops=<version> die Orte nur, wenn sie neuer sind), POST {action: …} = alles andere (siehe unten).
declare(strict_types=1);
ini_set('display_errors', '0');
ini_set('precision', '-1'); // Koordinaten ungerundet an die Datenbank geben

const CATEGORIES = ['Tank&Rast', 'Raststätte mit WC', 'Parkplatz mit WC', 'Parkplatz ohne WC',
    'Schnellrestaurants', 'WC / Wickeln', 'Baby / Wickelstation', 'Bäckerei & Sonstige Läden'];
const DEFAULT_LIST = 'Eigene Ergänzungen';
const CONFIG = __DIR__ . '/config.php';
// Fest verdrahtet: Sonst könnte ein Fremder vor der Einrichtung einen eigenen Datenbankserver eintragen.
// Liegt die Datenbank woanders, nach der Einrichtung „host“ in config.php ändern.
const SETUP_HOST = 'localhost';
const COOKIE = 'haltefinder';
const COOKIE_SECONDS = 34560000; // 400 Tage, das Maximum der Browser; verlängert sich bei jeder Nutzung
const SCHEMA = 13; // Stand der Datenbank, siehe upgrade()
// Eine PIN ist kurz, deshalb zählen Fehlversuche je Benutzer und je Adresse: [Zeitraum in Sekunden, erlaubte Versuche]
const LOGIN_LIMITS = [[900, 5], [86400, 20]];
const INVITE_SECONDS = 604800; // Einladungen gelten 7 Tage und nur einmal
const RESET_SECONDS = 86400; // Links für eine vergessene PIN gelten einen Tag und nur einmal
// Spritpreise: https://creativecommons.tankerkoenig.de – eine Anfrage je Minute und Schlüssel, nur auf Wunsch einer Person
const FUEL_API = 'https://creativecommons.tankerkoenig.de/json/';
const FUEL_PAUSE = 60;
const FUEL_FRESH = 300; // so lange gilt ein Preis für alle Personen
const FUEL_CATEGORY = 'Tank&Rast';
const TABLES = [
    'CREATE TABLE IF NOT EXISTS haltefinder_users (id VARCHAR(100) PRIMARY KEY, name VARCHAR(100) NOT NULL,
        pin_hash VARCHAR(255) NOT NULL, settings TEXT NULL)',
    'CREATE TABLE IF NOT EXISTS haltefinder_places (id VARCHAR(40) PRIMARY KEY, position INT NOT NULL AUTO_INCREMENT UNIQUE,
        name VARCHAR(200) NOT NULL, category VARCHAR(50) NOT NULL, list VARCHAR(200) NOT NULL, note VARCHAR(1000) NOT NULL,
        lat DOUBLE NOT NULL, lng DOUBLE NOT NULL, changed_by VARCHAR(100) NULL, changed_at DATETIME NULL)',
    'CREATE TABLE IF NOT EXISTS haltefinder_logins (id INT PRIMARY KEY AUTO_INCREMENT, who CHAR(64) NOT NULL,
        at INT NOT NULL, INDEX (who, at))',
    'CREATE TABLE IF NOT EXISTS haltefinder_invites (token_hash CHAR(64) PRIMARY KEY, expires INT NOT NULL, created_by VARCHAR(100) NOT NULL)',
    // Schlüssel („key“), Zeit der letzten Anfrage („last“) und zwischengespeicherte Preise („price|…“, „near|…“)
    'CREATE TABLE IF NOT EXISTS haltefinder_fuel (id VARCHAR(100) PRIMARY KEY, data MEDIUMTEXT NOT NULL, at INT NOT NULL)',
    // Tankstelle zu einem Ort; station leer: keine gefunden
    'CREATE TABLE IF NOT EXISTS haltefinder_stations (id VARCHAR(40) PRIMARY KEY, station VARCHAR(40) NOT NULL, label VARCHAR(200) NOT NULL,
        lat DOUBLE NOT NULL, lng DOUBLE NOT NULL, at INT NOT NULL)',
    'CREATE TABLE IF NOT EXISTS haltefinder_favorites (user_id VARCHAR(100) NOT NULL, place_id VARCHAR(40) NOT NULL, PRIMARY KEY (user_id, place_id))',
    // höchstens ein Link je Person
    'CREATE TABLE IF NOT EXISTS haltefinder_resets (user_id VARCHAR(100) PRIMARY KEY, token_hash CHAR(64) NOT NULL, expires INT NOT NULL,
        created_by VARCHAR(100) NOT NULL)',
];
const TABLE_OPTIONS = ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin';

class ApiError extends Exception {}

function send(int $status, array $data): void {
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    header('X-Content-Type-Options: nosniff');
    $body = json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR);
    if (strlen($body) > 1000 && function_exists('gzencode') && !ini_get('zlib.output_compression') && preg_match('/\bgzip\b/', $_SERVER['HTTP_ACCEPT_ENCODING'] ?? '')) {
        header('Content-Encoding: gzip');
        header('Vary: Accept-Encoding');
        $body = gzencode($body, 5);
    }
    echo $body;
}

function text($value, int $max): string {
    $value = is_string($value) ? trim($value) : '';
    return preg_match('/^.{0,' . $max . '}/us', $value, $m) ? $m[0] : '';
}

// ---------- Datenbank ----------
function connect(array $c): PDO {
    if (!extension_loaded('pdo_mysql')) {
        throw new ApiError('Die PHP-Erweiterung „pdo_mysql“ fehlt. In cPanel unter „Select PHP Version“ aktivieren.', 500);
    }
    try {
        return new PDO("mysql:host={$c['host']};dbname={$c['database']};charset=utf8mb4", $c['user'], $c['password'], [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
            PDO::ATTR_EMULATE_PREPARES => false,
            PDO::ATTR_TIMEOUT => 5,
        ]);
    } catch (PDOException $e) {
        error_log('Haltefinder: ' . $e->getMessage());
        $texts = [1045 => 'Benutzer oder Passwort der Datenbank stimmt nicht.',
            1044 => 'Der Datenbank-Benutzer hat keinen Zugriff auf diese Datenbank. In cPanel den Benutzer der Datenbank zuordnen.',
            1049 => 'Diese Datenbank gibt es nicht.'];
        throw new ApiError($texts[(int) $e->getCode()] ?? 'Die Datenbank ist nicht erreichbar.', 503);
    }
}

function run(PDO $db, string $sql, array $values = []): PDOStatement {
    $statement = $db->prepare($sql);
    $statement->execute($values);
    return $statement;
}

/** Bringt Tabellen und Grundbestand einer älteren Version auf den aktuellen Stand. */
function upgrade(PDO $db): void {
    try {
        $version = (int) run($db, 'SELECT version FROM haltefinder_schema')->fetchColumn();
    } catch (PDOException $e) {
        if ($e->getCode() !== '42S02') throw $e; // Tabelle fehlt: Version 1
        $version = 1;
    }
    if ($version >= SCHEMA) return;
    // Nur eine Anfrage stellt um, die anderen warten.
    if (!run($db, "SELECT GET_LOCK(CONCAT(DATABASE(), '.haltefinder'), 20)")->fetchColumn()) throw new ApiError('Die Datenbank wird gerade umgestellt. Bitte gleich erneut versuchen.', 503);
    try {
        upgradeTables($db);
        // Erneut lesen: Vielleicht war eine andere Anfrage schneller.
        $version = (int) (run($db, 'SELECT version FROM haltefinder_schema')->fetchColumn() ?: 1);
        if ($version < SCHEMA) {
            $db->beginTransaction();
            insertStops($db, [1 => 260, 2 => 272, 3 => 282, 4 => 282, 5 => 282, 6 => 356, 7 => 509, 8 => 509, 9 => 613, 10 => 644, 11 => 644, 12 => 644][$version]); // höchste Nummer, die die alte Version kannte
            refreshStops($db);
            // Doppelte Orte aus dem Original; von Personen geänderte bleiben
            $db->exec("DELETE FROM haltefinder_places WHERE id IN ('196', '197', '219', '220') AND changed_by IS NULL");
            $db->exec("DELETE FROM haltefinder_places WHERE id = '171'"); // Parkplatz an der A1, auf Wunsch entfernt
            $db->exec('DELETE FROM haltefinder_schema');
            $db->exec('INSERT INTO haltefinder_schema (version) VALUES (' . SCHEMA . ')');
            $db->commit();
        }
    } catch (Throwable $e) {
        if ($db->inTransaction()) $db->rollBack();
        throw $e;
    } finally {
        run($db, "SELECT RELEASE_LOCK(CONCAT(DATABASE(), '.haltefinder'))");
    }
}

function upgradeTables(PDO $db): void {
    $db->exec('CREATE TABLE IF NOT EXISTS haltefinder_schema (version INT PRIMARY KEY) ENGINE=InnoDB');
    foreach (TABLES as $sql) $db->exec($sql . TABLE_OPTIONS); // legt nur Fehlendes an
    // session steigt mit „Auf allen Handys abmelden“ und macht alte Cookies ungültig
    if (!run($db, "SHOW COLUMNS FROM haltefinder_users LIKE 'session'")->fetch()) {
        $db->exec('ALTER TABLE haltefinder_users ADD COLUMN session INT NOT NULL DEFAULT 0');
    }
    if (!run($db, "SHOW COLUMNS FROM haltefinder_favorites LIKE 'note'")->fetch()) {
        $db->exec("ALTER TABLE haltefinder_favorites ADD COLUMN note VARCHAR(300) NOT NULL DEFAULT ''");
    }
    // one_sided: nur von einer Fahrbahnseite erreichbar
    if (!run($db, "SHOW COLUMNS FROM haltefinder_places LIKE 'one_sided'")->fetch()) {
        $db->exec('ALTER TABLE haltefinder_places ADD COLUMN one_sided TINYINT NOT NULL DEFAULT 0');
    }
}

function seedStops(): array {
    $stops = json_decode((string) @file_get_contents(__DIR__ . '/data/stops.json'), true);
    if (!is_array($stops)) throw new ApiError('Die Datei data/stops.json fehlt oder ist beschädigt.', 500);
    return $stops;
}

/** Übernimmt Orte mit einer Nummer über $after; vorhandene bleiben unverändert. */
function insertStops(PDO $db, int $after): void {
    $insert = $db->prepare('INSERT IGNORE INTO haltefinder_places (id, name, category, list, note, lat, lng, one_sided) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    foreach (seedStops() as $s) {
        if ($s['row'] > $after) $insert->execute([(string) $s['row'], $s['name'], $s['category'], $s['list'], $s['note'], $s['lat'], $s['lng'], (int) $s['oneSided']]);
    }
}

/** Bringt vorhandene Standard-Orte auf den Stand der Datei. Von Personen Geändertes bekommt nur die neue Fahrbahnseite. */
function refreshStops(PDO $db): void {
    $side = $db->prepare('UPDATE haltefinder_places SET one_sided = ? WHERE id = ?');
    $all = $db->prepare('UPDATE haltefinder_places SET name = ?, category = ?, note = ?, lat = ?, lng = ? WHERE id = ? AND changed_by IS NULL');
    foreach (seedStops() as $s) {
        $side->execute([(int) $s['oneSided'], (string) $s['row']]);
        $all->execute([$s['name'], $s['category'], $s['note'], $s['lat'], $s['lng'], (string) $s['row']]);
    }
}

function setup(array $in): array {
    $c = ['host' => SETUP_HOST];
    foreach (['database', 'user', 'password'] as $key) $c[$key] = is_string($in[$key] ?? null) ? $in[$key] : '';
    $c['database'] = trim($c['database']);
    $c['user'] = trim($c['user']);
    if (!preg_match('/^[\w-]{1,64}$/D', $c['database'])) throw new ApiError('Bitte den Namen der Datenbank prüfen.', 422);
    if ($c['user'] === '') throw new ApiError('Bitte den Datenbank-Benutzer eingeben.', 422);
    [$name, $pin] = checkPerson($in['name'] ?? null, $in['pin'] ?? null);

    $db = connect($c);
    foreach (TABLES as $sql) $db->exec($sql . TABLE_OPTIONS);
    upgradeTables($db);

    // Exklusiv anlegen: Von zwei gleichzeitigen Einrichtungen gewinnt genau eine.
    $c['secret'] = bin2hex(random_bytes(32));
    $file = @fopen(CONFIG, 'x');
    if (!$file) throw new ApiError('config.php kann nicht angelegt werden. Bitte die Schreibrechte des Ordners prüfen.', 500);
    try {
        @chmod(CONFIG, 0600);
        $db->beginTransaction();
        insertStops($db, 0);
        $db->exec('INSERT IGNORE INTO haltefinder_schema (version) VALUES (' . SCHEMA . ')');
        run($db, 'REPLACE INTO haltefinder_users (id, name, pin_hash) VALUES (?, ?, ?)', [userKey($name), $name, password_hash($pin, PASSWORD_DEFAULT)]);
        $content = "<?php\n// Bei der Einrichtung angelegt. Nicht weitergeben.\nreturn " . var_export($c, true) . ";\n";
        if (fwrite($file, $content) !== strlen($content) || !fflush($file)) throw new ApiError('config.php kann nicht geschrieben werden.', 500);
        $db->commit();
    } catch (Throwable $e) {
        fclose($file);
        unlink(CONFIG); // Einrichtung kann wiederholt werden
        throw $e;
    }
    fclose($file);
    if (function_exists('opcache_invalidate')) @opcache_invalidate(CONFIG, true); // sonst gilt kurz noch eine frühere config.php
    return [$db, $c, findUser($db, userKey($name))];
}

// ---------- Personen ----------
function userKey(string $name): string {
    return function_exists('mb_strtolower') ? mb_strtolower(trim($name), 'UTF-8') : strtolower(trim($name));
}

function checkPerson($name, $pin): array {
    $name = text($name, 100);
    if ($name === '') throw new ApiError('Bitte einen Benutzernamen eingeben.', 422);
    if (!is_string($pin) || !preg_match('/^\d{4,12}$/D', $pin)) throw new ApiError('Die PIN muss aus 4 bis 12 Ziffern bestehen.', 422);
    return [$name, $pin];
}

function findUser(PDO $db, string $id): ?array {
    return run($db, 'SELECT * FROM haltefinder_users WHERE id = ?', [$id])->fetch() ?: null;
}

// Der PIN-Hash steckt in der Signatur: Eine neue PIN meldet die Person überall ab.
function signature(array $user, int $expires, string $secret): string {
    $session = $user['session'] ? "|{$user['session']}" : ''; // 0 weglassen: Cookies aus Version 1 bleiben gültig
    return hash_hmac('sha256', "{$user['id']}|{$user['pin_hash']}|$expires$session", $secret);
}

function currentUser(PDO $db, string $secret): ?array {
    $cookie = $_COOKIE[COOKIE] ?? '';
    if (!is_string($cookie) || !preg_match('/^((?:[0-9a-f]{2}){1,400})\.(\d{1,12})\.([0-9a-f]{64})$/D', $cookie, $m)) return null;
    $id = hex2bin($m[1]);
    if ((int) $m[2] <= time() || !preg_match('//u', $id)) return null;
    $user = findUser($db, $id);
    if (!$user || !hash_equals(signature($user, (int) $m[2], $secret), $m[3])) return null;
    // Höchstens einmal täglich verlängern: So bleibt angemeldet, wer die App nutzt.
    if ((int) $m[2] < time() + COOKIE_SECONDS - 86400) startSession($user, $secret);
    return $user;
}

function setLoginCookie(string $value, int $expires): void {
    setcookie(COOKIE, $value, [
        'expires' => $expires,
        'path' => rtrim(str_replace('\\', '/', dirname($_SERVER['SCRIPT_NAME'])), '/') . '/',
        'secure' => !empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off',
        'httponly' => true,
        'samesite' => 'Strict',
    ]);
}

function startSession(array $user, string $secret): void {
    $expires = time() + COOKIE_SECONDS;
    setLoginCookie(bin2hex($user['id']) . ".$expires." . signature($user, $expires, $secret), $expires);
}

function login(PDO $db, string $name, string $pin): array {
    $id = userKey($name);
    $keys = [hash('sha256', "user|$id"), hash('sha256', 'ip|' . ($_SERVER['REMOTE_ADDR'] ?? ''))];
    $now = time();
    run($db, 'DELETE FROM haltefinder_logins WHERE at <= ?', [$now - 86400]);
    // Versuch vor der Prüfung eintragen, damit parallele Anfragen die Grenze nicht umgehen.
    $attempts = [];
    foreach ($keys as $key) {
        run($db, 'INSERT INTO haltefinder_logins (who, at) VALUES (?, ?)', [$key, $now]);
        $attempts[] = $db->lastInsertId();
    }
    foreach ($keys as $key) foreach (LOGIN_LIMITS as [$seconds, $max]) {
        $count = run($db, 'SELECT COUNT(*) FROM haltefinder_logins WHERE who = ? AND at > ?', [$key, $now - $seconds])->fetchColumn();
        if ($count > $max) {
            run($db, 'DELETE FROM haltefinder_logins WHERE id IN (?, ?)', $attempts);
            throw new ApiError('Zu viele Fehlversuche. Bitte später erneut versuchen.', 429);
        }
    }
    $user = findUser($db, $id);
    if (!$user || !password_verify($pin, $user['pin_hash'])) throw new ApiError('Benutzername oder PIN stimmt nicht.', 403);
    // Die Zählung der Adresse bleibt: Sonst könnte ein bekanntes Konto sie zurücksetzen.
    run($db, 'DELETE FROM haltefinder_logins WHERE who = ? OR id = ?', [$keys[0], $attempts[1]]);
    return $user;
}

/** Was die Oberfläche über die angemeldete Person wissen muss */
function account(?array $user): array {
    if (!$user) return ['user' => null, 'settings' => null];
    $settings = json_decode($user['settings'] ?? 'null', true);
    return ['user' => $user['name'], 'settings' => $settings ? $settings + ['fuel' => 'e5', 'share' => true] : null];
}

function invite(PDO $db, array $user): string {
    $token = bin2hex(random_bytes(16));
    run($db, 'DELETE FROM haltefinder_invites WHERE expires <= ?', [time()]);
    run($db, 'INSERT INTO haltefinder_invites (token_hash, expires, created_by) VALUES (?, ?, ?)',
        [hash('sha256', $token), time() + INVITE_SECONDS, $user['name']]);
    return $token;
}

function joinByInvite(PDO $db, array $in): array {
    [$name, $pin] = checkPerson($in['name'] ?? null, $in['pin'] ?? null);
    $id = userKey($name);
    $db->beginTransaction();
    try {
        // Löschen und Anlegen gehören zusammen: Der Link gilt einmal, bleibt aber gültig, wenn der Name vergeben ist.
        if (!run($db, 'DELETE FROM haltefinder_invites WHERE token_hash = ? AND expires > ?', [hash('sha256', text($in['token'] ?? null, 100)), time()])->rowCount()) {
            throw new ApiError('Diese Einladung ist abgelaufen oder wurde schon benutzt. Bitte lass dir eine neue schicken.', 410);
        }
        if (!run($db, 'INSERT IGNORE INTO haltefinder_users (id, name, pin_hash) VALUES (?, ?, ?)', [$id, $name, password_hash($pin, PASSWORD_DEFAULT)])->rowCount()) {
            throw new ApiError('Diesen Benutzernamen gibt es schon. Bitte wähle einen anderen.', 409);
        }
        $db->commit();
    } catch (Throwable $e) {
        $db->rollBack();
        throw $e;
    }
    return findUser($db, $id);
}

/** Jede angemeldete Person kann einer anderen einen Link für eine neue PIN geben. Die Betroffene sieht das und kann ihn ungültig machen. */
function resetLink(PDO $db, array $user, $name): string {
    $other = findUser($db, userKey(text($name, 100)));
    if (!$other) throw new ApiError('Diese Person gibt es nicht.', 404);
    if ($other['id'] === $user['id']) throw new ApiError('Deine eigene PIN änderst du direkt in den Einstellungen.', 422);
    $token = bin2hex(random_bytes(16));
    run($db, 'DELETE FROM haltefinder_resets WHERE expires <= ?', [time()]);
    run($db, 'REPLACE INTO haltefinder_resets (user_id, token_hash, expires, created_by) VALUES (?, ?, ?, ?)',
        [$other['id'], hash('sha256', $token), time() + RESET_SECONDS, $user['name']]);
    return $token;
}

function pendingReset(PDO $db, array $user): ?array {
    return run($db, 'SELECT created_by AS `by`, expires FROM haltefinder_resets WHERE user_id = ? AND expires > ?', [$user['id'], time()])->fetch() ?: null;
}

function resetPin(PDO $db, array $in): array {
    $pin = $in['pin'] ?? null;
    checkPerson('x', $pin);
    $values = [hash('sha256', text($in['token'] ?? null, 100)), time()];
    $id = run($db, 'SELECT user_id FROM haltefinder_resets WHERE token_hash = ? AND expires > ?', $values)->fetchColumn();
    // Von gleichzeitigen Versuchen löscht nur einer die Zeile: Der Link gilt einmal.
    if ($id === false || !run($db, 'DELETE FROM haltefinder_resets WHERE token_hash = ? AND expires > ?', $values)->rowCount()) {
        throw new ApiError('Dieser Link ist abgelaufen oder wurde schon benutzt. Bitte lass dir einen neuen schicken.', 410);
    }
    $user = findUser($db, $id);
    if (!$user) throw new ApiError('Diese Person gibt es nicht.', 404);
    run($db, 'DELETE FROM haltefinder_logins WHERE who = ?', [hash('sha256', "user|$id")]);
    return changePin($db, $user, $pin);
}

function people(PDO $db, array $user): array {
    return run($db, 'SELECT name FROM haltefinder_users WHERE id <> ? ORDER BY id', [$user['id']])->fetchAll(PDO::FETCH_COLUMN);
}

function changePin(PDO $db, array $user, $pin): array {
    checkPerson($user['name'], $pin);
    run($db, 'DELETE FROM haltefinder_resets WHERE user_id = ?', [$user['id']]); // ein offener Link soll die neue PIN nicht überschreiben
    run($db, 'UPDATE haltefinder_users SET pin_hash = ? WHERE id = ?', [password_hash($pin, PASSWORD_DEFAULT), $user['id']]);
    return findUser($db, $user['id']);
}

function saveSettings(PDO $db, array $user, $in): array {
    $in = is_array($in) ? $in : [];
    $categories = is_array($in['categories'] ?? null) ? $in['categories'] : [];
    $clean = [
        'categories' => array_values(array_filter(CATEGORIES, fn($c) => in_array($c, $categories, true))),
        'navigation' => in_array($in['navigation'] ?? null, ['google', 'apple', 'waze'], true) ? $in['navigation'] : 'google',
        'theme' => in_array($in['theme'] ?? null, ['auto', 'light', 'dark'], true) ? $in['theme'] : 'auto',
        'count' => in_array($in['count'] ?? null, [3, 5, 10], true) ? $in['count'] : 5,
        'ahead' => ($in['ahead'] ?? true) !== false,
        'share' => ($in['share'] ?? true) !== false, // andere sehen meine Favoriten
        'fuel' => in_array($in['fuel'] ?? null, ['e5', 'e10', 'diesel', ''], true) ? $in['fuel'] : 'e5',
    ];
    if (!$clean['categories']) throw new ApiError('Mindestens eine Kategorie muss ausgewählt sein.', 422);
    run($db, 'UPDATE haltefinder_users SET settings = ? WHERE id = ?', [json_encode($clean, JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR), $user['id']]);
    return $clean;
}

// ---------- Orte ----------
function allStops(PDO $db): array {
    return array_map(fn($p) => ['lat' => (float) $p['lat'], 'lng' => (float) $p['lng'], 'oneSided' => (bool) $p['oneSided']] + $p,
        run($db, 'SELECT id AS `row`, name, category, list, note, lat, lng, one_sided AS oneSided FROM haltefinder_places ORDER BY position')->fetchAll());
}

/** Orte mit ihrer Version; kennt das Handy sie schon, reicht die Version. */
function stopsSince(PDO $db, $known): array {
    $stops = allStops($db);
    $version = substr(hash('sha256', json_encode($stops, JSON_THROW_ON_ERROR)), 0, 16);
    return ['version' => $version] + ($known === $version ? [] : ['stops' => $stops]);
}

/** Eigene Favoriten und Kommentare (Ort => Text) und die Favoriten der anderen, soweit sie sie zeigen */
function favorites(PDO $db, array $user): array {
    $favorites = $notes = $shared = [];
    $rows = run($db, 'SELECT f.user_id, f.place_id, f.note, u.name, u.settings FROM haltefinder_favorites f JOIN haltefinder_users u ON u.id = f.user_id
        JOIN haltefinder_places p ON p.id = f.place_id ORDER BY p.position, u.id')->fetchAll();
    foreach ($rows as $f) {
        if ($f['user_id'] === $user['id']) {
            $favorites[] = $f['place_id'];
            if ($f['note'] !== '') $notes[$f['place_id']] = $f['note'];
        } elseif ((json_decode($f['settings'] ?? 'null', true)['share'] ?? true) !== false) {
            $shared[] = ['row' => $f['place_id'], 'user' => $f['name'], 'note' => $f['note']];
        }
    }
    return ['favorites' => $favorites, 'notes' => (object) $notes, 'shared' => $shared];
}

/** note: null lässt den Kommentar, wie er ist */
function setFavorite(PDO $db, array $user, $id, bool $on, $note): array {
    $id = is_string($id) ? $id : '';
    if ($on) {
        if (!run($db, 'SELECT 1 FROM haltefinder_places WHERE id = ?', [$id])->fetchColumn()) throw new ApiError('Dieser Ort wurde nicht gefunden.', 404);
        run($db, 'INSERT IGNORE INTO haltefinder_favorites (user_id, place_id) VALUES (?, ?)', [$user['id'], $id]);
        if (is_string($note)) run($db, 'UPDATE haltefinder_favorites SET note = ? WHERE user_id = ? AND place_id = ?', [text($note, 300), $user['id'], $id]);
    } else run($db, 'DELETE FROM haltefinder_favorites WHERE user_id = ? AND place_id = ?', [$user['id'], $id]);
    return favorites($db, $user);
}

function cleanPlace(array $in): array {
    $name = text($in['name'] ?? null, 200);
    $category = $in['category'] ?? null;
    $lat = $in['lat'] ?? null;
    $lng = $in['lng'] ?? null;
    if ($name === '') throw new ApiError('Bitte einen Namen eingeben.', 422);
    if (!in_array($category, CATEGORIES, true)) throw new ApiError('Bitte eine Kategorie auswählen.', 422);
    if ((!is_int($lat) && !is_float($lat)) || (!is_int($lng) && !is_float($lng)) || abs($lat) > 90 || abs($lng) > 180) {
        throw new ApiError('Bitte einen gültigen Standort auswählen.', 422);
    }
    $list = text($in['list'] ?? null, 200);
    return ['name' => $name, 'category' => $category, 'list' => $list === '' ? DEFAULT_LIST : $list,
        'note' => text($in['note'] ?? null, 1000), 'lat' => $lat, 'lng' => $lng,
        'oneSided' => ($in['oneSided'] ?? false) === true];
}

/** Neue Orte bringen ihre Kennung mit: Ein wiederholter Versuch im Funkloch erzeugt keine Dublette. */
function savePlace(PDO $db, array $user, $id, $place): array {
    $id = is_string($id) ? $id : '';
    if (!preg_match('/^neu-[0-9a-f]{32}$/D', $id) && !run($db, 'SELECT 1 FROM haltefinder_places WHERE id = ?', [$id])->fetchColumn()) {
        throw new ApiError('Dieser Ort wurde nicht gefunden.', 404);
    }
    $p = cleanPlace(is_array($place) ? $place : []);
    run($db, 'INSERT INTO haltefinder_places (id, name, category, list, note, lat, lng, one_sided, changed_by, changed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())
        ON DUPLICATE KEY UPDATE name = VALUES(name), category = VALUES(category), list = VALUES(list), note = VALUES(note),
        lat = VALUES(lat), lng = VALUES(lng), one_sided = VALUES(one_sided), changed_by = VALUES(changed_by), changed_at = VALUES(changed_at)',
        [$id, $p['name'], $p['category'], $p['list'], $p['note'], $p['lat'], $p['lng'], (int) $p['oneSided'], $user['name']]);
    return ['row' => $id] + $p;
}

/** Löscht einen Ort für alle. Standard-Orte kommen durch ein Update nicht zurück. */
function deletePlace(PDO $db, array $user, $id): string {
    $id = is_string($id) ? $id : '';
    $place = run($db, 'SELECT * FROM haltefinder_places WHERE id = ?', [$id])->fetch();
    if (!$place) throw new ApiError('Dieser Ort wurde nicht gefunden.', 404);
    $db->beginTransaction();
    try {
        foreach (['places WHERE id', 'favorites WHERE place_id', 'stations WHERE id'] as $where) run($db, "DELETE FROM haltefinder_$where = ?", [$id]);
        $db->commit();
    } catch (Throwable $e) {
        $db->rollBack();
        throw $e;
    }
    error_log('Haltefinder: Ort gelöscht von ' . $user['name'] . ': ' . json_encode($place, JSON_UNESCAPED_UNICODE)); // für den Notfall
    return $id;
}

// ---------- Spritpreise ----------
function fuelKey(PDO $db): string {
    return (string) run($db, "SELECT data FROM haltefinder_fuel WHERE id = 'key'")->fetchColumn();
}

function fuelStore(PDO $db, string $id, string $data, int $at): void {
    run($db, 'REPLACE INTO haltefinder_fuel (id, data, at) VALUES (?, ?, ?)', [$id, $data, $at]);
}

/** Sekunden, bis die nächste Anfrage erlaubt ist */
function fuelWait(PDO $db): int {
    return max(1, (int) run($db, "SELECT at FROM haltefinder_fuel WHERE id = 'last'")->fetchColumn() + FUEL_PAUSE - time());
}

/** Belegt die eine erlaubte Anfrage je Minute; von gleichzeitigen Versuchen gewinnt einer. */
function fuelTurn(PDO $db): bool {
    run($db, "INSERT IGNORE INTO haltefinder_fuel (id, data, at) VALUES ('last', '', 0)");
    return run($db, "UPDATE haltefinder_fuel SET at = ? WHERE id = 'last' AND at <= ?", [time(), time() - FUEL_PAUSE])->rowCount() === 1;
}

function fuelFetch(string $method, array $query): array {
    $url = FUEL_API . $method . '.php?' . http_build_query($query);
    if (function_exists('curl_init')) {
        $curl = curl_init($url);
        curl_setopt_array($curl, [CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 10, CURLOPT_CONNECTTIMEOUT => 5, CURLOPT_USERAGENT => 'Haltefinder']);
        $body = curl_exec($curl);
    } else {
        $body = @file_get_contents($url, false, stream_context_create(['http' => ['timeout' => 10, 'user_agent' => 'Haltefinder', 'ignore_errors' => true]]));
    }
    $data = is_string($body) ? json_decode($body, true) : null;
    if (!is_array($data)) throw new ApiError('Tankerkönig antwortet gerade nicht.', 502);
    if (($data['ok'] ?? false) !== true) {
        error_log('Haltefinder: Tankerkönig: ' . text($data['message'] ?? null, 200));
        throw new ApiError('Tankerkönig lehnt die Anfrage ab: ' . text($data['message'] ?? 'ohne Angabe', 200), 502);
    }
    return $data;
}

function fuelAmounts(array $s): array {
    $amount = fn($v) => is_int($v) || is_float($v) ? $v : null; // false oder null: nicht gemeldet
    return ['e5' => $amount($s['e5'] ?? null), 'e10' => $amount($s['e10'] ?? null), 'diesel' => $amount($s['diesel'] ?? null)];
}

function meters(float $a, float $b, float $c, float $d): float {
    return hypot(($a - $c) * 110574, ($b - $d) * 111320 * cos(deg2rad($a)));
}

const FUEL_AREA = 'near|%.2F|%.2F';
const FUEL_NEAR = 10000; // Meter, in denen „Ab … in der Nähe“ gilt; wie die Vorauswahl im Fenster

/** Alle Tankstellen im Umkreis von 25 km um den gerundeten Punkt; merkt sich dabei Preis und Tankstelle der eigenen Orte. */
function fuelAround(PDO $db, string $key, float $lat, float $lng): array {
    $lat = round($lat, 2);
    $lng = round($lng, 2);
    $data = fuelFetch('list', ['lat' => $lat, 'lng' => $lng, 'rad' => 25, 'sort' => 'dist', 'type' => 'all', 'apikey' => $key]);
    $now = time();
    $stations = [];
    foreach (is_array($data['stations'] ?? null) ? $data['stations'] : [] as $s) {
        if (!is_array($s) || !is_string($s['id'] ?? null) || !preg_match('/^[0-9a-f-]{36}$/Di', $s['id']) || !is_numeric($s['lat'] ?? null) || !is_numeric($s['lng'] ?? null)) continue;
        $stations[] = ['id' => $s['id'], 'name' => text($s['name'] ?? null, 100), 'brand' => text($s['brand'] ?? null, 60),
            'street' => trim(text($s['street'] ?? null, 100) . ' ' . text($s['houseNumber'] ?? null, 20)), 'place' => text($s['place'] ?? null, 60),
            'lat' => (float) $s['lat'], 'lng' => (float) $s['lng'], 'open' => ($s['isOpen'] ?? null) === true] + fuelAmounts($s);
    }
    $db->beginTransaction();
    try {
        run($db, "DELETE FROM haltefinder_fuel WHERE at < ? AND id NOT IN ('key', 'last')", [$now - 86400]);
        foreach (run($db, 'SELECT id, name, lat, lng, one_sided FROM haltefinder_places WHERE category = ?', [FUEL_CATEGORY])->fetchAll() as $p) {
            if (meters($lat, $lng, (float) $p['lat'], (float) $p['lng']) > 24500) continue; // am Rand könnten nähere Tankstellen fehlen
            $s = matchStation($p, $stations);
            run($db, 'REPLACE INTO haltefinder_stations (id, station, label, lat, lng, at) VALUES (?, ?, ?, ?, ?, ?)',
                [$p['id'], $s['id'] ?? '', $s ? stationLabel($s) : '', $p['lat'], $p['lng'], $now]);
            if ($s) fuelStore($db, 'price|' . $s['id'], json_encode(['open' => $s['open']] + fuelAmounts($s)), $now);
        }
        fuelStore($db, sprintf(FUEL_AREA, $lat, $lng), json_encode($stations, JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR), $now);
        $db->commit();
    } catch (Throwable $e) {
        $db->rollBack();
        throw $e;
    }
    return $stations;
}

function stationLabel(array $s): string {
    $brand = $s['brand'] !== '' && stripos($s['name'], $s['brand']) === false ? $s['brand'] . ', ' : '';
    return text($brand . $s['name'], 200);
}

/**
 * Tankstelle an einem Ort. An der Autobahn liegen oft zwei gegenüber: Die Gegenseite laut Name scheidet aus.
 * Manche Koordinaten der Meldestelle liegen über 1 km daneben, deshalb zählt dort auch derselbe Name („Uttrichshausen Ost“).
 */
function matchStation(array $place, array $stations): ?array {
    $side = '/\b(Nord|Süd|Ost|West)(?:seite)?\b/ui';
    $wanted = $place['one_sided'] && preg_match($side, $place['name'], $m) ? userKey($m[1]) : '';
    $core = $wanted === '' ? '' : userKey(trim(preg_replace('/^.*\b(?:Raststätte|Rasthof|Autohof)\s+/u', '', $place['name'])));
    $best = null;
    $least = INF;
    foreach ($stations as $s) {
        $distance = meters((float) $place['lat'], (float) $place['lng'], $s['lat'], $s['lng']);
        $theirs = $wanted !== '' && preg_match($side, $s['name'] . ' ' . $s['street'], $m) ? userKey($m[1]) : '';
        if ($theirs !== '' && $theirs !== $wanted) continue;
        $named = $theirs !== '' && strpos($core, ' ') !== false && strpos(userKey($s['name'] . ' ' . $s['street']), $core) !== false;
        if ($distance > ($named ? 2500 : ($place['one_sided'] ? 400 : 250))) continue;
        if ($named) $distance -= 2500;
        elseif ($theirs !== '') $distance -= 300;
        if ($s['brand'] !== '' && stripos($place['name'], $s['brand']) !== false) $distance -= 300;
        if ($distance < $least) [$best, $least] = [$s, $distance];
    }
    return $best;
}

/** Preise für bis zu 10 Orte. wait: Sekunden, bis fehlende Preise abrufbar sind; 0, wenn nichts mehr kommt. */
function fuelPrices(PDO $db, $rows): array {
    $key = fuelKey($db);
    if ($key === '') return ['prices' => (object) [], 'wait' => 0];
    $rows = array_slice(array_values(array_unique(array_filter(is_array($rows) ? $rows : [], 'is_string'))), 0, 10);
    if (!$rows) return ['prices' => (object) [], 'wait' => 0];
    [$prices, $unknown, $stale] = knownPrices($db, $rows);
    $error = null;
    if (($unknown || $stale) && fuelTurn($db)) {
        try {
            // Eine einzelne Tankstelle kostet mit Umkreis genauso eine Anfrage wie ohne.
            $center = $unknown[0] ?? (count($stale) === 1 ? reset($stale) : null);
            if ($center) fuelAround($db, $key, (float) $center['lat'], (float) $center['lng']);
            else {
                $data = fuelFetch('prices', ['ids' => implode(',', array_keys($stale)), 'apikey' => $key]);
                foreach (array_keys($stale) as $id) {
                    $p = is_array($data['prices'][$id] ?? null) ? $data['prices'][$id] : [];
                    $status = $p['status'] ?? '';
                    fuelStore($db, "price|$id", json_encode(['open' => $status === 'open' ? true : ($status === 'closed' ? false : null)] + fuelAmounts($p)), time());
                }
            }
        } catch (ApiError $e) {
            $error = $e->getMessage();
        }
        [$prices, $unknown, $stale] = knownPrices($db, $rows);
    }
    $missing = !$error && ($unknown || $stale);
    return ['prices' => (object) $prices, 'wait' => $missing ? fuelWait($db) : 0] + ($error ? ['error' => $error] : []);
}

/** [Preise je Ort (null: keine Tankstelle), Orte ohne bekannte Tankstelle, Tankstelle => Ort mit altem Preis] */
function knownPrices(PDO $db, array $rows): array {
    $prices = $unknown = $stale = [];
    $places = run($db, 'SELECT p.id, p.lat, p.lng, s.station, s.label, s.lat AS station_lat, s.lng AS station_lng, s.at AS mapped, f.data, f.at
        FROM haltefinder_places p LEFT JOIN haltefinder_stations s ON s.id = p.id LEFT JOIN haltefinder_fuel f ON f.id = CONCAT(\'price|\', s.station)
        WHERE p.category = ? AND p.id IN (' . implode(',', array_fill(0, count($rows), '?')) . ')', array_merge([FUEL_CATEGORY], $rows))->fetchAll();
    foreach ($places as $p) {
        $moved = $p['station_lat'] !== $p['lat'] || $p['station_lng'] !== $p['lng'];
        if ($p['station'] === null || $moved || $p['mapped'] < time() - 30 * 86400) $unknown[] = $p; // Zuordnung monatlich erneuern
        elseif ($p['station'] === '') $prices[$p['id']] = null;
        elseif ($p['data'] === null || $p['at'] < time() - FUEL_FRESH) $stale[$p['station']] = $p;
        else $prices[$p['id']] = json_decode($p['data'], true) + ['station' => $p['label'], 'at' => (int) $p['at'], 'near' => cheapestNear($db, (float) $p['lat'], (float) $p['lng'])];
    }
    return [$prices, $unknown, $stale];
}

/** Günstigster offener Preis je Kraftstoff rund um einen Ort, falls dessen Umkreis gerade bekannt ist; fragt nichts ab. */
function cheapestNear(PDO $db, float $lat, float $lng): ?array {
    $data = run($db, 'SELECT data FROM haltefinder_fuel WHERE id = ? AND at >= ?', [sprintf(FUEL_AREA, round($lat, 2), round($lng, 2)), time() - FUEL_FRESH])->fetchColumn();
    if ($data === false) return null;
    $best = ['e5' => null, 'e10' => null, 'diesel' => null];
    foreach (json_decode($data, true) as $s) {
        if (!$s['open'] || meters($lat, $lng, $s['lat'], $s['lng']) > FUEL_NEAR) continue;
        foreach ($best as $fuel => $price) if ($s[$fuel] !== null && ($price === null || $s[$fuel] < $price)) $best[$fuel] = $s[$fuel];
    }
    return $best;
}

/** Tankstellen im Umkreis eines Punkts. Tankerkönig erfährt ihn nur auf etwa 1 km genau. */
function fuelNear(PDO $db, $lat, $lng): array {
    if ((!is_int($lat) && !is_float($lat)) || (!is_int($lng) && !is_float($lng)) || abs($lat) > 90 || abs($lng) > 180) throw new ApiError('Der Standort fehlt.', 422);
    $key = fuelKey($db);
    if ($key === '') throw new ApiError('Für Spritpreise fehlt der Schlüssel von Tankerkönig. Trage ihn in den Einstellungen ein.', 409);
    $id = sprintf(FUEL_AREA, round($lat, 2), round($lng, 2));
    $known = run($db, 'SELECT data, at FROM haltefinder_fuel WHERE id = ? AND at >= ?', [$id, time() - FUEL_FRESH])->fetch();
    if ($known) return ['stations' => json_decode($known['data'], true), 'at' => (int) $known['at'], 'wait' => 0];
    if (!fuelTurn($db)) return ['stations' => null, 'wait' => fuelWait($db)];
    return ['stations' => fuelAround($db, $key, (float) $lat, (float) $lng), 'at' => time(), 'wait' => 0];
}

/** Prüft den Schlüssel mit einer kleinen Anfrage und speichert ihn; leer entfernt ihn. Er verlässt den Server nur Richtung Tankerkönig. */
function saveFuelKey(PDO $db, $key): array {
    $key = strtolower(text($key, 100));
    if ($key === '') {
        run($db, "DELETE FROM haltefinder_fuel WHERE id = 'key'");
        return ['fuel' => false];
    }
    if (!preg_match('/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/D', $key)) throw new ApiError('Das ist kein Schlüssel von Tankerkönig. Er hat 36 Zeichen mit Bindestrichen.', 422);
    if (!fuelTurn($db)) throw new ApiError('Bitte in ' . fuelWait($db) . ' Sekunden noch einmal versuchen.', 429);
    fuelFetch('list', ['lat' => 51.18, 'lng' => 9.37, 'rad' => 1, 'sort' => 'dist', 'type' => 'all', 'apikey' => $key]);
    fuelStore($db, 'key', $key, time());
    return ['fuel' => true];
}

// ---------- Anfrage ----------
function handle(): array {
    $method = $_SERVER['REQUEST_METHOD'];
    $input = [];
    if ($method === 'POST') {
        if (stripos($_SERVER['CONTENT_TYPE'] ?? '', 'application/json') !== 0) throw new ApiError('JSON erwartet.', 415);
        $input = json_decode((string) file_get_contents('php://input', false, null, 0, 20000), true);
        if (!is_array($input)) throw new ApiError('Ungültige Anfrage.', 400);
    } elseif ($method !== 'GET') {
        throw new ApiError('Methode nicht erlaubt.', 405);
    }
    $action = $method === 'GET' ? 'load' : ($input['action'] ?? '');

    if (!is_file(CONFIG)) {
        if ($action === 'load') return ['setup' => true];
        if ($action !== 'setup') throw new ApiError('Die App ist noch nicht eingerichtet.', 503);
        [$db, $config, $user] = setup($input);
        startSession($user, $config['secret']);
        return account($user);
    }
    if ($action === 'setup') throw new ApiError('Die App ist bereits eingerichtet.', 409);

    $config = require CONFIG;
    if (!is_array($config) || strlen($config['secret'] ?? '') < 32) throw new ApiError('config.php ist beschädigt.', 500);
    $db = connect($config);
    upgrade($db);
    if ($action === 'login' || $action === 'join' || $action === 'reset') {
        $user = $action === 'join' ? joinByInvite($db, $input) : ($action === 'reset' ? resetPin($db, $input)
            : login($db, text($input['user'] ?? null, 100), text($input['pin'] ?? null, 12)));
        startSession($user, $config['secret']);
        return account($user);
    }
    if ($action === 'logout') {
        setLoginCookie('', 1);
        return account(null);
    }
    $user = currentUser($db, $config['secret']);
    if ($action === 'load') return ($user ? stopsSince($db, $_GET['stops'] ?? null) + ['fuel' => fuelKey($db) !== '',
        'people' => people($db, $user), 'reset' => pendingReset($db, $user)] + favorites($db, $user) : []) + account($user); // Orte nur für Angemeldete
    if (!$user) throw new ApiError('Bitte zuerst anmelden.', 401);
    if ($action === 'save') return ['stop' => savePlace($db, $user, $input['row'] ?? null, $input['place'] ?? null)];
    if ($action === 'favorite') return setFavorite($db, $user, $input['row'] ?? null, ($input['on'] ?? null) === true, $input['note'] ?? null);
    if ($action === 'delete') return ['deleted' => deletePlace($db, $user, $input['row'] ?? null)];
    if ($action === 'reset-link') return ['token' => resetLink($db, $user, $input['user'] ?? null)];
    if ($action === 'reset-cancel') {
        run($db, 'DELETE FROM haltefinder_resets WHERE user_id = ?', [$user['id']]);
        return ['reset' => null];
    }
    if ($action === 'settings') return ['settings' => saveSettings($db, $user, $input['settings'] ?? null)];
    if ($action === 'fuel') return fuelPrices($db, $input['rows'] ?? null);
    if ($action === 'fuel-near') return fuelNear($db, $input['lat'] ?? null, $input['lng'] ?? null);
    if ($action === 'fuel-key') return saveFuelKey($db, $input['key'] ?? null);
    if ($action === 'invite') return ['token' => invite($db, $user)];
    if ($action === 'logout-all') {
        run($db, 'UPDATE haltefinder_users SET session = session + 1 WHERE id = ?', [$user['id']]);
        setLoginCookie('', 1);
        return account(null);
    }
    if ($action === 'pin') {
        $user = changePin($db, $user, $input['pin'] ?? null);
        startSession($user, $config['secret']); // dieses Handy bleibt angemeldet, alle anderen nicht
        return account($user);
    }
    throw new ApiError('Unbekannte Aktion.', 400);
}

try {
    send(200, handle());
} catch (ApiError $e) {
    send($e->getCode(), ['error' => $e->getMessage()]);
} catch (Throwable $e) {
    error_log('Haltefinder: ' . get_class($e) . ': ' . $e->getMessage() . ' in ' . $e->getFile() . ':' . $e->getLine());
    send(500, ['error' => 'Interner Fehler. Details stehen im Fehlerprotokoll des Servers.']);
}
