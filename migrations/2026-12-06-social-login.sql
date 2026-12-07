-- Sign in with Google + Apple: provider ids on users; social-only accounts have no password.
ALTER TABLE users
  MODIFY password_hash VARCHAR(255) NULL,
  ADD COLUMN google_sub VARCHAR(64) NULL UNIQUE AFTER password_hash,
  ADD COLUMN apple_sub VARCHAR(255) NULL UNIQUE AFTER google_sub;
