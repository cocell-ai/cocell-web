import { syncBindings } from './cellbox.ts';
import { api } from '@cocell/cli/api';
import type { Project } from '../shared.ts';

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
