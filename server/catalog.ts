import { listDeviceProjects, listProjects, type ProjectInfo } from '@cocell/cli/api';
import type { Project } from '../shared.ts';
import { chatOwner, localMode, socketPath } from './mode.ts';
import { acpDeviceWorkspaces, acpProjects, refreshAcpEndpoints } from './acp-endpoints.ts';

let catalog = new Map<string, ProjectInfo>();
let projectAgents = new Map<string, string[]>();
let deviceWorkspaces = new Map<string, string>();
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
      refreshAcpEndpoints(socketPath, chatOwner),
    ]);
    catalog = new Map(items.map((item) => [(chatOwner ?? item.device) + '/' + item.project, item]));
    projectAgents = acpProjects();
    deviceWorkspaces = acpDeviceWorkspaces();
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
  if (discoveryError) return;
  const agents = projectAgents.get(target) ?? [];
  if (item) return { cwd: item.cwd, online: isReadable(item), agents };
  const cwd = deviceWorkspaces.get(target);
  if (cwd) return { cwd, online: !acpDiscoveryError, agents };
}

export function projects(): Project[] {
  const registered = Array.from(catalog, ([target, p]): Project => {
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
  const connected = !discoveryError && !acpDiscoveryError;
  const defaults = Array.from(deviceWorkspaces, ([target, cwd]): Project => ({
    target, cwd, agents: projectAgents.get(target) ?? [], connected, online: connected,
    deviceWorkspace: true, status: 'active', completedAt: null,
  }));
  return [...registered, ...defaults];
}
