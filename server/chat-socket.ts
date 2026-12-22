import { once } from 'node:events';
import { chmodSync, lstatSync, mkdirSync, unlinkSync } from 'node:fs';
import { createConnection, createServer, type Server } from 'node:net';
import { createHash } from 'node:crypto';
import { dirname } from 'node:path';
import { chatSocket } from './chat-paths.mjs';

export async function listenChatSocket(server: Server) {
  const dir = dirname(chatSocket);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const parent = lstatSync(dir);
  if (!parent.isDirectory() || parent.uid !== process.getuid?.() || (parent.mode & 0o077))
    throw Error('The device chat socket directory must be owner-only');
  const occupied = () => Error('Device chat socket is already in use or untrusted: ' + chatSocket);
  // Serialize stale-socket cleanup with other starts. The kernel releases the lock on exit.
  const lock = process.platform === 'linux' ? createServer((socket) => socket.destroy()) : undefined;
  try {
    if (lock) {
      lock.listen('\0cocell-web-chat-' + createHash('sha256').update(chatSocket).digest('hex'));
      await once(lock, 'listening');
    }
    let existing;
    try { existing = lstatSync(chatSocket); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    if (existing) {
      if (!existing.isSocket() || existing.uid !== process.getuid?.()) throw occupied();
      const probe = createConnection(chatSocket);
      try {
        await once(probe, 'connect', { signal: AbortSignal.timeout(1000) });
        throw occupied();
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ECONNREFUSED') unlinkSync(chatSocket);
        else if (code !== 'ENOENT') throw error;
      } finally {
        probe.destroy();
      }
    }
    server.listen(chatSocket);
    await once(server, 'listening');
    chmodSync(chatSocket, 0o600);
  } catch (error) {
    if (server.listening) server.close();
    if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') throw occupied();
    throw error;
  } finally {
    if (lock?.listening) lock.close();
  }
}
