import { file, formSource, isPreview, launch, preview, startLocalPreview } from './preview.ts';
import { ApiError } from '@cocell/cli/api';
import { Socket } from 'node:net';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash, timingSafeEqual, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { projects, refresh, discoveryError } from './catalog.ts';
import { webLogins } from './storage.ts';
import { recent, entry, visible } from './sessions.ts';
import { core, localMode, webToken } from './mode.ts';
import {
  type Room,
  active,
  create,
  draft,
  draftSkills,
  open,
  history,
  Problem,
  reconcileWorkers,
} from './room.ts';
import type { EventData } from '../shared.ts';

const hash = (s: string) => createHash('sha256').update(s).digest();
const logins = webToken ? await webLogins(hash('cocell-web/key/' + webToken).toString('hex')) : undefined;
const digest = (value: string) => hash('cocell-web/session/' + value).toString('hex');
// Refresh the browser cookie on page visits. Server-side logins have no time limit.
const cookieLifetime = 400 * 24 * 60 * 60;
const json = (res: ServerResponse, data: unknown, status = 200) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
};
async function input(req: IncomingMessage, limit = 128 * 1024) {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const b of req) {
    if ((size += b.length) > limit) throw new Problem('请求过大');
    parts.push(b);
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString());
  } catch {
    throw new Problem('请求格式错误');
  }
}
function events(res: ServerResponse, r: Room, login?: string) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' });
  const push = (data: EventData) => {
    if (res.writableLength > 4 * 1024 * 1024) {
      res.destroy();
      return;
    }
    res.write('data: ' + JSON.stringify(data) + '\n\n');
    if (r.closed) res.end();
  };
  const heartbeat = setInterval(async () => {
    if (logins && (!login || !(await logins.has(login).catch(() => false)))) return res.end();
    if (res.destroyed) return;
    res.write('event: ping\ndata: 1\n\n');
  }, 15000);
  r.listeners.add(push);
  res.once('close', () => {
    r.listeners.delete(push);
    clearInterval(heartbeat);
  });
  push({ ...r.snapshot(), reset: true });
}
function lookup(id: string) {
  return active(id)?.entry ?? entry(id);
}

function localOrigin(req: IncomingMessage) {
  const address = server.address();
  if (!address || typeof address === 'string') return;
  const host = req.headers.host?.toLowerCase();
  for (const hostname of ['localhost', '127.0.0.1']) {
    const origin = new URL(`http://${hostname}:${address.port}`);
    if (host === origin.host) return origin.origin;
  }
}

