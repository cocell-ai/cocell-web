import { syncBindings } from './cellbox.ts';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { api } from '@cocell/cli/api';
import { randomUUID } from 'node:crypto';
import type { Project, Entry } from '../shared.ts';

const dir = process.env.COCELL_WEB_DATA || 'data';
mkdirSync(dir, { recursive: true, mode: 0o700 });
const db = new DatabaseSync(dir + '/web.sqlite');
db.exec(`
CREATE TABLE IF NOT EXISTS web_logins(digest TEXT PRIMARY KEY, key_id TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,target TEXT,cwd TEXT,agent TEXT,sid TEXT,title TEXT,updated INTEGER, UNIQUE(target,cwd,agent,sid));
CREATE INDEX IF NOT EXISTS recent ON sessions(updated DESC);
`);
export function webLogins(keyId: string) {
  db.prepare('DELETE FROM web_logins WHERE key_id <> ?').run(keyId);
  const insert = db.prepare('INSERT INTO web_logins VALUES (?, ?)');
  const find = db.prepare('SELECT 1 FROM web_logins WHERE digest = ? AND key_id = ?');
  const remove = db.prepare('DELETE FROM web_logins WHERE digest = ?');
  return {
    add: (digest: string) => insert.run(digest, keyId),
    has: (digest: string) => !!find.get(digest, keyId),
    revoke: (digest: string) => remove.run(digest),
  };
}

export const cli = process.env.COCELL_CLI || 'cocell';
export const env = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  COCELL_URL: process.env.COCELL_URL,
  COCELL_WEB_TOKEN: process.env.COCELL_WEB_TOKEN,
  COCELL_CLIENT_CERT: process.env.COCELL_CLIENT_CERT,
  COCELL_CLIENT_KEY: process.env.COCELL_CLIENT_KEY,
};

type Snapshot = {
  device: string;
  project: string;
  cwd: string;
  commands: string[];
  online: boolean;
  lifecycle?: Pick<Project, 'status' | 'completedAt' | 'managed'> & {
    sandbox?: { box: string; volumeId: string };
  };
};
let catalog = new Map<string, Snapshot>();
export function tracksExec(target: string) {
  return !!catalog.get(target)?.lifecycle;
}
export function hasCommand(target: string, command: string) {
  const item = catalog.get(target);
  return !!item?.online && !discoveryError && item.commands.includes(command);
}
export let discoveryError = true;
let refreshing: Promise<void> | undefined;
export function refresh() {
  return (refreshing ??= discover().finally(() => {
    refreshing = undefined;
  }));
}
async function discover() {
  try {
    const items = await api<Snapshot[]>('projects');
    const next = new Map(items.map((item) => [item.device + '/' + item.project, item]));
    syncBindings(items);
    catalog = next;
    discoveryError = false;
  } catch {
    if (!discoveryError || !catalog.size) console.warn('CoCell project discovery unavailable');
    discoveryError = true;
  }
}
export function projects(): Project[] {
  return Array.from(catalog, ([target, p]) => {
    const status = p.lifecycle?.status ?? 'active';
    return {
      target,
      cwd: p.cwd,
      agents: p.commands.filter((c) => /^(?:acp|[\w.-]+-acp)$/.test(c)),
      admin: p.project === 'admin' && p.commands.includes('cocell-admin-read'),
      connected: !discoveryError && p.online,
      online: !discoveryError && p.online && (status === 'active' || status === 'completed'),
      status,
      managed: p.lifecycle?.managed,
      completedAt: p.lifecycle?.completedAt ?? null,
    };
  });
}
export function recent(limit: number, device?: string) {
  const size = Math.min(Math.max(1, Math.trunc(limit)), 5000);
  const rows = device
    ? db
        .prepare(
          "SELECT * FROM sessions WHERE substr(target,1,instr(target,'/')-1)=? ORDER BY updated DESC LIMIT ?",
        )
        .all(device, size + 1)
    : db.prepare('SELECT * FROM sessions ORDER BY updated DESC LIMIT ?').all(size + 1);
  return {
    rows: rows.slice(0, size) as unknown as Entry[],
    more: rows.length > size && size < 5000,
  };
}
export function entry(id: string) {
  return db.prepare('SELECT * FROM sessions WHERE id=?').get(id) as unknown as Entry | undefined;
}
export function save(
  target: string,
  cwd: string,
  agent: string,
  sid: string,
  title: string,
  updated: number,
  id: string = randomUUID(),
) {
  return db
    .prepare(
      `INSERT INTO sessions VALUES(?,?,?,?,?,?,?)
 ON CONFLICT(target,cwd,agent,sid) DO UPDATE SET
 title=CASE WHEN excluded.title<>'' AND excluded.updated>=updated THEN excluded.title ELSE title END,
 updated=max(updated,excluded.updated) RETURNING *`,
    )
    .get(id, target, cwd, agent, sid, title.slice(0, 120), updated) as unknown as Entry;
}
export function change(e: Entry, title: string, touch: boolean) {
  e.title = title.trim().slice(0, 120) || e.title;
  if (touch) e.updated = Date.now();
  db.prepare('UPDATE sessions SET title=?,updated=? WHERE id=?').run(e.title, e.updated, e.id);
}
