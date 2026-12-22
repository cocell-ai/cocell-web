import { gzipSync } from 'node:zlib';
import { acceptsGzip } from './response-encoding.ts';

const hashAsset = /^\/assets\/[\w.-]+\.(?:js|css)$/;
const cacheLimit = 256;
const compressed = new Map<string, Buffer>();

export function assetEncoding(accept: string | null | undefined, size: number) {
  if (!acceptsGzip(accept) || size <= 1024 || size > 1024 * 1024) return;
  return 'gzip' as const;
}

export function assetCacheControl(path: string) {
  return hashAsset.test(path) ? 'public, max-age=31536000, immutable' : 'no-store';
}

export function gzipCached(key: string, source: Buffer) {
  const hit = compressed.get(key);
  if (hit) {
    compressed.delete(key);
    compressed.set(key, hit);
    return hit;
  }
  const gzipped = gzipSync(source, { level: 6 });
  compressed.set(key, gzipped);
  if (compressed.size > cacheLimit) compressed.delete(compressed.keys().next().value!);
  return gzipped;
}
