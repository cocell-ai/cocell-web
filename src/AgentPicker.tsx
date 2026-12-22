import { useEffect, useRef } from 'react';
import { Check, Server, X } from 'lucide-react';
import { deviceWorkspaceScope, type Project } from '../shared.ts';

export const deviceOf = (target: string) => target.split('/')[0];
export function projectName(target: string) {
  const scope = target.split('/')[1];
  return scope === deviceWorkspaceScope ? '默认工作目录' : scope;
}
export const deviceHref = (id: string) => '#agent/' + encodeURIComponent(id);
export const deviceName = (id: string) =>
  id.length <= 2 ? id.toUpperCase() : id[0].toUpperCase() + id.slice(1);

export function route(hash: string) {
  if (hash === 'devices') return { device: '', create: false, session: '' };
  const match = /^agent\/([\w.-]+)(\/new)?$/.exec(hash);
  if (match) return { device: match[1], create: !!match[2], session: '' };
  return { device: '', create: false, session: hash === 'new' ? '' : hash };
}

export function agentDevices(projects: Project[]) {
  const groups = new Map<string, boolean>();
  for (const project of projects) {
    const id = deviceOf(project.target);
    groups.set(id, !!groups.get(id) || !!(project.connected && project.agents.length));
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b));
}

export function AgentPicker({ devices, current, switching, error, select, close, inline = false }: {
  devices: ReturnType<typeof agentDevices>;
  current: string;
  switching: string;
  error: string;
  select: (id: string) => void;
  close: () => void;
  inline?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, [inline]);
  const rows = (
    <>
      {devices.map(([id, online]) => (
        <button key={id} type="button" className="agent-picker-row row"
          aria-current={id === current || undefined} disabled={!online || switching === id}
          onClick={() => select(id)}>
          <Server />
          <strong className="grow">{deviceName(id)}</strong>
          <small>{switching === id ? '正在打开…' : online ? '在线' : '离线'}</small>
          {id === current && <Check aria-label="当前 Agent" />}
        </button>
      ))}
      {!devices.length && <div className="empty">暂无 Agent</div>}
      {error && <p role="alert">{error}</p>}
    </>
  );
  if (inline)
    return <div id="agent-picker" className="agent-picker-inline" role="group" aria-label="Agent 列表">{rows}</div>;
  return (
    <dialog ref={ref} id="agent-picker" className="agent-picker" aria-labelledby="agent-picker-title"
      onCancel={(event) => { event.preventDefault(); close(); }}
      onClick={(event) => { if (event.target === event.currentTarget) close(); }}>
      <section>
        <div className="between">
          <h2 id="agent-picker-title">切换 Agent</h2>
          <button type="button" className="icon" aria-label="关闭 Agent 列表" onClick={close} autoFocus>
            <X />
          </button>
        </div>
        {rows}
      </section>
    </dialog>
  );
}
