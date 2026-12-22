import type { ServerResponse } from 'node:http';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { constants, createGzip, gzip } from 'node:zlib';

const zip = promisify(gzip);

export function acceptsGzip(accept?: string | null) {
  let gzipQuality: number | undefined;
  let wildcardQuality = 0;
  for (const entry of (accept ?? '').split(',')) {
    const [coding, ...parameters] = entry.trim().toLowerCase().split(';');
    const name = coding.trim();
    if (name !== 'gzip' && name !== '*') continue;
    const parameter = parameters.find((item) => /^\s*q\s*=/.test(item));
    const value = parameter?.split('=')[1]?.trim();
    const quality = value === undefined ? 1 : /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(value) ? Number(value) : 0;
    if (name === 'gzip') gzipQuality = Math.min(gzipQuality ?? 1, quality);
    else wildcardQuality = quality;
  }
  return (gzipQuality ?? wildcardQuality) > 0;
}

export async function encodedJSON(res: ServerResponse, data: unknown, accept?: string) {
  const text = JSON.stringify(data);
  res.appendHeader('Vary', 'Accept-Encoding');
  if (Buffer.byteLength(text) >= 1024 && acceptsGzip(accept)) {
    const body = await zip(text);
    if (res.destroyed) return;
    res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Content-Length', body.length);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(body);
    return;
  }
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(text);
}

export async function streamEvents(source: Readable, res: ServerResponse, signal: AbortSignal, accept?: string) {
  const compress = acceptsGzip(accept);
  res.appendHeader('Vary', 'Accept-Encoding');
  if (compress) res.setHeader('Content-Encoding', 'gzip');
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  if (compress) {
    await pipeline(source, createGzip({ flush: constants.Z_SYNC_FLUSH }), res, { signal });
  } else {
    await pipeline(source, res, { signal });
  }
}
