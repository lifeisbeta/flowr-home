<?php
declare(strict_types=1);

// Domain logic: intensities, what the plug is told, what the app is shown.

// Minutes on / minutes off. A Wallflower takes 15 to 30 minutes to build scent after the heater
// comes on and fades slowly after it goes off, so cycles shorter than ~10 minutes do nothing.
const INTENSITIES = [
    'low'    => [10, 30],  // 25% heating
    'medium' => [15, 15],  // 50%
    'high'   => [30, 10],  // 75%
    'max'    => [0, 0],    // always on
];

const ONLINE_WINDOW_S = 180;      // plug polls every 30 s; three minutes of silence = offline
const POLL_SECONDS = 30;
const HEATING_WATTS = 1.0;        // above this the Wallflower's heater is drawing current
const MAX_HEAT_PER_REPORT = 900;  // a report never claims more than 15 minutes
const LOG_STEP_S = 180;           // heat in one report above this can't be pinned on one strength
const GAP_S = 120;                // four missed polls in a row = a missed check-in worth logging
const GAP_DAYS = 7;               // how far back the app shows missed check-ins

function hhmm_to_min(string $hhmm): int {
    if (!preg_match('/^([01]\d|2[0-3]):([0-5]\d)$/', $hhmm, $m)) return 0;
    return (int)$m[1] * 60 + (int)$m[2];
}

function tz_offset_seconds(string $tz): int {
    try { return (new DateTimeZone($tz))->getOffset(new DateTimeImmutable('now')); }
    catch (Throwable) { return 0; }
}

function local_day(string $tz): string {
    try { return (new DateTimeImmutable('now', new DateTimeZone($tz)))->format('Y-m-d'); }
    catch (Throwable) { return gmdate('Y-m-d'); }
}

function new_plug_token(): string { return bin2hex(random_bytes(20)); }

function diffuser_with_tz(string $where, array $args): ?array {
    $stmt = db()->prepare("SELECT d.*, h.timezone FROM diffusers d JOIN households h ON h.id = d.household_id WHERE {$where} LIMIT 1");
    $stmt->execute($args);
    return $stmt->fetch() ?: null;
}

// The compact settings the plug script reads (keep well under 1 KB: it is cached on the plug).
function plug_config(array $d): array {
    [$on, $off] = INTENSITIES[$d['intensity']] ?? INTENSITIES['medium'];
    return [
        'v'     => (int)$d['settings_version'],
        'on'    => (bool)$d['enabled'] && !(bool)$d['away'],
        'sched' => [(int)$d['schedule_enabled'], hhmm_to_min($d['schedule_start']), hhmm_to_min($d['schedule_end']), (int)$d['schedule_days']],
        'cyc'   => [$on, $off],
        'tz'    => tz_offset_seconds($d['timezone']),
        'poll'  => POLL_SECONDS,
    ];
}

