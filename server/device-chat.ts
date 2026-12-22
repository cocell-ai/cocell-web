import { createHash, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { chatSocket, configDir, listenChatSocket } from './chat-socket.ts';
import { input, json, promptBodyLimit } from './chat-http.ts';
import { agentProjects, discoveryError, recentProjects, refreshProjects } from './device-catalog.ts';
import { chatSocketLockName, closeRecents, entry, initializeAddresses, recent, visible, type NativeEntry } from './sessions.ts';
import { active, closeWorkers, conversation, create, draft, draftSkills, history, importConversation, projectFor,
  reconcileWorkers, send, subscribe } from './room.ts';
import { Problem } from './problem.ts';
import type { EventData } from '../shared.ts';

const directory = dirname(chatSocket);
const keyDirectory = process.env.COCELL_CHAT_SOCKET ? directory : configDir;
for (const path of new Set([directory, keyDirectory])) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || stat.mode & 0o077)
    throw Error('Device chat requires private directories owned by the device user');
}
initializeAddresses(join(keyDirectory, 'chat-address.key'));

function events(res: ServerResponse, e: NativeEntry, query: URLSearchParams) {
  projectFor(e.target, e.agent, e.cwd);
  const version = query.get('version');
  const start = query.get('start');
  const liveId = query.get('liveId') || '';
  const position = version === null ? undefined : { liveId, version: Number(version), start: Number(start) };
  if (position && (!/^\d+$/.test(version!) || !/^\d+$/.test(start || '') || liveId.length > 64 ||
    !Number.isSafeInteger(position.version) || !Number.isSafeInteger(position.start)))
    throw new Problem('无效的对话订阅位置');
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' });
  res.write('event: ping\ndata: 1\n\n');
  function push(data: EventData) {
    if (res.writableLength > 4 * 1024 * 1024) return res.destroy();
    res.write('data: ' + JSON.stringify(data) + '\n\n');
  }
  const heartbeat = setInterval(() => res.write('event: ping\ndata: 1\n\n'), 15000);
  const unsubscribe = subscribe(e, push, position);
  res.once('close', () => {
    unsubscribe();
    clearInterval(heartbeat);
  });
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url!, 'http://device');
  const path = url.pathname;
  if (req.method === 'GET' && path === '/agent-projects') {
    if (discoveryError) await refreshProjects();
    if (discoveryError) throw new Problem('设备项目目录暂时不可用', 503);
    return json(res, { projects: agentProjects() });
  }
  if (req.method === 'GET' && path === '/recent') {
    const device = url.searchParams.get('device') || '';
    if (!/^[\w.-]{1,64}$/.test(device)) throw new Problem('无效的设备');
    if (discoveryError) await refreshProjects();
    if (discoveryError) throw new Problem('设备项目目录暂时不可用', 503);
    const selected = url.searchParams.get('selected');
    const chosen = selected ? entry(selected) : undefined;
    if (selected && (!chosen || !chosen.target.startsWith(device + '/')))
      throw new Problem('该对话尚未导入，请从原生对话列表导入', 404);
    const sort = url.searchParams.get('sort') === 'created' ? 'created' : 'updated';
    const { rows, more } = recent(Number(url.searchParams.get('limit')) || 100, recentProjects(device), sort);
    return json(res, {
      more,
      selected: chosen && visible(chosen),
      sessions: rows.map((row) => {
        const room = active(row.id);
        return { ...visible(row), busy: !!room?.busy, waiting: !!room?.pending.size };
      }),
    });
  }
  if (req.method === 'GET' && (path === '/events' || path === '/history')) {
    const id = url.searchParams.get(path === '/history' ? 'selected' : 'id') || '';
    const e = entry(id);
    if (!e) throw new Problem('找不到对话，请从原生对话列表重新打开', 404);
    if (discoveryError) await refreshProjects();
    if (res.destroyed) return;
    if (path === '/events') return events(res, e, url.searchParams);
    const cursor = url.searchParams.get('cursor') || undefined;
    if (cursor && cursor.length > 4096) throw new Problem('无效的分页参数');
    const version = url.searchParams.get('version');
    if (version !== null && (!/^\d+$/.test(version) || !Number.isSafeInteger(Number(version))))
      throw new Problem('无效的对话版本');
    return json(res, await conversation(e, cursor, url.searchParams.get('window') === '1',
      version === null ? undefined : Number(version)));
  }
  if (req.method !== 'POST') return json(res, {}, 404);
  const b = await input(req, path === '/new' || path === '/send' ? promptBodyLimit : undefined);
  await refreshProjects();
  reconcileWorkers();
  if (res.destroyed) return;
  if (path === '/new') return json(res, visible(await create(b.target, b.agent, b)));
  if (path === '/draft') return json(res, await draft(b.target, b.agent));
  if (path === '/skills' && !b.id) return json(res, draftSkills(b.target, b.agent));
  if (path === '/history/list') {
    if (b.cursor !== undefined && typeof b.cursor !== 'string') throw new Problem('无效的分页参数');
    return json(res, await history(b.target, b.agent, b.cursor));
  }
  if (path === '/open') {
    if (typeof b.sid !== 'string' || !b.sid || b.sid.length > 512)
      throw new Problem('无效的原生会话 ID');
    return json(res, await importConversation(b.target, b.agent, b.sid));
  }
  const e = typeof b.id === 'string' && entry(b.id);
  if (!e) throw new Problem('找不到对话，请从原生对话列表重新打开', 404);
  if (path === '/send') return json(res, visible(await send(e, b)));
  const room = active(e.id);
  if (!room) {
    if (path === '/skills' || (path === '/options' && !b.configId)) return json(res, []);
    throw new Problem('当前会话没有进行中的 Web 交互', 409);
  }
  switch (path) {
    case '/skills':
      return json(res, room.skills);
    case '/options':
      if (b.configId) await room.configure(b.configId, b.value);
      return json(res, room.options);
    case '/queue':
      if (b.text !== undefined && (typeof b.text !== 'string' || !b.text.trim())) throw new Problem('请填写消息');
      room.queue(b.text?.trim());
      break;
    case '/cancel':
      await room.cancel();
      break;
    case '/answer':
      if (!b.answer || typeof b.answer !== 'object' || !room.answer(b.question, b.answer))
        throw new Problem('问题已失效');
      break;
    case '/release':
      return json(res, await room.releaseForNative());
    default:
      return json(res, {}, 404);
  }
  json(res, {});
}

