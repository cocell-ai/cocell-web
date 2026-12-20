BEGIN;
CREATE TABLE IF NOT EXISTS web_logins (
  digest text PRIMARY KEY,
  key_id text NOT NULL
);
CREATE TABLE IF NOT EXISTS web_recent_sessions (
  id_key bytea PRIMARY KEY,
  id text NOT NULL,
  device text NOT NULL,
  target text NOT NULL,
  cwd text NOT NULL,
  agent text NOT NULL,
  title text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS web_recent_sessions_by_creation
  ON web_recent_sessions (device, created_at DESC, id_key);
CREATE INDEX IF NOT EXISTS web_recent_sessions_by_update
  ON web_recent_sessions (device, updated_at DESC, id_key);
COMMIT;
