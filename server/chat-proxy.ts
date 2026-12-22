import { openDeviceExec } from '@cocell/cli/api';
import { Agent, request, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import { Duplex } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { RecentPage } from '../shared.ts';
import { chatSocket } from './chat-paths.mjs';
import { socketPath } from './mode.ts';
import { Problem } from './problem.ts';

const devices = new Set((process.env.COCELL_CHAT_DEVICES ?? '').split(',').map((name) => name.trim()).filter(Boolean));
for (const name of devices) if (!/^[\w-][\w.-]{0,63}$/.test(name)) throw Error('Invalid COCELL_CHAT_DEVICES');

export function deviceOwnsChat(device: string) {
  return devices.has(device);
}

async function deviceRequest(device: string, path: string, signal: AbortSignal, body?: object,
  acceptEncoding?: string): Promise<IncomingMessage> {
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), 60000).unref();
  const abort = AbortSignal.any([signal, deadline.signal]);
  const agent = new Agent({ keepAlive: false });
  if (device !== 'local') {
    agent.createConnection = () => {
      const command = openDeviceExec(device, 'cocell-web-chat', [], abort, socketPath);
      const socket = Duplex.from({ readable: command.stdout, writable: command.stdin });
      command.stderr.resume();
      socket.once('close', command.close);
      void command.done.catch(() => socket.destroy());
      return socket as Socket;
    };
  }
  try {
    const data = body === undefined ? undefined : JSON.stringify(body);
    return await new Promise<IncomingMessage>((resolve, reject) => {
      const req = request({
        path, agent, signal: abort, method: data === undefined ? 'GET' : 'POST',
        ...(device === 'local' && { socketPath: chatSocket }),
        headers: {
          Connection: 'close',
          ...(acceptEncoding && { 'Accept-Encoding': acceptEncoding }),
          ...(data !== undefined && { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }),
        },
      }, (response) => {
        response.once('close', () => agent.destroy());
        resolve(response);
      });
      req.once('error', reject);
      req.end(data);
    });
  } catch (error) {
    agent.destroy();
    if (signal.aborted) throw error;
    if (deadline.signal.aborted) throw new Problem('设备端对话请求超时，请刷新核对结果', 504);
    throw new Problem('设备端对话服务不可用，请检查 Connector 和聊天服务', 503);
  } finally {
    clearTimeout(timer);
  }
}

export async function deviceRecent(device: string, query: URLSearchParams, signal: AbortSignal): Promise<RecentPage> {
  const response = await deviceRequest(device, '/api/home?' + query, signal);
  try {
    const chunks: Buffer[] = [];
    let length = 0;
    for await (const chunk of response) {
      if ((length += chunk.length) > 32 * 1024 * 1024) throw Error('Recent conversation response too large');
      chunks.push(chunk);
    }
    const page = JSON.parse(Buffer.concat(chunks).toString());
    if (response.statusCode !== 200) throw new Problem(page.error, response.statusCode ?? 502);
    return page;
  } catch (error) {
    if (error instanceof Problem) throw error;
    throw new Problem('无法读取设备端近期对话', 502);
  } finally {
    response.destroy();
  }
}

export async function proxyChat(res: ServerResponse, device: string, path: string, signal: AbortSignal,
  body?: object, acceptEncoding?: string) {
  const response = await deviceRequest(device, path, signal, body, acceptEncoding);
  for (const name of ['content-type', 'content-encoding', 'vary', 'x-accel-buffering']) {
    const value = response.headers[name];
    if (value) res.setHeader(name, value);
  }
  res.writeHead(response.statusCode ?? 502);
  res.flushHeaders();
  await pipeline(response, res, { signal });
}
