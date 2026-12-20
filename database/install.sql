-- Flowr: smart layer for a Wallflower on a Shelly plug.
-- First-time setup: ./migrate.sh   (later changes go in migrations/ and run one at a time)
SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS households (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  timezone VARCHAR(64) NOT NULL DEFAULT 'America/Chicago',
  bridge_token CHAR(40) NULL UNIQUE,               -- credential for the Homebridge plugin
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS users (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  household_id INT UNSIGNED NOT NULL,
  email VARCHAR(190) NOT NULL UNIQUE,
  name VARCHAR(120) NOT NULL,
  password_hash VARCHAR(255) NULL,                 -- NULL for Google/Apple-only accounts
  google_sub VARCHAR(64) NULL UNIQUE,
  apple_sub VARCHAR(255) NULL UNIQUE,
  avatar MEDIUMBLOB NULL,                          -- 256px JPEG, in the DB so backups cover it
  avatar_v INT UNSIGNED NOT NULL DEFAULT 0,
  avatar_url VARCHAR(500) NULL,                    -- Google profile photo, used when there's no upload
  active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_users_household FOREIGN KEY (household_id) REFERENCES households(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- One row per Wallflower + plug. Desired state is what the app sets; the plug reads it.
-- Reported state is what the plug last told us.
CREATE TABLE IF NOT EXISTS diffusers (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  household_id INT UNSIGNED NOT NULL,
  name VARCHAR(80) NOT NULL,                       -- "Living Room"
  scent VARCHAR(80) NOT NULL DEFAULT '',           -- "Mahogany Teakwood"
  plug_token CHAR(40) NOT NULL UNIQUE,             -- secret the plug script uses to reach us
  -- desired
  enabled TINYINT(1) NOT NULL DEFAULT 1,
  intensity ENUM('low','medium','high','max') NOT NULL DEFAULT 'medium',
  schedule_enabled TINYINT(1) NOT NULL DEFAULT 0,
  schedule_start CHAR(5) NOT NULL DEFAULT '07:00', -- local HH:MM
  schedule_end CHAR(5) NOT NULL DEFAULT '22:00',
  schedule_days TINYINT UNSIGNED NOT NULL DEFAULT 127, -- bit 0 = Sunday
  away TINYINT(1) NOT NULL DEFAULT 0,
  paused_by VARCHAR(20) NULL,                      -- 'home' when Apple Home / Siri turned it off
  bulb_hours DECIMAL(6,1) NOT NULL DEFAULT 720.0,  -- heating hours a full bulb lasts
  settings_version INT UNSIGNED NOT NULL DEFAULT 1,
  -- reported
  heat_seconds INT UNSIGNED NOT NULL DEFAULT 0,    -- heating seconds since the last refill
  refilled_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ran_dry_at DATETIME NULL,                        -- "It Ran Dry" tapped for the current bulb
  ran_dry_heat_seconds INT UNSIGNED NULL,          -- its heating seconds at that moment
  last_seen_at DATETIME NULL,
  last_output TINYINT(1) NULL,
  last_apower DECIMAL(7,2) NULL,
  last_energy_wh DECIMAL(12,3) NULL,
  last_ip VARCHAR(45) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_diffusers_household FOREIGN KEY (household_id) REFERENCES households(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Heating time per local day, for the history strip and to sanity-check bulb life.
CREATE TABLE IF NOT EXISTS heat_days (
  diffuser_id INT UNSIGNED NOT NULL,
  day DATE NOT NULL,
  heat_seconds INT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (diffuser_id, day),
  CONSTRAINT fk_heat_days_diffuser FOREIGN KEY (diffuser_id) REFERENCES diffusers(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Missed check-ins: each row is a stretch when a plug went quiet for longer than GAP_S.
-- restarted: 1 = the plug rebooted during the gap (lost power or crashed), 0 = it stayed up
-- (Wi-Fi or internet drop), NULL = not known yet (no report with uptime since).
CREATE TABLE IF NOT EXISTS plug_gaps (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  diffuser_id INT UNSIGNED NOT NULL,
  started_at DATETIME NOT NULL,
  ended_at DATETIME NOT NULL,
  seconds INT UNSIGNED NOT NULL,
  restarted TINYINT(1) NULL,
  UNIQUE KEY uq_plug_gaps_start (diffuser_id, started_at),
  KEY idx_plug_gaps_end (diffuser_id, ended_at),
  CONSTRAINT fk_plug_gaps_diffuser FOREIGN KEY (diffuser_id) REFERENCES diffusers(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS refills (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  diffuser_id INT UNSIGNED NOT NULL,
  scent VARCHAR(80) NOT NULL DEFAULT '',
  heat_seconds_used INT UNSIGNED NOT NULL DEFAULT 0, -- how long the previous bulb ran
  bulb_started_at DATETIME NULL,                     -- when that bulb went in (its bulb_heat rows)
  ran_dry_at DATETIME NULL,
  ran_dry_heat_seconds INT UNSIGNED NULL,
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_refills_diffuser FOREIGN KEY (diffuser_id) REFERENCES diffusers(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Intensity log: heating seconds at each strength, per bulb (bulb = diffuser's refilled_at).
-- 'unknown' = a report too big to pin on one strength (the plug was offline and caught up).
CREATE TABLE IF NOT EXISTS bulb_heat (
  diffuser_id INT UNSIGNED NOT NULL,
  bulb_started_at DATETIME NOT NULL,
  intensity ENUM('low','medium','high','max','unknown') NOT NULL,
  heat_seconds INT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (diffuser_id, bulb_started_at, intensity),
  CONSTRAINT fk_bulb_heat_diffuser FOREIGN KEY (diffuser_id) REFERENCES diffusers(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
