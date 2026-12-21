import { createInterface } from 'node:readline';
import { chatAddress } from '../server/chat-address.ts';
import { openDeviceRecents } from '../server/device-recents.ts';
import type { NativeEntry } from '../server/sessions.ts';
import { openDatabase } from '../server/storage.ts';

const [action, device] = process.argv.slice(2);
if (!/^[\w.-]{1,64}$/.test(device ?? '') || !['export', 'import'].includes(action))
  throw Error('Usage: migrate-device-recents.ts export|import DEVICE');

if (action === 'export') {
  const db = openDatabase();
  try {
    const query = db<NativeEntry[]>`
      SELECT id, target, cwd, agent, title,
        (extract(epoch FROM created_at) * 1000)::float8 AS created,
        (extract(epoch FROM updated_at) * 1000)::float8 AS updated
      FROM web_recent_sessions WHERE device = ${device} ORDER BY id
    `;
    for await (const [row] of query.cursor(1)) {
      const match = /^([\w.-]+)~([\w-]+)\.[\w-]+$/.exec(row.id);
      if (match?.[1] !== device) throw Error('Invalid source session address');
      const [target, cwd, agent, sid] = JSON.parse(Buffer.from(match[2], 'base64url').toString());
      if (target !== row.target || cwd !== row.cwd || agent !== row.agent)
        throw Error('Source session binding does not match its row');
      process.stdout.write(JSON.stringify({ ...row, sid, id: chatAddress(device, agent, sid) }) + '\n');
    }
  } finally {
    await db.end();
  }
} else {
  const rows: NativeEntry[] = [];
  for await (const line of createInterface({ input: process.stdin })) {
    const row: NativeEntry = JSON.parse(line);
    if (!row.target.startsWith(device + '/') || row.id !== chatAddress(device, row.agent, row.sid)
      || !Number.isSafeInteger(row.created) || !Number.isSafeInteger(row.updated))
      throw Error('Invalid migrated session');
    rows.push(row);
  }
  const storage = openDeviceRecents();
  try {
    storage.transaction(() => {
      for (const row of rows) storage.save(row);
    });
    process.stderr.write(`Imported ${rows.length} session records\n`);
  } finally {
    storage.close();
  }
}
