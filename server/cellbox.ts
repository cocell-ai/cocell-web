import type { McpServer } from '@agentclientprotocol/sdk/unstable';
import { readFileSync } from 'node:fs';
export type Binding = { clientId: string; cwd: string; sandbox: { box: string; volumeId: string } };
const bindings = new Map<string, Binding>();
function register(
  config: { device: string; projects: (Omit<Binding, 'clientId'> & { name: string })[] },
  clientId: string,
) {
  if (!/^[\w.-]+$/.test(config.device)) throw new Error('Invalid Cellbox device');
  for (const p of config.projects) {
    if (!p.sandbox?.volumeId || !/^[\w-][\w.-]*$/.test(p.sandbox.box)) continue;
    const target = config.device + '/' + p.name;
    if (bindings.has(target)) throw new Error('Duplicate Cellbox target ' + target);
    bindings.set(target, { ...p, clientId });
  }
}
const config = process.env.CELLBOX_PROJECTS_FILE;
if (config) register(JSON.parse(readFileSync(config, 'utf8')), process.env.CELLBOX_CLIENT_ID || '');
const extra = process.env.CELLBOX_EXTRA_PROJECTS_FILE;
if (extra) {
  for (const item of JSON.parse(readFileSync(extra, 'utf8'))) {
    if (!/^[\w.-]+$/.test(item.clientId || '')) throw new Error('Missing Cellbox client ID');
    register(item, item.clientId);
  }
}

export function bindingFor(target: string) {
  return bindings.get(target);
}

export function projectMcpServers(target: string, cwd: string): McpServer[] {
  if (bindingFor(target)?.cwd !== cwd) return [];
  return [
    { name: 'cellbox', command: '/usr/local/bin/cellbox-mcp', args: ['--cwd', cwd], env: [] },
  ];
}
