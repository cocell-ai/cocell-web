import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Copy,
  KeyRound,
  Plus,
  RefreshCw,
  ShieldCheck,
  MoreHorizontal,
} from 'lucide-react';
import { api } from './api';
import type { Project } from '../shared.ts';
import './devices.css';
import { Batch, ConfirmJob, Maintenance, Summary, useOverview } from './Maintenance';
import type { Component, Action as MaintenanceAction } from './maintenance';

declare const __WEB_VERSION__: string | null;
const webVersionLabel = __WEB_VERSION__?.replace(/^([a-f0-9]{7})[a-f0-9]{33}$/, '$1');

type Device = {
  id: string;
  role: 'normal' | 'admin';
  online: boolean;
  commands?: string[];
  lastSeenAt: string | null;
  revokedAt: string | null;
};
type Action = 'create' | 'rotate' | 'revoke' | 'update';
type Edit = { action: Action; device?: Device };
type Pairing = { id: string; name: string; approved: boolean; claimed: boolean };

export function DevicePairing({ code }: { code: string }) {
  const [pairing, setPairing] = useState<Pairing>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!/^[a-f0-9]{8}$/.test(code)) {
      setError('确认码无效');
      return;
    }
    const controller = new AbortController();
    void api<Pairing>('device-pairing?code=' + code, undefined, controller.signal)
      .then(setPairing)
      .catch((failure: Error) => { if (!controller.signal.aborted) setError(failure.message); });
    return () => controller.abort();
  }, [code]);

  async function approve(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !pairing || pairing.approved) return;
    setBusy(true);
    setError('');
    try {
      setPairing(await api<Pairing>('device-pairing', { code }));
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login">
      <form onSubmit={approve}>
        <h1>连接设备</h1>
        {pairing ? (
          <>
            <p>设备：<strong>{pairing.name}</strong>（{pairing.id}）</p>
            <p>确认码：<strong>{code.toUpperCase()}</strong></p>
            {pairing.approved
              ? <p role="status">{pairing.claimed ? '设备已注册。' : '已批准，请回到设备终端完成连接。'}</p>
              : <>
                  <p>确认设备终端显示相同的确认码。</p>
                  <button className="primary" disabled={busy}>允许接入</button>
                </>}
          </>
        ) : !error && <p role="status">正在查询配对申请…</p>}
        {error && <p role="alert">{error}</p>}
        <a href="/#devices">返回设备列表</a>
      </form>
    </main>
  );
}

