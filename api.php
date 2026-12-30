<?php
// Schnittstelle: GET = alle Orte und Anmeldestand, POST {action: login|logout|save|settings}.
declare(strict_types=1);
ini_set('display_errors', '0');

const CATEGORIES = ['Tank&Rast', 'Raststätte mit WC', 'Parkplatz mit WC', 'Parkplatz ohne WC',
    'Schnellrestaurants', 'WC / Wickeln', 'Baby / Wickelstation', 'Bäckerei & Sonstige Läden'];
const DEFAULT_LIST = 'Eigene Ergänzungen';
const STORAGE = __DIR__ . '/storage';
const COOKIE = 'haltefinder';
const COOKIE_SECONDS = 31536000; // ein Jahr angemeldet bleiben
// Eine PIN ist kurz, deshalb zählen Fehlversuche je Benutzer und je Adresse: [Zeitraum in Sekunden, erlaubte Versuche]
const LOGIN_LIMITS = [[900, 5], [86400, 20]];
const GUARD = "<?php exit; ?>\n"; // macht die Datendateien beim direkten Aufruf unlesbar

class ApiError extends Exception {}

function send(int $status, array $data): void {
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    header('X-Content-Type-Options: nosniff');
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR);
}

/** Benutzer aus config.php: [kleingeschriebener Name => [Name, PIN]] */
function users(): array {
    $file = __DIR__ . '/config.php';
    $config = is_file($file) ? require $file : [];
    $users = [];
    foreach (is_array($config) && is_array($config['users'] ?? null) ? $config['users'] : [] as $name => $pin) {
        if (!is_string($pin) || !preg_match('/^\d{4,12}$/D', $pin)) {
            throw new ApiError("config.php: Die PIN von „{$name}“ muss aus 4 bis 12 Ziffern in Anführungszeichen bestehen.", 500);
        }
        $users[userKey((string) $name)] = ['name' => (string) $name, 'pin' => $pin];
    }
    return $users;
}

function userKey(string $name): string {
    $name = trim($name);
    return function_exists('mb_strtolower') ? mb_strtolower($name, 'UTF-8') : strtolower($name);
}

function readStore(string $name): array {
    $file = STORAGE . "/$name.php";
    if (!is_file($file)) return [];
    $raw = file_get_contents($file);
    $data = $raw === false ? null : json_decode(substr($raw, strlen(GUARD)), true);
    if (!is_array($data)) throw new ApiError("Die Datei storage/$name.php ist nicht lesbar.", 500);
    return $data;
}

/** Liest, ändert und schreibt unter Sperre, damit gleichzeitige Geräte sich nichts überschreiben. */
function updateStore(string $name, callable $change) {
    if (!is_dir(STORAGE) && !@mkdir(STORAGE, 0700) && !is_dir(STORAGE)) {
        throw new ApiError('Der Ordner „storage“ kann nicht angelegt werden. Bitte die Schreibrechte prüfen.', 500);
    }
    $lock = @fopen(STORAGE . "/$name.lock", 'c');
    if (!$lock || !flock($lock, LOCK_EX)) throw new ApiError('In den Ordner „storage“ kann nicht geschrieben werden.', 500);
    try {
        $data = readStore($name);
        $result = $change($data);
        $content = GUARD . json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR);
        $temp = STORAGE . "/$name.tmp";
        if (@file_put_contents($temp, $content) !== strlen($content) || !@rename($temp, STORAGE . "/$name.php")) {
            throw new ApiError('Speichern nicht möglich. Bitte Speicherplatz und Schreibrechte prüfen.', 500);
        }
        return $result;
    } finally {
        flock($lock, LOCK_UN);
        fclose($lock);
    }
}

function signature(string $user, string $pin, int $expires, string $secret): string {
    return hash_hmac('sha256', "$user|$pin|$expires", $secret);
}

/** Zufälliger Serverschlüssel: Ohne ihn ließen sich Cookies durch Ausprobieren der PIN fälschen. */
function secret(): string {
    return updateStore('secret', function (array &$data) {
        return $data['key'] = $data['key'] ?? bin2hex(random_bytes(32));
    });
}

