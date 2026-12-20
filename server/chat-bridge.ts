import { createConnection } from 'node:net';
import { chatSocket } from './chat-socket.ts';

// One existing CoCell exec stream carries one HTTP request to the device socket.
const socket = createConnection(chatSocket);
socket.on('error', () => { process.exitCode = 1; });
socket.once('close', () => {
  process.stdin.unpipe(socket);
  process.stdin.pause();
});
process.stdout.on('error', () => socket.destroy());
process.stdin.pipe(socket);
socket.pipe(process.stdout);
