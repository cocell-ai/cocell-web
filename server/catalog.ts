import { listDeviceProjects, listDevices, listProjects, type ProjectInfo } from '@cocell/cli/api';
import type { Project } from '../shared.ts';
import { localMode, socketPath } from './mode.ts';
import { chatJSON, hasChatEndpoint } from './chat-client.ts';

let catalog = new Map<string, ProjectInfo>();
let projectAgents = new Map<string, string[]>();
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
    const projects = new Map(items.map((item) => [item.device + '/' + item.project, item]));
    const agents = new Map<string, string[]>();
    await Promise.all(devices.filter((device) => device.online && hasChatEndpoint(device.id)).map(async (device) => {
      try {
        const response = await chatJSON<{ projects: { target: string; agents: string[] }[] }>(
          device.id, '/agent-projects', undefined, AbortSignal.timeout(2500), 2500);
        for (const { target, agents: configured } of response.projects) {
          if (target.startsWith(device.id + '/') && projects.has(target))
            agents.set(target, configured.filter((name) => /^[\w.-]{1,64}$/.test(name) && name !== '.' && name !== '..'));
        }
      } catch {
        // A missing chat endpoint does not invalidate the CoCell project catalog.
      }
    }));
    catalog = projects;
    projectAgents = agents;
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
      agents: projectAgents.get(target) ?? [],
      connected: !discoveryError && p.online,
      online: !discoveryError && p.online && (status === 'active' || status === 'completed'),
      status,
      managed: p.lifecycle?.managed,
      capabilities: p.capabilities,
      completedAt: p.lifecycle?.completedAt ?? null,
    };
  });
}
