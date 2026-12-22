import { listDeviceProjects } from '@cocell/cli/api';
import { acpProjects, refreshAcpEndpoints } from './acp-endpoints.ts';
import { connectorSocket } from './chat-socket.ts';

export const executionDevice = process.env.COCELL_CHAT_DEVICE ?? 'local';
export const executionSocket = executionDevice === 'local' ? connectorSocket : undefined;
let endpointsByProject = acpProjects();
let projectsByName = new Map<string, { cwd: string; online: boolean; active: boolean }>();
export let discoveryError = true;
export function agentProjects() {
  return [...endpointsByProject].flatMap(([target, agents]) =>
    projectAt(target)?.online ? [{ target, agents }] : []);
}
let refreshing: Promise<void> | undefined;

export function projectAt(target: string) {
  if (discoveryError || !/^[\w.-]{1,64}\/[\w.-]{1,64}$/.test(target)) return;
  const project = projectsByName.get(target.split('/')[1]);
  return project && { ...project, agents: endpointsByProject.get(target) ?? [] };
}

export function recentProjects(device: string) {
  if (discoveryError) return [];
  return [...projectsByName].flatMap(([name, item]) =>
    item.active ? [{ target: device + '/' + name, cwd: item.cwd }] : []);
}

export function refreshProjects() {
  return (refreshing ??= discover().finally(() => { refreshing = undefined; }));
}

async function discover() {
  try {
    const [items] = await Promise.all([
      listDeviceProjects(executionDevice, executionSocket), refreshAcpEndpoints(),
    ]);
    endpointsByProject = acpProjects();
    const readable = new Set(items.filter((item) => item.online &&
      (!item.lifecycle || item.lifecycle.status === 'active' || item.lifecycle.status === 'completed')));
    projectsByName = new Map(items.map((item) => [item.project, {
      cwd: item.cwd, online: readable.has(item), active: item.online && (!item.lifecycle || item.lifecycle.status === 'active'),
    }]));
    discoveryError = false;
  } catch {
    discoveryError = true;
  }
}
