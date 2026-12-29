import type { IncomingMessage, ServerResponse } from 'node:http';
import { Problem } from './problem.ts';

// Four image data URLs plus message, text attachment and JSON overhead.
export const promptBodyLimit = 8 << 20;

export const chatActions = new Set(['new', 'draft', 'skills', 'history/list', 'open', 'options', 'queue', 'send',
  'cancel', 'answer', 'release', 'resume']);

export function addressesSession(action: string, body: { id?: unknown }) {
  return !['new', 'draft', 'history/list', 'open'].includes(action) && !(action === 'skills' && !body.id);
}

export function recentQuery(query: URLSearchParams) {
  return {
    selected: query.get('selected') || '',
    sort: query.get('sort') === 'created' ? 'created' as const : 'updated' as const,
    limit: Math.min(4096, Math.max(1, Math.trunc(Number(query.get('limit')) || 100))),
  };
}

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
