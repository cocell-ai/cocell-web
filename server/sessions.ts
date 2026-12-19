import { randomUUID } from 'node:crypto';
import type { Entry } from '../shared.ts';

export type NativeEntry = Entry & { sid: string };
const references = new Map<string, NativeEntry>();
const nativeKeys = new Map<string, string>();
const opened = new Set<string>();
const nativeKey = ({ target, cwd, agent, sid }: Omit<NativeEntry, 'id' | 'title' | 'updated'>) =>
  JSON.stringify([target, cwd, agent, sid]);

export function remember(input: Omit<NativeEntry, 'id'>) {
  const key = nativeKey(input);
  const known = nativeKeys.get(key);
  let row = known ? references.get(known) : undefined;
  if (row) {
    if (input.updated >= row.updated) {
      row.updated = input.updated;
      row.title = input.title || row.title;
    }
    references.delete(row.id);
  } else {
    row = { id: randomUUID(), ...input };
    nativeKeys.set(key, row.id);
  }
  references.set(row.id, row);
  if (references.size > 4096) {
    const oldest = references.values().next().value!;
    references.delete(oldest.id);
    nativeKeys.delete(nativeKey(oldest));
    opened.delete(oldest.id);
  }
  return row;
}

export function entry(id: string) { return references.get(id); }
export function markOpened(row: NativeEntry) { if (references.has(row.id)) opened.add(row.id); }

export function visible({ id, target, cwd, agent, title, updated }: NativeEntry): Entry {
  return { id, target, cwd, agent, title, updated };
}

export function recent(limit: number, device?: string) {
  const size = Math.min(Math.max(1, Math.trunc(limit)), 4096);
  const rows = [...opened].map((id) => references.get(id)!).filter((row) => !device ||
    row.target.split('/')[0] === device).sort((a, b) => b.updated - a.updated || a.id.localeCompare(b.id));
  return { rows: rows.slice(0, size), more: rows.length > size };
}

export function change(row: NativeEntry, title: string, touch: boolean) {
  row.title = title.trim().slice(0, 120) || row.title;
  if (touch) row.updated = Date.now();
}
