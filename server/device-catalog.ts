import { listDeviceProjects, listDevices } from '@cocell/cli/api';
import { connectorSocket } from './chat-socket.ts';

export const executionDevice = process.env.COCELL_CHAT_DEVICE ?? 'local';
export const executionSocket = executionDevice === 'local' ? connectorSocket : undefined;
const isAgent = (command: string) => /^(?:acp|[\w.-]+-acp)$/.test(command);
let projectsByName = new Map<string, { cwd: string; online: boolean; active: boolean; agents: string[] }>();
export let discoveryError = true;
let agents: string[] = [];
export function configuredAgents() { return agents; }
let refreshing: Promise<void> | undefined;

export function projectAt(target: string) {
  if (discoveryError || !/^[\w.-]{1,64}\/[\w.-]{1,64}$/.test(target)) return;
  return projectsByName.get(target.split('/')[1]);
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
    const [items, devices] = await Promise.all([
      listDeviceProjects(executionDevice, executionSocket), listDevices(executionSocket),
    ]);
    const device = devices.find((item) => item.id === executionDevice && item.online);
    const readable = new Set(items.filter((item) => item.online &&
      (!item.lifecycle || item.lifecycle.status === 'active' || item.lifecycle.status === 'completed')));
    // Older Core deployments enumerate device commands through the readable projects.
    agents = (device?.commands ?? [...new Set([...readable].flatMap((item) => item.commands))]).filter(isAgent);
    projectsByName = new Map(items.map((item) => [item.project, {
      cwd: item.cwd, online: readable.has(item), active: item.online && (!item.lifecycle || item.lifecycle.status === 'active'), agents,
    }]));
    discoveryError = false;
  } catch {
    discoveryError = true;
  }
}
