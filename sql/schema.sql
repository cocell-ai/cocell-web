BEGIN;
CREATE TABLE web_logins (
  digest text PRIMARY KEY,
  key_id text NOT NULL
);
CREATE TABLE web_sessions (
  id text PRIMARY KEY,
  target text NOT NULL,
  cwd text NOT NULL,
  agent text NOT NULL,
  sid text NOT NULL,
  title text NOT NULL,
  updated bigint NOT NULL,
  UNIQUE (target, cwd, agent, sid)
);
CREATE INDEX web_recent ON web_sessions (updated DESC, id);
CREATE INDEX web_device_recent ON web_sessions (split_part(target, '/', 1), updated DESC, id);
COMMIT;
