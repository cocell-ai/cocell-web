import { isAbsolute, join } from 'node:path';
import { api, daemonApi } from '@cocell/cli/api';
import { homedir } from 'node:os';

const runDir = process.env.XDG_CONFIG_HOME ? join(process.env.XDG_CONFIG_HOME, 'cocell') :
  join(homedir(), '.cocell', 'run');

const mode = process.env.COCELL_WEB_MODE ?? 'collaborative';
if (mode !== 'local' && mode !== 'collaborative') throw Error('Expected COCELL_WEB_MODE=local|collaborative');
export const localMode = mode === 'local';
export const webToken = localMode ? undefined : process.env.COCELL_WEB_TOKEN;
if (!localMode && (!webToken || webToken.length < 16))
  throw Error('Set COCELL_WEB_TOKEN (at least 16 characters)');

export const socketPath = localMode ? process.env.COCELL_WEB_SOCKET_PATH ??
  join(runDir, 'connector.sock') : undefined;
if (socketPath !== undefined && !isAbsolute(socketPath)) throw Error('Expected an absolute CoCell socket path');

export function core<T = any>(path: string, method = 'GET', data?: object) {
  return socketPath ? daemonApi<T>(socketPath, path, method, data) : api<T>(path, method, data);
}
