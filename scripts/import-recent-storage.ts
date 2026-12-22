import { lstatSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { NativeEntry } from '../server/sessions.ts';
import { homedir } from 'node:os';

const legacyDir = process.env.XDG_CONFIG_HOME && join(process.env.XDG_CONFIG_HOME, 'cocell');
const lifecycleDir = process.env.COCELL_PROJECT_DIR ?? (legacyDir ? join(legacyDir, 'lifecycle') :
  join(homedir(), '.cocell', 'data'));

export function openDeviceRecents() {
  if (!isAbsolute(lifecycleDir)) throw Error('Expected an absolute COCELL_PROJECT_DIR');
  const file = join(lifecycleDir, 'projects.sqlite');
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.uid !== process.getuid?.() || stat.mode & 0o077)
    throw Error('Expected a private CoCell lifecycle database');
  const db = new DatabaseSync(file);
  try {
    db.exec(`
      PRAGMA busy_timeout = 1500;
      CREATE TABLE IF NOT EXISTS web_recent_sessions (
        id TEXT PRIMARY KEY,
        target TEXT NOT NULL,
        cwd TEXT NOT NULL,
        agent TEXT NOT NULL,
        sid TEXT NOT NULL,
        title TEXT NOT NULL,
        created INTEGER NOT NULL,
        updated INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS web_recents_by_update ON web_recent_sessions (updated DESC, id);
      CREATE INDEX IF NOT EXISTS web_recents_by_creation ON web_recent_sessions (created DESC, id);
    `);
    const save = db.prepare(`
      INSERT INTO web_recent_sessions (id,target,cwd,agent,sid,title,created,updated)
      VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT (id) DO UPDATE SET
        title = CASE WHEN excluded.updated >= web_recent_sessions.updated OR web_recent_sessions.title = ''
          THEN coalesce(nullif(excluded.title, ''), web_recent_sessions.title) ELSE web_recent_sessions.title END,
        created = min(excluded.created, web_recent_sessions.created),
        updated = max(excluded.updated, web_recent_sessions.updated)
      WHERE excluded.target = web_recent_sessions.target AND excluded.cwd = web_recent_sessions.cwd
        AND excluded.agent = web_recent_sessions.agent AND excluded.sid = web_recent_sessions.sid
    `);
    return {
      save(entry: NativeEntry) {
        const { id, target, cwd, agent, sid, title, created, updated } = entry;
        const result = save.run(id, target, cwd, agent, sid, title, created ?? updated, updated);
        if (!result.changes) throw Error('Native session is already bound to another project');
      },
      transaction<T>(write: () => T) {
        db.exec('BEGIN IMMEDIATE');
        try {
          const result = write();
          db.exec('COMMIT');
          return result;
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
      },
      close: () => db.close(),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
