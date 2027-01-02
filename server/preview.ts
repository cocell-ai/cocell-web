import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { thumbnail } from './compact.ts';
import { pipeline } from 'node:stream/promises';
import { ApiError, openProjectDirectory, openProjectFile, proxyProjectService } from '@cocell/cli/api';
import { filePreviewType, localService } from '../shared.ts';
import { projectAt } from './catalog.ts';
import { insecure, localMode, socketPath, webToken } from './mode.ts';
import { Problem } from './problem.ts';

const origin = !localMode && !insecure && process.env.COCELL_WEB_ORIGIN ? new URL(process.env.COCELL_WEB_ORIGIN) : null;
if (origin && origin.protocol !== 'https:') throw new Error('Web previews require HTTPS');
const cookie = localMode ? 'cocell_preview' : '__Host-cocell_preview';
const key = webToken ?? randomBytes(32);
let localPort: number | undefined;

function portProject(target: string) {
  const project = projectAt(target);
  if (!project?.online) throw new Problem('项目已离线，请刷新项目列表');
  if (!project.capabilities?.ports)
    throw new Problem('此项目未启用所需的预览能力');
  return project;
}

export async function file(url: URL, req: IncomingMessage, res: ServerResponse) {
  const target = url.searchParams.get('target') || '';
  const path = url.searchParams.get('path') || '';
  const controller = new AbortController();
  res.once('close', () => controller.abort());
  const { signal } = controller;
  if (url.pathname === '/api/files') {
    const response = await openProjectDirectory(target, path, signal, socketPath);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    await pipeline(response, res, { signal });
    return;
  }
  const response = await openProjectFile(target, path, signal, socketPath, req.headers);
  const headers = Object.fromEntries(
    ['content-type', 'content-disposition', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified']
      .filter((name) => response.headers[name] !== undefined).map((name) => [name, response.headers[name]]),
  );
  const type = url.searchParams.get('inline') === '1' && filePreviewType(path);
  const size = url.searchParams.get('size');
  if (size && type && type.startsWith('image/') && response.statusCode === 200) {
    const chunks: Buffer[] = [];
    let length = 0;
    for await (const chunk of response) {
      if ((length += chunk.length) > 24 << 20) throw new Problem('请查看原图',413);
      chunks.push(chunk);
    }
    const bytes = await thumbnail(Buffer.concat(chunks), size);
    res.writeHead(200, {'Content-Type':'image/webp','Content-Length':bytes.length,'Cache-Control':'private, max-age=60'});
    res.end(bytes);
    return;
  }
  if (type && (response.statusCode === 200 || response.statusCode === 206)) {
    headers['content-type'] = type;
    headers['content-disposition'] = 'inline';
    if (type === 'application/pdf') headers['content-security-policy'] = "frame-ancestors 'self'";
  }
  res.writeHead(response.statusCode ?? 200, headers);
  await pipeline(response, res, { signal });
}

type Grant = { host: string; source: string; target: string; cwd: string; port: number; until: number };
const mac = (body: string) => createHmac('sha256', key).update('preview/' + body).digest('base64url');
function sign(grant: Grant) {
  const body = Buffer.from(JSON.stringify(grant)).toString('base64url');
  return body + '.' + mac(body);
}
function grantFor(ticket: string) {
  const [body, signature, extra] = ticket.split('.');
  if (extra !== undefined || !signature || !/^[\w-]{43}$/.test(signature) ||
      !timingSafeEqual(Buffer.from(signature), Buffer.from(mac(body)))) return;
  return JSON.parse(Buffer.from(body, 'base64url').toString()) as Grant;
}

export function formSource() {
  return localMode ? `http://*.localhost:${localPort}` : origin ? 'https://*.' + origin.host : '';
}

export function launch(target: string, port: number, mainOrigin: string) {
  if (insecure) throw new Problem('明文连接已关闭端口预览', 403);
  const suffix = localMode ? `localhost:${localPort}` : origin?.host;
  if (!suffix) throw new Problem('尚未配置独立预览域名');
  if (!Number.isInteger(port) || port < 1 || port > 65535 || port === 40000 || port === 44772)
    throw new Problem('服务端口无效');
  const { cwd } = portProject(target);
  const host = 'pv-' + randomBytes(12).toString('hex') + '.' + suffix;
  return {
    action: (localMode ? 'http://' : 'https://') + host + '/.cocell-start',
    ticket: sign({ host, source: localMode ? mainOrigin : origin!.origin, target, cwd, port, until: Date.now() + 60000 }),
  };
}

export function isPreview(req: IncomingMessage) {
  return !localMode && /^pv-/i.test(req.headers.host || '');
}

function appCookie(value: string) {
  return value.includes('=') && !/^(?:__host-|__secure-)?cocell_/i.test(value.trim());
}
function sanitize(headers: IncomingHttpHeaders) {
  const redirect = headers.location && localService(headers.location);
  if (redirect && !redirect.pathname.startsWith('//'))
    headers.location = redirect.pathname + redirect.search + redirect.hash;
  if (headers['set-cookie'])
    headers['set-cookie'] = headers['set-cookie'].filter(appCookie).map((value) =>
      value.split(';').filter((part) => !/^\s*domain\s*=/i.test(part)).join(';'),
    );
  delete headers['service-worker-allowed'];
  headers['referrer-policy'] = 'no-referrer';
  headers['cache-control'] = 'no-store';
  return headers;
}

export async function preview(req: IncomingMessage, res: ServerResponse | Duplex, head?: Buffer) {
  const host = req.headers.host?.toLowerCase();
  const deny = (code: number) => {
    if (res.destroyed) return;
    if ('writeHead' in res && !res.headersSent) {
      res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
        .end(code === 403 ? '预览已过期，请从项目重新打开' : '服务不可用，请检查端口');
    } else if (!('writeHead' in res)) {
      res.end(`HTTP/1.1 ${code} Rejected\r\nConnection: close\r\n\r\n`);
    } else res.destroy();
  };
  try {
    const suffix = localMode ? `localhost:${localPort}` : origin?.host;
    if (!host || !suffix || !/^pv-[a-f0-9]{24}$/.test(host.slice(0, -(suffix.length + 1))) || !host.endsWith('.' + suffix))
      return deny(403);
    const start = req.url === '/.cocell-start' && req.method === 'POST' && 'writeHead' in res;
    const previewOrigin = (localMode ? 'http://' : 'https://') + host;
    const cookies = (req.headers.cookie || '').split(';').map((value) => value.trim());
    let ticket = cookies.find((value) => value.startsWith(cookie + '='))?.slice(cookie.length + 1);
    let destination = '/';
    if (start) {
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 8192) return deny(403);
      }
      const form = new URLSearchParams(body);
      ticket = form.get('ticket') || '';
      const path = form.get('path') || '/';
      const url = new URL(path, previewOrigin);
      if (url.origin !== previewOrigin || !path.startsWith('/') || url.pathname.startsWith('//'))
        return deny(403);
      destination = url.pathname + url.search + url.hash;
    }
    if (!ticket || ticket.length > 8192) return deny(403);
    const grant = grantFor(ticket);
    if (!grant || grant.host !== host || grant.until < Date.now()) return deny(403);
    if ((start || head || req.headers.origin) && req.headers.origin !== (start ? grant.source : previewOrigin))
      return deny(403);
    if (portProject(grant.target).cwd !== grant.cwd) return deny(403);
    if (start) {
      res.writeHead(localMode ? 200 : 303, {
        ...(localMode ? { Refresh: '0;url=' + destination, 'Content-Type': 'text/html; charset=utf-8' } : { Location: destination }),
        'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
        'Cache-Control': 'no-store',
        'Set-Cookie': cookie + '=' + sign({ ...grant, until: Date.now() + 3600000 }) +
          '; Path=/; HttpOnly; SameSite=Strict; Max-Age=3600' + (localMode ? '' : '; Secure'),
      }).end(localMode ? '<!doctype html><meta charset="utf-8"><title>CoCell</title>' : undefined);
      return;
    }
    const apps = cookies.filter(appCookie).join('; ');
    if (apps) req.headers.cookie = apps;
    else delete req.headers.cookie;
    await proxyProjectService(grant.target, grant.port, req, res, { socketPath, head, responseHeaders: sanitize });
  } catch (error) {
    deny(error instanceof ApiError ? error.status : 502);
  }
}

export async function startLocalPreview() {
  if (!localMode) return;
  const server = createServer((req, res) => { void preview(req, res); });
  server.on('upgrade', (req, stream, head) => {
    stream.on('error', () => stream.destroy());
    void preview(req, stream, head);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('Could not bind local preview');
  localPort = address.port;
}
