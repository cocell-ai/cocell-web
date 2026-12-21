import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { closeSync, fstatSync, openSync, readFileSync, writeFileSync, constants } from 'node:fs';
import type { Entry, RecentSort } from '../shared.ts';
import { chatAddress } from './chat-address.ts';
import { openDeviceRecents } from './device-recents.ts';

export type NativeEntry = Entry & { sid: string; released?: boolean };
const references = new Map<string, NativeEntry>();
let storage: ReturnType<typeof openDeviceRecents> | undefined;
const recents = () => storage ??= openDeviceRecents();
export function closeRecents() { storage?.close(); }

let key: Buffer;
export function initializeAddresses(file: string) {
  try {
    writeFileSync(file, randomBytes(32), { flag: 'wx', mode: 0o600, flush: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== process.getuid?.() || stat.mode & 0o077 || stat.size !== 32)
      throw Error('Use a private chat address key');
    key = readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

function mac(value: string) {
  return createHmac('sha256', key).update(value).digest();
}

export function chatSocketLockName(path: string) {
  return '\0cocell-chat-' + mac('socket-startup\0' + path).toString('hex');
}

export function historyCursor(id: string, cursor: string, liveId?: string) {
  const value = Buffer.from(JSON.stringify([cursor, liveId])).toString('base64url');
  return value + '.' + mac('history\0' + id + '\0' + value).toString('base64url');
}

export function readHistoryCursor(id: string, token: string): [string, string | null] | undefined {
  if (!/^[\w-]+\.[\w-]{43}$/.test(token)) return;
  const [value, signature] = token.split('.');
  const expected = mac('history\0' + id + '\0' + value).toString('base64url');
  if (!timingSafeEqual(Buffer.from(expected), Buffer.from(signature))) return;
  return JSON.parse(Buffer.from(value, 'base64url').toString());
}

export function remember(input: Omit<NativeEntry, 'id'>) {
  const { target, cwd, agent, sid } = input;
  const id = chatAddress(target.split('/')[0], agent, sid);
  let row = references.get(id);
  if (row) {
    if (row.target !== target || row.cwd !== cwd || row.agent !== agent || row.sid !== sid)
      throw Error('Native session is already bound to another project');
    row.created ??= input.created;
    if (input.updated >= row.updated) {
      row.updated = input.updated;
      row.title = input.title || row.title;
    }
    references.delete(row.id);
  } else {
    row = { id, ...input };
  }
  references.set(row.id, row);
  if (references.size > 4096) {
    const oldest = references.values().next().value!;
    references.delete(oldest.id);
  }
  return row;
}

export function entry(id: string) {
  const stored = recents().find(id);
  if (stored) return remember(stored);
}

export function markOpened(row: NativeEntry) { recents().save(row); }

export function visible({ id, target, cwd, agent, title, created, updated }: NativeEntry): Entry {
  return { id, target, cwd, agent, title, created, updated };
}

export function recent(limit: number, projects: { target: string; cwd: string }[], sort: RecentSort) {
  const size = Math.min(Math.max(1, Math.trunc(limit)), 4096);
  return recents().list(projects, sort, size);
}

export function change(row: NativeEntry, title: string, touch: boolean) {
  row.title = title.trim().slice(0, 120) || row.title;
  if (touch) row.updated = Date.now();
  try { recents().save(row); }
  catch { console.warn('Could not update imported conversation activity'); }
}
