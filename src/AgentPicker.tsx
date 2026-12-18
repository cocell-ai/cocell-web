import type { ReactElement } from 'react';
import { ChevronRight, LogOut, RefreshCw, Server, Settings2 } from 'lucide-react';
import type { Project } from '../shared.ts';

export const deviceOf = (target: string) => target.split('/')[0];
export const deviceHref = (id: string) => '#agent/' + encodeURIComponent(id);
export const deviceName = (id: string) =>
  id.length <= 2 ? id.toUpperCase() : id[0].toUpperCase() + id.slice(1);

export function route(hash: string) {
  if (hash === 'devices') return { device: '', create: false, session: '', admin: false };
  const match = /^agent\/([\w.-]+)(\/new|\/admin)?$/.exec(hash);
  if (match)
    return { device: match[1], create: !!match[2], admin: match[2] === '/admin', session: '' };
  return { device: '', create: false, session: hash === 'new' ? '' : hash };
}

export function AgentPicker({
  projects,
  refreshing,
  refresh,
  logout,
  warning,
}: {
  projects: Project[];
  refreshing: boolean;
  refresh: () => void;
  logout: () => void;
  warning: string;
}) {
  const groups = new Map<string, Project[]>();
  for (const project of projects) {
    if (!project.agents.length) continue;
    const id = deviceOf(project.target);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id)!.push(project);
  }
  const online: ReactElement[] = [],
    offline: ReactElement[] = [];
  for (const [id, items] of groups) {
    const count = items.filter((p) => p.online).length;
    const title = deviceName(id);
    const visible = items.filter((p) => !p.admin && p.status !== 'archived');
    const summary = visible
      .slice(0, 3)
      .map((p) => p.target)
      .join(' · ');
    (count ? online : offline).push(
      <a key={id} href={deviceHref(id)} className="device-card">
        <span className="device-mark" aria-hidden="true">
          {title.slice(0, 2).toUpperCase()}
        </span>
        <div className="grow">
          <strong>{title}</strong>
          <small>
            {visible.length} 个项目{summary && ' · ' + summary}
            {visible.length > 3 && ' …'}
            {items.some((p) => p.status === 'archived') &&
              ' · 已归档 ' + items.filter((p) => p.status === 'archived').length}
          </small>
        </div>
        <span className="device-status">
          <span className={'dot ' + (count ? 'live' : '')} />
          {count ? '在线' : '离线'}
        </span>
        <ChevronRight />
      </a>,
    );
  }
  return (
    <section className="device-picker">
      <div className="between">
        <h1>选择 Agent</h1>
        <button onClick={refresh} disabled={refreshing}>
          <RefreshCw className={refreshing ? 'spin' : ''} />
          刷新
        </button>
      </div>
      {warning && <p role="alert">{warning}</p>}
      {online}
      {!online.length && (
        <div className="empty">
          <Server />
          暂无在线 Agent
        </div>
      )}
      {!!offline.length && (
        <details open={!online.length || undefined}>
          <summary>离线 Agent · {offline.length}</summary>
          {offline}
        </details>
      )}
      <a className="picker-manage" href="#devices">
        <Settings2 />
        设备管理
        <ChevronRight />
      </a>
      <button className="picker-logout" onClick={logout}>
        <LogOut />
        退出登录
      </button>
    </section>
  );
}
