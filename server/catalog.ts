import { syncBindings } from './cellbox.ts';
import { listDeviceProjects, listProjects, type ProjectInfo } from '@cocell/cli/api';
import type { Project } from '../shared.ts';
import { localMode, socketPath } from './mode.ts';

let catalog = new Map<string, ProjectInfo>();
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
    const items = localMode ? await listDeviceProjects('local', socketPath) : await listProjects();
    const next = new Map(items.map((item) => [item.device + '/' + item.project, item]));
    if (!localMode) syncBindings(items);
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
      capabilities: p.capabilities,
      completedAt: p.lifecycle?.completedAt ?? null,
    };
  });
}
