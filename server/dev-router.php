<?php
// Local dev: php -S localhost:8091 -t public server/dev-router.php
$path = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';
if (str_starts_with($path, '/api')) { require dirname(__DIR__) . '/public/api/index.php'; return true; }
$file = dirname(__DIR__) . '/public' . $path;
if ($path !== '/' && is_file($file)) return false;
if (is_file(rtrim($file, '/') . '/index.html')) { readfile(rtrim($file, '/') . '/index.html'); return true; } // /recipes/, /terms/, /privacy/
if (str_starts_with($path, '/app')) { readfile(dirname(__DIR__) . '/public/app/index.html'); return true; }
readfile(dirname(__DIR__) . '/public/index.html');
return true;
