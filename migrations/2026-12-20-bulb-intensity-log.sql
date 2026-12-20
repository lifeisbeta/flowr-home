-- Intensity log: heating seconds at each strength, per bulb, so a bulb that runs dry shows how
-- strength affects oil use. A bulb is identified by the diffuser's refilled_at when it went in.
-- 'unknown' = a report too big to pin on one strength (the plug was offline and caught up).
CREATE TABLE IF NOT EXISTS bulb_heat (
  diffuser_id INT UNSIGNED NOT NULL,
  bulb_started_at DATETIME NOT NULL,
  intensity ENUM('low','medium','high','max','unknown') NOT NULL,
  heat_seconds INT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (diffuser_id, bulb_started_at, intensity),
  CONSTRAINT fk_bulb_heat_diffuser FOREIGN KEY (diffuser_id) REFERENCES diffusers(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- "It Ran Dry": when the current bulb actually ran out, and its heating seconds at that moment.
ALTER TABLE diffusers
  ADD COLUMN ran_dry_at DATETIME NULL AFTER refilled_at,
  ADD COLUMN ran_dry_heat_seconds INT UNSIGNED NULL AFTER ran_dry_at;

-- A finished bulb keeps when it went in (to find its bulb_heat rows) and whether it ran dry.
ALTER TABLE refills
  ADD COLUMN bulb_started_at DATETIME NULL AFTER heat_seconds_used,
  ADD COLUMN ran_dry_at DATETIME NULL AFTER bulb_started_at,
  ADD COLUMN ran_dry_heat_seconds INT UNSIGNED NULL AFTER ran_dry_at;
