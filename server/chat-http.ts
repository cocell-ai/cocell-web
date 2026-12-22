import type { IncomingMessage, ServerResponse } from 'node:http';
import { Problem } from './problem.ts';

// Four JPEG data URLs plus message, text attachment and JSON overhead.
export const promptBodyLimit = 8 << 20;

export function json(res: ServerResponse, data: unknown, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

export async function input(req: IncomingMessage, limit = 128 * 1024) {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const b of req) {
    if ((size += b.length) > limit) throw new Problem('请求过大');
    parts.push(b);
  }
  try {
    const body = JSON.parse(Buffer.concat(parts).toString());
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch {}
  throw new Problem('请求格式错误');
}
