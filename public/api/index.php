<?php
declare(strict_types=1);

require_once dirname(__DIR__, 2) . '/server/bootstrap.php';
require_once dirname(__DIR__, 2) . '/server/flowr.php';
require_once dirname(__DIR__, 2) . '/server/oauth.php';
require_once dirname(__DIR__, 2) . '/server/social.php';

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$path = parse_url($_SERVER['REQUEST_URI'] ?? '/api', PHP_URL_PATH) ?: '/api';
$path = '/' . trim((string)preg_replace('#^/api#', '', $path), '/');
if ($method === 'OPTIONS') respond([], 204);

if ($path === '/health' && $method === 'GET') {
    $ok = false;
    try { $ok = (bool)db()->query('SELECT 1')->fetchColumn(); } catch (Throwable $e) { app_log('health db failed', ['m' => $e->getMessage()]); }
    respond(['ok' => true, 'service' => 'flowr-api', 'db' => $ok]);
}

// ---------------------------------------------------------------------------
// Plug endpoints. No session: the token in the path is the credential.
// ---------------------------------------------------------------------------
if (preg_match('#^/plug/([a-f0-9]{40})(/report)?$#', $path, $m)) {
    $d = diffuser_with_tz('d.plug_token = ?', [$m[1]]);
    if (!$d) respond(['error' => 'Unknown plug.'], 404);
    if (empty($m[2]) && $method === 'GET') {
        // A config read counts as a sign of life too.
        mark_seen($d);
        respond(plug_config($d));
    }
    if (!empty($m[2]) && $method === 'POST') {
        record_report($d, json_body(), (string)($_SERVER['REMOTE_ADDR'] ?? ''));
        $fresh = diffuser_with_tz('d.id = ?', [(int)$d['id']]);
        respond(['ok' => true, 'v' => (int)$fresh['settings_version']]);
    }
    respond(['error' => 'Not found.'], 404);
}

// ---------------------------------------------------------------------------
// Bridge endpoints for the Homebridge plugin. The household's bridge token is the credential.
// ---------------------------------------------------------------------------
if (preg_match('#^/bridge/([a-f0-9]{40})(?:/diffusers(?:/(\d+)(/refilled)?)?)?$#', $path, $m)) {
    $stmt = db()->prepare('SELECT id FROM households WHERE bridge_token = ?');
    $stmt->execute([$m[1]]);
    $hid = (int)($stmt->fetchColumn() ?: 0);
    if (!$hid) respond(['error' => 'Unknown bridge token.'], 404);
    $id = isset($m[2]) ? (int)$m[2] : 0;
    if (!$id && $method === 'GET') {
        $q = db()->prepare('SELECT d.*, h.timezone FROM diffusers d JOIN households h ON h.id = d.household_id WHERE d.household_id = ? ORDER BY d.id');
        $q->execute([$hid]);
        respond(['diffusers' => array_map('diffuser_view', $q->fetchAll())]);
    }
    $d = $id ? diffuser_with_tz('d.id = ? AND d.household_id = ?', [$id, $hid]) : null;
    if (!$d) respond(['error' => 'Not found.'], 404);
    if (empty($m[3]) && $method === 'PATCH') {
        update_diffuser($d, json_body());
        respond(['diffuser' => diffuser_view(diffuser_with_tz('d.id = ?', [$id]))]);
    }
    if (!empty($m[3]) && $method === 'POST') {
        refill_diffuser($d, null, null);
        respond(['diffuser' => diffuser_view(diffuser_with_tz('d.id = ?', [$id]))]);
    }
    respond(['error' => 'Not found.'], 404);
}

// ---------------------------------------------------------------------------
// App endpoints (session).
// ---------------------------------------------------------------------------
start_session();

function csrf_token(): string {
    if (empty($_SESSION['csrf'])) $_SESSION['csrf'] = bin2hex(random_bytes(32));
    return $_SESSION['csrf'];
}

