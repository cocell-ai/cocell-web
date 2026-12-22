import { createConnection } from 'node:net';
import { chatSocket } from './chat-paths.mjs';

if (process.argv.length !== 2 || process.stdin.isTTY) throw Error('Expected a CoCell chat connection');

const socket = createConnection(chatSocket);
process.stdin.pipe(socket);
socket.pipe(process.stdout);
socket.once('close', () => process.stdin.destroy());
socket.once('error', () => { process.exitCode = 1; });
process.stdin.once('error', () => socket.destroy());
process.stdout.once('error', () => socket.destroy());
