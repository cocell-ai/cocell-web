import { createServer } from 'node:http';
import { chatDevice, targetDevice } from './chat-address.ts';
import { addressesSession, chatActions, input, json, promptBodyLimit, recentQuery } from './chat-http.ts';
import { chatAction, chatHistory, chatEvents, recentPage, refreshChat } from './chat.ts';
import { listenChatSocket } from './chat-socket.ts';
import { chatSocket } from './chat-paths.mjs';
import { chatOwner } from './mode.ts';
import { Problem } from './problem.ts';
import { encodedJSON } from './response-encoding.ts';
import { closeWorkers } from './room.ts';
import { acpDiscoveryError, discoveryError } from './catalog.ts';

const device = chatOwner;
if (!device) throw Error('Set COCELL_CHAT_DEVICE to the registered device name, or local');
process.umask(0o077);

const server = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, (req, res) => {
  const caller = new AbortController();
  res.once('close', () => caller.abort());
  void (async () => {
    const { pathname, searchParams } = new URL(req.url || '/', 'http://localhost');
    const accept = req.headers['accept-encoding'];
    if (req.method === 'GET') {
      if (pathname === '/api/home') {
        const { limit, sort, selected } = recentQuery(searchParams);
        if (selected && chatDevice(selected) !== device) throw new Problem('找不到此对话', 404);
        return json(res, await recentPage(device, limit, sort, selected, caller.signal));
      }
      if (pathname === '/api/events' || pathname === '/api/history') {
        const id = searchParams.get(pathname === '/api/events' ? 'id' : 'selected') || '';
        if (chatDevice(id) !== device) throw new Problem('找不到此对话', 404);
        if (discoveryError || acpDiscoveryError) await refreshChat();
        if (pathname === '/api/events') return chatEvents(res, id, searchParams, caller.signal, accept);
        return encodedJSON(res, await chatHistory(id, searchParams, caller.signal), accept);
      }
    }
    const action = pathname.startsWith('/api/') ? pathname.slice(5) : '';
    if (req.method !== 'POST' || !chatActions.has(action)) throw new Problem('未知对话操作', 404);
    const body = await input(req, action === 'new' || action === 'send' ? promptBodyLimit : undefined);
    const owner = addressesSession(action, body) ? chatDevice(body.id) : targetDevice(body.target);
    if (owner !== device || (body.target !== undefined && targetDevice(body.target) !== device))
      throw new Problem('找不到此对话或项目', 404);
    return json(res, await chatAction(action, body, caller.signal));
  })().catch((error) => {
    if (res.destroyed) return;
    if (res.headersSent) res.destroy();
    else json(res, { error: error instanceof Problem ? error.message : '设备端对话操作失败' },
      error instanceof Problem ? error.status : 500);
  });
});

await listenChatSocket(server);
void refreshChat();
setInterval(() => void refreshChat(), 15000).unref();
function stop() {
  server.close();
  server.closeAllConnections();
  closeWorkers();
}
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
console.log('CoCell device chat is listening on ' + chatSocket);
