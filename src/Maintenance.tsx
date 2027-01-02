import { useEffect, useState, useRef, lazy, Suspense } from 'react';
import { requestUuid } from './api';
import { RefreshCw, Clock3, Cpu, CircleCheck, ChevronRight, ArrowUpCircle } from 'lucide-react';
import {
  actions,
  journal,
  components,
  manage,
  names,
  overview,
  pool,
  short,
  bytes,
  percent,
  strategies,
  type Job,
  type Action,
  type Component,
  type Overview,
  type App,
} from './maintenance';
import { api } from './api';
import { DeviceContent } from './DeviceContent';
import './maintenance.css';

const Tools = lazy(() => import('./DeviceTools'));
type Request = { devices: string[]; component: Component; action: Action };
type Info = Record<string, Overview>;
type Versions = Partial<Record<Component, string | null>>;
const stateName: Record<string, string> = {
  active: '运行中',
  inactive: '已停止',
  missing: '服务未安装',
  failed: '启动失败',
  activating: '启动中',
  unknown: '状态未知',
};
const note = (e: unknown) => (e instanceof Error ? e.message : '操作失败');

export function useOverview(devices: string) {
  const [info, setInfo] = useState<Info>({});
  const [error, setError] = useState<Record<string, string>>({});
  const [revision, refresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    const list = devices.split('/').filter(Boolean);
    setError({});
    setInfo((old) => Object.fromEntries(Object.entries(old).filter(([id]) => list.includes(id))));
    void pool(list, async (id) => {
      if (signal.aborted) return;
      try {
        const data = await overview(id, signal);
        if (!signal.aborted) setInfo((old) => ({ ...old, [id]: data }));
      } catch (e) {
        if (!signal.aborted) setError((old) => ({ ...old, [id]: note(e) }));
      }
    });
    return () => controller.abort();
  }, [devices, revision]);
  return { info, error, refresh: () => refresh((n) => n + 1) };
}