// What the app shows for one diffuser.
function diffuser_view(array $d): array {
    $bulbSeconds = max(1.0, (float)$d['bulb_hours'] * 3600);
    $fill = max(0.0, min(1.0, 1 - ((int)$d['heat_seconds'] / $bulbSeconds)));

    $stmt = db()->prepare('SELECT day, heat_seconds FROM heat_days WHERE diffuser_id = ? AND day >= DATE_SUB(UTC_DATE(), INTERVAL 13 DAY) ORDER BY day');
    $stmt->execute([(int)$d['id']]);
    $days = $stmt->fetchAll();
    // Average over the days this bulb has actually been in (up to a week), not just the days
    // that have rows, so a single busy first day doesn't promise a 500-day bulb.
    $sinceRefill = max(1, (int)ceil((time() - strtotime($d['refilled_at'] . ' UTC')) / 86400));
    $window = min(7, $sinceRefill);
    $recent = array_slice($days, -$window);
    $avgPerDay = array_sum(array_column($recent, 'heat_seconds')) / $window;
    $remaining = max(0.0, $bulbSeconds - (int)$d['heat_seconds']);
    $daysLeft = ($sinceRefill >= 2 && $avgPerDay >= 600) ? (int)floor($remaining / $avgPerDay) : null; // a day of data and 10+ min/day before guessing

    $g = db()->prepare('SELECT COUNT(*) FROM plug_gaps WHERE diffuser_id = ? AND ended_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL ' . GAP_DAYS . ' DAY)');
    $g->execute([(int)$d['id']]);
    $gaps = $g->fetchColumn();

    $seen = $d['last_seen_at'] ? strtotime($d['last_seen_at'] . ' UTC') : null;
    $online = $seen !== null && (time() - $seen) <= ONLINE_WINDOW_S;
    $heating = $online && (bool)$d['last_output'] && (float)$d['last_apower'] >= HEATING_WATTS;

    return [
        'id' => (int)$d['id'],
        'name' => $d['name'],
        'scent' => $d['scent'],
        'enabled' => (bool)$d['enabled'],
        'paused_by' => $d['paused_by'],
        'away' => (bool)$d['away'],
        'intensity' => $d['intensity'],
        'schedule' => [
            'enabled' => (bool)$d['schedule_enabled'],
            'start' => $d['schedule_start'],
            'end' => $d['schedule_end'],
            'days' => (int)$d['schedule_days'],
        ],
        'bulb_hours' => (float)$d['bulb_hours'],
        'fill' => round($fill, 3),
        'heat_hours' => round((int)$d['heat_seconds'] / 3600, 1),
        'days_left' => $daysLeft,
        'refilled_at' => $d['refilled_at'],
        'ran_dry_at' => $d['ran_dry_at'],
        'ran_dry_hours' => $d['ran_dry_heat_seconds'] !== null ? round((int)$d['ran_dry_heat_seconds'] / 3600, 1) : null,
        'mix' => bulb_mix((int)$d['id'], $d['refilled_at'], (int)$d['heat_seconds']),
        'online' => $online,
        'never_seen' => $seen === null,
        'last_seen_at' => $d['last_seen_at'],
        'missed_7d' => (int)$gaps,
        'heating' => $heating,
        'watts' => $d['last_apower'] !== null ? (float)$d['last_apower'] : null,
        'history' => array_map(fn($r) => ['day' => $r['day'], 'hours' => round((int)$r['heat_seconds'] / 3600, 2)], $days),
    ];
}

// Any sign of life from the plug. If it had gone quiet for longer than GAP_S, log the stretch
// before moving last_seen_at forward. INSERT IGNORE: the config read and the report can both
// notice the same gap.
function mark_seen(array $d): void {
    $pdo = db();
    if ($d['last_seen_at']) {
        $quiet = time() - strtotime($d['last_seen_at'] . ' UTC');
        if ($quiet > GAP_S) {
            $pdo->prepare('INSERT IGNORE INTO plug_gaps (diffuser_id, started_at, ended_at, seconds) VALUES (?, ?, UTC_TIMESTAMP(), ?)')
                ->execute([(int)$d['id'], $d['last_seen_at'], $quiet]);
        }
    }
    $pdo->prepare('UPDATE diffusers SET last_seen_at = UTC_TIMESTAMP() WHERE id = ?')->execute([(int)$d['id']]);
}

// Missed check-ins in the last GAP_DAYS days, newest first.
function plug_gaps(int $id): array {
    $stmt = db()->prepare('SELECT started_at, ended_at, seconds, restarted FROM plug_gaps WHERE diffuser_id = ? AND ended_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL ' . GAP_DAYS . ' DAY) ORDER BY ended_at DESC LIMIT 50');
    $stmt->execute([$id]);
    return array_map(fn($g) => [
        'started_at' => $g['started_at'],
        'ended_at' => $g['ended_at'],
        'minutes' => (int)round((int)$g['seconds'] / 60),
        'restarted' => $g['restarted'] === null ? null : (bool)$g['restarted'],
    ], $stmt->fetchAll());
}

