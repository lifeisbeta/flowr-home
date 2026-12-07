<?php
declare(strict_types=1);

/**
 * Sign in with Google + Apple. Verification is the fleet drop-in, copied verbatim from coopr2's
 * server/social.php (Google: tokeninfo endpoint + aud/email_verified checks; Apple: RS256 checked
 * locally against Apple's JWKS, no .p8 needed). Only the account matching is Flowr's:
 * {google,apple}_sub first, then a one-time link by VERIFIED email, then a new account in its
 * own household (Flowr is open sign-up).
 */

function social_filter_ids(array $ids): array {
    return array_values(array_filter($ids, fn($v) => is_string($v) && $v !== '' && !str_starts_with($v, 'YOUR_')));
}

function google_verify_credential(string $credential, array $clientIds): array {
    if ($credential === '' || strlen($credential) > 4096 || substr_count($credential, '.') !== 2) {
        respond(['error' => 'Missing or malformed credential.'], 400);
    }
    $ch = curl_init('https://oauth2.googleapis.com/tokeninfo?id_token=' . urlencode($credential));
    curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 10]);
    $resp = curl_exec($ch);
    $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $err = curl_error($ch);
    if ($resp === false) {
        error_log("[auth-google] tokeninfo unreachable: $err");
        respond(['error' => 'Could not verify with Google. Try again.'], 502);
    }
    if ($code !== 200) {
        error_log("[auth-google] tokeninfo rejected token (HTTP $code)");
        respond(['error' => 'Google sign-in expired or invalid. Try again.'], 401);
    }
    $claims = json_decode((string)$resp, true);
    if (!is_array($claims)) respond(['error' => 'Could not verify with Google. Try again.'], 502);

    $aud = (string)($claims['aud'] ?? '');
    $sub = (string)($claims['sub'] ?? '');
    $email = strtolower(trim((string)($claims['email'] ?? '')));
    $emailVerified = ($claims['email_verified'] ?? '') === 'true' || ($claims['email_verified'] ?? '') === true;
    if (!in_array($aud, $clientIds, true)) {
        error_log("[auth-google] aud mismatch: $aud");
        respond(['error' => 'Token was not issued for this app.'], 401);
    }
    if ($sub === '' || $email === '') respond(['error' => 'Google token missing identity claims.'], 401);
    if (!$emailVerified) respond(['error' => 'Google account email is unverified. Verify it with Google first.'], 403);
    $picture = (string)($claims['picture'] ?? '');
    return ['sub' => $sub, 'email' => $email, 'picture' => str_starts_with($picture, 'https://') ? $picture : ''];
}

