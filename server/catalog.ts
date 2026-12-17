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
CREATE TABLE IF NOT EXISTS projects(target TEXT PRIMARY KEY,cwd TEXT NOT NULL,agents TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,target TEXT,cwd TEXT,agent TEXT,sid TEXT,title TEXT,updated INTEGER, UNIQUE(target,cwd,agent,sid));
CREATE INDEX IF NOT EXISTS recent ON sessions(updated DESC);
`);
const execute = promisify(execFile);
export const cli = process.env.COCELL_CLI || 'cocell';
export const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith('COCELL_WEB_')),
);
const online = new Map<string, string[]>();
export function hasCommand(target: string, command: string) {
  return !!online.get(target)?.includes(command);
}
export function commandTarget(command: string) {
  const targets = [...online.keys()].filter((t) => hasCommand(t, command));
  return targets.length === 1 ? targets[0] : undefined;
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
    }[];
    const upsert = db.prepare('INSERT OR REPLACE INTO projects VALUES(?,?,?)');
    online.clear();
    for (const p of list) {
      const target = p.device + '/' + p.project;
      const agents = p.commands.filter((c) => /^(?:acp|[\w.-]+-acp)$/.test(c));
      upsert.run(target, p.cwd, JSON.stringify(agents));
      online.set(target, p.commands);
    }
    discoveryError = false;
  } catch {
    online.clear();
    discoveryError = true;
  }
}
export function projects(): Project[] {
  return db
    .prepare('SELECT * FROM projects ORDER BY target')
    .all()
    .map((p) => ({
      target: String(p.target),
      cwd: String(p.cwd),
      agents: JSON.parse(String(p.agents)),
      online: online.has(String(p.target)),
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
