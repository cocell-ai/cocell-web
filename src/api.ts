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
  if (!r.ok) throw new Error(result.error || '请求失败');
  return result;
}
