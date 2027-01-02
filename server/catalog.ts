import { api, inspectProject, listDeviceProjects, listDevices, listProjects, type DeviceInfo, type ProjectInfo } from '@cocell/cli/api';
import type { DeviceStatus, Project } from '../shared.ts';
import { discoverManaged, nativeAgents } from './native-config.ts';
import { insecure, localMode, socketPath } from './mode.ts';

let catalog = new Map<string, ProjectInfo>();
let workspaces = new Map<string, { cwd: string; capabilities?: ProjectInfo['capabilities'] }>();
let workspaceTargets = new Map<string, string>();
export let devices: DeviceStatus[] = [];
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
    const [items, discoveredDevices] = await Promise.all([
      localMode ? listDeviceProjects('local', socketPath) : listProjects(),
      localMode ? listDevices(socketPath).then(rows => rows.filter(row => row.id === 'local'))
        .catch(() => [{ id: 'local', online: true }]) :
        api<DeviceInfo[]>('devices', 'GET', undefined, AbortSignal.timeout(2500))
          .then((items) => items.filter((item) => !item.revokedAt)).catch(() => undefined),
    ]);
    if (insecure) {
      for (const item of items) if (item.capabilities) delete item.capabilities.ports;
    }
    if (discoveredDevices) discoverManaged(discoveredDevices);
    catalog = new Map(items.map((item) => [item.device + '/' + item.project, item]));
    workspaces = new Map();
    workspaceTargets = new Map();
    for (const [target, item] of catalog) {
      if (!item.aliasFor || !nativeAgents(target)) continue;
      const destination = item.device + '/' + item.aliasFor;
      workspaceTargets.set(target, destination);
      if (!catalog.has(destination)) workspaces.set(destination, { cwd: item.cwd, capabilities: item.capabilities });
    }
    if (discoveredDevices) {
      devices = discoveredDevices.map(({ id, online }) => ({ id, online })).sort((a, b) => a.id.localeCompare(b.id));
    }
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

// Core validates the original target and cwd on every recent-session lookup.
// Past symlink destinations can be absent from the visible project catalog.
export function rememberWorkspace(target: string, cwd: string) {
  if (nativeAgents(target) && !catalog.has(target) && !workspaces.has(target))
    workspaces.set(target, { cwd });
}

export async function refreshWorkspace(target: string) {
  if (!nativeAgents(target) || projectAt(target)) return;
  try {
    const item = await inspectProject(target, socketPath);
    if (isReadable(item)) rememberWorkspace(target, item.cwd);
  } catch {
    // A hidden project can disappear when its registration is removed.
  }
}

export function projectAt(target: string) {
  const item = catalog.get(target);
  if (discoveryError) return;
  const agents = nativeAgents(target) ?? [];
  if (item) return { cwd: item.cwd, online: isReadable(item), agents,
    ...(item.capabilities && { capabilities: item.capabilities }),
  };
  const workspace = workspaces.get(target);
  if (workspace) return { ...workspace, online: devices.some((item) => item.id === target.split('/')[0] && item.online), agents };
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
      agents: online ? nativeAgents(target) ?? [] : [],
      connected: !discoveryError && p.online,
      online,
      status: p.lifecycle?.status ?? 'active',
      managed: p.lifecycle?.managed,
      capabilities: p.capabilities,
      completedAt: p.lifecycle?.completedAt ?? null,
    };
  });
}
