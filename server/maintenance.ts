import { openDeviceExec, type DeviceInfo } from '@cocell/cli/api';
import { WebSocketServer } from 'ws';
import type { IncomingMessage } from 'node:http';
import type { Socket } from 'node:net';
import { core } from './mode.ts';
import { deviceRooms } from './room.ts';
import { Problem } from './problem.ts';

const agent = 'cocell-manager';
const operations = new Set([
  'overview',
  'diagnostics',
  'records',
  'versions',
  'enqueue',
  'auth',
  'probe',
  'logs',
  'settings',
  'catalog',
  'export',
  'import',
  'delete',
  'files',
  'read',
  'write',
]);
async function authorize(device: string) {
  if (!device || device === 'local' || !/^[\w.-]{1,64}$/.test(device) || ['.', '..'].includes(device))
    throw new Problem('无效的设备', 400);
  const devices = await core<DeviceInfo[]>('devices');
  const target = devices.find((row) => row.id === device && !row.revokedAt);
  if (!target?.online) throw new Problem('设备已离线或令牌已撤销', 409);
  if (!target.commands?.includes(agent)) throw new Problem('请先在此设备注册 cocell-manager', 409);
}
export async function maintenance(device: string, input: Record<string, unknown>, signal: AbortSignal) {
  if (typeof input.op !== 'string' || !operations.has(input.op)) throw new Problem('未知设备操作');
  await authorize(device);
  const rooms = deviceRooms(device);
  if (
    input.op === 'enqueue' &&
    input.mode !== 'force' &&
    rooms.some(
      (r) =>
        (input.component === 'cocell' ||
          (r.agent === 'claude-code' ? 'claude' : r.agent) ===
            (input.component === 'host' ? 'claude' : input.component)) &&
        (r.pending || (input.mode === 'now' && r.busy)),
    )
  )
    throw new Problem('有待确认请求或正在执行的任务，请稍后再试', 409);
  const timeout = AbortSignal.timeout(input.op === 'probe' ? 60000 : 25000);
  const proc = openDeviceExec(device, agent, [], AbortSignal.any([signal, timeout]));
  proc.stderr.resume();
  proc.stdin.on('error', () => {});
  const read = async () => {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const b of proc.stdout) {
      if ((size += b.length) > 2 * 1024 * 1024) throw new Problem('管理器返回内容过大', 502);
      chunks.push(b);
    }
    return JSON.parse(Buffer.concat(chunks).toString());
  };
  try {
    proc.stdin.end(JSON.stringify(input) + '\n');
    const [code, data] = await Promise.all([proc.done, read()]);
    if (data.error && typeof data.error === 'string') throw new Problem(data.error.slice(0, 200), 409);
    if (code || data.result === undefined) throw Error();
    return input.op === 'overview' ? { ...data.result, rooms } : data.result;
  } catch (e) {
    if (e instanceof Problem) throw e;
    throw new Problem(
      timeout.aborted ? '设备响应超时，请检查操作记录' : '设备管理连接中断，请检查操作记录',
      503,
    );
  } finally {
    proc.close();
  }
}

const terminal = new WebSocketServer({ noServer: true, maxPayload: 65536, perMessageDeflate: false });
export async function openTerminal(
  req: IncomingMessage,
  socket: Socket,
  head: Buffer,
  device: string,
  loggedIn: () => Promise<boolean>,
) {
  if (!(await loggedIn())) throw Error();
  await authorize(device);
  if (socket.destroyed) return;
  terminal.handleUpgrade(req, socket, head, (ws) => {
    const proc = openDeviceExec(device, agent, []);
    let last = Date.now();
    const check = setInterval(async () => {
      if (Date.now() - last > 15 * 60000 || !(await loggedIn().catch(() => false))) ws.close(1008);
    }, 30000);
    proc.stdin.on('error', () => ws.close());
    proc.stderr.resume();
    proc.stdin.write('{"op":"terminal"}\n');
    proc.stdout.on('data', (data) => {
      if (ws.bufferedAmount > 1024 * 1024) return ws.close(1013);
      if (ws.readyState === ws.OPEN) ws.send(data);
    });
    ws.on('message', (data, binary) => {
      if (binary || proc.stdin.writableLength > 131072) return ws.close(1008);
      try {
        const f = JSON.parse(data.toString());
        if (typeof f.data !== 'string' && !(Number.isInteger(f.cols) && Number.isInteger(f.rows)))
          throw Error();
        proc.stdin.write(JSON.stringify({ data: f.data, cols: f.cols, rows: f.rows }) + '\n');
        last = Date.now();
      } catch {
        ws.close(1008);
      }
    });
    ws.on('error', () => ws.terminate());
    ws.once('close', () => {
      clearInterval(check);
      proc.close();
    });
    void proc.done.then(
      () => ws.close(),
      () => ws.close(1011),
    );
  });
}
