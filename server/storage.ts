import { closeSync, lstatSync, openSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';

export async function webLogins(keyId: string) {
  const url = process.env.COCELL_WEB_DATABASE_URL;
  if (!url) throw Error('Set COCELL_WEB_DATABASE_URL');
  if (url.startsWith('sqlite:')) return sqliteLogins(url, keyId);
  const sql = postgres(url, {
    max: 5,
    connect_timeout: 5,
    idle_timeout: 30,
    connection: { statement_timeout: 5000, application_name: 'cocell-web' },
  });
  await sql`DELETE FROM web_logins WHERE key_id <> ${keyId}`;
  return {
    async add(digest: string, previous?: string) {
      await sql.begin(async (tx) => {
        await tx`INSERT INTO web_logins VALUES (${digest}, ${keyId})`;
        if (previous) await tx`DELETE FROM web_logins WHERE digest=${previous}`;
      });
    },
    async has(digest: string) {
      const rows = await sql`SELECT 1 FROM web_logins WHERE digest=${digest} AND key_id=${keyId}`;
      return rows.length > 0;
    },
    async revoke(digest: string) {
      await sql`DELETE FROM web_logins WHERE digest=${digest}`;
    },
  };
}

async function sqliteLogins(url: string, keyId: string) {
  if (!/^sqlite:\/\/\/[^/?#][^?#]*$/.test(url))
    throw Error('Expected sqlite:///absolute/path/web.sqlite');
  const file = fileURLToPath('file:' + url.slice('sqlite:'.length));
  try {
    closeSync(openSync(file, 'wx', 0o600));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.uid !== process.getuid?.() || stat.mode & 0o077)
    throw Error('Use an owner-only Web database (0600)');

  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA busy_timeout = 250;
    CREATE TABLE IF NOT EXISTS web_logins (digest TEXT PRIMARY KEY, key_id TEXT NOT NULL) STRICT`);
  db.prepare('DELETE FROM web_logins WHERE key_id <> ?').run(keyId);
  const insert = db.prepare('INSERT INTO web_logins (digest, key_id) VALUES (?, ?)');
  const lookup = db.prepare('SELECT 1 FROM web_logins WHERE digest = ? AND key_id = ?');
  const remove = db.prepare('DELETE FROM web_logins WHERE digest = ?');
  return {
    async add(digest: string, previous?: string) {
      db.exec('BEGIN IMMEDIATE');
      try {
        insert.run(digest, keyId);
        if (previous) remove.run(previous);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    async has(digest: string) {
      return !!lookup.get(digest, keyId);
    },
    async revoke(digest: string) {
      remove.run(digest);
    },
  };
}
