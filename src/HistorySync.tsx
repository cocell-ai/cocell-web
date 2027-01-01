import { useEffect, useRef, useState } from 'react';
import type { HistoryPage, Project } from '../shared.ts';
import { api } from './api';
import { deviceOf, projectName } from './AgentPicker';

export function agentLabel(name: string) {
  if (name === 'gemini') return 'Gemini';
  return name === 'codex' ? 'Codex' : name === 'claude-code' ? 'Claude Code' : name;
}

export function HistorySync({
  projects,
  target,
  initialAgent,
  close,
  open,
}: {
  projects: Project[];
  target?: string;
  initialAgent?: string;
  close: () => void;
  open: (target: string, agent: string, sid: string) => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [picked, pick] = useState('');
  const project = projects.find((p) => p.target === (target || picked));
  const targetLabel = (value: string) => deviceOf(value) + '/' + projectName(value);
  const [tool, choose] = useState(initialAgent);
  const agents = project?.agents ?? [];
  const agent = agents.find((a) => a === tool) ?? agents[0];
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
      <h2 id="sync-title">导入原生对话</h2>
      {target ? (
        <p className="history-target">{targetLabel(target)}</p>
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
                {targetLabel(p.target)}
              </option>
            ))}
        </select>
      )}
      {project?.online && agent ? (
        <>
          <div className="history-tools">
            {agents.map((a) => (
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
            open={open}
            saving={saving}
            setSaving={setSaving}
          />
        </>
      ) : (
        <>
          {(target || picked) && <p className="history-target">{project?.online ? '当前工具不支持导入原生对话' : '项目离线或工具不可用'}</p>}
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
  open,
  saving,
  setSaving,
}: {
  target: string;
  agent: string;
  close: () => void;
  open: (target: string, agent: string, sid: string) => Promise<void>;
  saving: boolean;
  setSaving: (v: boolean) => void;
}) {
  const [rows, update] = useState<HistoryPage['sessions']>([]);
  const [pages, setPages] = useState<(string | undefined)[]>([undefined]);
  const cursor = pages.at(-1);
  const [next, setNext] = useState<string>();
  const [error, fail] = useState('');
  const [loading, setLoading] = useState(true);
  const [requested, request] = useState(agent !== 'gemini');
  const [retry, refresh] = useState(0);
  useEffect(() => {
    if (!requested) return;
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    fail('');
    update([]);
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
  }, [target, agent, pages, cursor, retry, requested]);
  if (!requested) return (
    <>
      <p className="history-target">读取列表和导入时，Gemini CLI 可能调用模型生成摘要并写回历史。</p>
      <footer>
        <button onClick={close}>取消</button>
        <button className="primary" onClick={() => request(true)}>读取 Gemini 对话</button>
      </footer>
    </>
  );
  async function submit(id: string) {
    if (saving) return;
    setSaving(true);
    fail('');
    try {
      await open(target, agent, id);
      close();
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
          <button className="row" type="button" key={row.id} disabled={saving} onClick={() => void submit(row.id)}>
            <span>
              {row.title || '未命名对话'}
              {row.timeLabel ? <small>{row.timeLabel} · {row.id.slice(0, 8)}</small> : row.updated > 0 && <small>{new Date(row.updated).toLocaleString()}</small>}
            </span>
          </button>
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
          <small>第 {pages.length} 页</small>
          <button disabled={saving || loading || !next} onClick={() => setPages([...pages, next])}>
            下一页
          </button>
        </div>
      )}
      <footer>
        <button disabled={saving} onClick={() => close()}>
          关闭
        </button>
        {saving && <small role="status">正在打开…</small>}
      </footer>
    </>
  );
}
