import { once } from 'node:events';
import { Duplex } from 'node:stream';
import type { Socket } from 'node:net';
import WebSocket from 'ws';
import { openDeviceExec } from '@cocell/cli/api';

const maxBytes = 32 * 1024 * 1024;

type Pending = {
  resolve(value: unknown): void;
  reject(error: Error): void;
};

export class NativeRpc {
  private readonly controller = new AbortController();
  readonly signal = this.controller.signal;
  private readonly command: ReturnType<typeof openDeviceExec>;
  private readonly ws?: WebSocket;
  private readonly pending = new Map<number, Pending>();
  private nextId = 0;
  private chunks: Buffer[] = [];
  private length = 0;
  onNotification: (method: string, params: any) => void = () => {};
  onRequest: (method: string, params: any, requestId: string | number) => Promise<unknown> = async () => {
    throw Error('Unsupported server request');
  };

  constructor(device: string, name: string, socketPath?: string) {
    const command = (this.command = openDeviceExec(device, name, [], undefined, socketPath));
    command.stderr.resume();
    command.stdin.on('error', () => this.close());
    // The Codex proxy forwards the Unix socket's WebSocket handshake and frames.
    if (name === 'codex-app-server') {
      const ws = (this.ws = new WebSocket('ws://localhost/', {
        createConnection: () => Duplex.from({ readable: command.stdout, writable: command.stdin }) as Socket,
        handshakeTimeout: 10000,
        maxPayload: maxBytes,
        perMessageDeflate: false,
      }));
      ws.on('message', (data) => {
        try {
          this.dispatch(JSON.parse(data.toString()));
        } catch {
          this.close();
        }
      });
      ws.on('error', () => this.close());
      ws.on('close', () => this.close());
    } else {
      command.stdout.on('data', (chunk: Buffer) => {
        try {
          this.consume(chunk);
        } catch {
          this.close();
        }
      });
    }
    command.done.then(
      () => this.close(),
      () => this.close(),
    );
  }

  private consume(chunk: Buffer) {
    let start = 0;
    while (start < chunk.length) {
      const end = chunk.indexOf(10, start);
      const part = chunk.subarray(start, end < 0 ? chunk.length : end);
      this.length += part.length;
      if (this.length > maxBytes) throw Error('Agent frame too large');
      this.chunks.push(part);
      if (end < 0) return;
      const line = Buffer.concat(this.chunks, this.length).toString('utf8');
      this.chunks = [];
      this.length = 0;
      if (line.trim()) this.dispatch(JSON.parse(line));
      start = end + 1;
    }
  }

  private dispatch(frame: any) {
    const { id, method, params } = frame;
    if (typeof method === 'string') {
      if (id == null) this.onNotification(method, params);
      else
        void this.onRequest(method, params, id)
          .then(
            (result) => this.write({ id, result }),
            () => this.write({ id, error: { code: -32603, message: 'Request failed' } }),
          )
          .catch(() => this.close());
      return;
    }
    const call = this.pending.get(id);
    if (!call) return;
    if (frame.error) {
      const { message, code, data } = frame.error;
      call.reject(Object.assign(Error(message), { code, data }));
    } else call.resolve(frame.result);
  }

  private write(frame: object) {
    this.signal.throwIfAborted();
    if (this.ws) {
      const data = JSON.stringify(frame);
      if (this.ws.readyState !== WebSocket.OPEN || this.ws.bufferedAmount + Buffer.byteLength(data) > maxBytes)
        throw Error('Codex connection unavailable');
      this.ws.send(data);
      return;
    }
    const line = JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n';
    if (Buffer.byteLength(line) + this.command.stdin.writableLength > maxBytes)
      throw Error('Agent input buffer full');
    this.command.stdin.write(line);
  }

  notify(method: string, params: unknown) {
    this.write({ method, params });
  }

  async request<T>(method: string, params: unknown, signal?: AbortSignal, timeoutMs = 30000): Promise<T> {
    const deadline = AbortSignal.any([this.signal, AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]);
    deadline.throwIfAborted();
    if (this.ws?.readyState === WebSocket.CONNECTING) {
      await once(this.ws, 'open', { signal: deadline });
      deadline.throwIfAborted();
    }
    const id = ++this.nextId;
    const cancel = () => this.pending.get(id)?.reject(deadline.reason);
    deadline.addEventListener('abort', cancel, { once: true });
    try {
      return (await new Promise<unknown>((resolve, reject) => {
        this.pending.set(id, { resolve, reject });
        this.write({ id, method, params });
      })) as T;
    } finally {
      this.pending.delete(id);
      deadline.removeEventListener('abort', cancel);
    }
  }

  close() {
    if (this.signal.aborted) return;
    this.controller.abort(Error('Agent connection closed'));
    this.ws?.terminate();
    this.command.close();
  }
}