/** Schlüssel des angemeldeten Benutzers oder null */
function currentUser(array $users): ?string {
    $cookie = $_COOKIE[COOKIE] ?? '';
    if (!is_string($cookie) || !preg_match('/^([0-9a-f]{2,400})\.(\d{1,12})\.([0-9a-f]{64})$/D', $cookie, $m)) return null;
    $user = strlen($m[1]) % 2 ? '' : hex2bin($m[1]);
    $secret = readStore('secret')['key'] ?? '';
    if ($secret === '' || !isset($users[$user]) || (int) $m[2] <= time()) return null;
    return hash_equals(signature($user, $users[$user]['pin'], (int) $m[2], $secret), $m[3]) ? (string) $user : null;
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

function login(array $users, string $name, string $pin): string {
    $user = userKey($name);
    $keys = [hash('sha256', "user|$user"), hash('sha256', 'ip|' . ($_SERVER['REMOTE_ADDR'] ?? ''))];
    // Versuch vor der Prüfung zählen, damit parallele Anfragen die Grenze nicht umgehen.
    $allowed = updateStore('logins', function (array &$log) use ($keys) {
        $now = time();
        foreach ($log as $key => $times) {
            $log[$key] = array_values(array_filter($times, fn($t) => $t > $now - 86400));
            if (!$log[$key]) unset($log[$key]);
        }
        foreach ($keys as $key) foreach (LOGIN_LIMITS as [$seconds, $max]) {
            if (count(array_filter($log[$key] ?? [], fn($t) => $t > $now - $seconds)) >= $max) return false;
        }
        foreach ($keys as $key) $log[$key][] = $now;
        return true;
    });
    if (!$allowed) throw new ApiError('Zu viele Fehlversuche. Bitte später erneut versuchen.', 429);
    if (!isset($users[$user]) || !hash_equals($users[$user]['pin'], $pin)) throw new ApiError('Benutzername oder PIN stimmt nicht.', 403);
    // Nur den Benutzer freigeben: Sonst könnte ein bekanntes Konto die Zählung der Adresse zurücksetzen.
    updateStore('logins', function (array &$log) use ($keys) {
        unset($log[$keys[0]]);
        array_pop($log[$keys[1]]);
    });
    $expires = time() + COOKIE_SECONDS;
    setLoginCookie(bin2hex($user) . ".$expires." . signature($user, $pin, $expires, secret()), $expires);
    return $user;
}

/** Name und persönliche Einstellungen für die Oberfläche */
function account(array $users, ?string $user): array {
    if ($user === null) return ['user' => null, 'settings' => null];
    return ['user' => $users[$user]['name'], 'settings' => readStore('settings')["u:$user"] ?? null];
}

function saveSettings(string $user, $in): array {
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
    updateStore('settings', function (array &$all) use ($user, $clean) { $all["u:$user"] = $clean; });
    return $clean;
}

function text($value, int $max): string {
    $value = is_string($value) ? trim($value) : '';
    return preg_match('/^.{0,' . $max . '}/us', $value, $m) ? $m[0] : '';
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
        'note' => text($in['note'] ?? null, 1000), 'lat' => $lat, 'lng' => $lng];
}

function baseStops(): array {
    $stops = json_decode((string) @file_get_contents(__DIR__ . '/data/stops.json'), true);
    if (!is_array($stops)) throw new ApiError('Die Datei data/stops.json fehlt oder ist beschädigt.', 500);
    return $stops;
}

function allStops(): array {
    $changes = readStore('places');
    $stops = [];
    foreach (baseStops() as $stop) {
        $row = (string) $stop['row'];
        $stops[] = ['row' => $row] + ($changes[$row] ?? $stop);
        unset($changes[$row]);
    }
    foreach ($changes as $row => $place) $stops[] = ['row' => (string) $row] + $place;
    return $stops;
}

/** Neue Orte bringen ihre Kennung mit: Ein wiederholter Versuch im Funkloch erzeugt keine Dublette. */
function savePlace($row, $place): array {
    $row = is_string($row) ? $row : '';
    $isNew = preg_match('/^neu-[0-9a-f]{32}$/D', $row) === 1;
    if (!$isNew && !in_array($row, array_map('strval', array_column(baseStops(), 'row')), true)) {
        throw new ApiError('Dieser Ort wurde nicht gefunden.', 404);
    }
    $clean = cleanPlace(is_array($place) ? $place : []);
    updateStore('places', function (array &$changes) use ($row, $clean) { $changes[$row] = $clean; });
    return ['row' => $row] + $clean;
}

try {
    $users = users();
    $user = currentUser($users);
    if ($_SERVER['REQUEST_METHOD'] === 'GET') {
        send(200, ['stops' => allStops()] + account($users, $user));
        exit;
    }
    if ($_SERVER['REQUEST_METHOD'] !== 'POST') throw new ApiError('Methode nicht erlaubt.', 405);
    if (stripos($_SERVER['CONTENT_TYPE'] ?? '', 'application/json') !== 0) throw new ApiError('JSON erwartet.', 415);
    $input = json_decode((string) file_get_contents('php://input', false, null, 0, 20000), true);
    if (!is_array($input)) throw new ApiError('Ungültige Anfrage.', 400);
    $action = $input['action'] ?? '';
    if ($action === 'login') {
        if (!$users) throw new ApiError('Noch keine Benutzer eingerichtet: config.sample.php als config.php kopieren und Benutzername mit PIN eintragen.', 503);
        send(200, account($users, login($users, text($input['user'] ?? null, 100), text($input['pin'] ?? null, 12))));
    } elseif ($action === 'logout') {
        setLoginCookie('', 1);
        send(200, account($users, null));
    } elseif ($action !== 'save' && $action !== 'settings') {
        throw new ApiError('Unbekannte Aktion.', 400);
    } elseif ($user === null) {
        throw new ApiError('Bitte zuerst anmelden.', 401);
    } elseif ($action === 'save') {
        send(200, ['stop' => savePlace($input['row'] ?? null, $input['place'] ?? null)]);
    } else {
        send(200, ['settings' => saveSettings($user, $input['settings'] ?? null)]);
    }
} catch (ApiError $e) {
    send($e->getCode(), ['error' => $e->getMessage()]);
} catch (Throwable $e) {
    error_log('Haltefinder: ' . $e);
    send(500, ['error' => 'Interner Fehler. Details stehen im Fehlerprotokoll des Servers.']);
}
