// Run once with the old Web stopped. Existing PG records must never be overwritten
// or repopulated from an old backup after logout.
import { DatabaseSync } from 'node:sqlite';
import { sql } from '../server/storage.ts';

const source = new DatabaseSync(process.argv[2], { readOnly: true });
try {
  source.exec('BEGIN');
  const logins = source.prepare('SELECT digest,key_id FROM web_logins').all();
  const sessions = source
    .prepare('SELECT id,target,cwd,agent,sid,title,updated FROM sessions')
    .all();
  source.exec('COMMIT');
  await sql.begin(async (tx) => {
    await tx`LOCK TABLE web_logins,web_sessions IN SHARE ROW EXCLUSIVE MODE`;
    for (const [name, rows, key] of [
      ['web_logins', logins, 'digest'],
      ['web_sessions', sessions, 'id'],
    ] as const) {
      const table = sql(name);
      const [existing] = await tx`SELECT 1 FROM ${table} LIMIT 1`;
      if (existing) throw Error('Destination is not empty');
      for (let i = 0; i < rows.length; i += 500) {
        await tx`INSERT INTO ${table} ${sql(rows.slice(i, i + 500))}`;
      }
      const stored = await tx`SELECT * FROM ${table}`;
      const index = new Map(stored.map((row) => [row[key], row]));
      if (
        stored.length !== rows.length ||
        rows.some((row) => {
          const dest = index.get(row[key]);
          return (
            !dest ||
            Object.keys(row).some((col) =>
              col === 'updated' ? Number(dest[col]) !== row[col] : dest[col] !== row[col],
            )
          );
        })
      )
        throw Error('Migration verification failed');
    }
  });
  console.log('Verified', sessions.length, 'sessions and', logins.length, 'logins');
} catch {
  console.error('Import failed. Check source, permissions and destination before retrying.');
  process.exitCode = 1;
} finally {
  source.close();
  await sql.end({ timeout: 3 });
}
