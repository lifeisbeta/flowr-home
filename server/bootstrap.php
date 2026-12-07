<?php
declare(strict_types=1);

// Shared setup for every PHP entry point (API, scripts). Shape copied from coopr2.

function load_env(string $path): void {
    if (!is_file($path)) return;
    foreach (file($path, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) ?: [] as $line) {
        $line = trim($line);
        if ($line === '' || str_starts_with($line, '#') || !str_contains($line, '=')) continue;
        [$key, $value] = array_map('trim', explode('=', $line, 2));
        $value = trim($value, "\"'");
        if (getenv($key) === false) putenv("{$key}={$value}");
    }
}

load_env(dirname(__DIR__) . '/.env');
ini_set('display_errors', '0'); ini_set('log_errors', '1'); error_reporting(E_ALL);
date_default_timezone_set('UTC');

function env(string $key, ?string $default = null): ?string {
    $value = getenv($key);
    return $value === false ? $default : $value;
}

if (PHP_SAPI !== 'cli') {
    header('X-Content-Type-Options: nosniff');
    header('X-Frame-Options: DENY');
    header('Referrer-Policy: strict-origin-when-cross-origin');
}

function start_session(): void {
    if (session_status() === PHP_SESSION_ACTIVE) return;
    $secure = filter_var(env('SESSION_SECURE', 'true'), FILTER_VALIDATE_BOOLEAN);
    $lifetime = 60 * 60 * 24 * 90; // stay signed in on the phone
    ini_set('session.gc_maxlifetime', (string)$lifetime);
    session_name('flowr_session');
    session_set_cookie_params(['lifetime' => $lifetime, 'path' => '/', 'domain' => '', 'secure' => $secure, 'httponly' => true, 'samesite' => 'Lax']);
    session_start();
}

function db(): PDO {
    static $pdo;
    if ($pdo instanceof PDO) return $pdo;
    $dsn = sprintf('mysql:host=%s;port=%s;dbname=%s;charset=utf8mb4', env('DB_HOST', '127.0.0.1'), env('DB_PORT', '3306'), env('DB_NAME', 'flowr'));
    $pdo = new PDO($dsn, env('DB_USER', 'root'), env('DB_PASS', ''), [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_EMULATE_PREPARES => false,
    ]);
    $pdo->exec("SET time_zone = '+00:00'"); // every DATETIME is UTC; the UI converts
    return $pdo;
}

function json_body(): array {
    $raw = file_get_contents('php://input');
    if ($raw === false || $raw === '') return [];
    $data = json_decode($raw, true);
    if (!is_array($data)) respond(['error' => 'Request body must be valid JSON.'], 400);
    return $data;
}

function respond(array $data, int $status = 200): never {
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store'); // DreamHost caches PHP JSON for days without this
    echo json_encode($data, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    exit;
}

function clean_string(mixed $value, int $max = 255): string { return mb_substr(trim((string)$value), 0, $max); }

function app_log(string $message, array $context = []): void {
    error_log('[flowr] ' . $message . ' ' . json_encode($context, JSON_UNESCAPED_SLASHES));
}

set_exception_handler(function (Throwable $e): void {
    app_log('Unhandled exception', ['type' => get_class($e), 'message' => $e->getMessage()]);
    $message = env('APP_ENV', 'production') === 'development' ? $e->getMessage() : "The server couldn't finish that request.";
    respond(['error' => $message], 500);
});
