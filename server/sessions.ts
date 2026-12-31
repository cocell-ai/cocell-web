import { openDeviceExec } from '@cocell/cli/api';
import type { Entry, RecentSort } from '../shared.ts';
import { chatAddress, chatDevice } from './chat-address.ts';
import { projectAt, rememberWorkspace } from './catalog.ts';
import { socketPath } from './mode.ts';
import { Problem } from './problem.ts';

export type NativeEntry = Entry & { sid: string; released?: boolean };
const references = new Map<string, NativeEntry>();
const writes = new Map<string, Promise<void>>();

async function recents<T>(device: string, operation: string, options: object, signal?: AbortSignal): Promise<T> {
  const deadline = AbortSignal.timeout(5000);
  const abort = signal ? AbortSignal.any([deadline, signal]) : deadline;
  const command = openDeviceExec(device, 'cocell-recents', [operation, JSON.stringify(options)], abort, socketPath);
  const output = async () => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of command.stdout) {
      if ((bytes += chunk.length) > 32 * 1024 * 1024) throw Error('Recent conversation response too large');
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString()) as T;
  };
  command.stderr.resume();
  command.stdin.end();
  try {
    const [status, result] = await Promise.all([command.done, output()]);
    if (status !== 0) throw Error('Connector rejected recent conversation request');
    return result;
  } catch {
    throw new Problem(deadline.aborted ? '读取近期对话超时，请重试' : 'Connector 的近期对话不可用，请核对版本和设备状态',
      deadline.aborted ? 504 : 503);
  } finally {
    command.close();
  }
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

export async function entry(id: string, signal?: AbortSignal) {
  const device = chatDevice(id);
  if (!device) return;
  const { row } = await recents<{row?: NativeEntry}>(device, 'find', { id }, signal);
  if (row) {
    rememberWorkspace(row.target, row.cwd);
    return remember(row);
  }
}

export function markOpened(row: NativeEntry) {
  const device = chatDevice(row.id);
  if (!device) throw Error('Invalid conversation address');
  const { id, target, cwd, agent, sid, title, created, updated } = row;
  const write = (writes.get(id) ?? Promise.resolve()).catch(() => {}).then(async () => {
    await recents(device, 'save', { row: { id, target, cwd, agent, sid, title, created, updated } });
  }).finally(() => {
    if (writes.get(id) === write) writes.delete(id);
  });
  writes.set(id, write);
  return write;
}

export function visible({ id, target, cwd, agent, title, created, updated }: NativeEntry): Entry {
  const project = projectAt(target);
  return { id, target, cwd, agent, title, created, updated,
    ...(project?.online && project.cwd === cwd && project.capabilities && { capabilities: project.capabilities }),
  };
}

export function recent(device: string, limit: number, sort: RecentSort, selected?: string, signal?: AbortSignal) {
  return recents<{rows: NativeEntry[]; more: boolean; row?: NativeEntry}>(
    device, 'list', { limit, sort, ...(selected && { selected }) }, signal);
}

export function change(row: NativeEntry, title: string, touch: boolean) {
  const next = title.trim().slice(0, 120) || row.title;
  if (!touch && next === row.title) return;
  row.title = next;
  if (touch) row.updated = Date.now();
  void markOpened(row).catch(() => console.warn('Could not update imported conversation activity'));
}
