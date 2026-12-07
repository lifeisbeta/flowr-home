-- Profile photo (stored in the DB so nightly backups cover it) + the Google photo as a fallback.
ALTER TABLE users
  ADD COLUMN avatar MEDIUMBLOB NULL AFTER apple_sub,
  ADD COLUMN avatar_v INT UNSIGNED NOT NULL DEFAULT 0 AFTER avatar,
  ADD COLUMN avatar_url VARCHAR(500) NULL AFTER avatar_v;
