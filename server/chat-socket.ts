import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

const configDir = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'cocell');
export const chatSocket = process.env.COCELL_CHAT_SOCKET ?? join(configDir, 'chat.sock');
if (!isAbsolute(chatSocket)) throw Error('COCELL_CHAT_SOCKET must be an absolute path');
export const connectorSocket = process.env.COCELL_CHAT_CONNECTOR_SOCKET ?? process.env.COCELL_WEB_SOCKET_PATH ??
  join(configDir, 'connector.sock');
