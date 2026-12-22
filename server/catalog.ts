import { listDeviceProjects, listProjects, type ProjectInfo } from '@cocell/cli/api';
import type { Project } from '../shared.ts';
import { localMode, socketPath } from './mode.ts';
import { acpProjects, refreshAcpEndpoints } from './acp-endpoints.ts';

let catalog = new Map<string, ProjectInfo>();
let projectAgents = new Map<string, string[]>();
export let acpDiscoveryError = false;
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
    const [items, routesAvailable] = await Promise.all([
      localMode ? listDeviceProjects('local', socketPath) : listProjects(),
      refreshAcpEndpoints(socketPath),
    ]);
    catalog = new Map(items.map((item) => [item.device + '/' + item.project, item]));
    projectAgents = acpProjects();
    acpDiscoveryError = !routesAvailable;
    discoveryError = false;
  } catch {
    if (!discoveryError || !catalog.size) console.warn('CoCell project discovery unavailable');
    discoveryError = true;
  }
}
function isReadable(item: ProjectInfo) {
  const status = item.lifecycle?.status ?? 'active';
  return item.online && (status === 'active' || status === 'completed');
}

export function projectAt(target: string) {
  const item = catalog.get(target);
  if (!discoveryError && item) {
    return { cwd: item.cwd, online: isReadable(item), agents: projectAgents.get(target) ?? [] };
  }
}

export function projects(): Project[] {
  return Array.from(catalog, ([target, p]) => {
    const online = !discoveryError && isReadable(p);
    return {
      target,
      cwd: p.cwd,
      agents: online ? projectAgents.get(target) ?? [] : [],
      connected: !discoveryError && p.online,
      online,
      status: p.lifecycle?.status ?? 'active',
      managed: p.lifecycle?.managed,
      capabilities: p.capabilities,
      completedAt: p.lifecycle?.completedAt ?? null,
    };
  });
}
