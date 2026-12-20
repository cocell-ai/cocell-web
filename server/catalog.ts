import { listDeviceProjects, listDevices, listProjects, type ProjectInfo } from '@cocell/cli/api';
import type { Project } from '../shared.ts';
import { localMode, socketPath } from './mode.ts';

const isAgent = (command: string) => /^(?:acp|[\w.-]+-acp)$/.test(command);
let catalog = new Map<string, ProjectInfo>();
let deviceAgents = new Map<string, string[]>();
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
    const [items, devices] = await Promise.all([
      localMode ? listDeviceProjects('local', socketPath) : listProjects(),
      listDevices(socketPath),
    ]);
    const agents = new Map<string, string[]>();
    const legacy = new Map<string, Set<string>>();
    for (const item of items) {
      const status = item.lifecycle?.status ?? 'active';
      if (!item.online || (status !== 'active' && status !== 'completed')) continue;
      const commands = legacy.get(item.device) ?? new Set<string>();
      for (const command of item.commands) if (isAgent(command)) commands.add(command);
      legacy.set(item.device, commands);
    }
    for (const device of devices) {
      if (device.online)
        agents.set(device.id, device.commands?.filter(isAgent) ?? [...(legacy.get(device.id) ?? [])]);
    }
    catalog = new Map(items.map((item) => [item.device + '/' + item.project, item]));
    deviceAgents = agents;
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
      agents: deviceAgents.get(p.device) ?? [],
      connected: !discoveryError && p.online,
      online: !discoveryError && p.online && (status === 'active' || status === 'completed'),
      status,
      managed: p.lifecycle?.managed,
      capabilities: p.capabilities,
      completedAt: p.lifecycle?.completedAt ?? null,
    };
  });
}
