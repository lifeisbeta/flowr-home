<?php
// CLI-only nightly backup for Flowr (flowr.kithold.com). Run from cron:
//   /usr/local/php83/bin/php $HOME/flowr.kithold.com/server/backup.php
//
// Ported from Buttermilk's db/backup.php, per .Process/BACKUP.md. It ships with the deploy
// (server/ sits ABOVE the web root) and refuses to run over HTTP anyway.
//
//   1. LOCAL   ~/backups/flowr/ - a gzipped mysqldump, 30 kept.
//   2. OFFSITE Backblaze B2 via rclone: those dumps to flowr/db.
//
// What lives only on this server: the database (households, users, diffusers and their settings,
// heating history, refills). Flowr has no uploads.
//
// If another app on the same host already uses ~/.config/rclone/rclone.conf, Flowr
// keeps its own ~/.config/rclone/flowr.conf so the two never overwrite each other.

declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(403);
    exit("This script is CLI-only.\n");
}

const RETAIN_COUNT    = 30;
const MIN_BYTES       = 512;
const VERIFY_CONTAINS = 'CREATE TABLE';
const SITE_DIR        = '/flowr.kithold.com';   // relative to $HOME

const OFFSITE_ENABLED = true;
const RCLONE          = '/bin/rclone';                    // relative to $HOME
const RCLONE_CONF     = '/.config/rclone/flowr.conf';     // relative to $HOME
const B2_REMOTE       = 'b2backup:your-bucket/flowr';

$home = getenv('HOME') ?: '.';
$site = $home . SITE_DIR;

// Same parse as server/bootstrap.php load_env(), without booting the app.
$envFile = $site . '/.env';
if (!is_readable($envFile)) {
    fwrite(STDERR, "[backup] .env not found in $site\n");
    fwrite(STDERR, "[backup] this script must run on the DH user that serves flowr.kithold.com\n");
    exit(1);
}
$env = [];
foreach (file($envFile, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) ?: [] as $line) {
    $line = trim($line);
    if ($line === '' || str_starts_with($line, '#') || !str_contains($line, '=')) continue;
    [$k, $v] = array_map('trim', explode('=', $line, 2));
    $env[$k] = trim($v, "\"'");
}
$dbHost = $env['DB_HOST'] ?? '';
$dbName = $env['DB_NAME'] ?? '';
$dbPort = $env['DB_PORT'] ?? '';
$dbUser = $env['DB_USER'] ?? '';
$dbPass = $env['DB_PASS'] ?? '';
if ($dbHost === '' || $dbName === '' || $dbUser === '' || $dbPass === '') {
    fwrite(STDERR, "[backup] .env did not define DB_HOST, DB_NAME, DB_USER and DB_PASS\n");
    exit(1);
}

$dir = $home . '/backups/flowr';
if (!is_dir($dir) && !mkdir($dir, 0700, true) && !is_dir($dir)) {
    fwrite(STDERR, "[backup] could not create $dir\n");
    exit(1);
}
@chmod($dir, 0700);
$stamp = date('Y-m-d_His');

// ── 1. Database ──────────────────────────────────────────────────────
// Credentials reach mysqldump through a 0600 --defaults-extra-file, never argv
// or the environment (other tenants can read process arguments from `ps`).
$cnf = tempnam(sys_get_temp_dir(), 'bkfl');
if ($cnf === false) { fwrite(STDERR, "[backup] could not create temp credentials file\n"); exit(1); }
chmod($cnf, 0600);
file_put_contents($cnf, "[client]\n"
    . 'host=' . $dbHost . "\n"
    . ($dbPort !== '' ? 'port=' . $dbPort . "\n" : '')
    . 'user=' . $dbUser . "\n"
    . 'password="' . addcslashes($dbPass, '"\\') . "\"\n");

$out  = $dir . '/flowr_' . $stamp . '.sql.gz';
$errF = $cnf . '.err';
// DreamHost's DB user is restricted: --no-tablespaces (no PROCESS privilege)
// and no --events (no EVENT privilege). pipefail so gzip can't mask a failure.
$inner = sprintf(
    'set -o pipefail; mysqldump --defaults-extra-file=%s --single-transaction --quick '
    . '--routines --triggers --no-tablespaces --default-character-set=utf8mb4 %s 2>%s | gzip -9 > %s',
    escapeshellarg($cnf), escapeshellarg($dbName), escapeshellarg($errF), escapeshellarg($out)
);
exec('bash -c ' . escapeshellarg($inner), $ignored, $rc);
$err = is_file($errF) ? trim((string)file_get_contents($errF)) : '';
@unlink($cnf);
@unlink($errF);

