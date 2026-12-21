import { lstatSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { RecentSort } from '../shared.ts';
import type { NativeEntry } from './sessions.ts';

export function openDeviceRecents() {
  const root = process.env.COCELL_PROJECT_DIR ??
    join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'cocell', 'lifecycle');
  if (!isAbsolute(root)) throw Error('Expected an absolute COCELL_PROJECT_DIR');
  const file = join(root, 'projects.sqlite');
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
    const find = db.prepare('SELECT * FROM web_recent_sessions WHERE id = ?');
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
    const listing = (sort: RecentSort) => db.prepare(`
      SELECT r.* FROM web_recent_sessions AS r
      JOIN json_each(?) AS visible
        ON r.target = json_extract(visible.value, '$.target') AND r.cwd = json_extract(visible.value, '$.cwd')
      LEFT JOIN projects AS p ON p.name = substr(r.target, instr(r.target, '/') + 1)
        AND json_extract(p.state, '$.cwd') = r.cwd
      WHERE json_extract(p.state, '$.completedAt') IS NULL
        AND coalesce(json_extract(p.state, '$.archived'), 0) = 0
      ORDER BY r.${sort} DESC, r.id LIMIT ?
    `);
    const lists = { created: listing('created'), updated: listing('updated') };
    return {
      find: (id: string) => find.get(id) as NativeEntry | undefined,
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
      list(projects: { target: string; cwd: string }[], sort: RecentSort, limit: number) {
        const rows = lists[sort].all(JSON.stringify(projects), limit + 1) as unknown as NativeEntry[];
        return { rows: rows.slice(0, limit), more: rows.length > limit };
      },
      close: () => db.close(),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
