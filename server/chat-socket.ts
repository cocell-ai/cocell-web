import { once } from 'node:events';
import { chmodSync, lstatSync, unlinkSync } from 'node:fs';
import { createConnection, createServer, type Server } from 'node:net';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

const legacyDir = process.env.XDG_CONFIG_HOME && join(process.env.XDG_CONFIG_HOME, 'cocell');
const home = join(homedir(), '.cocell');
export const configDir = legacyDir || join(home, 'config');
export const runDir = legacyDir || join(home, 'run');
export const lifecycleDir = process.env.COCELL_PROJECT_DIR ?? (legacyDir ? join(legacyDir, 'lifecycle') : join(home, 'data'));
export const chatSocket = process.env.COCELL_CHAT_SOCKET ?? join(runDir, 'chat.sock');
if (!isAbsolute(chatSocket)) throw Error('COCELL_CHAT_SOCKET must be an absolute path');
export const connectorSocket = process.env.COCELL_CHAT_CONNECTOR_SOCKET ?? process.env.COCELL_WEB_SOCKET_PATH ??
  join(runDir, 'connector.sock');

function socketStat(path: string) {
  try {
    return lstatSync(path, { bigint: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

async function socketIsUnused(path: string) {
  const socket = createConnection(path);
  try {
    await once(socket, 'connect', { signal: AbortSignal.timeout(1000) });
    return false;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === 'ECONNREFUSED' || code === 'ENOENT';
  } finally {
    socket.destroy();
  }
}

export async function listenChatSocket(server: Server, path: string, lockName: string) {
  const occupied = () => new Error('Device chat socket is already in use or untrusted: ' + path);
  // A Linux abstract socket serializes reclaim and bind, and the kernel releases it on SIGKILL.
  const lock = process.platform === 'linux' ? createServer((socket) => socket.destroy()) : undefined;
  try {
    if (lock) {
      lock.listen(lockName);
      await once(lock, 'listening');
    }
    const existing = socketStat(path);
    if (existing) {
      if (!existing.isSocket() || existing.uid !== BigInt(process.getuid!()) ||
          !(await socketIsUnused(path))) throw occupied();
      const current = socketStat(path);
      if (current) {
        if (current.dev !== existing.dev || current.ino !== existing.ino) throw occupied();
        unlinkSync(path);
      }
    }
    server.listen(path);
    await once(server, 'listening');
    chmodSync(path, 0o600);
  } catch (error) {
    if (server.listening) server.close();
    if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') throw occupied();
    throw error;
  } finally {
    if (lock?.listening) lock.close();
  }
}