function current_user(): array {
    if (empty($_SESSION['user_id'])) respond(['error' => 'Please sign in.'], 401);
    $stmt = db()->prepare('SELECT u.id, u.household_id, u.name, u.email, u.password_hash, u.google_sub, u.apple_sub, u.avatar_v, u.avatar IS NOT NULL AS has_avatar, u.avatar_url, h.timezone FROM users u JOIN households h ON h.id = u.household_id WHERE u.id = ? AND u.active = 1');
    $stmt->execute([(int)$_SESSION['user_id']]);
    $user = $stmt->fetch();
    if (!$user) { session_destroy(); respond(['error' => 'Please sign in.'], 401); }
    return $user;
}

function user_view(array $u): array {
    $hasAvatar = isset($u['has_avatar']) ? (bool)$u['has_avatar'] : !empty($u['avatar']);
    return [
        'id' => (int)$u['id'], 'name' => $u['name'], 'email' => $u['email'], 'timezone' => $u['timezone'],
        'avatar' => $hasAvatar ? '/api/me/avatar.jpg?v=' . (int)($u['avatar_v'] ?? 0) : ($u['avatar_url'] ?? null),
        'sign_ins' => ['password' => !empty($u['password_hash']), 'google' => !empty($u['google_sub']), 'apple' => !empty($u['apple_sub'])],
    ];
}

if ($method !== 'GET') {
    $token = $_SERVER['HTTP_X_CSRF_TOKEN'] ?? '';
    $exempt = in_array($path, ['/auth/login', '/auth/google', '/auth/apple'], true);
    if (!$exempt && ($token === '' || !hash_equals(csrf_token(), $token))) respond(['error' => 'Your session changed. Refresh and try again.'], 419);
}

if ($path === '/auth/login' && $method === 'POST') {
    $b = json_body();
    $stmt = db()->prepare('SELECT u.*, h.timezone FROM users u JOIN households h ON h.id = u.household_id WHERE u.email = ? AND u.active = 1');
    $stmt->execute([strtolower(clean_string($b['email'] ?? '', 190))]);
    $u = $stmt->fetch();
    if (!$u || $u['password_hash'] === null || !password_verify((string)($b['password'] ?? ''), $u['password_hash'])) {
        usleep(400000);
        respond(['error' => "That email and password don't match."], 401);
    }
    session_regenerate_id(true);
    $_SESSION['user_id'] = (int)$u['id'];
    unset($_SESSION['csrf']);
    respond(['user' => user_view($u), 'csrf_token' => csrf_token()]);
}

function finish_signin(array $u): never {
    session_regenerate_id(true);
    $_SESSION['user_id'] = (int)$u['id'];
    unset($_SESSION['csrf']);
    respond(['user' => user_view($u), 'csrf_token' => csrf_token()]);
}

if ($path === '/auth/social-config' && $method === 'GET') {
    $g = social_filter_ids(GOOGLE_OAUTH_CLIENT_IDS); $a = social_filter_ids(APPLE_OAUTH_CLIENT_IDS);
    respond(['google_client_id' => $g[0] ?? '', 'apple_services_id' => $a[0] ?? '']);
}
if ($path === '/auth/google' && $method === 'POST') {
    $ids = social_filter_ids(GOOGLE_OAUTH_CLIENT_IDS);
    if (!$ids) respond(['error' => "Google sign-in isn't set up yet."], 503);
    $b = json_body();
    $c = google_verify_credential((string)($b['credential'] ?? ''), $ids);
    finish_signin(social_signin_user('google', $c['sub'], $c['email'], true, (string)($b['name'] ?? ''), (string)($b['timezone'] ?? ''), $c['picture']));
}
if ($path === '/auth/apple' && $method === 'POST') {
    $ids = social_filter_ids(APPLE_OAUTH_CLIENT_IDS);
    if (!$ids) respond(['error' => "Apple sign-in isn't set up yet."], 503);
    $b = json_body();
    $c = apple_verify_identity_token((string)($b['identity_token'] ?? ''), $ids);
    finish_signin(social_signin_user('apple', $c['sub'], $c['email'], $c['email_verified'], (string)($b['name'] ?? ''), (string)($b['timezone'] ?? '')));
}