function apple_verify_identity_token(string $token, array $clientIds): array {
    if ($token === '' || strlen($token) > 8192 || substr_count($token, '.') !== 2) {
        respond(['error' => 'Missing or malformed identity token.'], 400);
    }

    $b64urlDecode = function (string $s): string {
        $s = strtr($s, '-_', '+/');
        $pad = strlen($s) % 4;
        if ($pad) $s .= str_repeat('=', 4 - $pad);
        return (string)base64_decode($s, true);
    };
    $asn1Len = function (int $len): string {
        if ($len < 0x80) return chr($len);
        $bytes = '';
        while ($len > 0) { $bytes = chr($len & 0xff) . $bytes; $len >>= 8; }
        return chr(0x80 | strlen($bytes)) . $bytes;
    };
    $asn1Uint = function (string $bytes) use ($asn1Len): string {
        if ($bytes === '') $bytes = "\x00";
        if (ord($bytes[0]) & 0x80) $bytes = "\x00" . $bytes;
        return "\x02" . $asn1Len(strlen($bytes)) . $bytes;
    };
    $asn1Seq = function (string $contents) use ($asn1Len): string {
        return "\x30" . $asn1Len(strlen($contents)) . $contents;
    };
    $jwkToPem = function (string $nB64, string $eB64) use ($b64urlDecode, $asn1Len, $asn1Uint, $asn1Seq): ?string {
        $n = $b64urlDecode($nB64);
        $e = $b64urlDecode($eB64);
        if ($n === '' || $e === '') return null;
        $rsaKey = $asn1Seq($asn1Uint($n) . $asn1Uint($e));
        $algId = $asn1Seq("\x06\x09\x2a\x86\x48\x86\xf7\x0d\x01\x01\x01\x05\x00");
        $bitStr = "\x03" . $asn1Len(strlen($rsaKey) + 1) . "\x00" . $rsaKey;
        $spki = $asn1Seq($algId . $bitStr);
        return "-----BEGIN PUBLIC KEY-----\n" . chunk_split(base64_encode($spki), 64, "\n") . "-----END PUBLIC KEY-----\n";
    };

    [$h64, $p64, $sig64] = explode('.', $token);
    $header = json_decode($b64urlDecode($h64), true);
    if (!is_array($header) || ($header['alg'] ?? '') !== 'RS256' || ($header['kid'] ?? '') === '') {
        respond(['error' => 'Unsupported Apple token header.'], 401);
    }
    $kid = (string)$header['kid'];

    $ch = curl_init('https://appleid.apple.com/auth/keys');
    curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 10]);
    $jwksRaw = curl_exec($ch);
    $jwksCode = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $jwksErr = curl_error($ch);
    if ($jwksRaw === false || $jwksCode !== 200) {
        error_log("[auth-apple] JWKS fetch failed (HTTP $jwksCode): $jwksErr");
        respond(['error' => 'Could not verify with Apple. Try again.'], 502);
    }
    $jwks = json_decode((string)$jwksRaw, true);
    $jwk = null;
    foreach ((array)($jwks['keys'] ?? []) as $k) {
        if (($k['kid'] ?? null) === $kid && ($k['kty'] ?? '') === 'RSA') { $jwk = $k; break; }
    }
    if (!$jwk) {
        error_log("[auth-apple] no JWKS key for kid=$kid");
        respond(['error' => 'Apple sign-in expired or invalid. Try again.'], 401);
    }

    $pem = $jwkToPem((string)$jwk['n'], (string)$jwk['e']);
    if ($pem === null) {
        error_log('[auth-apple] JWK to PEM conversion failed');
        respond(['error' => 'Could not verify with Apple. Try again.'], 502);
    }
    $verified = openssl_verify($h64 . '.' . $p64, $b64urlDecode($sig64), $pem, OPENSSL_ALGO_SHA256);
    if ($verified !== 1) {
        error_log('[auth-apple] signature verify failed: ' . openssl_error_string());
        respond(['error' => 'Apple sign-in expired or invalid. Try again.'], 401);
    }

    $claims = json_decode($b64urlDecode($p64), true);
    if (!is_array($claims)) respond(['error' => 'Could not verify with Apple. Try again.'], 502);

    $iss = (string)($claims['iss'] ?? '');
    $aud = (string)($claims['aud'] ?? '');
    $sub = (string)($claims['sub'] ?? '');
    $exp = (int)($claims['exp'] ?? 0);
    $email = strtolower(trim((string)($claims['email'] ?? '')));
    $ev = $claims['email_verified'] ?? null;
    $emailVerified = ($ev === 'true' || $ev === true);

    if ($iss !== 'https://appleid.apple.com') {
        error_log("[auth-apple] iss mismatch: $iss");
        respond(['error' => 'Apple token has wrong issuer.'], 401);
    }
    if (!in_array($aud, $clientIds, true)) {
        error_log("[auth-apple] aud mismatch: $aud");
        respond(['error' => 'Token was not issued for this app.'], 401);
    }
    if ($exp <= time() - 60) respond(['error' => 'Apple sign-in expired. Try again.'], 401);
    if ($sub === '') respond(['error' => 'Apple token missing identity claims.'], 401);
    return ['sub' => $sub, 'email' => $email, 'email_verified' => $emailVerified];
}


function social_signin_user(string $provider, string $sub, string $email, bool $emailVerified, string $name, string $timezone, string $picture = ''): array {
    $col = $provider === 'google' ? 'google_sub' : 'apple_sub';
    $pdo = db();

    $s = $pdo->prepare("SELECT u.*, h.timezone FROM users u JOIN households h ON h.id = u.household_id WHERE u.$col = ? AND u.active = 1 LIMIT 1");
    $s->execute([$sub]);
    $user = $s->fetch();

    if (!$user && $email !== '' && $emailVerified) {
        $s = $pdo->prepare("SELECT u.*, h.timezone FROM users u JOIN households h ON h.id = u.household_id WHERE u.email = ? AND u.active = 1 LIMIT 1");
        $s->execute([$email]);
        $row = $s->fetch();
        if ($row) {
            if (!empty($row[$col]) && $row[$col] !== $sub) {
                respond(['error' => 'This email is linked to a different ' . ucfirst($provider) . ' account.'], 409);
            }
            $pdo->prepare("UPDATE users SET $col = ? WHERE id = ?")->execute([$sub, $row['id']]);
            $user = $row;
        }
    }

    if (!$user) {
        if ($email === '') respond(['error' => ucfirst($provider) . " didn't share an email address. Try again and share your email."], 422);
        $display = trim($name) !== '' ? clean_string($name, 120) : ucfirst(strtok($email, '@'));
        if (!in_array($timezone, timezone_identifiers_list(), true)) $timezone = 'America/Chicago';
        $pdo->beginTransaction();
        $pdo->prepare('INSERT INTO households (name, timezone, bridge_token) VALUES (?, ?, ?)')
            ->execute([$display . "'s Home", $timezone, new_plug_token()]);
        $hid = (int)$pdo->lastInsertId();
        $pdo->prepare("INSERT INTO users (household_id, email, name, password_hash, $col) VALUES (?, ?, ?, NULL, ?)")
            ->execute([$hid, $email, $display, $sub]);
        $uid = (int)$pdo->lastInsertId();
        $pdo->commit();
        $s = $pdo->prepare('SELECT u.*, h.timezone FROM users u JOIN households h ON h.id = u.household_id WHERE u.id = ?');
        $s->execute([$uid]);
        $user = $s->fetch();
    }
    if ($picture !== '' && empty($user['avatar_url'])) {
        $pdo->prepare('UPDATE users SET avatar_url = ? WHERE id = ?')->execute([mb_substr($picture, 0, 500), $user['id']]);
        $user['avatar_url'] = $picture;
    }
    return $user;
}
