import { isAbsolute, join } from 'node:path';
import { api, daemonApi } from '@cocell/cli/api';
import { runDir } from './chat-paths.mjs';

export const chatOwner = process.env.COCELL_CHAT_DEVICE;
if (chatOwner !== undefined && !/^[\w-][\w.-]{0,63}$/.test(chatOwner))
  throw Error('Invalid COCELL_CHAT_DEVICE');
const mode = chatOwner === undefined ? process.env.COCELL_WEB_MODE ?? 'collaborative' : 'local';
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