// Verify BEFORE rotation may delete anything.
$size = is_file($out) ? (int)filesize($out) : 0;
if ($rc !== 0 || $size < MIN_BYTES) {
    @unlink($out);
    fwrite(STDERR, "[backup] FAILED (exit $rc, {$size}b)" . ($err !== '' ? ": $err" : '') . "\n");
    exit(1);
}
exec('gzip -t ' . escapeshellarg($out) . ' 2>&1', $gzOut, $gzRc);
if ($gzRc !== 0) {
    @unlink($out);
    fwrite(STDERR, "[backup] FAILED gzip integrity check: " . implode(' ', $gzOut) . "\n");
    exit(1);
}
// 2>/dev/null: grep -q closes the pipe at the first match, so gunzip would
// print "Broken pipe" on every successful run. gzip -t already proved integrity.
exec(sprintf('gunzip -c %s 2>/dev/null | grep -qF %s', escapeshellarg($out), escapeshellarg(VERIFY_CONTAINS)), $vOut, $vRc);
if ($vRc !== 0) {
    @unlink($out);
    fwrite(STDERR, "[backup] FAILED content check: no '" . VERIFY_CONTAINS . "' in the dump\n");
    exit(1);
}
chmod($out, 0600);
$pruned = rotate($dir, 'flowr_*.sql.gz');
printf("[backup] ok %s (%s) · %d kept · %d pruned\n",
    basename($out), human_bytes($size), count(glob($dir . '/flowr_*.sql.gz') ?: []), $pruned);

// ── 2. Push offsite ──────────────────────────────────────────────────
// Runs only after the local dump verifies. A CONFIGURED offsite that fails
// exits non-zero with OFFSITE FAILED; one never wired says so and exits 0.
if (OFFSITE_ENABLED) {
    $rclone = $home . RCLONE;
    $conf   = $home . RCLONE_CONF;

    if (!is_executable($rclone) || !is_file($conf)) {
        echo "[backup] OFFSITE NOT CONFIGURED - local dump only.\n";
        echo "[backup] Wire it per .Process/BACKUP.md: mint a flowr-scoped B2 key,\n";
        echo "[backup] install ~/bin/rclone, and write ~/.config/rclone/flowr.conf.\n";
        exit(0);
    }

    // GOMAXPROCS=2 + low transfers/checkers: without the cap rclone spawns
    // NumCPU threads and hard-crashes under DreamHost's per-user process limit.
    $common = sprintf(
        'GOMAXPROCS=2 %s --config %s --transfers 1 --checkers 2 --retries 3 --low-level-retries 10 -q',
        escapeshellarg($rclone), escapeshellarg($conf)
    );
    $failed = [];

    // Only the rotated dumps go up: anything else dropped in ~/backups/flowr
    // (a one-off dump before a migration) stays local.
    exec(sprintf('%s --include %s sync %s %s 2>&1', $common, escapeshellarg('flowr_*.sql.gz'),
        escapeshellarg($dir), escapeshellarg(B2_REMOTE . '/db')), $o1, $rc1);
    if ($rc1 !== 0) $failed[] = 'db (' . trim(implode(' ', array_slice($o1, -2))) . ')';

    if ($failed) {
        fwrite(STDERR, "[backup] OFFSITE FAILED: " . implode('; ', $failed) . "\n");
        exit(2);
    }
    echo "[backup] offsite ok · db synced to B2\n";
}

/** Keep the newest RETAIN_COUNT files matching $glob (names sort by timestamp). */
function rotate(string $dir, string $glob): int {
    $files = glob($dir . '/' . $glob) ?: [];
    rsort($files);
    $pruned = 0;
    foreach (array_slice($files, RETAIN_COUNT) as $old) {
        if (@unlink($old)) $pruned++;
    }
    return $pruned;
}

function human_bytes(int $b): string {
    return $b >= 1048576 ? round($b / 1048576, 1) . 'MB' : round($b / 1024, 1) . 'KB';
}
