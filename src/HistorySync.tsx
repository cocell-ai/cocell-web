import { useEffect, useRef, useState } from 'react';
import type { HistoryPage, Project } from '../shared.ts';
import { api } from './api';

export function agentLabel(name: string) {
  const s = name.replace(/^shared-/, '');
  return s === 'codex-acp' ? 'Codex' : s === 'claude-agent-acp' ? 'Claude Code' : s;
}

export function HistorySync({
  projects,
  target,
  initialAgent,
  close,
}: {
  projects: Project[];
  target?: string;
  initialAgent?: string;
  close: (count?: number) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [picked, pick] = useState('');
  const project = projects.find((p) => p.target === (target || picked));
  const [tool, choose] = useState(initialAgent);
  const agent = project?.agents.find((a) => a === tool) ?? project?.agents[0];
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="history-picker"
      aria-labelledby="sync-title"
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault();
        if (!saving) close();
      }}
    >
      <h2 id="sync-title">同步历史对话</h2>
      {target ? (
        <p className="history-target">{target}</p>
      ) : (
        <select
          aria-label="选择项目"
          value={picked}
          disabled={saving}
          onChange={(e) => {
            pick(e.target.value);
            choose(undefined);
          }}
        >
          <option value="">请选择项目</option>
          {projects
            .filter((p) => p.online)
            .map((p) => (
              <option key={p.target} value={p.target}>
                {p.target}
              </option>
            ))}
        </select>
      )}
      {project?.online && agent ? (
        <>
          <div className="history-tools">
            {project.agents.map((a) => (
              <button
                key={a}
                aria-pressed={a === agent}
                disabled={saving}
                onClick={() => choose(a)}
              >
                {agentLabel(a)}
              </button>
            ))}
          </div>
          <HistoryList
            key={JSON.stringify([project.target, project.cwd, agent])}
            target={project.target}
            agent={agent}
            close={close}
            saving={saving}
            setSaving={setSaving}
          />
        </>
      ) : (
        <>
          {(target || picked) && <p className="history-target">项目离线或工具不可用</p>}
          <footer>
            <button onClick={() => close()}>取消</button>
          </footer>
        </>
      )}
    </dialog>
  );
}

function HistoryList({
  target,
  agent,
  close,
  saving,
  setSaving,
}: {
  target: string;
  agent: string;
  close: (count?: number) => void;
  saving: boolean;
  setSaving: (v: boolean) => void;
}) {
  const [rows, update] = useState<HistoryPage['sessions']>([]);
  const [pages, setPages] = useState<(string | undefined)[]>([undefined]);
  const cursor = pages.at(-1);
  const [next, setNext] = useState<string>();
  const [ids, select] = useState<string[]>([]);
  const [error, fail] = useState('');
  const [loading, setLoading] = useState(true);
  const [retry, refresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    fail('');
    update([]);
    select([]);
    setNext(undefined);
    void api<HistoryPage>(
      'history/list',
      { target, agent, cursor },
      AbortSignal.any([signal, AbortSignal.timeout(35000)]),
    )
      .then((page) => {
        if (signal.aborted) return;
        update(page.sessions);
        if (page.next && !pages.includes(page.next)) setNext(page.next);
      })
      .catch((e) => {
        if (!signal.aborted) fail(e.message);
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [target, agent, pages, cursor, retry]);
  async function submit() {
    if (!ids.length || saving) return;
    setSaving(true);
    fail('');
    try {
      const { count } = await api<{ count: number }>('history', { target, agent, cursor, ids });
      close(count);
    } catch (e) {
      fail((e as Error).message);
    } finally {
      setSaving(false);
    }
  }
  return (
    <>
      <div className="history-options">
        {loading ? (
          <p role="status">正在读取对话…</p>
        ) : !rows.length && !error ? (
          <p>本页暂无对话</p>
        ) : null}
        {rows.map((row) => (
          <label key={row.sid}>
            <input
              type="checkbox"
              disabled={saving}
              checked={ids.includes(row.sid)}
              onChange={(e) =>
                select(e.target.checked ? [...ids, row.sid] : ids.filter((id) => id !== row.sid))
              }
            />
            <span>
              {row.title || '未命名对话'}
              <small>
                {row.updated ? new Date(row.updated).toLocaleString() : row.sid}
                {row.indexed ? ' · 已同步' : ''}
              </small>
            </span>
          </label>
        ))}
      </div>
      {error && (
        <div className="history-target" role="alert">
          {error}
          <button onClick={() => refresh(retry + 1)}>重新读取</button>
        </div>
      )}
      {(pages.length > 1 || next) && (
        <div className="history-pages">
          <button
            disabled={saving || loading || pages.length === 1}
            onClick={() => setPages(pages.slice(0, -1))}
          >
            上一页
          </button>
          <small>第 {pages.length} 页 · 仅选本页</small>
          <button disabled={saving || loading || !next} onClick={() => setPages([...pages, next])}>
            下一页
          </button>
        </div>
      )}
      <footer>
        <button disabled={saving} onClick={() => close()}>
          取消
        </button>
        <button className="primary" disabled={saving || loading || !ids.length} onClick={submit}>
          {saving ? '同步中…' : `同步选中（${ids.length}）`}
        </button>
      </footer>
    </>
  );
}