export function Devices({ projects, refresh }: { projects: Project[]; refresh: () => void }) {
  const [items, setItems] = useState<Device[]>();
  const [edit, setEdit] = useState<Edit>();
  const targets = (items ?? []).filter(d => d.online && !d.revokedAt && d.commands?.includes('cocell-manager')).map(d => d.id);
  const overview = useOverview(targets.join('/'));
  const [job, setJob] = useState<{devices: string[]; component: Component; action: MaintenanceAction}>();
  const [expanded, setExpanded] = useState('');
  const [receipt, setReceipt] = useState<{ id: string; token: string }>();
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const secret = useRef<HTMLTextAreaElement>(null);
  const generation = useRef(0);
  async function list() {
    const n = ++generation.current;
    setLoading(true);
    setError('');
    try {
      const rows = await api<Device[]>('devices');
      if (n === generation.current) setItems(rows);
    } catch (e) {
      if (n === generation.current) setError((e as Error).message);
    } finally {
      if (n === generation.current) setLoading(false);
    }
  }
  useEffect(() => {
    void list();
  }, []);
  useEffect(() => {
    if (edit || receipt) dialog.current?.showModal();
    else dialog.current?.close();
  }, [edit, receipt]);
  function close() {
    if (busy) return;
    setReceipt(undefined);
    setCopied(false);
    setEdit(undefined);
    setError('');
  }
  const current = edit?.device;
  const role = current?.role === 'admin' ? 'normal' : 'admin';
  const label =
    edit?.action === 'create'
      ? '创建设备'
      : edit?.action === 'revoke'
        ? '撤销令牌'
        : edit?.action === 'rotate'
          ? current?.revokedAt
            ? '重新签发'
            : '轮换令牌'
          : role === 'admin'
            ? '设为管理员'
            : '改为普通设备';
  async function submit(form: HTMLFormElement) {
    if (!edit || busy) return;
    const data = new FormData(form);
    const id = current?.id || String(data.get('name')).trim();
    setBusy(true);
    setError('');
    try {
      const result = await api<{ token?: string }>('device', {
        id,
        action: edit.action,
        role: current ? role : data.get('role'),
      });
      if (result.token) setReceipt({ id, token: result.token });
      setEdit(undefined);
      setExpanded('');
      void list();
      refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="devices">
      <div className="between">
        <a href="#">
          <ArrowLeft />
          选择 Agent
        </a>
        <button
          aria-label="刷新设备"
          disabled={loading || busy}
          onClick={() => {
            void list();
            overview.refresh();
            refresh();
          }}
        >
          <RefreshCw className={loading ? 'spin' : ''} />
        </button>
      </div>
      <div className="between">
        <div>
          <h1>设备管理</h1>
          {webVersionLabel && <small className="device-meta" title={__WEB_VERSION__!}>Web · {webVersionLabel}</small>}
        </div>
        <button
          className="primary"
          onClick={() => {
            setError('');
            setEdit({ action: 'create' });
          }}
        >
          <Plus />
          创建设备
        </button>
      </div>
      <p className="device-note">普通设备只管理自己的项目。管理员可管理所有设备、项目和令牌。</p>
      {error && !edit && <p role="alert">{error}</p>}
      {!items && loading && <p role="status">加载中…</p>}
      {items?.length === 0 && <div className="empty">还没有设备</div>}
      <Batch devices={targets} info={overview.info} open={setJob} />
      {job && <ConfirmJob request={job} info={overview.info} close={() => setJob(undefined)} refresh={overview.refresh}/>}
      {items?.map((d) => {
        const open = expanded === d.id;
        const count = projects.filter((p) => p.target.split('/')[0] === d.id).length;
        const admin = d.role === 'admin';
        return (
          <div className="device-record" key={d.id}>
            <button
              className="device-toggle"
              aria-label={'管理 ' + d.id}
              aria-expanded={open}
              onClick={() => setExpanded(open ? '' : d.id)}
            >
              <span className="device-mark">{d.id.slice(0, 2).toUpperCase()}</span>
              <span className="grow">
                <strong>{d.id}</strong>
                <span className="device-meta">
                  {admin && <ShieldCheck />}
                  {admin ? '管理员' : '普通设备'} · {count} 个项目
                </span>
                {overview.info[d.id] && !overview.error[d.id] && <Summary data={overview.info[d.id]} />}
              </span>
              <span className="device-status">
                <span className={'dot ' + (d.online && !d.revokedAt ? 'live' : '')} />
                {d.revokedAt ? '已撤销' : d.online ? '在线' : '离线'}
              </span>
              <MoreHorizontal />
            </button>
            {open && d.online && !d.revokedAt && (
              !targets.includes(d.id) ? <p className="manager-note">请在设备上执行 <code>cocell update</code> 和 <code>cocell restart</code>。若曾关闭设备管理，重启前先执行 <code>cocell manager enable</code>。</p> :
              overview.error[d.id] ? <p role="alert" className="manager-note">{overview.error[d.id]}</p> :
              overview.info[d.id] ? <Maintenance device={d.id} info={overview.info[d.id]} targets={targets} open={setJob} refresh={overview.refresh}/> :
              <p role="status" className="manager-note">读取设备信息…</p>
            )}
            {open && (
              <div className="device-options">
                <small>
                  {d.lastSeenAt
                    ? '最近在线 ' + new Date(d.lastSeenAt).toLocaleString()
                    : '尚未连接'}
                </small>
                <div>
                  <button onClick={() => setEdit({ device: d, action: 'update' })}>
                    {admin ? '改为普通设备' : '设为管理员'}
                  </button>
                  <button onClick={() => setEdit({ device: d, action: 'rotate' })}>
                    {d.revokedAt ? '重新签发' : '轮换令牌'}
                  </button>
                  {!d.revokedAt && (
                    <button
                      className="danger"
                      onClick={() => setEdit({ device: d, action: 'revoke' })}
                    >
                      撤销令牌
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        );
      })}
      <dialog
        ref={dialog}
        aria-labelledby="device-heading"
        onCancel={(e) => {
          e.preventDefault();
          if (!receipt) close();
        }}
      >
        {receipt ? (
          <div>
            <h2 id="device-heading">
              <KeyRound />
              保存设备令牌
            </h2>
            <p>这是 {receipt.id} 的唯一一次明文展示。请先保存，再关闭窗口。</p>
            <textarea
              aria-label="设备令牌"
              readOnly
              ref={secret}
              onFocus={(e) => e.target.select()}
              value={receipt.token}
            />
            <button
              className="copy-key"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(receipt.token);
                  setCopied(true);
                } catch {
                  secret.current?.focus();
                  secret.current?.select();
                }
              }}
            >
              {copied ? <Check /> : <Copy />}
              {copied ? '已复制' : '复制令牌'}
            </button>
            <p>在目标设备运行以下命令，按提示输入令牌。</p>
            <code>cocell connector --server &lt;Server URL&gt; --token -{location.protocol === 'http:' && ' --insecure'}</code>
            <div className="dialog-actions">
              <button className="primary" onClick={close}>
                已保存，关闭
              </button>
            </div>
          </div>
        ) : (
          edit && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void submit(e.currentTarget);
              }}
            >
              <h2 id="device-heading">{label}</h2>
              {current ? (
                <>
                  <strong>{current.id}</strong>
                  <p>
                    {edit.action === 'update'
                      ? role === 'admin'
                        ? '该设备及继承它凭证的进程将能访问其他设备、执行命令和签发令牌。'
                        : '该设备将失去跨设备管理和令牌签发权限。'
                      : edit.action === 'revoke'
                        ? '当前令牌会立即失效，设备连接将断开。保留项目及其数据。'
                        : current.revokedAt
                          ? '将恢复此设备的访问权限并生成新令牌。'
                          : '旧令牌将立即失效，设备需使用新令牌重新连接。'}
                  </p>
                </>
              ) : (
                <>
                  <label>
                    设备名称
                    <input
                      name="name"
                      required
                      autoComplete="off"
                      maxLength={64}
                      placeholder="例如 laptop"
                    />
                  </label>
                  <label>
                    权限
                    <select name="role">
                      <option value="normal">普通设备 · 仅自身项目</option>
                      <option value="admin">管理员 · 所有设备和令牌</option>
                    </select>
                  </label>
                </>
              )}
              {error && <p role="alert">{error}</p>}
              <div className="dialog-actions">
                <button type="button" disabled={busy} onClick={close}>
                  取消
                </button>
                <button
                  className={edit.action === 'revoke' ? 'destructive' : 'primary'}
                  disabled={busy}
                >
                  {busy ? '处理中…' : label}
                </button>
              </div>
            </form>
          )
        )}
      </dialog>
    </section>
  );
}

export function NewProject({
  device,
  submit,
}: {
  device: string;
  submit: (name: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!open)
    return (
      <button className="project-create" onClick={() => setOpen(true)}>
        <Plus />
        新建项目
      </button>
    );
  return (
    <form
      className="project-create-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        const name = String(new FormData(e.currentTarget).get('name')).trim();
        setBusy(true);
        setError('');
        try {
          await submit(name);
          setOpen(false);
        } catch (error) {
          setError((error as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <label>
        在 {device} 创建空项目
        <input
          name="name"
          autoFocus
          autoComplete="off"
          placeholder="项目名，例如 demo"
          maxLength={44}
          pattern="[a-z0-9]([a-z0-9\-]*[a-z0-9])?"
          title="使用小写字母、数字和短横线，首尾不能是短横线"
          required
        />
      </label>
      {error && <p role="alert">{error}</p>}
      <div className="dialog-actions">
        <button disabled={busy} type="button" onClick={() => { setOpen(false); setError(''); }}>
          取消
        </button>
        <button className="primary" disabled={busy}>
          {busy ? '正在创建' : '创建项目'}
        </button>
      </div>
    </form>
  );
}