if ($path === '/auth/logout' && $method === 'POST') {
    $_SESSION = [];
    session_destroy();
    respond(['ok' => true]);
}

if ($path === '/auth/me' && $method === 'GET') {
    $u = current_user();
    respond(['user' => user_view($u), 'csrf_token' => csrf_token()]);
}

$user = current_user();
$hh = (int)$user['household_id'];

// ---- Profile ----
if ($path === '/me' && $method === 'PATCH') {
    $b = json_body();
    $name = clean_string($b['name'] ?? '', 120);
    if ($name === '') respond(['error' => "Your name can't be empty."], 422);
    db()->prepare('UPDATE users SET name = ? WHERE id = ?')->execute([$name, $user['id']]);
    respond(['user' => user_view(current_user())]);
}
if ($path === '/me/avatar' && $method === 'POST') {
    $b = json_body();
    $data = (string)($b['image'] ?? '');
    if (!preg_match('#^data:image/(png|jpe?g|webp|heic|gif);base64,#', $data)) respond(['error' => "That doesn't look like a photo."], 422);
    $raw = base64_decode(substr($data, strpos($data, ',') + 1), true);
    if ($raw === false || strlen($raw) > 12 * 1024 * 1024) respond(['error' => 'That photo is too big. Try a smaller one.'], 422);
    $img = @imagecreatefromstring($raw);
    if (!$img) respond(['error' => "Couldn't read that photo. Try a JPEG or PNG."], 422);
    // Center-crop to a square and shrink to 256px: small enough to keep in the database.
    $w = imagesx($img); $h = imagesy($img); $side = min($w, $h);
    $out = imagecreatetruecolor(256, 256);
    imagecopyresampled($out, $img, 0, 0, (int)(($w - $side) / 2), (int)(($h - $side) / 2), 256, 256, $side, $side);
    ob_start(); imagejpeg($out, null, 84); $jpg = (string)ob_get_clean();
    db()->prepare('UPDATE users SET avatar = ?, avatar_v = avatar_v + 1 WHERE id = ?')->execute([$jpg, $user['id']]);
    respond(['user' => user_view(current_user())]);
}
if ($path === '/me/avatar' && $method === 'DELETE') {
    db()->prepare('UPDATE users SET avatar = NULL, avatar_url = NULL, avatar_v = avatar_v + 1 WHERE id = ?')->execute([$user['id']]);
    respond(['user' => user_view(current_user())]);
}
if ($path === '/me/avatar.jpg' && $method === 'GET') {
    $s = db()->prepare('SELECT avatar FROM users WHERE id = ?');
    $s->execute([$user['id']]);
    $jpg = $s->fetchColumn();
    if (!$jpg) respond(['error' => 'No photo.'], 404);
    header('Content-Type: image/jpeg');
    header('Cache-Control: private, max-age=31536000, immutable'); // the URL changes with avatar_v
    echo $jpg;
    exit;
}
if ($path === '/me/bridge' && $method === 'GET') {
    $s = db()->prepare('SELECT bridge_token FROM households WHERE id = ?');
    $s->execute([$hh]);
    respond(['bridge_token' => $s->fetchColumn() ?: '', 'server' => rtrim(env('PUBLIC_URL', 'https://flowr.kithold.com'), '/')]);
}
if ($path === '/me' && $method === 'DELETE') {
    $pdo = db();
    $pdo->beginTransaction();
    $pdo->prepare('DELETE FROM users WHERE id = ?')->execute([$user['id']]);
    $left = $pdo->prepare('SELECT COUNT(*) FROM users WHERE household_id = ?');
    $left->execute([$hh]);
    if ((int)$left->fetchColumn() === 0) {
        $pdo->prepare('DELETE FROM diffusers WHERE household_id = ?')->execute([$hh]); // heat_days + refills cascade
        $pdo->prepare('DELETE FROM households WHERE id = ?')->execute([$hh]);
    }
    $pdo->commit();
    $_SESSION = [];
    session_destroy();
    respond(['ok' => true]);
}

function own_diffuser(int $id, int $hh): array {
    $d = diffuser_with_tz('d.id = ? AND d.household_id = ?', [$id, $hh]);
    if (!$d) respond(['error' => "We couldn't find that diffuser."], 404);
    return $d;
}

