import postgres from 'postgres';
import { randomUUID } from 'node:crypto';
import type { Entry } from '../shared.ts';

const url = process.env.COCELL_WEB_DATABASE_URL;
if (!url) throw Error('Set COCELL_WEB_DATABASE_URL');
export const sql = postgres(url, {
  max: 5,
  connect_timeout: 5,
  idle_timeout: 30,
  connection: { statement_timeout: 5000, application_name: 'cocell-web' },
});

export async function webLogins(keyId: string) {
  await sql`SELECT id FROM web_sessions LIMIT 0`;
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

// Milliseconds fit exactly in a JS number. postgres.js returns bigint as a string.
const fields = sql`id,target,cwd,agent,sid,title,updated::float8 AS updated`;
export async function recent(limit: number, device?: string) {
  const size = Math.min(Math.max(1, Math.trunc(limit)), 5000);
  const scope = device ? sql`WHERE split_part(target,'/',1)=${device}` : sql``;
  const rows = await sql<Entry[]>`SELECT ${fields} FROM web_sessions ${scope}
    ORDER BY web_sessions.updated DESC,id LIMIT ${size + 1}`;
  return { rows: rows.slice(0, size), more: rows.length > size && size < 5000 };
}
export async function indexedSessions(target: string, cwd: string, agent: string, ids: string[]) {
  if (!ids.length) return new Set<string>();
  const rows = await sql<{ sid: string }[]>`SELECT sid FROM web_sessions WHERE target=${target}
    AND cwd=${cwd} AND agent=${agent} AND sid IN ${sql(ids)}`;
  return new Set(rows.map((row) => row.sid));
}
export async function entry(id: string): Promise<Entry | undefined> {
  const [row] = await sql<Entry[]>`SELECT ${fields} FROM web_sessions WHERE id=${id}`;
  return row;
}
export async function save(
  target: string,
  cwd: string,
  agent: string,
  sid: string,
  title: string,
  updated: number,
  id: string = randomUUID(),
) {
  const [row] = await sql<
    Entry[]
  >`INSERT INTO web_sessions AS s (id,target,cwd,agent,sid,title,updated)
    VALUES(${id},${target},${cwd},${agent},${sid},${title.slice(0, 120)},${updated})
    ON CONFLICT(target,cwd,agent,sid) DO UPDATE SET
    title=CASE WHEN excluded.title<>'' AND excluded.updated>=s.updated THEN excluded.title ELSE s.title END,
    updated=greatest(s.updated,excluded.updated) RETURNING ${fields}`;
  return row;
}

// Keep ACP notifications in order without blocking the message stream on metadata writes.
const writes = new WeakMap<Entry, Promise<void>>();
export function change(e: Entry, title: string, touch: boolean) {
  e.title = title.trim().slice(0, 120) || e.title;
  if (touch) e.updated = Date.now();
  const next = (writes.get(e) ?? Promise.resolve())
    .then(async () => {
      await sql`UPDATE web_sessions SET title=${e.title},updated=${e.updated}
      WHERE id=${e.id} AND updated<=${e.updated}`;
    })
    .catch(() => console.warn('Failed to persist session metadata'));
  writes.set(e, next);
}
