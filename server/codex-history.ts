import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { Problem } from './problem.ts';

type ReadMethod = 'thread/read' | 'thread/list' | 'thread/items/list' | 'thread/turns/list';
export class CodexReadError extends Error {
  readonly code: number;
  constructor(message: string, code: number) {
    super(message);
    this.code = code;
  }
}
class Reader {
  private process = spawn(process.env.CODEX_PATH || 'codex', ['app-server', '--listen', 'stdio://'], { cwd: homedir() });
  private pending = new Map<number, { resolve: (result: unknown) => void; reject: (error: Error) => void }>();
  private sequence = 0;
  private closed = false;
  private ready: Promise<unknown>;
  constructor() {
    const stop = () => this.close();
    this.process.on('error', stop).on('exit', stop);
    this.process.stdin.on('error', stop);
    this.process.stderr.resume();
    let buffer = '';
    this.process.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      for (const part of chunk.split(/(?<=\n)/)) {
        if (buffer.length + part.length > 16 * 1024 * 1024)
          return this.close(new Problem('原生历史响应过大', 503));
        buffer += part;
        if (!part.endsWith('\n')) continue;
        if (buffer.trim()) this.receive(buffer);
        buffer = '';
      }
    }).once('end', stop).once('error', stop);
    this.ready = this.request('initialize', {
      clientInfo: { name: 'cocell-history', version: '0.1.0' },
      capabilities: { experimentalApi: true },
    }).then(() => this.process.stdin.write('{"method":"initialized"}\n'));
  }
  private receive(line: string) {
    try {
      const { id, result, error } = JSON.parse(line);
      const request = this.pending.get(id);
      if (error) request?.reject(new CodexReadError(error.message, error.code));
      else request?.resolve(result);
    } catch {
      this.close();
    }
  }
  private async request<T>(method: ReadMethod | 'initialize', params: object) {
    if (this.closed || this.pending.size >= 64) throw new Problem('Codex 历史服务暂时不可用', 503);
    const id = ++this.sequence;
    let timer: NodeJS.Timeout | undefined;
    try {
      return await new Promise<T>((resolve, reject) => {
        this.pending.set(id, { resolve: (result) => resolve(result as T), reject });
        timer = setTimeout(() => this.close(new Problem('读取 Codex 历史超时，请重试', 504)), 8000);
        this.process.stdin.write(JSON.stringify({ id, method, params }) + '\n');
      });
    } finally {
      clearTimeout(timer);
      this.pending.delete(id);
    }
  }
  async read<T>(method: ReadMethod, params: object) {
    await this.ready;
    return this.request<T>(method, params);
  }
  close(error = new Problem('Codex 历史服务暂时不可用', 503)) {
    if (this.closed) return;
    this.closed = true;
    if (reader === this) reader = undefined;
    this.process.kill();
    for (const request of this.pending.values()) request.reject(error);
  }
}
let reader: Reader | undefined;
export function codexRead<T>(method: ReadMethod, params: object) {
  return (reader ??= new Reader()).read<T>(method, params);
}
export function closeHistoryReader() {
  reader?.close();
}
