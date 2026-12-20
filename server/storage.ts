import { createHash } from 'node:crypto';
import postgres from 'postgres';
import type { Entry, RecentSort } from '../shared.ts';

export function openDatabase() {
  const url = process.env.COCELL_WEB_DATABASE_URL;
  if (!url) throw Error('Set COCELL_WEB_DATABASE_URL');
  return postgres(url, {
    max: 5,
    connect_timeout: 5,
    idle_timeout: 30,
    connection: { statement_timeout: 5000, application_name: 'cocell-web' },
  });
}

export async function webLogins(sql: ReturnType<typeof openDatabase>, keyId: string) {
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

const sessionKey = (id: string) => createHash('sha256').update(id).digest();

export function webRecent(sql: ReturnType<typeof openDatabase>) {
  const entryColumns = sql`id, target, cwd, agent, title,
    extract(epoch FROM created_at)::float8 * 1000 AS created,
    extract(epoch FROM updated_at)::float8 * 1000 AS updated`;
  return {
    async list(device: string, sort: RecentSort, limit: number) {
      const order = sql(sort === 'created' ? 'created_at' : 'updated_at');
      const rows = await sql<Entry[]>`
        SELECT ${entryColumns} FROM web_recent_sessions WHERE device = ${device}
        ORDER BY ${order} DESC, id_key LIMIT ${limit + 1}`;
      return { sessions: rows.slice(0, limit), more: rows.length > limit };
    },
    async find(device: string, id: string) {
      const [row] = await sql<Entry[]>`
        SELECT ${entryColumns} FROM web_recent_sessions WHERE device = ${device} AND id_key = ${sessionKey(id)}`;
      return row;
    },
    async save(device: string, entry: Entry, sent: boolean) {
      const updated = entry.updated || entry.created || Date.now();
      const created = entry.created || updated;
      const conflict = sent ? sql`DO UPDATE SET
        updated_at = excluded.updated_at,
        title = coalesce(nullif(excluded.title, ''), web_recent_sessions.title)
        WHERE excluded.updated_at > web_recent_sessions.updated_at` : sql`DO NOTHING`;
      await sql`
        INSERT INTO web_recent_sessions (id_key, id, device, target, cwd, agent, title, created_at, updated_at)
        VALUES (${sessionKey(entry.id)}, ${entry.id}, ${device}, ${entry.target}, ${entry.cwd}, ${entry.agent},
          ${entry.title}, ${new Date(created)}, ${new Date(updated)})
        ON CONFLICT (id_key) ${conflict}`;
    },
    async recordQueuedPrompts(device: string, entries: Pick<Entry, 'id' | 'updated'>[]) {
      if (!entries.length) return false;
      const events = entries.map((entry) => ({ key: sessionKey(entry.id).toString('hex'), sent_at: entry.updated }));
      const result = await sql`
        UPDATE web_recent_sessions AS stored
        SET updated_at = to_timestamp(activity.sent_at / 1000.0)
        FROM jsonb_to_recordset(${sql.json(events)}::jsonb) AS activity(key text, sent_at bigint)
        WHERE stored.device = ${device} AND stored.id_key = decode(activity.key, 'hex')
          AND stored.updated_at < to_timestamp(activity.sent_at / 1000.0)`;
      return result.count > 0;
    },
  };
}
