import { createHttpStream } from '@agentclientprotocol/sdk/experimental/http-client';
import { createWebSocketStream } from '@agentclientprotocol/sdk/experimental/ws-client';
import WebSocket, { type ClientOptions } from 'ws';
import { Problem } from './problem.ts';

const name = '[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}';
const route = new RegExp('^' + name + '/' + name + '/' + name + '$');
const loopback = new Set(['127.0.0.1', '[::1]', 'localhost']);

export type AcpEndpoint = { url: URL; token?: string };

export function parseAcpEndpoints(value?: string) {
  const endpoints = new Map<string, AcpEndpoint>();
  if (!value) return endpoints;
  let config: unknown;
  try { config = JSON.parse(value); }
  catch { throw new Error('COCELL_ACP_ENDPOINTS must be a JSON object'); }
  if (!config || typeof config !== 'object' || Array.isArray(config))
    throw new Error('COCELL_ACP_ENDPOINTS must be a JSON object');

  for (const [key, endpoint] of Object.entries(config)) {
    if (!route.test(key) || !endpoint || typeof endpoint.url !== 'string' ||
        (endpoint.token !== undefined && (typeof endpoint.token !== 'string' ||
          !/^[\x21-\x7e]+$/.test(endpoint.token))))
      throw new Error('Invalid ACP endpoint configuration');
    const url = URL.parse(endpoint.url);
    if (!url || url.username || url.password || url.hash ||
        !(url.protocol === 'https:' || url.protocol === 'wss:' ||
          ((url.protocol === 'http:' || url.protocol === 'ws:') && loopback.has(url.hostname))))
      throw new Error('ACP endpoints require HTTPS or WSS outside loopback');
    endpoints.set(key, { url, token: endpoint.token });
  }
  return endpoints;
}

const endpoints = parseAcpEndpoints(process.env.COCELL_ACP_ENDPOINTS);

export function acpProjects() {
  const projects = new Map<string, string[]>();
  for (const key of endpoints.keys()) {
    const slash = key.lastIndexOf('/');
    const target = key.slice(0, slash);
    const agents = projects.get(target) ?? [];
    agents.push(key.slice(slash + 1));
    projects.set(target, agents);
  }
  return projects;
}

class AcpWebSocket extends WebSocket {
  constructor(url: string, protocols?: string | string[], options?: ClientOptions) {
    super(url, protocols, { ...options, maxPayload: 16 << 20, handshakeTimeout: 8000, followRedirects: false });
  }
}

export function acpStream({ url, token }: AcpEndpoint) {
  const headers = token ? { Authorization: 'Bearer ' + token } : undefined;
  return url.protocol === 'ws:' || url.protocol === 'wss:'
    ? createWebSocketStream(url.href, { WebSocket: AcpWebSocket, headers, cookies: 'omit' })
    : createHttpStream(url.href, { headers, cookies: 'omit', fetch: (input, init) =>
      fetch(input, { ...init, redirect: 'error' }) });
}

export function connectAcp(target: string, agent: string) {
  const endpoint = endpoints.get(target + '/' + agent);
  if (!endpoint) throw new Problem('当前项目未配置网络 ACP 服务端', 503);
  return acpStream(endpoint);
}
