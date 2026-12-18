import { localService } from '../shared.ts';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { bindingFor, type Binding } from './cellbox.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createProxyServer } from 'httpxy';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { cli, env, hasCommand, projects } from './catalog.ts';
import { Problem } from './room.ts';

const base = process.env.CELLBOX_API_URL?.replace(/\/$/, '');
const origin = process.env.COCELL_WEB_ORIGIN ? new URL(process.env.COCELL_WEB_ORIGIN) : null;
if (origin && origin.protocol !== 'https:') throw new Error('Web previews require HTTPS');
const headers = (binding: Binding) => ({ 'X-Cellbox-Client-ID': binding.clientId });
export const formSource = origin ? 'https://*.' + origin.host : '';
function endpoint(binding: Binding) {
  return base + '/v1/boxes/' + binding.sandbox.box;
}
async function checked(target: string) {
  const binding = bindingFor(target);
  const project = projects().find((p) => p.target === target);
  if (!project?.online) throw new Problem('项目已离线，请刷新项目列表');
  if (!base || !binding?.clientId) throw new Problem('此项目没有绑定 Cellbox 服务预览');
  if (project.cwd !== binding.cwd) throw new Problem('项目目录与预览配置不一致');
  const res = await fetch(endpoint(binding), {
    headers: headers(binding),
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Problem('无法获取项目运行状态');
  const box = await res.json();
  if (box.phase !== 'running') throw new Problem('项目未运行，请先唤醒工作区');
  if (
    box.id !== binding.sandbox.box ||
    !box.workspace ||
    !box.mounts?.some(
      (m: { mountPath: string; volumeId: string }) =>
        m.mountPath === box.workspace && m.volumeId === binding.sandbox.volumeId,
    )
  )
    throw new Problem('项目工作卷不匹配');
  return binding;
}
export async function file(url: URL, res: ServerResponse) {
  const target = url.searchParams.get('target') || '';
  const project = projects().find((p) => p.target === target);
  if (!project?.online) throw new Problem('项目已离线，请刷新项目列表');
  const binding = bindingFor(target);
  let path = url.searchParams.get('path') || '';
  for (const root of [project.cwd, ...(binding ? ['/home/agent/workspace'] : [])]) {
    if (path.startsWith(root + '/')) {
      path = path.slice(root.length + 1);
      break;
    }
  }
  const reader = project.admin ? 'cocell-admin-read' : 'cocell-read';
  const host = !binding && hasCommand(target, reader);
  const absolute = path.startsWith('/');

  const list = url.pathname === '/api/files';
  if (absolute && (!host || list || (!project.admin && !path.startsWith('/tmp/'))))
    throw new Problem('无法浏览此绝对路径，请选择项目内的文件');
  if (
    (!list && !path) ||
    path.length > 4096 ||
    /[\\\x00-\x1f]/.test(path) ||
    (path &&
      path
        .split('/')
        .slice(absolute ? 1 : 0)
        .some((s) => !s || s === '.' || s === '..'))
  )
    throw new Problem('无效的相对路径');
  if (host) {
    const controller = new AbortController();
    res.once('close', () => controller.abort());
    try {
      const { stdout } = await promisify(execFile)(
        cli,
        ['exec', target, '--', reader, list ? 'list' : 'read', path || '.'],
        { env, encoding: 'buffer', signal: controller.signal, timeout: 20000, maxBuffer: 12 << 20 },
      );
      if (list && !Array.isArray(JSON.parse(stdout.toString()))) throw new Error();
      fileHeaders(res, list, path);
      res.end(stdout);
      return;
    } catch (e) {
      throw new Problem(
        (e as { code?: number }).code === 4
          ? '文件超过 12 MB 或目录条目过多'
          : project.admin
            ? '仅可预览管理工作区文件和已安装的 SKILL.md'
            : '读取失败，请检查文件是否存在、归属和访问权限',
      );
    }
  }
  if (!binding) throw new Problem('此项目未配置文件预览');
  await checked(target);
  const query = new URLSearchParams({ path: path || '.' });
  if (list) query.set('list', '1');
  const controller = new AbortController();
  res.once('close', () => controller.abort());
  const response = await fetch(endpoint(binding) + '/files?' + query, {
    headers: headers(binding),
    redirect: 'error',
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(60000)]),
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Problem('读取失败，请检查文件路径和访问权限');
  }
  const limit = list ? 4 << 20 : url.searchParams.has('download') ? 256 << 20 : 12 << 20;
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body.cancel();
    throw new Problem('超过文件大小限制');
  }
  fileHeaders(res, list, path);
  let size = 0;
  await pipeline(
    Readable.fromWeb(response.body as import('node:stream/web').ReadableStream<Uint8Array>),
    async function* (chunks) {
      for await (const chunk of chunks) {
        if ((size += chunk.length) > limit) throw new Problem('超过文件大小限制');
        yield chunk;
      }
    },
    res,
  );
}

