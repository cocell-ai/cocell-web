import { file, formSource, isPreview, launch, preview, startLocalPreview } from './preview.ts';
import { ApiError } from '@cocell/cli/api';
import { Socket } from 'node:net';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash, timingSafeEqual, randomBytes } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { encodedJSON, streamEvents } from './response-encoding.ts';
import { projects, refresh, discoveryError } from './catalog.ts';
import { openDatabase, webLogins } from './storage.ts';
import { core, localMode, webToken } from './mode.ts';
import { chatDevice } from './chat-address.ts';
import { assetEncoding, assetCacheControl, gzipCached } from './static-assets.ts';
import { chatJSON, chatRequest } from './chat-client.ts';
import { input, json, promptBodyLimit } from './chat-http.ts';
import { Problem } from './problem.ts';
import type { RecentPage, RecentSort } from '../shared.ts';

const hash = (s: string) => createHash('sha256').update(s).digest();
const database = webToken || process.env.COCELL_WEB_DATABASE_URL ? openDatabase() : undefined;
const logins = webToken && database ? await webLogins(database, hash('cocell-web/key/' + webToken).toString('hex')) : undefined;
const digest = (value: string) => hash('cocell-web/session/' + value).toString('hex');
// Refresh the browser cookie on page visits. Server-side logins have no time limit.
const cookieLifetime = 400 * 24 * 60 * 60;
async function events(res: ServerResponse, device: string, query: URLSearchParams, signal: AbortSignal, login?: string, acceptEncoding?: string) {
  const stream = await chatRequest(device, '/events?' + query, undefined, signal, 10000);
  if (stream.statusCode !== 200) {
    stream.resume();
    return json(res, {}, 404);
  }
  const authorization = new AbortController();
  const checkLogin = logins && setInterval(async () => {
    if (logins && (!login || !(await logins.has(login).catch(() => false)))) authorization.abort();
  }, 15000);
  try {
    await streamEvents(stream, res, AbortSignal.any([signal, authorization.signal]), acceptEncoding);
  } finally {
    clearInterval(checkLogin);
  }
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

function targetDevice(target: unknown) {
  if (typeof target === 'string' && allowedTarget(target) &&
      /^[\w.-]{1,64}\/[\w.-]{1,64}$/.test(target)) return target.split('/')[0];
}

function allowedDevice(device: string | undefined): device is string {
  return !!device && (localMode ? device === 'local' : device !== 'local');
}

const chatActions = new Set(['new', 'draft', 'skills', 'history/list', 'open', 'options', 'queue', 'send',
  'steer', 'cancel', 'answer', 'release']);

async function handle(req: IncomingMessage, res: ServerResponse) {
  if (isPreview(req)) return preview(req, res);
  const source = localMode ? localOrigin(req) : undefined;
  if (localMode && (!source || (req.headers.origin !== undefined && req.headers.origin !== source)))
    return json(res, { error: '不允许此来源' }, 403);
  const url = new URL(req.url || '/', 'http://localhost');
  const path = url.pathname;
  const caller = new AbortController();
  res.once('close', () => caller.abort());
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
    const target = new URL('../dist' + file, import.meta.url);
    const [bytes, info] = await Promise.all([readFile(target), stat(target)]);
    res.setHeader(
      'Content-Type',
      file.endsWith('.js')
        ? 'text/javascript'
        : file.endsWith('.css')
          ? 'text/css'
          : 'text/html; charset=utf-8',
    );
    res.setHeader('Cache-Control', assetCacheControl(path));
    res.setHeader('Vary', 'Accept-Encoding');
    if (assetEncoding(req.headers['accept-encoding'], bytes.length)) {
      res.setHeader('Content-Encoding', 'gzip');
      res.end(gzipCached(file + ':' + info.mtimeMs, bytes));
    } else res.end(bytes);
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
    return file(url, req, res);
  }
  if (req.method === 'GET' && path === '/api/devices') return json(res, await core('devices'));
  if (req.method === 'GET' && path === '/api/home') {
    if (logins && session) setCookie(session);
    const selected = url.searchParams.get('selected') || '';
    const device = selected ? chatDevice(selected) : localMode ? 'local' : url.searchParams.get('device') || '';
    if (selected && !allowedDevice(device)) throw new Problem('找不到此对话', 404);
    const catalog = projects();
    const scope = allowedDevice(device) && /^[\w.-]{1,64}$/.test(device);
    const sort: RecentSort = url.searchParams.get('sort') === 'created' ? 'created' : 'updated';
    const limit = Math.min(4096, Math.max(1, Math.trunc(Number(url.searchParams.get('limit')) || 100)));
    const online = localMode || catalog.some((project) => targetDevice(project.target) === device && project.connected);
    let page: RecentPage & { recentError?: boolean } = { sessions: [], more: false };
    if (scope && online) {
      const query = new URLSearchParams({ device, selected, sort, limit: String(limit) });
      try {
        page = await chatJSON<RecentPage>(device, '/recent?' + query, undefined, caller.signal, 2500);
      } catch (error) {
        if (selected) throw error;
        page.recentError = true;
      }
    } else if (selected) throw new Problem('设备离线，请上线后再打开对话', 503);
    return encodedJSON(res, { ...page, projects: catalog, discoveryError,
      features: { devices: !localMode, login: !localMode } }, req.headers['accept-encoding']);
  }
  if (req.method === 'GET' && path === '/api/events') {
    const id = url.searchParams.get('id') || '';
    const device = chatDevice(id);
    if (!allowedDevice(device)) return json(res, {}, 404);
    const query = new URLSearchParams({ id });
    for (const key of ['version', 'start', 'liveId']) {
      const value = url.searchParams.get(key);
      if (value !== null) query.set(key, value);
    }
    return events(res, device, query, caller.signal, session ? digest(session) : undefined, req.headers['accept-encoding']);
  }
  if (req.method === 'GET' && path === '/api/history') {
    const id = url.searchParams.get('selected') || '';
    const device = chatDevice(id);
    if (!allowedDevice(device)) return json(res, { error: '找不到对话' }, 404);
    const query = new URLSearchParams({ selected: id });
    const cursor = url.searchParams.get('cursor');
    if (cursor) query.set('cursor', cursor);
    const version = url.searchParams.get('version');
    if (version !== null) query.set('version', version);
    if (url.searchParams.get('window') === '1') query.set('window', '1');
    return encodedJSON(res, await chatJSON(device, '/history?' + query, undefined, caller.signal), req.headers['accept-encoding']);
  }
  if (req.method !== 'POST') return json(res, {}, 404);
  const b = await input(req, path === '/api/send' || path === '/api/new' ? promptBodyLimit : undefined);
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
    return json(res, {
      status: b?.target ? projects().find((p) => p.target === b.target)?.status : undefined,
    });
  }
  const action = path.startsWith('/api/') ? path.slice(5) : '';
  if (!chatActions.has(action)) return json(res, {}, 404);
  const addressed = !['new', 'draft', 'history/list', 'open'].includes(action) && !(action === 'skills' && !b.id);
  const device = addressed ? chatDevice(b.id) : targetDevice(b.target);
  if (!allowedDevice(device))
    throw new Problem(addressed ? '找不到对话，请从原生对话列表重新打开' : '无效的项目');
  return json(res, await chatJSON(device, '/' + action, b, caller.signal));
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
      err instanceof Problem ? err.status : 500,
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
void refresh();
setInterval(() => void refresh(), 15000).unref();
server.listen(Number(process.env.PORT || 7320), localMode ? '127.0.0.1' : process.env.COCELL_WEB_BIND || '127.0.0.1');
