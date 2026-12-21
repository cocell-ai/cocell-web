import postgres from 'postgres';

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