function allowedTarget(target: unknown) {
  return !localMode || (typeof target === 'string' && /^local\/[\w.-]{1,64}$/.test(target));
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  if (isPreview(req)) return preview(req, res);
  const source = localMode ? localOrigin(req) : undefined;
  if (localMode && (!source || (req.headers.origin !== undefined && req.headers.origin !== source)))
    return json(res, { error: '不允许此来源' }, 403);
  const url = new URL(req.url || '/', 'http://localhost');
  const path = url.pathname;
  res.setHeader('Cache-Control', 'no-store');
  if (url.searchParams.has('pair')) res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self' " +
      formSource() +
      "; frame-src 'self' blob:; img-src 'self' data: blob:; media-src 'self' blob:",
  );
  if (path === '/apple-touch-icon.png' && (req.method === 'GET' || req.method === 'HEAD')) {
    const icon = await readFile(new URL('../dist/apple-touch-icon.png', import.meta.url));
    res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': icon.length });
    res.end(icon);
    return;
  }
  if (req.method === 'GET' && (path === '/' || /^\/assets\/[\w.-]+\.(js|css)$/.test(path))) {
    const file = path === '/' ? '/index.html' : path;
    const bytes = await readFile(new URL('../dist' + file, import.meta.url));
    res.setHeader(
      'Content-Type',
      file.endsWith('.js')
        ? 'text/javascript'
        : file.endsWith('.css')
          ? 'text/css'
          : 'text/html; charset=utf-8',
    );
    res.end(bytes);
    return;
  }
  if (localMode && ['/api/devices', '/api/device', '/api/device-pairing', '/api/login', '/api/logout'].includes(path))
    return json(res, {}, 404);
  if (req.method === 'POST' && req.headers['content-type'] !== 'application/json')
    return json(res, {}, 415);
  if (
    ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site'] || '') ||
    (req.headers.origin && URL.parse(req.headers.origin)?.host !== req.headers.host)
  )
    return json(res, {}, 403);
  const session = req.headers.cookie
    ?.split(/; */)
    .find((p) => p.startsWith('cocell_session='))
    ?.slice('cocell_session='.length);
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  const setCookie = (value: string) =>
    res.setHeader(
      'Set-Cookie',
      'cocell_session=' +
        value +
        '; HttpOnly; SameSite=Strict; Path=/; Max-Age=' +
        (value ? cookieLifetime : 0) +
        secure,
    );
  if (logins && req.method === 'POST' && path === '/api/login') {
    const data = await input(req);
    if (typeof data?.token !== 'string' || !timingSafeEqual(hash(data.token), hash(webToken!)))
      return json(res, { error: '访问令牌不正确' }, 401);
    const value = randomBytes(32).toString('hex');
    await logins.add(digest(value), session ? digest(session) : undefined);
    setCookie(value);
    return json(res, {});
  }
  if (logins && (!session || !(await logins.has(digest(session)))))
    return path === '/api/home' ? json(res, { login: true }) : json(res, { error: '请登录' }, 401);
  if (path === '/api/device-pairing' && (req.method === 'GET' || req.method === 'POST')) {
    const code = req.method === 'GET' ? url.searchParams.get('code') : (await input(req)).code;
    if (typeof code !== 'string' || !/^[a-f0-9]{8}$/.test(code))
      return json(res, { error: '确认码无效' }, 400);
    const target = 'device-pairings/' + code;
    try {
      return json(res, req.method === 'GET' ? await core(target) : await core(target + '/approve', 'POST'));
    } catch (error) {
      if (error instanceof ApiError && error.status === 404)
        return json(res, { error: '配对已过期或不存在，请在设备上重新发起' }, 404);
      throw error;
    }
  }
  if (req.method === 'GET' && (path === '/api/files' || path === '/api/file')) {
    if (!allowedTarget(url.searchParams.get('target'))) return json(res, {}, 403);
    return file(url, res);
  }
  if (req.method === 'GET' && path === '/api/devices') return json(res, await core('devices'));
  if (req.method === 'GET' && path === '/api/home') {
    if (logins && session) setCookie(session);
    const selectedId = url.searchParams.get('selected');
    const selected = selectedId ? lookup(selectedId) : undefined;
    const scoped = url.searchParams.get('view') === 'agent';
    const device = localMode ? 'local' : scoped
      ? url.searchParams.get('device') || selected?.target.split('/')[0]
      : undefined;
    const { rows, more } =
      scoped && !device
        ? { rows: [], more: false }
        : recent(Number(url.searchParams.get('limit')) || 100, device || undefined);
    if (
      selected &&
      (!scoped || device === selected.target.split('/')[0]) &&
      !rows.some((e) => e.id === selected.id)
    )
      rows.push(selected);
    const sessions = rows.map((e) => {
      const r = active(e.id);
      return { ...visible(e), busy: !!r?.busy, waiting: !!r?.pending.size };
    });
    return json(res, { projects: projects(), sessions, more, discoveryError,
      features: { devices: !localMode, login: !localMode } });
  }
  if (req.method === 'GET' && path === '/api/events') {
    const r = active(url.searchParams.get('id') || '');
    if (!r) return json(res, {}, 404);
    return events(res, r, session ? digest(session) : undefined);
  }
  if (req.method !== 'POST') return json(res, {}, 404);
  const b = await input(req, path === '/api/send' || path === '/api/new' ? 2 << 20 : undefined);
  if (b?.target !== undefined && !allowedTarget(b.target)) return json(res, {}, 403);
  const valid = (s: unknown): s is string =>
    typeof s === 'string' && /^[\w.-]{1,64}$/.test(s) && s !== '.' && s !== '..';
  if (path === '/api/device') {
    if (!valid(b?.id)) throw new Problem('设备名仅支持字母、数字、点、下划线和短横线，最多 64 位');
    const target = 'devices/' + b.id;
    let result;
    switch (b.action) {
      case 'create':
        result = await core('devices', 'POST', { id: b.id, role: b.role });
        break;
      case 'update':
        result = await core(target, 'PATCH', { role: b.role });
        break;
      case 'rotate':
        result = await core(target + '/rotate', 'POST');
        break;
      case 'revoke':
        result = await core(target + '/token', 'DELETE');
        break;
      default:
        throw new Problem('无效的设备操作');
    }
    return json(res, result);
  }
  if (path === '/api/project-status') {
    if (typeof b?.target !== 'string') throw new Problem('无效的项目');
    const parts = b.target.split('/');
    if (parts.length !== 2 || !parts.every(valid)) throw new Problem('无效的项目');
    const action =
      b.action ?? (typeof b.completed === 'boolean' ? (b.completed ? 'complete' : 'restore') : '');
    if (!['create', 'complete', 'restore', 'archive'].includes(action))
      throw new Problem('无效的项目操作');
    const result =
      action === 'create'
        ? await core('projects', 'POST', { device: parts[0], name: parts[1] })
        : await core('projects/' + b.target + '/' + action, 'POST');
    return json(res, result);
  }
  if (path === '/api/service') return json(res, launch(b.target, b.port, source ?? ''));
  if (logins && session && path === '/api/logout') {
    await logins.revoke(digest(session));
    setCookie('');
    return json(res, {});
  }
  if (path === '/api/refresh') {
    await refresh();
    reconcileWorkers();
    return json(res, {
      status: b?.target ? projects().find((p) => p.target === b.target)?.status : undefined,
    });
  }
  if (path === '/api/new') return json(res, visible(await create(b.target, b.agent, b)));
  if (path === '/api/draft') return json(res, await draft(b.target, b.agent));
  if (path === '/api/skills' && !b.id) return json(res, draftSkills(b.target, b.agent));
  if (path === '/api/history/list') {
    if (b?.cursor !== undefined && typeof b.cursor !== 'string')
      throw new Problem('无效的分页参数');
    return json(res, await history(b?.target, b?.agent, b?.cursor));
  }
  if (path === '/api/history') return json(res, {}, 404);
  const e = typeof b?.id === 'string' && lookup(b.id);
  if (!e) throw new Problem('找不到对话');
  if (path === '/api/open') return json(res, visible((await open(e)).entry));
  const r = active(e.id);
  if (!r) throw new Problem('连接已断开，请重新打开对话');
  switch (path) {
    case '/api/skills':
      return json(res, r.skills);
    case '/api/options':
      if (b.configId) await r.configure(b.configId, b.value);
      return json(res, r.options);
    case '/api/queue':
      if (b.text !== undefined && (typeof b.text !== 'string' || !b.text.trim()))
        throw new Problem('请填写消息');
      r.queue(b.text?.trim());
      break;
    case '/api/send':
      r.send(typeof b.text === 'string' ? b.text.trim() : b.text, b.image, b.file);
      break;
    case '/api/cancel':
      await r.cancel();
      break;
    case '/api/answer':
      if (!b.answer || typeof b.answer !== 'object' || !r.answer(b.question, b.answer))
        throw new Problem('问题已失效');
      break;
    default:
      return json(res, {}, 404);
  }
  json(res, {});
}
const server = createServer((req, res) => {
  void handle(req, res).catch((err) => {
    if (res.destroyed) return;
    if (res.headersSent) {
      res.destroy();
      return;
    }
    if (err instanceof ApiError) {
      const message =
        err.message === 'Device exists'
          ? '设备名称已存在'
          : err.message === 'Device offline'
            ? '设备已离线'
            : err.message === 'Lifecycle unavailable'
              ? '设备尚未启用项目管理'
              : err.status === 409
                ? '操作未完成，请刷新检查设备和项目状态'
                : err.status === 403
                  ? '当前身份无权执行此操作'
                  : 'CoCell 服务暂时不可用，请刷新核对结果';
      return json(res, { error: message }, err.status === 401 ? 502 : err.status);
    }
    json(
      res,
      { error: err instanceof Problem ? err.message : '请求失败，请稍后重试' },
      err instanceof Problem ? 400 : 500,
    );
  });
});
server.on('upgrade', (req, socket, head) => {
  if (isPreview(req) && socket instanceof Socket) {
    socket.on('error', () => socket.destroy());
    void preview(req, socket, head);
  }
  else socket.destroy();
});
await startLocalPreview();
void refresh().then(reconcileWorkers);
setInterval(() => void refresh().then(reconcileWorkers), 15000).unref();
server.listen(Number(process.env.PORT || 7320), localMode ? '127.0.0.1' : process.env.COCELL_WEB_BIND || '127.0.0.1');
