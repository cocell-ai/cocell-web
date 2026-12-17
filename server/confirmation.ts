import { bindingFor } from './cellbox.ts';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { execFile } from 'node:child_process';
import { commandTarget, entry, env, cli, projects, recent } from './catalog.ts';
import { active, Problem } from './room.ts';

function signature(action: string, value: string) {
  return createHmac('sha256', process.env.COCELL_WEB_TOKEN!)
    .update('project/' + action + '/' + value)
    .digest('hex');
}

export async function confirmation(id: string, ticket: string, apply: boolean) {
  const match =
    typeof ticket === 'string' &&
    /^([\w.-]+)\/([a-z0-9](?:[a-z0-9-]{0,42}[a-z0-9])?)\/(\d{13})\/([a-f0-9]{64})$/.exec(ticket);
  const source = typeof id === 'string' && entry(id);
  if (!match || !source || source.target.split('/')[0] !== match[1])
    throw new Problem('链接不属于当前 Agent');
  const [, device, name, expiry, mac] = match;
  const target = device + '/' + name;
  const value = target + '/' + expiry;
  if (
    !timingSafeEqual(Buffer.from(signature('preview', value)), Buffer.from(mac)) ||
    Number(expiry) < Date.now()
  )
    throw new Problem('预览已失效，请重新调用管理 Skill');
  const manager = commandTarget('cocell-confirm');
  if (!manager) throw new Problem('管理机未连接');
  const all = projects();
  const existing = all.find((p) => p.target === target);
  if (existing) return { target, existing: true, online: existing.online };
  if (!all.some((p) => p.target === source.target && p.online)) throw new Problem('当前设备已离线');
  if (!apply) return { target, remote: !!bindingFor(source.target) };
  const { rows, more } = recent(5000);
  if (
    more ||
    rows.some((s) => {
      const r = active(s.id);
      return r?.busy || r?.pending.size;
    })
  )
    throw new Problem('请等所有会话空闲后再确认');
  // The agent only has the preview signature. Deliver the approval directly to the manager.
  await new Promise<void>((resolve, reject) => {
    const child = execFile(
      cli,
      ['exec', manager, '--', 'cocell-confirm'],
      { env, timeout: 12000, maxBuffer: 1024 },
      (err, out) => {
        if (err || out.trim() !== 'accepted')
          return reject(new Problem('未确认提交结果，请先查询项目状态'));
        resolve();
      },
    );
    child.stdin?.on('error', () => {});
    child.stdin?.end(value + '/' + signature('apply', value));
  });
  return { target, accepted: true };
}
