import { request, type IncomingMessage } from 'node:http';
import { Duplex } from 'node:stream';
import { type Socket } from 'node:net';
import { openDeviceExec } from '@cocell/cli/api';
import { chatSocket } from './chat-socket.ts';
import { localMode } from './mode.ts';
import { Problem } from './problem.ts';

export async function chatRequest(device: string, path: string, data?: object,
  signal?: AbortSignal, timeout = 35000): Promise<IncomingMessage> {
  const controller = new AbortController();
  const abort = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  abort.throwIfAborted();
  const deadline = setTimeout(() => controller.abort(), timeout);
  const local = localMode && device === 'local';
  const body = data === undefined ? undefined : Buffer.from(JSON.stringify(data));
  try {
    return await new Promise<IncomingMessage>((resolve, reject) => {
      const req = request({
        ...(local ? { socketPath: chatSocket, agent: false } : {
          createConnection() {
            const exec = openDeviceExec(device, 'cocell-chat', [], abort);
            exec.stderr.resume();
            const bridge = Duplex.from({ readable: exec.stdout, writable: exec.stdin });
            bridge.once('close', exec.close);
            void exec.done.then((code) => { if (code !== 0) bridge.destroy(); }, () => bridge.destroy());
            // The HTTP client needs a Duplex. CoCell owns the underlying WebSocket connection.
            return bridge as Socket;
          },
        }),
        path, method: body ? 'POST' : 'GET', signal: abort,
        headers: { connection: 'close', ...(body && { 'content-type': 'application/json', 'content-length': body.length }) },
      }, resolve);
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
