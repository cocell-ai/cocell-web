// Run once with the old Web stopped. Existing PG records must never be overwritten
// or repopulated from an old backup after logout.
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '../server/storage.ts';

const sql = openDatabase();
const source = new DatabaseSync(process.argv[2], { readOnly: true });
try {
  const logins = source.prepare('SELECT digest,key_id FROM web_logins').all();
  await sql.begin(async (tx) => {
    await tx`LOCK TABLE web_logins IN SHARE ROW EXCLUSIVE MODE`;
    const [existing] = await tx`SELECT 1 FROM web_logins LIMIT 1`;
    if (existing) throw Error('Destination is not empty');
    for (let i = 0; i < logins.length; i += 500)
      await tx`INSERT INTO web_logins ${sql(logins.slice(i, i + 500))}`;
    const stored = await tx`SELECT digest,key_id FROM web_logins`;
    const index = new Map(stored.map((row) => [row.digest, row.key_id]));
    if (stored.length !== logins.length || logins.some((row) => index.get(row.digest) !== row.key_id))
      throw Error('Migration verification failed');
  });
  console.log('Verified', logins.length, 'logins');
} catch {
  console.error('Import failed. Check source, permissions and destination before retrying.');
  process.exitCode = 1;
} finally {
  source.close();
  await sql.end({ timeout: 3 });
}
