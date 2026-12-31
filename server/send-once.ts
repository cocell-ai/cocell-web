import { createHash } from 'node:crypto';
import { Problem } from './problem.ts';

// Scope receipts to one login and one Web process. Never store prompt or attachment bodies.
type Receipt = { fingerprint: string; until: number; result: Promise<unknown> };
const receipts = new Map<string, Receipt>();
export function sendOnce(
  scope: string,
  action: string,
  body: Record<string, unknown>,
  run: () => Promise<unknown>,
) {
  if (!['send', 'queue', 'new'].includes(action) || body.requestId === undefined) return run();
  if (typeof body.requestId !== 'string' || !/^[a-f0-9-]{36}$/.test(body.requestId))
    throw new Problem('请求编号无效');
  const key = scope + '/' + body.requestId;
  const fingerprint = createHash('sha256').update(action).update(JSON.stringify(body)).digest('hex');
  const now = Date.now();
  for (const [id, receipt] of receipts) if (receipt.until <= now) receipts.delete(id);
  const prior = receipts.get(key);
  if (prior) {
    if (prior.fingerprint !== fingerprint) throw new Problem('重试内容发生变化，请重新确认', 409);
    return prior.result;
  }
  if (receipts.size >= 2048) throw new Problem('发送繁忙，请稍后重试', 503);
  const receipt: Receipt = { fingerprint, until: Infinity, result: Promise.resolve().then(run) };
  receipts.set(key, receipt);
  receipt.result.then(
    () => {
      receipt.until = Date.now() + 600000;
    },
    () => receipts.delete(key),
  );
  return receipt.result;
}