export function Summary({ data }: { data: Overview }) {
  const disk = data.disks[0];
  return (
    <span className="device-meta usage">
      {data.os} · CPU {data.usage ?? '—'}% · 内存 {percent(data.memory, data.free)}%
      {disk ? ' · 磁盘 ' + percent(disk.total, disk.free) + '%' : ''}
    </span>
  );
}
export function Batch({
  devices,
  open,
  info,
}: {
  devices: string[];
  info: Info;
  open: (r: Request) => void;
}) {
  const [checked, set] = useState<string[]>([]);
  const [component, choose] = useState<Component>('cocell');
  const selected = devices.filter((id) => checked.includes(id));
  const [checking, setChecking] = useState(false);
  const [matrix, setMatrix] = useState<Record<string, Versions>>({});
  async function compare() {
    setChecking(true);
    await pool(selected, async (device) => {
      const versions = await manage<Versions>(device, 'versions').catch(() => ({}));
      setMatrix((m) => ({ ...m, [device]: versions }));
    });
    setChecking(false);
  }
  if (devices.length < 2) return null;
  return (
    <details className="maint batch">
      <summary>
        批量维护{' '}
        <small>
          {selected.length} / {devices.length}
        </small>
      </summary>
      <div className="m-row">
        <button onClick={() => set(selected.length === devices.length ? [] : devices)}>
          {selected.length === devices.length ? '清空' : '全选'}
        </button>
        {devices.map((id) => (
          <label key={id}>
            <input
              type="checkbox"
              checked={selected.includes(id)}
              onChange={(e) => set(e.target.checked ? [...selected, id] : selected.filter((d) => d !== id))}
            />
            {id}
          </label>
        ))}
      </div>
      <div className="m-row">
        <select
          aria-label="批量维护组件"
          value={component}
          onChange={(e) => choose(e.target.value as Component)}
        >
          {components.map((c) => (
            <option key={c} value={c}>
              {names[c]}
            </option>
          ))}
        </select>
        <button disabled={checking || !selected.length} onClick={() => void compare()}>
          {checking ? '查询中…' : '检查更新'}
        </button>
        {(['update', 'install', 'restart', 'rollback'] as const).map((action) =>
          (action === 'install' && component === 'cocell') ||
          (action === 'restart' && component === 'gemini') ? null : (
            <button
              key={action}
              disabled={!selected.length || (component === 'gemini' &&
                selected.some(d => !info[d]?.apps.some(app => app.id === 'gemini')))}
              onClick={() => open({ component, action, devices: selected })}
            >
              {actions[action]}
            </button>
          ),
        )}
      </div>
      {selected.map((id) => {
        const current = info[id]?.apps.find((a) => a.id === component)?.version;
        const available = matrix[id]?.[component];
        return (
          <div className="compare" key={id}>
            <b>{id}</b>
            <span>{info[id] ? short(current) : '读取中'}</span>
            <small>
              {!matrix[id]
                ? ''
                : !available
                  ? '查询失败'
                  : current === available
                    ? '已是最新'
                    : '可用 ' + short(available)}
            </small>
          </div>
        );
      })}
    </details>
  );
}
const jobLabels: Record<string, string> = {
  waiting: '等待空闲',
  queued: '已排队',
  running: '执行中',
  success: '完成',
  failed: '失败',
  unknown: '待核实',
};
const running = (j: Job) => ['queued', 'running', 'waiting'].includes(j.status);
function JobRow({ job }: { job: Job }) {
  return (
    <div className="job-row">
      <strong>
        {names[job.component]} · {journal[job.action]} {job.version && short(job.version)}
      </strong>
      <span className={job.status === 'failed' ? 'danger' : 'result'}>{jobLabels[job.status]}</span>
      <small>
        {new Date(job.started).toLocaleString()} · {Math.round((job.updated - job.started) / 1000)} 秒
      </small>
      <span>{job.message}</span>
    </div>
  );
}
export function ConfirmJob({
  request,
  info,
  close,
  refresh,
}: {
  request: Request;
  info: Info;
  close: () => void;
  refresh: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const { devices, component, action } = request;
  const [mode, setMode] = useState('idle');
  const [version, setVersion] = useState('');
  const [results, setResults] = useState<Record<string, Job | string>>({});
  const [started, start] = useState(false);
  const [busy, setBusy] = useState(false);
  const [ids] = useState(() => new Map(devices.map((d) => [d, requestUuid()])));
  const mutable = ['install', 'update'].includes(action);
  const accounts = Object.entries(info)
    .map(([d, item]) => ({ d, v: item.apps.find((x) => x.id === component)?.version }))
    .filter((x) => x.v && x.v !== 'external' && !x.v.includes('local'));
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  useEffect(() => {
    if (!started) return;
    let dead = false;
    const active = devices.filter((d) => {
      const r = results[d];
      return typeof r === 'object' && running(r);
    });
    if (!active.length) return;
    const timer = setTimeout(async () => {
      if (document.hidden) {
        if(!dead)setResults(prev=>({...prev}));
        return;
      }
      const updates: Record<string, Job> = {};
      await pool(active, async (d) => {
        try {
          const row = (await manage<Job[]>(d, 'records')).find((j) => j.id === ids.get(d));
          if (row) updates[d] = row;
        } catch {
          /* A Connector restart can interrupt polling. Read the same job after reconnect. */
        }
      });
      if (!dead) {
        setResults((prev) => ({ ...prev, ...updates }));
        if (Object.values(updates).some((j) => !running(j))) refresh();
      }
    }, 3000);
    return () => {
      dead = true;
      clearTimeout(timer);
    };
  }, [started, results]);
  async function submit() {
    setBusy(true);
    start(true);
    await pool(devices, async (device) => {
      const id = ids.get(device);
      try {
        const row = await manage<Job>(device, 'enqueue', {
          id,
          component,
          action,
          mode,
          version: version.trim() || undefined,
        });
        setResults((old) => ({ ...old, [device]: row }));
      } catch (e) {
        setResults((old) => ({ ...old, [device]: note(e) }));
      }
    });
    setBusy(false);
    refresh();
  }
  return (
    <dialog
      className="maint confirm-job"
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <h2>
        {actions[action]} {names[component]}
      </h2>
      {!started ? (
        <>
          <p>{devices.join('、')}</p>
          {mutable && (
            <>
              <label>
                目标版本
                <input
                  value={version}
                  onChange={(e) => setVersion(e.target.value)}
                  placeholder={
                    ['host', 'cocell'].includes(component)
                      ? '留空使用最新版本，或填完整发布 SHA'
                      : '留空使用最新版本，或填 x.y.z'
                  }
                />
              </label>
              {accounts.length > 0 && (
                <div className="m-row">
                  <small>对齐版本</small>
                  {accounts.map(({ d, v }) => (
                    <button key={d} onClick={() => setVersion(v!)}>
                      {d} · {short(v)}
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
          {['automatic', 'manual'].includes(action) ? (
            <p>按设备本地时间，每天凌晨 3 点至 3 点半检查正式版本，等待会话空闲再升级。</p>
          ) : (
            <label>
              执行策略
              <select value={mode} onChange={(e) => setMode(e.target.value)}>
                {Object.entries(strategies).map(([v, label]) => (
                  <option key={v} value={v}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <p className={mode === 'force' ? 'danger' : ''}>
            {mode === 'force'
              ? '会跳过空闲检查，可能终止当前任务。'
              : '检查设备上的生成和审批状态。更新服务时可能短暂断连，任务会在设备上继续。'}
          </p>
          {action === 'remove' && (
            <p className="danger">将停止服务并移除管理器安装的入口，保留配置和历史。</p>
          )}
        </>
      ) : (
        devices.map((d) => (
          <div key={d}>
            <b>{d}</b>
            {typeof results[d] === 'string' ? (
              <p role="alert">{String(results[d])}</p>
            ) : results[d] ? (
              <JobRow job={results[d] as Job} />
            ) : (
              <p>正在提交…</p>
            )}
          </div>
        ))
      )}
      <div className="dialog-actions">
        <button disabled={busy} onClick={close}>
          {started ? '关闭' : '取消'}
        </button>
        {!started && (
          <button className="primary" onClick={() => void submit()}>
            确认{actions[action]} · {devices.length} 台
          </button>
        )}
      </div>
    </dialog>
  );
}

function Metrics({ d, device }: { d: Overview; device: string }) {
  const metrics = [
    ['CPU', d.usage],
    ['内存', percent(d.memory, d.free)],
    ...(d.swap ? [['Swap', percent(d.swap, d.swapFree)]] : []),
    ...d.disks.map((x) => [x.path, percent(x.total, x.free)]),
  ];
  return (
    <>
      <div className="sys-head">
        <Cpu />
        <div>
          <b>
            {d.user}@{d.hostname}
          </b>
          <small>
            {d.environment} · {d.os} · {d.arch}
          </small>
        </div>
      </div>
      <div className="meters">
        {metrics.map(([key, val], i) => (
          <div key={i}>
            <span>{key}</span>
            <meter min={0} max={100} high={85} optimum={20} value={Number(val)} />
            <b>{val ?? '—'}%</b>
          </div>
        ))}
      </div>
      <dl>
        <dt>处理器</dt>
        <dd>
          {d.cpu} · {d.cores} 核
        </dd>
        <dt>负载</dt>
        <dd>{d.load.map((n) => n.toFixed(2)).join(' / ')}</dd>
        <dt>可用内存</dt>
        <dd>
          {bytes(d.free)} / {bytes(d.memory)}
        </dd>
        {d.disks.map((x) => (
          <div key={x.path}>
            <dt>{x.path}</dt>
            <dd>
              可用 {bytes(x.free)} / {bytes(x.total)}
            </dd>
          </div>
        ))}
        {d.gpu && (
          <>
            <dt>GPU</dt>
            <dd>{d.gpu}</dd>
          </>
        )}
        <dt>网络</dt>
        <dd>
          {d.ip.join(' · ') || '—'} · {d.proxy ? '已配置代理' : '未检测到代理'}
        </dd>
        <dt>内核</dt>
        <dd>{d.kernel}</dd>
        <dt>运行时间</dt>
        <dd>
          {Math.floor(d.uptime / 3600)} 小时 {Math.floor(d.uptime / 60) % 60} 分钟
        </dd>
        <dt>管理器</dt>
        <dd>
          v{d.manager} · 本次采集 {d.latency} ms
        </dd>
      </dl>
      <Diagnostics device={device} />
    </>
  );
}
function Records({ device }: { device: string }) {
  const [list, set] = useState<Job[]>();
  const [error, warn] = useState('');
  const [n, refresh] = useState(0);
  useEffect(() => {
    let dead = false;
    let timer: number;
    const load = async () => {
      try {
        if (document.hidden) {timer=window.setTimeout(load,10000);return;}
        const rows = await manage<Job[]>(device, 'records');
        if (dead) return;
        set(rows);
        warn('');
        if (rows.some(running)) timer = window.setTimeout(load, 5000);
      } catch (e) {
        if (!dead) {
          warn(note(e));
          timer = window.setTimeout(load, 10000);
        }
      }
    };
    void load();
    return () => {
      dead = true;
      clearTimeout(timer);
    };
  }, [n, device]);
  return (
    <>
      <button onClick={() => refresh(n + 1)}>
        <RefreshCw />
        刷新操作记录
      </button>
      {error && <p role="alert">{error}</p>}
      {list?.map((job) => (
        <JobRow key={job.id} job={job} />
      ))}
      {!list?.length && !error && <p>{list ? '暂无维护记录' : '正在读取…'}</p>}
    </>
  );
}

function Software({
  device,
  app,
  open,
  latest,
}: {
  device: string;
  app: App;
  open: (r: Request) => void;
  latest?: string | null;
}) {
  const [msg, show] = useState('');
  const [busy, set] = useState(false);
  const id = app.id;
  const service = app.service;
  const hasService = id !== 'claude' && id !== 'gemini';
  const externalGemini = id === 'gemini' && !app.managed;
  const operations: Action[] = app.version && !externalGemini ? ['update'] : ['install'];
  if (app.previous) operations.push('rollback');
  if (hasService)
    operations.push(
      ...(service.state === 'active' ? (['restart', 'stop'] as const) : (['start'] as const)),
      service.enabled ? 'disable' : 'enable',
    );
  if (app.version && !externalGemini) operations.push(app.automatic ? 'manual' : 'automatic');
  if (app.version && !externalGemini && id !== 'cocell') operations.push('remove');
  async function check(op: string) {
    if (op === 'probe' && !confirm('将发送一条最小测试消息，可能产生模型费用。继续？')) return;
    set(true);
    show('');
    try {
      if (op === 'logs') {
        const logs = await manage<{ at: number; message: string }[]>(device, op, { component: id });
        show(
          logs.map((x) => new Date(x.at).toLocaleTimeString() + ' ' + x.message).join('\n') || '暂无服务日志',
        );
      } else show((await manage<{ message: string }>(device, op, { component: id })).message);
    } catch (e) {
      show(note(e));
    } finally {
      set(false);
    }
  }
  return (
    <details className="software">
      <summary>
        <ChevronRight />
        <strong>{names[id]}</strong>
        <span title={app.version}>{short(app.version)}</span>
        {latest && latest !== app.version ? <ArrowUpCircle /> : latest ? <CircleCheck /> : null}
      </summary>
      <div className="m-caption">
        {hasService && (
          <>
            {stateName[service.state] ?? service.state}
            {service.pid ? ' · PID ' + service.pid + ' · ' + bytes(service.memory) : ''} ·{' '}
            {service.enabled ? '开机自启' : '未自启'}
          </>
        )}
        {externalGemini && app.version && (
          <div>检测到本机安装。若未显示 Gemini，请在设备上执行 cocell manager enable 并重启 Connector。需保留文件或终端权限时请带上原有参数。</div>
        )}
        {id === 'gemini' && (
          <div>按需启动。首次安装或卸载后，请在空闲时重启 CoCell。请在设备终端运行 gemini 登录。</div>
        )}
        {latest !== undefined && <div>最新版本 {latest ? short(latest) : '查询失败'}</div>}
        {app.previous && <div>可回退至 {short(app.previous)}</div>}
      </div>
      <div className="m-row">
        {operations
          .filter((a) => !(id === 'cocell' && ['install', 'stop', 'disable'].includes(a)))
          .map((a) => (
            <button
              key={a}
              className={a === 'remove' ? 'danger' : ''}
              onClick={() => open({ devices: [device], component: id, action: a })}
            >
              {actions[a]}
            </button>
          ))}
        {['codex', 'claude'].includes(id) && (
          <button disabled={busy} onClick={() => void check('auth')}>登录状态</button>
        )}
        {['codex', 'claude', 'gemini'].includes(id) && (
          <button disabled={busy} onClick={() => void check('probe')}>测试模型</button>
        )}
        {hasService && (
          <button disabled={busy} onClick={() => void check('logs')}>
            服务日志
          </button>
        )}
      </div>
      {busy ? <small>正在检查…</small> : msg ? <pre>{msg}</pre> : null}
    </details>
  );
}

export function Maintenance({
  device,
  info,
  targets,
  open,
  refresh,
}: {
  device: string;
  info: Overview;
  targets: string[];
  open: (r: Request) => void;
  refresh: () => void;
}) {
  const [tab, setTab] = useState('概览');
  const [versions, setVersions] = useState<Versions>({});
  const [error, warn] = useState('');
  const [busy, setBusy] = useState(false);
  async function run(f: () => Promise<void>) {
    setBusy(true);
    warn('');
    try {
      await f();
    } catch (e) {
      warn(note(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="maint">
      <div className="m-tabs">
        {['概览', '软件', '会话', '配置与同步', '终端与文件', '记录'].map((t) => (
          <button
            key={t}
            aria-pressed={tab === t}
            onClick={() => {
              setTab(t);
              warn('');
            }}
          >
            {t}
          </button>
        ))}
      </div>
      {error && <p role="alert">{error}</p>}
      {tab === '概览' && <Metrics d={info} device={device} />}
      {tab === '软件' && (
        <>
          <button
            disabled={busy}
            onClick={() => void run(async () => setVersions(await manage(device, 'versions')))}
          >
            <RefreshCw className={busy ? 'spin' : ''} />
            检查更新
          </button>
          {info.apps.map((app) => (
            <Software key={app.id} app={app} device={device} open={open} latest={versions[app.id]} />
          ))}
        </>
      )}
      {tab === '会话' && (
        <>
          <button onClick={refresh}>
            <RefreshCw /> 刷新会话
          </button>
          {info.apps
            .filter((app) => ['codex', 'claude', 'gemini'].includes(app.id))
            .map((app) => {
              const rooms = info.rooms.filter(
                (r) => r.agent === (app.id === 'claude' ? 'claude-code' : app.id),
              );
              const ids = [
                ...new Set([...rooms.map((r) => r.sid), ...(app.sessions ?? []).map((s) => s.id)]),
              ];
              return (
                <div key={app.id}>
                  <h3>
                    {names[app.id]} · {ids.length}
                  </h3>
                  {!app.sessions && <small>仅显示 Web 中的连接，无法查询原生会话。</small>}
                  {ids.map((id) => {
                    const room = rooms.find((r) => r.sid === id);
                    const native = app.sessions?.find((s) => s.id === id);
                    const label =
                      room?.pending || native?.pending
                        ? '待确认'
                        : room?.busy || native?.busy
                          ? '运行中'
                          : '空闲';
                    return (
                      <div className="session-row" key={id}>
                        <span>{label}</span>
                        {room ? (
                          <a href={'#' + room.id} title={id}>
                            {id.slice(-12)}
                          </a>
                        ) : (
                          <span title={id}>{id.slice(-12)}</span>
                        )}
                        {room ? (
                          <small>
                            <Clock3 />
                            {new Date(room.last).toLocaleTimeString()}
                          </small>
                        ) : (
                          <small>原生</small>
                        )}
                        {label === '空闲' && room?.releasable && (
                          <button
                            disabled={busy}
                            onClick={() =>
                              void run(async () => {
                                await api('release', { id: room.id });
                                refresh();
                              })
                            }
                          >
                            释放
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })}
        </>
      )}
      {tab === '配置与同步' && (
        <DeviceContent gemini={info.apps.some(a => a.id === 'gemini')} device={device} targets={targets.filter((t) => t !== device)} />
      )}
      {tab === '终端与文件' && (
        <Suspense fallback={<p>加载工具…</p>}>
          <Tools device={device} access={info.access} />
        </Suspense>
      )}
      {tab === '记录' && <Records device={device} />}
    </div>
  );
}

function Diagnostics({ device }: { device: string }) {
  const [out, set] = useState('');
  return (
    <>
      <button
        onClick={async () => {
          try {
            const data = await manage<{
              processes: { pid: number; cpu: number; memory: number; name: string }[];
              ports: string[];
            }>(device, 'diagnostics');
            set(
              [
                '当前用户进程 · 按常驻内存排序',
                'PID   CPU   内存   进程',
                ...data.processes.map((p) => [p.pid, p.cpu + '%', bytes(p.memory), p.name].join('  ')),
                '',
                'TCP 监听地址',
                ...data.ports,
              ].join('\n'),
            );
          } catch (e) {
            set(note(e));
          }
        }}
      >
        查看进程和端口
      </button>
      {out && <pre>{out}</pre>}
    </>
  );
}
