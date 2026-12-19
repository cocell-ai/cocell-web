BEGIN;
CREATE TABLE web_logins (
  digest text PRIMARY KEY,
  key_id text NOT NULL
);
COMMIT;