// The plug reports in. Returns nothing the plug needs except an ack; it reads config separately.
function record_report(array $d, array $r, string $ip): void {
    $heat = max(0, min(MAX_HEAT_PER_REPORT, (int)($r['heat_s'] ?? 0)));
    $output = isset($r['output']) ? (int)(bool)$r['output'] : null;
    $apower = isset($r['apower']) && is_numeric($r['apower']) ? round((float)$r['apower'], 2) : null;
    $energy = isset($r['energy_wh']) && is_numeric($r['energy_wh']) ? round((float)$r['energy_wh'], 3) : null;

    mark_seen($d);
    $pdo = db();
    // The report carries the plug's uptime: if it booted after a recent gap began, the gap was a
    // restart (power cut or crash); if not, the plug stayed up and lost its connection.
    if (isset($r['up']) && is_numeric($r['up'])) {
        $pdo->prepare('UPDATE plug_gaps SET restarted = (? < TIMESTAMPDIFF(SECOND, started_at, UTC_TIMESTAMP())) WHERE diffuser_id = ? AND restarted IS NULL AND ended_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 10 MINUTE)')
            ->execute([(int)$r['up'], (int)$d['id']]);
    }
    $pdo->beginTransaction();
    $pdo->prepare('UPDATE diffusers SET heat_seconds = heat_seconds + ?, last_seen_at = UTC_TIMESTAMP(), last_output = ?, last_apower = ?, last_energy_wh = ?, last_ip = ? WHERE id = ?')
        ->execute([$heat, $output, $apower, $energy, mb_substr($ip, 0, 45), (int)$d['id']]);
    if ($heat > 0) {
        $pdo->prepare('INSERT INTO heat_days (diffuser_id, day, heat_seconds) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE heat_seconds = heat_seconds + VALUES(heat_seconds)')
            ->execute([(int)$d['id'], local_day($d['timezone']), $heat]);
        // Intensity log. A normal report covers about a minute at the strength set now; a big one
        // (the plug was offline and caught up) may span a change of strength, so it isn't guessed.
        $bucket = $heat <= LOG_STEP_S && isset(INTENSITIES[$d['intensity']]) ? $d['intensity'] : 'unknown';
        $pdo->prepare('INSERT INTO bulb_heat (diffuser_id, bulb_started_at, intensity, heat_seconds) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE heat_seconds = heat_seconds + VALUES(heat_seconds)')
            ->execute([(int)$d['id'], $d['refilled_at'], $bucket, $heat]);
    }
    // Apple Home or Siri flipped the outlet. Off pauses Flowr; on resumes it.
    $ext = $r['ext'] ?? null;
    if ($ext === 'off' && (bool)$d['enabled']) {
        $pdo->prepare("UPDATE diffusers SET enabled = 0, paused_by = 'home', settings_version = settings_version + 1 WHERE id = ?")->execute([(int)$d['id']]);
    } elseif ($ext === 'on' && !(bool)$d['enabled']) {
        $pdo->prepare('UPDATE diffusers SET enabled = 1, paused_by = NULL, settings_version = settings_version + 1 WHERE id = ?')->execute([(int)$d['id']]);
    }
    $pdo->commit();
}

