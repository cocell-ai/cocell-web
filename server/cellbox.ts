import type { McpServer } from '@agentclientprotocol/sdk/unstable';
import { readFileSync } from 'node:fs';
import { localMode } from './mode.ts';
export type Binding = { clientId: string; cwd: string; sandbox: { box: string; volumeId: string } };
const bindings = new Map<string, Binding>();
const clients = new Map<string, string>();
const local = new Set<string>();
const dynamic = new Map<string, Binding>();
export function syncBindings(
  items: {
    device: string;
    project: string;
    cwd: string;
    commands: string[];
    lifecycle?: { sandbox?: Binding['sandbox'] };
  }[],
) {
  dynamic.clear();
  local.clear();
  for (const item of items) {
    if (item.project === 'admin' && item.commands.includes('cocell-admin-read')) {
      local.add(item.device + '/' + item.project);
      continue;
    }
    const clientId = clients.get(item.device);
    const sandbox = item.lifecycle?.sandbox;
    const target = item.device + '/' + item.project;
    if (clientId && sandbox && !bindings.has(target))
      dynamic.set(target, { clientId, cwd: item.cwd, sandbox });
  }
}
function register(
  config: { device: string; projects: (Omit<Binding, 'clientId'> & { name: string })[] },
  clientId: string,
) {
  if (!/^[\w.-]+$/.test(config.device)) throw new Error('Invalid Cellbox device');
  clients.set(config.device, clientId);
  for (const p of config.projects) {
    if (!p.sandbox?.volumeId || !/^[\w-][\w.-]*$/.test(p.sandbox.box)) continue;
    const target = config.device + '/' + p.name;
    if (bindings.has(target)) throw new Error('Duplicate Cellbox target ' + target);
    bindings.set(target, { ...p, clientId });
  }
}
const config = localMode ? undefined : process.env.CELLBOX_PROJECTS_FILE;
if (config) register(JSON.parse(readFileSync(config, 'utf8')), process.env.CELLBOX_CLIENT_ID || '');
const extra = localMode ? undefined : process.env.CELLBOX_EXTRA_PROJECTS_FILE;
if (extra) {
  for (const item of JSON.parse(readFileSync(extra, 'utf8'))) {
    if (!/^[\w.-]+$/.test(item.clientId || '')) throw new Error('Missing Cellbox client ID');
    register(item, item.clientId);
  }
}

export function bindingFor(target: string) {
  if (local.has(target)) return undefined;
  return bindings.get(target) ?? dynamic.get(target);
}

export function projectMcpServers(target: string, cwd: string): McpServer[] {
  if (bindingFor(target)?.cwd !== cwd) return [];
  return [
    { name: 'cellbox', command: '/usr/local/bin/cellbox-mcp', args: ['--cwd', cwd], env: [] },
  ];
}
