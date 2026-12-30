import { createHttpStream } from '@agentclientprotocol/sdk/experimental/http-client';
import { createWebSocketStream } from '@agentclientprotocol/sdk/experimental/ws-client';
import WebSocket, { type ClientOptions } from 'ws';
import { readFileSync } from 'node:fs';
import { connect as connectSocket } from 'node:net';
import { api, ApiError, daemonApi } from '@cocell/cli/api';
import { isAbsolute } from 'node:path';
import { deviceWorkspaceScope, type Project } from '../shared.ts';
import { Problem } from './problem.ts';

const name = '[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}';
const projectName = new RegExp('^' + name + '$');
const route = new RegExp('^' + name + '/' + name + '/' + name + '$');
const workspaceRoute = new RegExp('^' + name + '/' + deviceWorkspaceScope + '/' + name + '$');
const loopback = new Set(['127.0.0.1', '[::1]', 'localhost']);

type Workspace = Pick<Project, 'cwd' | 'capabilities'>;
export type AcpEndpoint = { url: URL; token?: string; cert?: string; key?: string; socketPath?: string; workspace?: Workspace; workspaceProject?: string };
type AcpRoute = { device: string; project: string; agent: string; cwd?: string; capabilities?: Project['capabilities']; workspaceProject?: string };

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

const overrides = parseAcpEndpoints(process.env.COCELL_ACP_ENDPOINTS);
let discovered = new Map<string, AcpEndpoint>();

export function gatewayEndpoints(routes: readonly AcpRoute[], base: string, token?: string,
  cert?: string, key?: string) {
  const url = new URL(base);
  if (url.protocol === 'https:') url.protocol = 'wss:';
  if (url.protocol === 'http:') url.protocol = 'ws:';
  if (url.username || url.password || url.hash ||
      !(url.protocol === 'wss:' || (url.protocol === 'ws:' && loopback.has(url.hostname))) ||
      ((cert || key) && (!cert || !key || url.protocol !== 'wss:')))
    throw new Error('Invalid CoCell ACP gateway connection configuration');

  const endpoints = new Map<string, AcpEndpoint>();
  for (const entry of routes) {
    if (!entry || [entry.device, entry.project, entry.agent].some((value) => typeof value !== 'string')) continue;
    const path = [entry.device, entry.project, entry.agent].join('/');
    const cwd = typeof entry.cwd === 'string' && isAbsolute(entry.cwd) && !entry.cwd.includes('\0') ? entry.cwd : undefined;
    if (route.test(path) || (cwd && workspaceRoute.test(path))) endpoints.set(path, {
      url: new URL('/v1/acp/' + path, url), token, cert, key,
      ...(cwd && { workspace: { cwd, ...(entry.capabilities && { capabilities: entry.capabilities }) } }),
      ...(typeof entry.workspaceProject === 'string' && projectName.test(entry.workspaceProject) &&
        { workspaceProject: entry.workspaceProject }),
    });
  }
  return endpoints;
}

export async function refreshAcpEndpoints(socketPath?: string, chatOwner?: string) {
  try {
    const { routes } = socketPath ? await daemonApi<{ routes: AcpRoute[] }>(socketPath, 'acp') :
      await api<{ routes: AcpRoute[] }>('acp', 'GET', undefined, AbortSignal.timeout(2500));
    if (!Array.isArray(routes)) throw Error('Invalid CoCell ACP route catalog');
    // The Core API loads the standard CoCell credentials before making the request.
    if (socketPath) {
      const local = gatewayEndpoints(routes, 'ws://localhost');
      discovered = new Map();
      for (const [key, endpoint] of local) {
        if (chatOwner && !key.startsWith('local/')) continue;
        endpoint.socketPath = socketPath;
        discovered.set(chatOwner ? chatOwner + key.slice('local'.length) : key, endpoint);
      }
    } else {
      discovered = gatewayEndpoints(routes, process.env.COCELL_URL ?? 'ws://127.0.0.1:7310',
        process.env.COCELL_DEVICE_TOKEN ?? process.env.COCELL_WEB_TOKEN ?? '',
        process.env.COCELL_CLIENT_CERT, process.env.COCELL_CLIENT_KEY);
    }
    return true;
  } catch (error) {
    if (error instanceof ApiError && [401, 403, 404].includes(error.status)) discovered.clear();
    // A brief catalog outage does not invalidate existing connections.
    return false;
  }
}

export function acpProjects() {
  const projects = new Map<string, string[]>();
  for (const key of new Set([...discovered.keys(), ...overrides.keys()])) {
    const slash = key.lastIndexOf('/');
    const target = key.slice(0, slash);
    const agents = projects.get(target) ?? [];
    agents.push(key.slice(slash + 1));
    projects.set(target, agents);
  }
  return projects;
}

export function acpWorkspaces() {
  const workspaces = new Map<string, Workspace>();
  for (const [path, endpoint] of discovered) {
    if (endpoint.workspace) workspaces.set(path.slice(0, path.lastIndexOf('/')), endpoint.workspace);
  }
  return workspaces;
}

export function acpWorkspaceTargets() {
  const targets = new Map<string, string>();
  for (const [path, endpoint] of discovered) {
    if (endpoint.workspaceProject) {
      targets.set(path.slice(0, path.lastIndexOf('/')), path.slice(0, path.indexOf('/') + 1) + endpoint.workspaceProject);
    }
  }
  return targets;
}

class AcpWebSocket extends WebSocket {
  constructor(url: string, protocols?: string | string[], options?: ClientOptions) {
    super(url, protocols, { ...options, maxPayload: 16 << 20, handshakeTimeout: 8000, followRedirects: false });
  }
}

export function acpStream({ url, token, cert, key, socketPath }: AcpEndpoint) {
  const headers = token ? { Authorization: 'Bearer ' + token } : undefined;
  class EndpointWebSocket extends AcpWebSocket {
    constructor(address: string, protocols?: string | string[], options?: ClientOptions) {
      super(address, protocols, {
        ...options,
        ...(socketPath && { createConnection: () => connectSocket(socketPath) }),
        ...(cert && key && { cert: readFileSync(cert), key: readFileSync(key) }),
      });
    }
  }
  return url.protocol === 'ws:' || url.protocol === 'wss:'
    ? createWebSocketStream(url.href, { WebSocket: EndpointWebSocket, headers, cookies: 'omit' })
    : createHttpStream(url.href, { headers, cookies: 'omit', fetch: (input, init) =>
      fetch(input, { ...init, redirect: 'error' }) });
}

export function connectAcp(target: string, agent: string) {
  const route = target + '/' + agent;
  const endpoint = overrides.get(route) ?? discovered.get(route);
  if (!endpoint) throw new Problem('当前项目未配置网络 ACP 服务端', 503);
  return acpStream(endpoint);
}
