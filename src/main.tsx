import { AgentPicker, deviceHref, deviceName, deviceOf, route } from './AgentPicker';
import { useMobileViewport } from './useMobileViewport';
import { localService } from '../shared.ts';
import { Composer, FirstMessage } from './Composer';
import { api } from './api';
import { X } from 'lucide-react';
import { Preview, Browser, openService, type PreviewLocation } from './preview';
import { useState, useRef, useEffect, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ArrowRight,
  Plus,
  Menu,
  RefreshCw,
  MessagesSquare,
  Folder,
  ChevronRight,
  PanelLeft,
  ArrowLeftRight,
  LogOut,
  Check,
  LoaderCircle,
  MessageSquare,
  Clock3,
  KeyRound,
  Search,
  History,
  ArrowDown,
} from 'lucide-react';
import { Transcript } from '@cocell/acp-chat';
import '@cocell/acp-chat/style.css';
import type { Entry, Project, Recent, Message, EventData, State } from '../shared.ts';
import { Ask } from './forms.tsx';
import './style.css';

type Home = {
  more: boolean;
  login?: boolean;
  sessions: Recent[];
  projects: Project[];
  discoveryError: boolean;
};
const name = (t: string) => t.split('/')[1];
const label = (name: string) => {
  const s = name.replace(/^shared-/, '');
  return s === 'codex-acp' ? 'Codex' : s === 'claude-agent-acp' ? 'Claude Code' : s;
};
function date(ts: number) {
  if (!ts) return '';
  const d = new Date(ts);
  if (d.toDateString() === new Date().toDateString()) return d.toTimeString().slice(0, 5);
  return d.getMonth() + 1 + ' 月 ' + d.getDate() + ' 日';
}
function Mark() {
  return (
    <span className="mark" aria-hidden="true">
      <svg viewBox="0 0 48 48" fill="none">
        <path
          d="m18 10-13 14 13 14M30 10l13 14-13 14M28 6 20 42"
          stroke="currentColor"
          strokeWidth="5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}
function Brand() {
  return (
    <div className="brand">
      <Mark />
      <strong>CoCell</strong>
      <span className="web-tag">WEB</span>
    </div>
  );
}
function Login({ done }: { done: () => void }) {
  const [error, setError] = useState('');
  async function login(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    try {
      await api('login', { token: new FormData(e.currentTarget).get('token') });
      done();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <main className="login">
      <form onSubmit={login}>
        <Brand />
        <h1>登录工作区</h1>
        <label htmlFor="token">访问令牌</label>
        <div className="search">
          <KeyRound />
          <input
            id="token"
            name="token"
            type="password"
            autoComplete="current-password"
            placeholder="输入 Web Token"
            required
          />
        </div>
        {error && <p role="alert">{error}</p>}
        <button className="primary">
          登录 <ArrowRight />
        </button>
      </form>
    </main>
  );
}
function Chat({
  entry,
  onChange,
  drawer,
  back,
  toggle,
}: {
  entry: Entry;
  onChange: () => void;
  drawer: boolean;
  back: () => void;
  toggle: () => void;
}) {
  const [title, setTitle] = useState(entry.title);
  const [items, setItems] = useState<Message[]>([]);
  const [state, setState] = useState<State>({ busy: false, questions: [] });
  const [limit, expand] = useState(80);
  const [status, setStatus] = useState('正在加载对话…');
  const [error, setError] = useState('');
  const [version, reconnect] = useState(0);
  const [away, setAway] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const sticky = useRef(true);
  const { id } = entry;
  const [ticket, setTicket] = useState('');
  const preview = useRef<(location: PreviewLocation) => void>(null);
  function follow(e: React.MouseEvent<HTMLElement>) {
    const href = (e.target as Element).closest('a')?.getAttribute('href');
    if (!href || !preview.current) return;
    if (href.startsWith('#project-confirm/')) {
      e.preventDefault();
      if (e.type === 'click') setTicket(href.slice('#project-confirm/'.length));
      return;
    }
    const service = localService(href);
    if (service) {
      e.preventDefault();
      void openService(entry.target, service);
    } else if (!/^(?:[a-z][a-z0-9+.-]*:|#|\/\/)/i.test(href)) {
      e.preventDefault();
      try {
        let file = decodeURIComponent(href.split(/[?#]/)[0]);
        if (file.startsWith(entry.cwd + '/')) file = file.slice(entry.cwd.length + 1);
        preview.current({ file: file.replace(/^\.\//, '').replace(/:\d+(?::\d+)?$/, '') });
      } catch {
        setError('无效的文件路径');
      }
    }
  }
  useEffect(() => {
    let source: EventSource | undefined;
    let opening: AbortController | undefined;
    let timer: number;
    let failures = 0;
    let lastEvent = 0;
    // Pace only the live assistant tail. History and reconnect snapshots are complete.
    let messages: Message[] = [];
    let shown = 0;
    let typing: number | undefined;
    const segmenter =
      typeof Intl.Segmenter === 'function'
        ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
        : undefined;
    function draw() {
      typing = undefined;
      const last = messages.at(-1);
      if (
        !last ||
        last.kind !== 'agent' ||
        !segmenter ||
        document.hidden ||
        matchMedia('(prefers-reduced-motion: reduce)').matches
      ) {
        shown = last?.kind === 'agent' ? last.text.length : 0;
        setItems(messages);
        return;
      }
      const remaining = last.text.length - shown;
      if (remaining > 0) {
        const step = Math.ceil(remaining / 6);
        const part = segmenter.segment(last.text.slice(shown)).containing(step - 1)!;
        shown += part.index + part.segment.length;
      }
      if (shown >= last.text.length) {
        setItems(messages);
        return;
      }
      setItems([...messages.slice(0, -1), { ...last, text: last.text.slice(0, shown) }]);
      typing = window.setTimeout(draw, 32);
    }
    function updateMessages(data: EventData) {
      if (!data.reset && !data.items.length && data.from === messages.length) return;
      const previous = messages.at(-1);
      const count = messages.length;
      messages = [...messages.slice(0, data.from), ...data.items];
      const last = messages.at(-1);
      if (
        data.reset ||
        last?.kind !== 'agent' ||
        count !== messages.length ||
        previous?.kind !== 'agent' ||
        !last.text.startsWith(previous.text)
      ) {
        clearTimeout(typing);
        typing = undefined;
        shown = data.reset ? (last?.kind === 'agent' ? last.text.length : 0) : 0;
      }
      if (typing === undefined) draw();
    }
    function stop() {
      clearTimeout(timer);
      opening?.abort();
      opening = undefined;
      source?.close();
      source = undefined;
    }
    function retry(reason?: string) {
      stop();
      if (!navigator.onLine) {
        setStatus('网络离线，恢复后自动连接');
        return;
      }
      if (++failures > 6) {
        setStatus(reason || '连接已中断，请点击右上角重新连接');
        return;
      }
      setStatus('正在恢复连接…');
      timer = window.setTimeout(connect, Math.min(500 * 2 ** (failures - 1), 8000));
    }
    async function connect() {
      stop();
      if (!navigator.onLine) return retry();
      const request = new AbortController();
      opening = request;
      try {
        await api('open', { id }, AbortSignal.any([request.signal, AbortSignal.timeout(35000)]));
        if (request.signal.aborted) return;
        opening = undefined;
        const stream = new EventSource('/api/events?id=' + id);
        source = stream;
        // The server sends a heartbeat every 15s, including during model inference.
        function alive() {
          if (source !== stream) return;
          lastEvent = Date.now();
          clearTimeout(timer);
          timer = window.setTimeout(retry, 40000);
        }
        timer = window.setTimeout(retry, 10000);
        stream.addEventListener('ping', alive);
        stream.onmessage = (e) => {
          if (source !== stream) return;
          alive();
          failures = 0;
          const data: EventData = JSON.parse(e.data);
          setTitle(data.title);
          setState(data.state);
          setStatus('');
          updateMessages(data);
          if (
            data.reset ||
            data.state.questions.length ||
            data.items.length === 0 ||
            !data.state.busy
          )
            onChange();
        };
        stream.onerror = () => {
          if (source === stream) retry();
        };
      } catch (e) {
        if (!request.signal.aborted) retry((e as Error).message);
      }
    }
    function resume() {
      if (document.hidden || opening || (source && Date.now() - lastEvent < 20000)) return;
      failures = 0;
      void connect();
    }
    const offline = () => retry();
    window.addEventListener('offline', offline);
    window.addEventListener('online', resume);
    window.addEventListener('pageshow', resume);
    document.addEventListener('visibilitychange', resume);
    setStatus('正在连接…');
    setError('');
    void connect();
    return () => {
      stop();
      clearTimeout(typing);
      window.removeEventListener('offline', offline);
      window.removeEventListener('online', resume);
      window.removeEventListener('pageshow', resume);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [id, version]);
  const bottom = () => {
    const el = scroll.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
      sticky.current = true;
      setAway(false);
    }
  };
  useEffect(() => {
    if (sticky.current) bottom();
  }, [items, state]);
  return (
    <section className="chat" inert={drawer}>
      {ticket && <ConfirmProject id={id} ticket={ticket} close={() => setTicket('')} />}
      <header>
        <button aria-label="打开导航" className="mobile icon" onClick={back}>
          <Menu />
        </button>
        <button aria-label="切换侧栏" className="desktop icon" onClick={toggle}>
          <PanelLeft />
        </button>
        <div className="grow crumbs">
          <small>
            {deviceName(deviceOf(entry.target))} / {name(entry.target)}
          </small>
          <span>/</span>
          <strong>{title || '新对话'}</strong>
        </div>
        <Preview ref={preview} target={entry.target} />
        <button className="icon" aria-label="重新连接" onClick={() => reconnect((v) => v + 1)}>
          <RefreshCw />
        </button>
      </header>
      <div
        className="scroll"
        ref={scroll}
        onScroll={(e) => {
          const el = e.currentTarget;
          sticky.current = el.scrollHeight - el.clientHeight - el.scrollTop < 90;
          setAway(!sticky.current);
        }}
      >
        <article
          onClick={follow}
          onAuxClick={(e) => {
            if (e.button === 1) follow(e);
          }}
        >
          {!items.length && !status && (
            <div className="empty">
              <Mark />
              <h2>{label(entry.agent)}</h2>
              <span>{entry.cwd}</span>
            </div>
          )}
          {items.length > limit && (
            <button
              onClick={() => {
                const el = scroll.current!;
                const height = el.scrollHeight;
                sticky.current = false;
                expand((n) => n + 80);
                requestAnimationFrame(() => {
                  el.scrollTop += el.scrollHeight - height;
                });
              }}
            >
              加载更早的消息
            </button>
          )}
          <div className="acp-chat transcript">
            <Transcript items={items.slice(-limit)} pending={state.questions} />
          </div>
          {state.busy && (
            <small className="line">
              <LoaderCircle className="spin" /> 正在生成
            </small>
          )}
        </article>
      </div>
      <footer>
        {away && (
          <button className="down icon" aria-label="回到底部" onClick={bottom}>
            <ArrowDown />
          </button>
        )}
        {status && <small>{status}</small>}
        {(error || state.error) && <div role="alert">{error || state.error}</div>}
        {state.questions[0] && !status && (
          <Ask
            key={state.questions[0].id}
            q={state.questions[0]}
            reply={async (answer) => {
              await api('answer', { id, question: state.questions[0].id, answer });
              onChange();
            }}
          />
        )}
        <Composer
          entry={entry}
          state={state}
          status={status}
          drawer={drawer}
          bottom={bottom}
          onChange={onChange}
        />
        <div className="composer-meta">
          <span>
            <Folder />
            {entry.cwd}
          </span>
          {state.context !== undefined && <span>上下文已用 {state.context}%</span>}
        </div>
      </footer>
    </section>
  );
}
type ProjectPlan = {
  target: string;
  existing?: boolean;
  online?: boolean;
  accepted?: boolean;
  remote?: boolean;
};
function ConfirmProject({ id, ticket, close }: { id: string; ticket: string; close: () => void }) {
  const modal = useRef<HTMLDialogElement>(null);
  const [plan, setPlan] = useState<ProjectPlan>();
  const [error, fail] = useState('');
  const [pending, wait] = useState(false);
  useEffect(() => {
    modal.current?.showModal();
    const controller = new AbortController();
    void api<ProjectPlan>(
      'project-preview',
      { id, ticket },
      AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
    )
      .then(setPlan)
      .catch((e) => {
        if (!controller.signal.aborted) fail(e.message);
      });
    return () => controller.abort();
  }, [id, ticket]);
  async function submit() {
    wait(true);
    fail('');
    try {
      setPlan(await api<ProjectPlan>('project-confirm', { id, ticket }));
    } catch (e) {
      fail((e as Error).message);
    } finally {
      wait(false);
    }
  }
  const ready = plan && !plan.existing && !plan.accepted;
  return (
    <dialog className="settings" ref={modal} aria-label="确认创建项目" onClose={close}>
      <div className="create-confirm">
        <h3>
          {plan?.accepted ? '已提交创建请求' : plan?.existing ? '项目已注册' : '确认创建项目'}
        </h3>
        {plan && <strong>{plan.target}</strong>}
        {!plan && !error && <p>正在核对创建预览…</p>}
        {ready && (
          <p>
            {plan.remote
              ? '将创建独立 Box 和存储卷，重启当前 Agent 和共享 Web。'
              : '将在本机创建项目目录并重启当前 Agent，私有临时文件会被清理。'}
            新项目为空，不会复制当前工作区。
          </p>
        )}
        {plan?.accepted && (
          <p>请稍后刷新项目列表。重启期间可能短暂断开，如未出现请用管理 Skill 检查状态。</p>
        )}
        {plan?.existing && <p>{plan.online ? '项目在线。' : '项目当前离线。'}</p>}
        {error && <div role="alert">{error}</div>}
        <div className="line">
          <button disabled={pending} onClick={close}>
            {ready ? '取消' : '关闭'}
          </button>
          {ready && (
            <button className="primary" disabled={pending} onClick={submit}>
              {pending ? '正在提交…' : '确认创建'}
            </button>
          )}
        </div>
      </div>
    </dialog>
  );
}
function App() {
  const [home, setHome] = useState<Home | null>();
  const [target, pick] = useState('');
  const [agent, choose] = useState('');
  const [tab, setTab] = useState<'recent' | 'projects'>('recent');
  const [query, search] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState('');
  const [notice, setNotice] = useState('');
  const shell = useMobileViewport(!!home);
  const [narrow, setNarrow] = useState(() => matchMedia('(max-width:760px)').matches);
  useEffect(() => {
    const media = matchMedia('(max-width:760px)');
    const update = () => setNarrow(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  const [drawer, showDrawer] = useState(false);
  useEffect(() => {
    if (!drawer) return;
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') showDrawer(false);
    };
    const wide = matchMedia('(min-width:761px)');
    const close = () => showDrawer(false);
    wide.addEventListener('change', close);
    window.addEventListener('keydown', escape);
    return () => {
      wide.removeEventListener('change', close);
      window.removeEventListener('keydown', escape);
    };
  }, [drawer]);
  const [collapsed, collapse] = useState(false);
  const [hash, setHash] = useState(location.hash.slice(1));
  const [extra, setExtra] = useState<Entry>();
  const [cursor, setCursor] = useState<string>();
  const limit = useRef(100);
  const timer = useRef<number>(0);
  const generation = useRef(0);
  const page = route(hash);
  const entry =
    home?.sessions.find((s) => s.id === page.session) ||
    (extra?.id === page.session ? extra : undefined);
  const device = entry ? deviceOf(entry.target) : page.device;
  const activeDevice = useRef('');
  activeDevice.current = device;
  useEffect(() => {
    document.title = device ? deviceName(device) + ' · CoCell' : 'CoCell';
  }, [device]);
  async function load() {
    const g = ++generation.current;
    try {
      const current = route(location.hash.slice(1));
      const params = new URLSearchParams({
        view: 'agent',
        device: current.device,
        selected: current.session,
        limit: String(limit.current),
      });
      const h = await api<Home>('home?' + params);
      if (g === generation.current) setHome(h.login ? null : h);
    } catch (e) {
      if (g === generation.current) setError((e as Error).message);
    }
  }
  const soon = () => {
    clearTimeout(timer.current);
    timer.current = window.setTimeout(load, 450);
  };
  useEffect(() => {
    const logout = () => {
      showDrawer(false);
      generation.current++;
      setHome(null);
      setExtra(undefined);
      setError('');
      location.hash = '';
    };
    const nav = () => {
      showDrawer(false);
      const nextHash = location.hash.slice(1);
      const next = route(nextHash);
      setHash(nextHash);
      if (!next.session && next.device !== activeDevice.current) {
        pick('');
        choose('');
        search('');
        setTab('recent');
        collapse(false);
        setCursor(undefined);
        setExtra(undefined);
        limit.current = 100;
      }
      if (home !== null) void load();
      setError('');
      setNotice('');
    };
    window.addEventListener('signedout', logout);
    window.addEventListener('hashchange', nav);
    if (home !== null) void load();
    const id = setInterval(() => {
      if (!document.hidden && home !== null) void load();
    }, 12000);
    return () => {
      clearInterval(id);
      window.removeEventListener('signedout', logout);
      window.removeEventListener('hashchange', nav);
    };
  }, [home === null]);
  if (home === null)
    return (
      <Login
        done={() => {
          setHome(undefined);
        }}
      />
    );
  if (!home)
    return (
      <main className="login">
        {error ? <button onClick={load}>加载失败，重试</button> : <LoaderCircle className="spin" />}
      </main>
    );
  const params = new URLSearchParams(location.search);
  const file = params.get('file'),
    fileTarget = params.get('target');
  if (file && fileTarget)
    return (
      <div className="preview standalone">
        <Browser target={fileTarget} initial={file} standalone />
      </div>
    );
  const projects = home.projects.filter((p) => deviceOf(p.target) === device && p.agents.length);
  const sessions = home.sessions.filter((s) => deviceOf(s.target) === device);
  const project =
    projects.find((p) => p.target === target) || projects.find((p) => p.online) || projects[0];
  const selected = project?.agents.includes(agent) ? agent : project?.agents[0];
  const showNew = page.create;
  const match = (s: string) => s.toLowerCase().includes(query.toLowerCase());
  function select(t: string) {
    pick(t);
    choose('');
    setCursor(undefined);
    setNotice('');
    setError('');
    search('');
  }
  function newChat(t: string) {
    showDrawer(false);
    select(t);
    collapse(false);
    location.hash = deviceHref(device) + '/new';
  }
  async function run(key: string, op: () => Promise<void>) {
    setPending(key);
    setError('');
    setNotice('');
    try {
      await op();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPending('');
    }
  }
  const options = { target: project?.target, agent: selected };
  const history = () =>
    run('history', async () => {
      const page = await api<{ next?: string }>('history', { ...options, cursor });
      if (device !== activeDevice.current) return;
      setCursor(page.next);
      setNotice('已同步对话索引');
      await load();
    });
  const available = !!project?.online && !!selected;
  const recent = sessions.filter((s) => match(s.title + ' ' + s.target + ' ' + s.agent));
  const filtered = projects.filter((p) => match(p.target));
  const refresh = () =>
    run('refresh', async () => {
      await api('refresh', {});
      await load();
    });
  const logout = () =>
    run('logout', async () => {
      await api('logout', {});
      window.dispatchEvent(new Event('signedout'));
    });
  if (!device)
    return (
      <main ref={shell} className="agent-home">
        <div className="picker-inner">
          <Brand />
          <AgentPicker
            projects={home.projects}
            refreshing={pending === 'refresh'}
            refresh={refresh}
            logout={logout}
            warning={
              error ||
              (home.discoveryError
                ? '连接中断，正在显示已保存的项目'
                : page.session
                  ? '未找到此对话'
                  : '')
            }
          />
        </div>
      </main>
    );
  return (
    <main
      ref={shell}
      className={
        'shell ' +
        (drawer ? 'drawer ' : '') +
        (entry || showNew ? 'detail ' : '') +
        (collapsed ? 'collapsed' : '')
      }
    >
      {drawer && (
        <button className="shade" aria-label="收起导航" onClick={() => showDrawer(false)} />
      )}
      <aside>
        <div className="top">
          <Brand />
          {drawer && (
            <button className="icon" aria-label="关闭导航" onClick={() => showDrawer(false)}>
              <X />
            </button>
          )}
        </div>
        <a className="switch-agent" href="#" aria-label="切换 Agent">
          <span className={'dot ' + (projects.some((p) => p.online) ? 'live' : '')} />
          <strong className="grow">{deviceName(device)}</strong>
          切换 <ArrowLeftRight />
        </a>
        <button className="new new-session" onClick={() => newChat(entry?.target || target)}>
          <Plus />
          新对话 <ChevronRight />
        </button>
        <nav>
          <button
            className={tab === 'recent' ? 'chosen' : ''}
            onClick={() => {
              setTab('recent');
              search('');
            }}
          >
            <Clock3 />
            近期对话
          </button>
          <button
            className={tab === 'projects' ? 'chosen' : ''}
            onClick={() => {
              setTab('projects');
              search('');
            }}
          >
            <Folder />
            项目 <small>{projects.length}</small>
          </button>
        </nav>
        <div className="search">
          <Search />
          <input
            type="search"
            placeholder={tab === 'recent' ? '搜索近期对话' : '搜索项目'}
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </div>
        {home.discoveryError && <small className="warn">连接 CoCell 失败，正在显示本地索引</small>}
        {error && !showNew && <p role="alert">{error}</p>}

        <div className="list">
          {tab === 'recent' ? (
            recent.length ? (
              recent.map((s) => (
                <a
                  key={s.id}
                  className={'row ' + (hash === s.id ? 'current' : '')}
                  onClick={() => showDrawer(false)}
                  href={'#' + s.id}
                >
                  <MessageSquare />
                  <div className="grow">
                    <strong>{s.title || '新对话'}</strong>
                    <small>
                      {name(s.target)} · {label(s.agent)}
                    </small>
                  </div>
                  {s.waiting ? (
                    <em>待回复</em>
                  ) : s.busy ? (
                    <LoaderCircle className="spin" />
                  ) : (
                    <time>{date(s.updated)}</time>
                  )}
                </a>
              ))
            ) : (
              <div className="empty">
                <MessagesSquare />
                {query ? '未找到对话' : '暂无近期对话'}
              </div>
            )
          ) : filtered.length ? (
            filtered.map((p) => (
              <button key={p.target} className="row" onClick={() => newChat(p.target)}>
                <span className={'dot ' + (p.online ? 'live' : '')} />
                <div className="grow">
                  <strong>{name(p.target)}</strong>
                  <small>
                    {p.target.split('/')[0]} ·{' '}
                    {!p.online
                      ? '离线'
                      : p.agents.length
                        ? p.agents.map(label).join(' / ')
                        : '未注册 ACP'}
                  </small>
                </div>
                <ChevronRight />
              </button>
            ))
          ) : (
            <div className="empty">
              <Folder />
              暂无项目
            </div>
          )}
          {tab === 'recent' && home.more && (
            <button
              className="new"
              onClick={() => {
                limit.current += 100;
                void load();
              }}
            >
              更多对话
            </button>
          )}
        </div>
        <div className="sidebar-actions">
          <button aria-label="刷新项目" className="refresh" onClick={refresh}>
            <RefreshCw className={pending === 'refresh' ? 'spin' : ''} />
            刷新项目
          </button>
          <button className="logout" aria-label="退出登录" onClick={logout}>
            <LogOut />
            退出
          </button>
        </div>
        <div className="bottom">
          <span className={'dot ' + (!home.discoveryError ? 'live' : '')} />
          {home.discoveryError
            ? '连接中断'
            : projects.filter((p) => p.online).length + ' 个项目在线'}
        </div>
      </aside>
      {entry ? (
        <Chat
          key={entry.id}
          drawer={drawer}
          entry={entry}
          back={() => showDrawer(true)}
          toggle={() => collapse((c) => !c)}
          onChange={soon}
        />
      ) : (
        <section className="start" inert={drawer}>
          <header>
            <button className="mobile icon" aria-label="打开导航" onClick={() => showDrawer(true)}>
              <Menu />
            </button>
            <button
              aria-label="切换侧栏"
              className="desktop icon"
              onClick={() => collapse((c) => !c)}
            >
              <PanelLeft />
            </button>
            <div className="grow">{deviceName(device)} · 工作区</div>
            {project && <Preview key={project.target} target={project.target} />}
          </header>
          <div className="startbody">
            <div className="panel">
              <div className="hero">
                <Mark />
              </div>
              <h1>新对话</h1>
              <label htmlFor="project">项目</label>
              <select
                id="project"
                value={project?.target || ''}
                onChange={(e) => select(e.target.value)}
              >
                {!project && <option>暂无项目</option>}
                {projects.map((p) => (
                  <option key={p.target} value={p.target}>
                    {name(p.target)}
                    {p.online ? '' : ' · 离线'}
                  </option>
                ))}
              </select>
              {project && <small className="path">{project.cwd}</small>}
              <label>对话工具</label>
              <div className="agents">
                {project?.agents.map((a) => (
                  <button
                    className={selected === a ? 'selected' : ''}
                    key={a}
                    onClick={() => {
                      choose(a);
                      setCursor(undefined);
                      setNotice('');
                    }}
                  >
                    {label(a)}
                    {selected === a && <Check />}
                  </button>
                ))}
              </div>
              {!available && (
                <p className="warn">
                  {!project
                    ? '未发现项目，请检查设备连接。'
                    : !project.online
                      ? '项目离线，仍可查看对话索引。'
                      : '请在 Connector 注册 codex-acp 或 claude-agent-acp 命令。'}
                </p>
              )}
              {project && selected && available && (showNew || !narrow) && (
                <FirstMessage
                  key={project.target + '/' + selected}
                  target={project.target}
                  agent={selected}
                  drawer={drawer}
                  created={(e) => {
                    setExtra(e);
                    location.hash = e.id;
                  }}
                />
              )}
              {error && <p role="alert">{error}</p>}
              <div className="between">
                <strong>项目对话</strong>
                <button disabled={!available || !!pending} onClick={history}>
                  <History className={pending === 'history' ? 'spin' : ''} />
                  {cursor ? '同步下一页' : '同步历史'}
                </button>
              </div>
              {notice && <small>{notice}</small>}
              {sessions
                .filter((s) => s.target === project?.target && s.agent === selected)
                .map((s) => (
                  <a className="row" href={'#' + s.id} key={s.id}>
                    <div className="grow">
                      <strong>{s.title || '新对话'}</strong>
                    </div>
                    <time>{date(s.updated)}</time>
                  </a>
                ))}
            </div>
          </div>
        </section>
      )}
    </main>
  );
}
createRoot(document.getElementById('root')!).render(<App />);