function createChatServer(authorize?: (req: IncomingMessage) => boolean) {
  return createServer({ requestTimeout: 15000, headersTimeout: 10000 }, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (authorize && !authorize(req)) {
      res.setHeader('WWW-Authenticate', 'Bearer');
      return json(res, { error: '设备对话服务需要认证' }, 401);
    }
    void handle(req, res).catch((error) => {
      if (res.destroyed) return;
      if (res.headersSent) return res.destroy();
      json(res, { error: error instanceof Problem ? error.message : '设备对话服务暂时不可用' },
        error instanceof Problem ? error.status : 500);
    });
  });
}

const httpPort = process.env.COCELL_CHAT_HTTP_PORT;
const httpToken = process.env.COCELL_CHAT_HTTP_TOKEN;
if ((httpPort !== undefined || httpToken !== undefined) &&
    (!/^[0-9]{1,5}$/.test(httpPort ?? '') || Number(httpPort) < 1 || Number(httpPort) > 65535 ||
      !/^[\x21-\x7e]{16,}$/.test(httpToken ?? '')))
  throw Error('Set COCELL_CHAT_HTTP_PORT and COCELL_CHAT_HTTP_TOKEN together to enable the loopback listener');

const server = createChatServer();
const digest = (value: string) => createHash('sha256').update(value).digest();
const expected = httpToken ? digest('Bearer ' + httpToken) : undefined;
const network = expected ? createChatServer((req) =>
  timingSafeEqual(expected, digest(req.headers.authorization ?? ''))) : undefined;
process.umask(0o077);
await listenChatSocket(server, chatSocket, chatSocketLockName(join(realpathSync(directory), basename(chatSocket))));
if (network) {
  try {
    network.listen(Number(httpPort), '127.0.0.1');
    await once(network, 'listening');
  } catch (error) {
    server.close();
    throw error;
  }
}

async function refreshWorkers() {
  await refreshProjects();
  reconcileWorkers();
}
void refreshWorkers();
const scan = setInterval(() => void refreshWorkers(), 5000);
function stop() {
  clearInterval(scan);
  closeWorkers();
  network?.close();
  network?.closeAllConnections();
  server.close(closeRecents);
  server.closeAllConnections();
}
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
