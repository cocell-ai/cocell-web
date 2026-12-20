import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { closeSync, fstatSync, openSync, readFileSync, writeFileSync, constants } from 'node:fs';
import type { Entry, RecentSort } from '../shared.ts';
import { chatDevice } from './chat-address.ts';

export type NativeEntry = Entry & { sid: string; released?: boolean; queuedAt?: number };
const references = new Map<string, NativeEntry>();
const opened = new Set<string>();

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
  const value = target.split('/')[0] + '~' + Buffer.from(JSON.stringify([target, cwd, agent, sid])).toString('base64url');
  const id = value + '.' + mac(value).toString('base64url');
  let row = references.get(id);
  if (row) {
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
    opened.delete(oldest.id);
  }
  return row;
}

export function entry(id: string) {
  if (!chatDevice(id)) return;
  const known = references.get(id);
  if (known) return known;
  const value = id.slice(0, -44);
  const signature = Buffer.from(id.slice(-43), 'base64url');
  if (!timingSafeEqual(mac(value), signature) || signature.toString('base64url') !== id.slice(-43)) return;
  const [target, cwd, agent, sid] = JSON.parse(Buffer.from(value.slice(value.indexOf('~') + 1), 'base64url').toString());
  return remember({ target, cwd, agent, sid, title: '', updated: 0 });
}
export function markOpened(row: NativeEntry) { if (references.has(row.id)) opened.add(row.id); }

export function visible({ id, target, cwd, agent, title, created, updated }: NativeEntry): Entry {
  return { id, target, cwd, agent, title, created, updated };
}

export function recent(limit: number, device: string, sort: RecentSort) {
  const size = Math.min(Math.max(1, Math.trunc(limit)), 4096);
  const time = (row: NativeEntry) => sort === 'created' ? row.created ?? row.updated : row.updated;
  const rows = [...opened].map((id) => references.get(id)!).filter((row) =>
    row.target.startsWith(device + '/')).sort((a, b) => time(b) - time(a) || a.id.localeCompare(b.id));
  return { rows: rows.slice(0, size), more: rows.length > size };
}

export function queuedActivity(device: string) {
  return [...references.values()].flatMap(({ id, target, queuedAt }) =>
    queuedAt && target.startsWith(device + '/') ? [{ id, updated: queuedAt }] : []);
}

export function change(row: NativeEntry, title: string, touch: boolean) {
  row.title = title.trim().slice(0, 120) || row.title;
  if (touch) row.updated = Date.now();
}
