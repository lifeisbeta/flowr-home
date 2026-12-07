<?php
declare(strict_types=1);
// Create (or update the password of) a household owner, and make sure the household has a
// Homebridge bridge token. Values come from env so nothing secret is typed on the command line:
//   env OWNER_EMAIL=... OWNER_NAME=... OWNER_PASSWORD=... php scripts/seed-user.php
// Prints the bridge token for the Homebridge config.
require_once dirname(__DIR__) . '/server/bootstrap.php';
require_once dirname(__DIR__) . '/server/flowr.php';

$email = strtolower(trim((string)env('OWNER_EMAIL', '')));
$name = trim((string)env('OWNER_NAME', 'Owner'));
$pass = (string)env('OWNER_PASSWORD', '');
$householdName = trim((string)env('HOUSEHOLD_NAME', 'Home'));
if ($email === '' || strlen($pass) < 8) { fwrite(STDERR, "Need OWNER_EMAIL and an OWNER_PASSWORD of 8+ characters.\n"); exit(1); }

$pdo = db();
$hid = (int)($pdo->query('SELECT id FROM households ORDER BY id LIMIT 1')->fetchColumn() ?: 0);
if (!$hid && env('HOUSEHOLD_ID') === null) {
    $pdo->prepare('INSERT INTO households (name, timezone) VALUES (?, ?)')->execute([$householdName, env('HOUSEHOLD_TZ', 'America/Chicago')]);
    $hid = (int)$pdo->lastInsertId();
}
if (env('HOUSEHOLD_ID') !== null) $hid = (int)env('HOUSEHOLD_ID');

$pdo->prepare('UPDATE households SET bridge_token = ? WHERE id = ? AND bridge_token IS NULL')->execute([new_plug_token(), $hid]);
$hash = password_hash($pass, PASSWORD_DEFAULT);
$pdo->prepare('INSERT INTO users (household_id, email, name, password_hash) VALUES (?, ?, ?, ?)
               ON DUPLICATE KEY UPDATE name = VALUES(name), password_hash = VALUES(password_hash), active = 1')
    ->execute([$hid, $email, $name, $hash]);
$token = $pdo->query("SELECT bridge_token FROM households WHERE id = {$hid}")->fetchColumn();
echo "ok: {$email} in household {$hid}\nbridge_token: {$token}\n";
