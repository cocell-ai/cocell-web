// HTTP on a LAN may lack randomUUID even when getRandomValues is available.
export function requestUuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return Array.from(bytes, (b, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') + b.toString(16).padStart(2, '0')).join('');
}

export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export async function api<T = unknown>(
  path: string,
  data?: object,
  signal?: AbortSignal,
): Promise<T> {
  const r = await fetch('/api/' + path, {
    method: data ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
    signal: signal ?? AbortSignal.timeout(35000),
  });
  if (r.status === 401 && path !== 'login') window.dispatchEvent(new Event('signedout'));
  const result = await r.json();
  if (!r.ok) throw new ApiError(result.error || '请求失败', r.status);
  return result;
}
