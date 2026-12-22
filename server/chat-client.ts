import { request, type IncomingMessage, type RequestOptions } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { chatSocket } from './chat-socket.ts';
import { localMode } from './mode.ts';
import { Problem } from './problem.ts';

type ChatEndpoint = { url: URL; token: string };

function readChatEndpoints(raw: string | undefined) {
  const endpoints = new Map<string, ChatEndpoint>();
  if (!raw) return endpoints;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error();
    for (const [device, endpoint] of Object.entries(value)) {
      if (!/^[\w.-]{1,64}$/.test(device) || device === '.' || device === '..' ||
          !endpoint || typeof endpoint.url !== 'string' ||
          typeof endpoint.token !== 'string' || !/^[\x21-\x7e]{16,}$/.test(endpoint.token)) throw Error();
      const url = new URL(endpoint.url);
      if (url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
          (url.protocol !== 'https:' && !(url.protocol === 'http:' &&
            ['127.0.0.1', '[::1]'].includes(url.hostname)))) throw Error();
      endpoints.set(device, { url, token: endpoint.token });
    }
  } catch {
    throw Error('COCELL_CHAT_ENDPOINTS must map device names to authenticated HTTPS origins; loopback HTTP is supported');
  }
  return endpoints;
}

const endpoints = readChatEndpoints(process.env.COCELL_CHAT_ENDPOINTS);
const usesSocket = (device: string) => localMode && device === 'local';

export function hasChatEndpoint(device: string) {
  return usesSocket(device) || endpoints.has(device);
}

export async function chatRequest(device: string, path: string, data?: object,
  signal?: AbortSignal, timeout = 35000): Promise<IncomingMessage> {
  const local = usesSocket(device);
  const endpoint = local ? undefined : endpoints.get(device);
  if (!local && !endpoint) throw new Problem('该设备未配置对话服务地址', 503);
  const controller = new AbortController();
  const abort = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  abort.throwIfAborted();
  const body = data === undefined ? undefined : Buffer.from(JSON.stringify(data));
  const deadline = setTimeout(() => controller.abort(), timeout);
  try {
    return await new Promise<IncomingMessage>((resolve, reject) => {
      const options: RequestOptions = {
        agent: false,
        path,
        method: body ? 'POST' : 'GET',
        signal: abort,
        headers: {
          connection: 'close',
          ...(endpoint && { authorization: 'Bearer ' + endpoint.token }),
          ...(body && { 'content-type': 'application/json', 'content-length': body.length }),
        },
      };
      const req = endpoint
        ? (endpoint.url.protocol === 'https:' ? httpsRequest : request)(endpoint.url, options, resolve)
        : request({ ...options, socketPath: chatSocket }, resolve);
      req.once('error', reject);
      req.end(body);
    });
  } catch {
    if (controller.signal.aborted) throw new Problem(body
      ? '等待设备确认超时，操作结果未知，请先检查对话再试'
      : '读取设备对话超时，请重试', 504);
    throw new Problem(body ? '设备连接中断，请先核对操作结果' : '设备对话服务未响应，请检查设备连接', 503);
  } finally {
    clearTimeout(deadline);
  }
}

export async function chatJSON<T>(device: string, path: string, data?: object, signal?: AbortSignal, timeout?: number) {
  const response = await chatRequest(device, path, data, signal, timeout);
  try {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response) {
      if ((size += chunk.length) > 32 * 1024 * 1024) throw Error('Response too large');
      chunks.push(chunk);
    }
    const value = JSON.parse(Buffer.concat(chunks).toString());
    if (response.statusCode !== 200) throw new Problem(value.error || '设备对话操作失败', response.statusCode || 502);
    return value as T;
  } catch (error) {
    if (error instanceof Problem) throw error;
    throw new Problem('设备连接已中断，请先核对操作结果', 502);
  }
}