function fileHeaders(res: ServerResponse, list: boolean, path: string) {
  res.setHeader('Content-Type', list ? 'application/json' : 'application/octet-stream');
  if (!list)
    res.setHeader(
      'Content-Disposition',
      "attachment; filename*=UTF-8''" + encodeURIComponent(path.split('/').at(-1)!),
    );
}

// One random host per launch. A short-lived POST ticket becomes a host-only cookie.
const cookie = '__Host-cocell_preview';
const mac = (body: string) =>
  createHmac('sha256', process.env.COCELL_WEB_TOKEN!)
    .update('preview/' + body)
    .digest('base64url');
function sign(host: string, target: string, port: number, ttl: number) {
  const data = Buffer.from(
    JSON.stringify([
      host,
      target,
      port,
      Date.now() + ttl,
      bindingFor(target)?.sandbox,
      bindingFor(target)?.clientId,
    ]),
  ).toString('base64url');
  return data + '.' + mac(data);
}
export async function launch(target: string, port: number) {
  if (!origin) throw new Problem('尚未配置独立预览域名');
  if (!Number.isInteger(port) || port < 1 || port > 65535 || port === 40000 || port === 44772)
    throw new Problem('服务端口无效');
  await checked(target);
  const host = 'pv-' + randomBytes(12).toString('hex') + '.' + origin.host;
  return { action: 'https://' + host + '/.cocell-start', ticket: sign(host, target, port, 60000) };
}
export function isPreview(req: IncomingMessage) {
  return /^pv-/i.test(req.headers.host || '');
}
const proxy = createProxyServer({
  changeOrigin: true,
  xfwd: false,
  followRedirects: false,
  proxyTimeout: 90000,
});
function appCookie(value: string) {
  return value.includes('=') && !/^(?:__host-|__secure-)?cocell_/i.test(value.trim());
}
function sanitize(response: IncomingMessage) {
  const h = response.headers;
  const redirect = h.location && localService(h.location);
  if (redirect && !redirect.pathname.startsWith('//'))
    h.location = redirect.pathname + redirect.search + redirect.hash;
  if (h['set-cookie'])
    h['set-cookie'] = h['set-cookie'].filter(appCookie).map((v) =>
      v
        .split(';')
        .filter((p) => !/^\s*domain\s*=/i.test(p))
        .join(';'),
    );
  for (const name of Object.keys(h))
    if (/^x-cellbox-|^service-worker-allowed$/i.test(name)) delete h[name];
  h['referrer-policy'] = 'no-referrer';
  h['cache-control'] = 'no-store';
}
function previewError(res: ServerResponse, code: number, port?: number) {
  const expired = code === 403;
  const title = expired ? '此浏览器没有有效的预览凭证' : '暂时无法连接沙箱服务';
  const tip = expired
    ? '请回到原对话，重新点击服务链接。临时地址只能在授权的浏览器中使用。'
    : '请确认服务已在沙箱内启动，并监听 ' +
      (port ? '端口 ' + port : '指定端口') +
      '。Agent 容器与沙箱只共享文件，请让 Agent 通过 Cellbox MCP 的 command_run 在沙箱中启动服务。';
  res.writeHead(code, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy':
      "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
  });
  res.end(`<!doctype html><html lang="zh-CN"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
  <style>body{background:#fcfcf9;color:#303729;font:16px/1.7 system-ui;margin:18vh auto;padding:24px;max-width:440px}h1{font-size:21px}p{color:#67705f}a{color:#414b32;margin-right:20px}</style>
  <small>CoCell · Web 服务预览</small><h1>${title}</h1><p>${tip}</p>
  ${expired ? '' : '<a href="">重新连接</a>'}<a href="${origin?.origin || '/'}">返回 CoCell</a></html>`);
}
const ports = new WeakMap<IncomingMessage, number>();
proxy.on('proxyRes', (upstream, req, res) => {
  sanitize(upstream);
  if (
    upstream.statusCode === 502 &&
    req.headers['sec-fetch-dest'] === 'document' &&
    req.method === 'GET' &&
    upstream.headers['content-type']?.startsWith('text/plain')
  ) {
    upstream.resume();
    previewError(res, 502, ports.get(req));
  }
});
proxy.on('proxyReqWs', (upstream) => {
  upstream.once('upgrade', sanitize);
  upstream.once('response', sanitize);
});
export async function preview(req: IncomingMessage, res: ServerResponse | Socket, head?: Buffer) {
  const host = req.headers.host?.toLowerCase();
  const deny = (code: number) => {
    if ('writeHead' in res && !res.headersSent && req.headers['sec-fetch-dest'] === 'document')
      return previewError(res, code, ports.get(req));
    if ('writeHead' in res && !res.headersSent)
      res
        .writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' })
        .end(code === 403 ? '预览已过期，请从项目重新打开' : '服务不可用，请检查端口');
    else res.destroy();
  };
  try {
    if (!origin || !host || !host.endsWith('.' + origin.host)) return deny(403);
    const start = req.url === '/.cocell-start' && req.method === 'POST' && 'writeHead' in res;
    const expected = start ? origin.origin : 'https://' + host;
    if ((start || head || req.headers.origin) && req.headers.origin !== expected) return deny(403);
    const cookies = (req.headers.cookie || '').split(';').map((v) => v.trim());
    let destination = '/';
    let ticket = cookies.find((v) => v.startsWith(cookie + '='))?.slice(cookie.length + 1);
    if (start) {
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 2048) return deny(403);
      }
      const form = new URLSearchParams(body);
      ticket = form.get('ticket') || '';
      const path = form.get('path') || '/';
      const url = new URL(path, expected);
      if (url.origin !== expected || !path.startsWith('/') || url.pathname.startsWith('//'))
        return deny(403);
      destination = url.pathname + url.search + url.hash;
    }
    const [data, sig] = (ticket || '').split('.');
    if (
      !sig ||
      !/^[\w-]{43}$/.test(sig) ||
      !timingSafeEqual(Buffer.from(sig), Buffer.from(mac(data)))
    )
      return deny(403);
    const [audience, target, port, until, sandbox, clientId] = JSON.parse(
      Buffer.from(data, 'base64url').toString(),
    );
    const binding = bindingFor(target);
    if (
      !binding ||
      binding.clientId !== clientId ||
      binding.sandbox.box !== sandbox?.box ||
      binding.sandbox.volumeId !== sandbox?.volumeId ||
      audience !== host ||
      port === 44772 ||
      until < Date.now()
    )
      return deny(403);
    if (start) {
      await checked(target);
      res
        .writeHead(303, {
          Location: destination,
          'Cache-Control': 'no-store',
          'Set-Cookie':
            cookie +
            '=' +
            sign(host, target, port, 3600000) +
            '; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=3600',
        })
        .end();
      return;
    }
    const path = req.url || '';
    const decoded = decodeURIComponent(path.split('?')[0]);
    if (
      !path.startsWith('/') ||
      decoded.startsWith('//') ||
      /[\\\x00-\x1f]/.test(decoded) ||
      decoded.split('/').some((s) => s === '.' || s === '..')
    )
      return deny(403);
    for (const name of Object.keys(req.headers))
      if (/^(x-cellbox-|x-forwarded-|forwarded$|proxy-|cookie$)/i.test(name))
        delete req.headers[name];
    const apps = cookies.filter(appCookie).join('; ');
    if (apps) req.headers.cookie = apps;
    ports.set(req, port);
    const options = {
      target: endpoint(binding) + '/services/' + port + '/',
      headers: headers(binding),
    };
    if ('writeHead' in res) await proxy.web(req, res, options);
    else await proxy.ws(req, res, options, head);
  } catch {
    deny(502);
  }
}
