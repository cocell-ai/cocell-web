import { api, listDeviceProjects, listProjects, type DeviceInfo, type ProjectInfo } from '@cocell/cli/api';
import type { DeviceStatus, Project } from '../shared.ts';
import { chatOwner, localMode, socketPath } from './mode.ts';
import { acpWorkspaces, acpWorkspaceTargets, acpProjects, refreshAcpEndpoints } from './acp-endpoints.ts';

let catalog = new Map<string, ProjectInfo>();
let projectAgents = new Map<string, string[]>();
let workspaces = acpWorkspaces();
let workspaceTargets = acpWorkspaceTargets();
export let devices: DeviceStatus[] = [];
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
    const [items, routesAvailable, discoveredDevices] = await Promise.all([
      localMode ? listDeviceProjects('local', socketPath) : listProjects(),
      refreshAcpEndpoints(socketPath, chatOwner),
      localMode ? [{ id: 'local', online: true }] :
        api<DeviceInfo[]>('devices', 'GET', undefined, AbortSignal.timeout(2500))
          .then((items) => items.filter((item) => !item.revokedAt)).catch(() => undefined),
    ]);
    catalog = new Map(items.map((item) => [(chatOwner ?? item.device) + '/' + item.project, item]));
    projectAgents = acpProjects();
    workspaces = acpWorkspaces();
    workspaceTargets = acpWorkspaceTargets();
    if (discoveredDevices) {
      devices = discoveredDevices.map(({ id, online }) => ({ id, online })).sort((a, b) => a.id.localeCompare(b.id));
    }
    acpDiscoveryError = !routesAvailable;
    discoveryError = false;
  } catch {
    if (!discoveryError || !catalog.size) console.warn('CoCell project discovery unavailable');
    if (localMode) devices = [{ id: 'local', online: false }];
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
  if (item) return { cwd: item.cwd, online: isReadable(item), agents,
    ...(item.capabilities && { capabilities: item.capabilities }),
  };
  const workspace = workspaces.get(target);
  if (workspace) return { ...workspace, online: !acpDiscoveryError, agents };
}

export function conversationTarget(target: string) {
  const workspaceTarget = workspaceTargets.get(target);
  if (!workspaceTarget) return target;
  const project = projectAt(target);
  const workspace = projectAt(workspaceTarget);
  if (project?.online && workspace?.online && project.cwd === workspace.cwd) return workspaceTarget;
}

export function acceptsNewConversation(target: string) {
  const status = catalog.get(target)?.lifecycle?.status;
  return status === undefined || status === 'active';
}

export function projects(): Project[] {
  return Array.from(catalog, ([target, p]): Project => {
    const online = !discoveryError && isReadable(p);
    return {
      target,
      ...(workspaceTargets.has(target) && { conversationTarget: workspaceTargets.get(target) }),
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
