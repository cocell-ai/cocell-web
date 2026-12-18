import { syncBindings } from './cellbox.ts';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import type { Project, Entry } from '../shared.ts';

const dir = process.env.COCELL_WEB_DATA || 'data';
mkdirSync(dir, { recursive: true, mode: 0o700 });
const db = new DatabaseSync(dir + '/web.sqlite');
db.exec(`
CREATE TABLE IF NOT EXISTS web_logins(digest TEXT PRIMARY KEY, key_id TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS connector_states(target TEXT PRIMARY KEY,status TEXT NOT NULL,managed INTEGER NOT NULL,finished INTEGER);
CREATE TABLE IF NOT EXISTS project_completions(target TEXT PRIMARY KEY, completedAt INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS projects(target TEXT PRIMARY KEY,cwd TEXT NOT NULL,agents TEXT NOT NULL);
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

const execute = promisify(execFile);
export const cli = process.env.COCELL_CLI || 'cocell';
export const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith('COCELL_WEB_')),
);
const online = new Map<string, string[]>();
const lifecycleTargets = new Set<string>();
export function tracksExec(target: string) {
  return lifecycleTargets.has(target);
}
export function hasCommand(target: string, command: string) {
  return !!online.get(target)?.includes(command);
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
    const { stdout } = await execute(cli, ['list'], {
      env,
      timeout: 12000,
      maxBuffer: 4 * 1024 * 1024,
    });
    const list = JSON.parse(stdout) as {
      device: string;
      project: string;
      cwd: string;
      commands: string[];
      lifecycle?: Pick<Project, 'status' | 'completedAt' | 'managed'> & {
        sandbox?: { box: string; volumeId: string };
      };
    }[];
    const upsert = db.prepare('INSERT OR REPLACE INTO projects VALUES(?,?,?)');
    const update = db.prepare('INSERT OR REPLACE INTO connector_states VALUES(?,?,?,?)');
    const remove = db.prepare('DELETE FROM connector_states WHERE target = ?');
    syncBindings(list);
    lifecycleTargets.clear();
    online.clear();
    for (const p of list) {
      const target = p.device + '/' + p.project;
      const agents = p.commands.filter((c) => /^(?:acp|[\w.-]+-acp)$/.test(c));
      upsert.run(target, p.cwd, JSON.stringify(agents));
      const state = p.lifecycle;
      if (state) lifecycleTargets.add(target);
      if (state) update.run(target, state.status, Number(state.managed), state.completedAt);
      else remove.run(target);
      online.set(target, p.commands);
    }
    discoveryError = false;
  } catch {
    online.clear();
    discoveryError = true;
  }
}
// Discovery replaces project rows, so keep operator state independent of discovery.
export async function setCompleted(target: string, completed: boolean) {
  const project = projects().find((p) => p.target === target);
  if (project?.managed != null) {
    if (!online.has(target) || discoveryError) throw Error('Offline');
    if (project.status === 'pending' || project.status === 'failed') throw Error('Unavailable');
    const { stdout } = await execute(cli, ['project', completed ? 'complete' : 'restore', target], {
      env,
      timeout: 12000,
      maxBuffer: 16384,
    });
    const state = JSON.parse(stdout);
    if (refreshing) await refreshing;
    db.prepare('UPDATE connector_states SET status = ?, finished = ? WHERE target = ?').run(
      state.status,
      state.completedAt,
      target,
    );
    return true;
  }
  if (!db.prepare('SELECT 1 FROM projects WHERE target = ?').get(target)) return false;
  if (completed)
    db.prepare('INSERT OR IGNORE INTO project_completions VALUES (?, ?)').run(target, Date.now());
  else db.prepare('DELETE FROM project_completions WHERE target = ?').run(target);
  return true;
}

export function projects(): Project[] {
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  return db
    .prepare(
      'SELECT * FROM projects LEFT JOIN project_completions USING(target) LEFT JOIN connector_states USING(target) ORDER BY target',
    )
    .all()
    .map((p) => ({
      target: String(p.target),
      cwd: String(p.cwd),
      agents: JSON.parse(String(p.agents)),
      online:
        online.has(String(p.target)) &&
        (!p.status || ['active', 'completed'].includes(String(p.status))),
      managed: p.managed == null ? undefined : !!p.managed,
      completedAt: p.status
        ? (p.finished as number | null)
        : p.completedAt == null
          ? null
          : Number(p.completedAt),
      status: p.status
        ? (p.status as Project['status'])
        : p.completedAt == null
          ? 'active'
          : Number(p.completedAt) <= cutoff
            ? 'archived'
            : 'completed',
    }));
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
