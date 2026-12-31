import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import sharp from 'sharp';
import { imageSize } from 'image-size';
import type { Message } from '../shared.ts';
import { Problem } from './problem.ts';
import { encodedJSON } from './response-encoding.ts';

type Asset = { type: string; bytes: Buffer };
const cache = new Map<string, Asset>();
let weight = 0;
function remember(key: string, value: Asset) {
  const size = value.bytes.length;
  if (size > 24 << 20) return;
  weight -= cache.get(key)?.bytes.length ?? 0;
  cache.delete(key);
  cache.set(key, value);
  weight += size;
  while (weight > 64 << 20 || cache.size > 2048) {
    const oldest = cache.keys().next().value!;
    weight -= cache.get(oldest)!.bytes.length;
    cache.delete(oldest);
  }
}
function digest(id: string, asset: Asset) {
  return createHash('sha256')
    .update(JSON.stringify([id, asset.type]))
    .update(asset.bytes)
    .digest('hex');
}
export function summary(id: string, cursor = '') {
  const link = (value: Asset) => {
    const key = digest(id, value);
    if (value.bytes.length > 24 << 20) return;
    remember(key, value);
    return '/api/detail?' + new URLSearchParams({ id, key, ...(cursor && { cursor }) });
  };
  return (item: Message): Message => {
    if (item.kind === 'tool') {
      const t = item.tool;
      const detail = link({ type: 'application/json', bytes: Buffer.from(JSON.stringify(t)) });
      if (detail)
        return {
          kind: 'tool',
          interrupted: item.interrupted,
          detail,
          tool: { toolCallId: t.toolCallId, title: t.title?.slice(0, 96), status: t.status, kind: t.kind },
        };
    }
    if ('image' in item && item.image?.data && /^image\/(png|jpeg|gif|webp)$/i.test(item.image.mimeType)) {
      const bytes = Buffer.from(item.image.data, 'base64');
      const url = link({ type: item.image.mimeType.toLowerCase(), bytes });
      if (url) {
        let width, height;
        try {
          ({ width, height } = imageSize(bytes));
        } catch {}
        return {
          ...item,
          image: { mimeType: item.image.mimeType, data: '', url, width, height, size: bytes.length },
        };
      }
    }
    return item;
  };
}

const inflight = new Map<string, Promise<Buffer>>();
export async function thumbnail(bytes: Buffer, size: string) {
  if (!['thumb', 'large'].includes(size)) throw new Problem('图片尺寸无效');
  const key = digest(size, { type: 'image/webp', bytes });
  const cached = cache.get(key);
  if (cached) return cached.bytes;
  const pending = inflight.get(key);
  if (pending) return pending;
  if (inflight.size >= 8) throw new Problem('图片处理繁忙，请重试', 503);
  const side = size === 'thumb' ? 640 : 1600;
  const encode = (width: number, quality: number) =>
    sharp(bytes, { limitInputPixels: 48_000_000 })
      .rotate()
      .resize(width, width, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality, effort: 3 })
      .timeout({ seconds: 6 })
      .toBuffer();
  const work = encode(side, side === 640 ? 72 : 82)
    .then((out) => {
      const budget = side === 640 ? 60_000 : 300_000;
      if (out.length <= budget) return out;
      return encode(
        Math.max(side / 2, Math.round(side * Math.sqrt(budget / out.length))),
        side === 640 ? 62 : 72,
      );
    })
    .then((out) => {
      remember(key, { type: 'image/webp', bytes: out });
      return out;
    })
    .catch(() => {
      throw new Problem('无法生成预览，请查看原图', 422);
    })
    .finally(() => inflight.delete(key));
  inflight.set(key, work);
  return work;
}

export async function detail(
  req: IncomingMessage,
  res: ServerResponse,
  query: URLSearchParams,
  reload: () => Promise<void>,
) {
  const id = query.get('id')!;
  const key = query.get('key') ?? '';
  if (!/^[a-f0-9]{64}$/.test(key)) throw new Problem('无效的详情编号');
  if (query.has('size') && !['thumb', 'large'].includes(query.get('size')!))
    throw new Problem('图片尺寸无效');
  if (!cache.has(key)) await reload();
  const value = cache.get(key);
  if (!value || digest(id, value) !== key) throw new Problem('详情已变化，请刷新对话', 410);
  remember(key, value);
  const size = query.get('size');
  if (value.type === 'application/json')
    return encodedJSON(res, JSON.parse(value.bytes.toString()), req.headers['accept-encoding']);
  res.setHeader('Cache-Control', 'private, no-cache');
  res.setHeader(
    'ETag',
    '"' + key + '-' + (size === 'large' ? 'large' : size === 'thumb' ? 'thumb' : 'original') + '"',
  );
  if (req.headers['if-none-match'] === res.getHeader('ETag')) {
    res.writeHead(304);
    res.end();
    return;
  }
  const body = size ? await thumbnail(value.bytes, size) : value.bytes;
  res.writeHead(200, { 'Content-Type': size ? 'image/webp' : value.type, 'Content-Length': body.length });
  res.end(body);
}
