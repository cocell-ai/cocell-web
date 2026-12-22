import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

export const runDir = process.env.XDG_CONFIG_HOME ? join(process.env.XDG_CONFIG_HOME, 'cocell') :
  join(homedir(), '.cocell', 'run');
export const chatSocket = process.env.COCELL_CHAT_SOCKET ?? join(runDir, 'web-chat.sock');
if (!isAbsolute(chatSocket)) throw Error('Expected an absolute COCELL_CHAT_SOCKET');
