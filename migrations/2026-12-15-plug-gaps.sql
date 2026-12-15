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