// Apply a partial update from the app or the Homebridge bridge. Any change bumps settings_version
// so the plug picks it up on its next poll.
function update_diffuser(array $d, array $b): void {
    $set = []; $args = [];
    if (array_key_exists('name', $b)) { $v = clean_string($b['name'], 80); if ($v === '') respond(['error' => "The name can't be empty."], 422); $set[] = 'name = ?'; $args[] = $v; }
    if (array_key_exists('scent', $b)) { $set[] = 'scent = ?'; $args[] = clean_string($b['scent'], 80); }
    if (array_key_exists('enabled', $b)) { $set[] = 'enabled = ?'; $args[] = (int)(bool)$b['enabled']; $set[] = 'paused_by = NULL'; }
    if (array_key_exists('away', $b)) { $set[] = 'away = ?'; $args[] = (int)(bool)$b['away']; }
    if (array_key_exists('intensity', $b)) {
        if (!isset(INTENSITIES[$b['intensity']])) respond(['error' => 'Pick Low, Medium, High or Max.'], 422);
        $set[] = 'intensity = ?'; $args[] = $b['intensity'];
    }
    if (array_key_exists('schedule', $b) && is_array($b['schedule'])) {
        $s = $b['schedule'];
        foreach (['start', 'end'] as $k) {
            if (isset($s[$k])) {
                if (!preg_match('/^([01]\d|2[0-3]):[0-5]\d$/', (string)$s[$k])) respond(['error' => 'Times look like 07:30.'], 422);
                $set[] = "schedule_{$k} = ?"; $args[] = $s[$k];
            }
        }
        if (isset($s['enabled'])) { $set[] = 'schedule_enabled = ?'; $args[] = (int)(bool)$s['enabled']; }
        if (isset($s['days'])) { $days = (int)$s['days']; if ($days < 1 || $days > 127) respond(['error' => 'Pick at least one day.'], 422); $set[] = 'schedule_days = ?'; $args[] = $days; }
    }
    if (array_key_exists('bulb_hours', $b)) {
        $h = (float)$b['bulb_hours'];
        if ($h < 24 || $h > 5000) respond(['error' => 'Bulb life should be between 24 and 5000 hours.'], 422);
        $set[] = 'bulb_hours = ?'; $args[] = $h;
    }
    if (!$set) return;
    $set[] = 'settings_version = settings_version + 1';
    $args[] = (int)$d['id'];
    db()->prepare('UPDATE diffusers SET ' . implode(', ', $set) . ' WHERE id = ?')->execute($args);
}

function refill_diffuser(array $d, ?string $scent, ?int $userId): void {
    $pdo = db();
    $pdo->beginTransaction();
    $pdo->prepare('INSERT INTO refills (diffuser_id, scent, heat_seconds_used, bulb_started_at, ran_dry_at, ran_dry_heat_seconds, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
        ->execute([(int)$d['id'], $d['scent'], (int)$d['heat_seconds'], $d['refilled_at'], $d['ran_dry_at'], $d['ran_dry_heat_seconds'], $userId]);
    // refilled_at names the next bulb in bulb_heat, so it must not repeat inside one second.
    $pdo->prepare('UPDATE diffusers SET heat_seconds = 0, refilled_at = GREATEST(UTC_TIMESTAMP(), refilled_at + INTERVAL 1 SECOND), ran_dry_at = NULL, ran_dry_heat_seconds = NULL, scent = ? WHERE id = ?')
        ->execute([$scent ?? $d['scent'], (int)$d['id']]);
    $pdo->commit();
}

// "It Ran Dry": the current bulb actually ran out. Its heating seconds now are the real bulb life.
function mark_ran_dry(array $d): void {
    db()->prepare('UPDATE diffusers SET ran_dry_at = UTC_TIMESTAMP(), ran_dry_heat_seconds = heat_seconds WHERE id = ? AND ran_dry_at IS NULL')
        ->execute([(int)$d['id']]);
}

// Heating hours at each strength for one bulb. Heat from before the log existed (or not logged)
// shows as 'before' so the parts always add up to the bulb's total.
function bulb_mix(int $id, ?string $startedAt, int $totalSeconds): array {
    $out = [];
    if ($startedAt) {
        $stmt = db()->prepare('SELECT intensity, heat_seconds FROM bulb_heat WHERE diffuser_id = ? AND bulb_started_at = ?');
        $stmt->execute([$id, $startedAt]);
        foreach ($stmt->fetchAll() as $r) $out[$r['intensity']] = round((int)$r['heat_seconds'] / 3600, 2);
    }
    $before = $totalSeconds - (int)round(array_sum($out) * 3600);
    if ($before > 60) $out['before'] = round($before / 3600, 2);
    return $out;
}
