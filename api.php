<?php
// Schnittstelle: GET = Orte und Anmeldestand, POST {action: …} = alles andere (siehe unten).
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
const SCHEMA = 10; // Stand der Datenbank, siehe upgrade()
// Eine PIN ist kurz, deshalb zählen Fehlversuche je Benutzer und je Adresse: [Zeitraum in Sekunden, erlaubte Versuche]
const LOGIN_LIMITS = [[900, 5], [86400, 20]];
const INVITE_SECONDS = 604800; // Einladungen gelten 7 Tage und nur einmal
const TABLES = [
    'CREATE TABLE IF NOT EXISTS haltefinder_users (id VARCHAR(100) PRIMARY KEY, name VARCHAR(100) NOT NULL,
        pin_hash VARCHAR(255) NOT NULL, settings TEXT NULL)',
    'CREATE TABLE IF NOT EXISTS haltefinder_places (id VARCHAR(40) PRIMARY KEY, position INT NOT NULL AUTO_INCREMENT UNIQUE,
        name VARCHAR(200) NOT NULL, category VARCHAR(50) NOT NULL, list VARCHAR(200) NOT NULL, note VARCHAR(1000) NOT NULL,
        lat DOUBLE NOT NULL, lng DOUBLE NOT NULL, changed_by VARCHAR(100) NULL, changed_at DATETIME NULL)',
    'CREATE TABLE IF NOT EXISTS haltefinder_logins (id INT PRIMARY KEY AUTO_INCREMENT, who CHAR(64) NOT NULL,
        at INT NOT NULL, INDEX (who, at))',
    'CREATE TABLE IF NOT EXISTS haltefinder_invites (token_hash CHAR(64) PRIMARY KEY, expires INT NOT NULL, created_by VARCHAR(100) NOT NULL)',
];

class ApiError extends Exception {}

function send(int $status, array $data): void {
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    header('X-Content-Type-Options: nosniff');
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR);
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
            insertStops($db, [1 => 260, 2 => 272, 3 => 282, 4 => 282, 5 => 282, 6 => 356, 7 => 509, 8 => 509, 9 => 613][$version]); // höchste Nummer, die die alte Version kannte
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
    // session steigt mit „Auf allen Handys abmelden“ und macht alte Cookies ungültig
    if (!run($db, "SHOW COLUMNS FROM haltefinder_users LIKE 'session'")->fetch()) {
        $db->exec('ALTER TABLE haltefinder_users ADD COLUMN session INT NOT NULL DEFAULT 0');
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
    foreach (TABLES as $sql) $db->exec("$sql ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin");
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
    return ['user' => $user['name'], 'settings' => json_decode($user['settings'] ?? 'null', true)];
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

function changePin(PDO $db, array $user, $pin): array {
    checkPerson($user['name'], $pin);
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
    if ($action === 'login' || $action === 'join') {
        $user = $action === 'join' ? joinByInvite($db, $input)
            : login($db, text($input['user'] ?? null, 100), text($input['pin'] ?? null, 12));
        startSession($user, $config['secret']);
        return account($user);
    }
    if ($action === 'logout') {
        setLoginCookie('', 1);
        return account(null);
    }
    $user = currentUser($db, $config['secret']);
    if ($action === 'load') return ($user ? ['stops' => allStops($db)] : []) + account($user); // Orte nur für Angemeldete
    if (!$user) throw new ApiError('Bitte zuerst anmelden.', 401);
    if ($action === 'save') return ['stop' => savePlace($db, $user, $input['row'] ?? null, $input['place'] ?? null)];
    if ($action === 'settings') return ['settings' => saveSettings($db, $user, $input['settings'] ?? null)];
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