if ($path === '/diffusers' && $method === 'GET') {
    $stmt = db()->prepare('SELECT d.*, h.timezone FROM diffusers d JOIN households h ON h.id = d.household_id WHERE d.household_id = ? ORDER BY d.id');
    $stmt->execute([$hh]);
    respond(['diffusers' => array_map('diffuser_view', $stmt->fetchAll())]);
}

if ($path === '/diffusers' && $method === 'POST') {
    $b = json_body();
    $name = clean_string($b['name'] ?? '', 80);
    if ($name === '') respond(['error' => 'Give it a name, like Living Room.'], 422);
    db()->prepare('INSERT INTO diffusers (household_id, name, scent, plug_token) VALUES (?, ?, ?, ?)')
        ->execute([$hh, $name, clean_string($b['scent'] ?? '', 80), new_plug_token()]);
    respond(['diffuser' => diffuser_view(own_diffuser((int)db()->lastInsertId(), $hh))], 201);
}

if (preg_match('#^/diffusers/(\d+)$#', $path, $m) && $method === 'PATCH') {
    $d = own_diffuser((int)$m[1], $hh);
    update_diffuser($d, json_body());
    respond(['diffuser' => diffuser_view(own_diffuser((int)$d['id'], $hh))]);
}

if (preg_match('#^/diffusers/(\d+)/refilled$#', $path, $m) && $method === 'POST') {
    $d = own_diffuser((int)$m[1], $hh);
    $b = json_body();
    refill_diffuser($d, array_key_exists('scent', $b) ? clean_string($b['scent'], 80) : null, (int)$user['id']);
    respond(['diffuser' => diffuser_view(own_diffuser((int)$d['id'], $hh))]);
}

if (preg_match('#^/diffusers/(\d+)/ran-dry$#', $path, $m) && $method === 'POST') {
    $d = own_diffuser((int)$m[1], $hh);
    mark_ran_dry($d);
    respond(['diffuser' => diffuser_view(own_diffuser((int)$d['id'], $hh))]);
}

if (preg_match('#^/diffusers/(\d+)/refills$#', $path, $m) && $method === 'GET') {
    $d = own_diffuser((int)$m[1], $hh);
    $stmt = db()->prepare('SELECT scent, heat_seconds_used, bulb_started_at, ran_dry_heat_seconds, created_at FROM refills WHERE diffuser_id = ? ORDER BY created_at DESC, id DESC LIMIT 20');
    $stmt->execute([(int)$d['id']]);
    respond(['refills' => array_map(fn($r) => [
        'scent' => $r['scent'],
        'hours' => round((int)$r['heat_seconds_used'] / 3600, 1),
        'at' => $r['created_at'],
        'ran_dry_hours' => $r['ran_dry_heat_seconds'] !== null ? round((int)$r['ran_dry_heat_seconds'] / 3600, 1) : null,
        'mix' => bulb_mix((int)$d['id'], $r['bulb_started_at'], (int)$r['heat_seconds_used']),
    ], $stmt->fetchAll())]);
}

if (preg_match('#^/diffusers/(\d+)/setup$#', $path, $m) && $method === 'GET') {
    $d = own_diffuser((int)$m[1], $hh);
    $base = rtrim(env('PUBLIC_URL', 'https://flowr.kithold.com'), '/');
    respond(['plug_url' => "{$base}/api/plug/{$d['plug_token']}", 'install' => "./tools/install-plug.sh <plug-ip> {$d['plug_token']}", 'seen' => $d['last_seen_at'] !== null, 'gaps' => plug_gaps((int)$d['id']), 'gap_days' => GAP_DAYS]);
}

if (preg_match('#^/diffusers/(\d+)$#', $path, $m) && $method === 'DELETE') {
    $d = own_diffuser((int)$m[1], $hh);
    db()->prepare('DELETE FROM diffusers WHERE id = ?')->execute([(int)$d['id']]);
    respond(['ok' => true]);
}

respond(['error' => 'Not found.'], 404);
