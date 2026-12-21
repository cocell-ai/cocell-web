BEGIN;
CREATE TABLE IF NOT EXISTS web_logins (
  digest text PRIMARY KEY,
  key_id text NOT NULL
);
COMMIT;
