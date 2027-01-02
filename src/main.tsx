import { openService } from './service';
import { HistorySync, agentLabel as label } from './HistorySync';
import { lazy, Suspense, useCallback } from 'react';
const DevicePairing = lazy(() => import('./Devices').then(m=>({default:m.DevicePairing})));
const Devices = lazy(() => import('./Devices').then(m=>({default:m.Devices})));
const NewProject = lazy(() => import('./Devices').then(m=>({default:m.NewProject})));
import { AgentPicker, deviceHref, deviceName, deviceOf, projectName, route } from './AgentPicker';
import { AppSettings, MobileNavigation, type NavigationPanel } from './Navigation';
import { useMobileViewport } from './useMobileViewport';
import { deviceWorkspaceScope, filePreviewType, localService } from '../shared.ts';
import { Composer, FirstMessage } from './Composer';
import { api, ApiError } from './api';
import { X } from 'lucide-react';
import { Preview, Browser, fileLocation, type PreviewLocation } from './preview';
import { AsyncQuestion } from './AsyncQuestion';
import { useState, useRef, useEffect, useLayoutEffect, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ArrowRight,
  Plus,
  RefreshCw,
  MessagesSquare,
  Folder,
  ChevronRight,
  PanelLeft,
  ArrowLeftRight,
  Settings,
  Check,
  LoaderCircle,
  MessageSquare,
  Clock3,
  KeyRound,
  Search,
  History,
  ArrowDown,
  Terminal,
} from 'lucide-react';
import { Transcript } from '@cocell/acp-chat';
import '@cocell/acp-chat/style.css';
import type { Entry, DeviceStatus, Project, RecentPage, RecentSort, Message, EventData, State, ConversationHistory } from '../shared.ts';
import { Ask } from './forms.tsx';
import './style.css';
import './reading.css';
import './navigation.css';

type Home = RecentPage & {
  login?: boolean;
  recentError?: boolean;
  projects: Project[];
  devices: DeviceStatus[];
  discoveryError: boolean;
  features: { devices: boolean; login: boolean };
};
const followDistance = 2;
const sessionHash = (entry: Entry) => entry.id;
const matchesSession = (entry: Entry | undefined, hash: string) =>
  entry?.id === hash;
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
        {location.protocol === 'http:' && !window.isSecureContext && (
          <p role="alert">当前使用明文连接，令牌和会话内容可能被截获。请仅在可信网络中登录。</p>
        )}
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
function projectImage(entry: Entry, src: string) {
  if (!entry.capabilities?.files || !src || /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(src)) return;
  try {
    const name = decodeURIComponent(src.split(/[?#]/, 1)[0]);
    const root = entry.cwd.replace(/\/+$/, '') + '/';
    const path = (name.startsWith(root) ? name.slice(root.length) : name).replace(/^(?:\.\/)+/, '');
    if (path.startsWith('/') || path.includes('\\') || path.includes('\0') || path.split('/').includes('..')) return;
    if (!filePreviewType(path)?.startsWith('image/')) return;
    return '/api/file?' + new URLSearchParams({ target: entry.target, path, inline: '1' });
  } catch {
    return;
  }
}

// Short-lived render snapshots only. Never persist conversation contents to disk.
function GenerationStatus({items,compact}:{items:Message[];compact:boolean}) {
  let calls=0, running='';
  if (compact) {
    for(let i=items.length-1;i>=0;i--){
      const item=items[i];
      if(item.kind==='user')break;
      if(item.kind==='tool'){
        calls++;
        if(!running && (item.tool.status==='in_progress'||item.tool.status==='pending'))
          running=item.tool.title?.split('\n')[0]?.slice(0,32) || '执行中';
      }
    }
  }
  return <small className="line generation-status">
    <LoaderCircle className="spin" />
    <span>{running || '正在生成'}{calls>0 && ' · '+calls+' 次工具调用'}</span>
  </small>;
}
let loginGeneration=0;
type OlderPages={cursor:string;liveId?:string;version?:number;items:Message[];next?:string;start?:number};
const readings = new Map<string,{items:Message[];top:number;sticky:boolean;at:number;older?:OlderPages}>();
function reading(id:string) {
  const item=readings.get(id);
  return item && Date.now()-item.at < 300000 ? item : undefined;
}
function Chat({
  capabilities,
  entry: initialEntry,
  onChange,
  onEntry,
  onMissing,
  drawer,
  toggle,
}: {
  capabilities?: Project['capabilities'];
  entry: Entry;
  onChange: () => void;
  onEntry?: (entry: Entry) => void;
  onMissing?: (id: string) => boolean;
  drawer: boolean;
  toggle: () => void;
}) {
  const [resolvedEntry, setResolvedEntry] = useState<Entry>();
  const entry = resolvedEntry ?? initialEntry;
  const [title, setTitle] = useState(entry.title);
  const [recent] = useState(()=>reading(initialEntry.id));
  const [items, setItems] = useState<Message[]>(recent?.items ?? []);
  const [mobile,setMobile] = useState(()=>matchMedia('(max-width:760px)').matches);
  const [unread,unreadCount]=useState(0);
  const currentItems=useRef(items);
  const earlier=useRef<OlderPages>(recent?.older);
  const resolveImage=useCallback((src:string)=>projectImage(entry,src),[entry]);
  useEffect(()=>{
    const media=matchMedia('(max-width:760px)');
    const change=()=>setMobile(media.matches);
    media.addEventListener('change',change);
    return ()=>media.removeEventListener('change',change);
  },[]);
  const [state, setState] = useState<State>({ busy: false, questions: [] });
  const [older, setOlder] = useState(false);
  const [paging, setPaging] = useState(false);
  const [olderError, setOlderError] = useState('');
  const olderTrigger = useRef<HTMLButtonElement>(null);
  const loadOlder = useRef<() => void>(null);
  const restoreScroll = useRef<{ height: number; top: number }>(undefined);
  const [status, setStatus] = useState('正在加载对话…');
  const [error, setError] = useState('');
  const [version, reconnect] = useState(0);
  const [releasing, setReleasing] = useState(false);
  const [nativeSession, setNativeSession] = useState('');
  const [resuming, setResuming] = useState(false);
  const [away, setAway] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const transcript = useRef<HTMLElement>(null);
  const scrollSize = useRef({ viewport: 0, content: 0 });
  const sticky = useRef(recent?.sticky ?? true);
  const { id } = entry;
  useLayoutEffect(()=>{
    const element=scroll.current;
    if (!element) return;
    const generation=loginGeneration;
    if(recent && !recent.sticky) {
      element.scrollTop=recent.top;
      setAway(true);
    }
    return ()=>{
      const list=currentItems.current;
      if (generation!==loginGeneration || !list.length || list.length>640 || JSON.stringify(list).length>1_000_000) return;
      readings.delete(id);
      readings.set(id,{items:list,top:element.scrollTop,sticky:sticky.current,at:Date.now(),older:earlier.current});
      if(readings.size>4)readings.delete(readings.keys().next().value!);
    };
  },[id,recent]);
  const preview = useRef<(location: PreviewLocation) => void>(null);
  function follow(e: React.MouseEvent<HTMLElement>) {
    const link = (e.target as Element).closest('a');
    const href = link?.dataset.sourceHref ?? link?.getAttribute('href');
    // Original-image links already point to the serving endpoint.
    if (!href || href.startsWith('/api/file?') || href.startsWith('/api/detail?')) return;
    const service = localService(href);
    if (service) {
      e.preventDefault();
      if (capabilities?.ports) void openService(entry.target, service);
      else setError('此项目未启用服务预览');
    } else if (!/^(?:[a-z][a-z0-9+.-]*:|#|\/\/)/i.test(href)) {
      e.preventDefault();
      try {
        const location = fileLocation(href);
        let file = location.file;
        if (file.startsWith(entry.cwd + '/')) file = file.slice(entry.cwd.length + 1);
        if (preview.current && capabilities?.files) preview.current({ ...location, file });
        else setError('此项目未启用文件预览');
      } catch {
        setError('无效的文件路径');
      }
    }
  }
  useEffect(() => {
    let source: EventSource | undefined;
    let opening: AbortController | undefined;
    let timer: number;
    let initialTimer: number;
    let appliedVersion: number | undefined;
    let start = 0;
    let previousState: State | undefined;
    let failures = 0;
    let lastEvent = 0;
    const lifetime = new AbortController();
    let pageRequest: AbortController | undefined;
    let changeDuringPage = Infinity;
    let historyRequest: AbortController | undefined;
    let history: ConversationHistory | undefined;
    let liveId: string | undefined;
    let receivedState = false;
    function path(cursor?: string) {
      const query = new URLSearchParams({ selected: id, window: '1', compact: '1' });
      if (cursor) {
        query.set('cursor', cursor);
        if (appliedVersion !== undefined) query.set('version', String(appliedVersion));
      }
      return 'history?' + query;
    }
    async function refreshHistory(signal: AbortSignal) {
      pageRequest?.abort();
      historyRequest?.abort();
      const request = new AbortController();
      historyRequest = request;
      const cancel = AbortSignal.any([signal, request.signal]);
      setPaging(false);
      setOlderError('');
      try {
        const page = await api<ConversationHistory>(path(), undefined,
          AbortSignal.any([cancel, AbortSignal.timeout(60000)]));
        if (cancel.aborted) return;
        // Reuse previous pages only when this fresh window confirms their boundary and version.
        const saved=earlier.current;
        if (saved && page.next===saved.cursor && page.version===saved.version && page.liveId===saved.liveId) {
          page.items=[...saved.items,...page.items];
          page.next=saved.next;
          page.start=saved.start;
        } else earlier.current=undefined;
        history = page;
        setResolvedEntry(page.entry);
        if (page.released) setState((current) => ({ ...current, released: true }));
        onEntry?.(page.entry);
        if (page.version === undefined) {
          appliedVersion = undefined;
          liveId = undefined;
          messages = [];
          start = 0;
        } else {
          appliedVersion = page.version;
          start = page.start ?? 0;
          liveId = page.liveId;
          messages = page.items;
          clearTimeout(typing);
          draw(false);
        }
        if (page.entry.title) setTitle(page.entry.title);
        setOlder(!!page.next);
        if (page.version === undefined && typing === undefined) draw();
      } catch (error) {
        if (!cancel.aborted) throw error;
      } finally {
        if (historyRequest === request) historyRequest = undefined;
      }
    }
    function render(live: Message[]) {
      if (appliedVersion !== undefined) { setItems(live); return; }
      if (!history || (receivedState && liveId !== history.liveId)) return;
      setItems([...history.items, ...live]);
    }
    loadOlder.current = async () => {
      if (!history?.next || pageRequest || historyRequest) return;
      const previous = history;
      const request = new AbortController();
      pageRequest = request;
      changeDuringPage = Infinity;
      setPaging(true);
      setOlderError('');
      try {
        const page = await api<ConversationHistory>(path(previous.next), undefined,
          AbortSignal.any([request.signal, lifetime.signal, AbortSignal.timeout(60000)]));
        if (request.signal.aborted || lifetime.signal.aborted || previous !== history) return;
        if (page.next && (!page.items.length || page.next === previous.next)) {
          setOlderError('更早的消息暂时无法加载');
          return;
        }
        if (page.version !== undefined && (page.liveId !== liveId || changeDuringPage < start ||
          page.start === undefined || page.start + page.items.length !== start)) {
          setOlderError('对话正在更新');
          return;
        }
        const element = scroll.current;
        if (element && !sticky.current) {
          restoreScroll.current = { height: element.scrollHeight, top: element.scrollTop };
        }
        const saved=earlier.current;
        earlier.current={cursor:saved?.cursor??previous.next!,version:previous.version,liveId:previous.liveId,
          items:[...page.items,...(saved?.items??[])],next:page.next,start:page.start};
        if (page.version !== undefined) {
          start = page.start!;
          messages = [...page.items, ...messages];
          history = { ...previous, next: page.next };
        } else {
          history = { ...previous, items: [...page.items, ...previous.items], next: page.next };
        }
        setOlder(!!page.next);
        clearTimeout(typing);
        draw();
      } catch (e) {
        if (!request.signal.aborted && !lifetime.signal.aborted) setOlderError((e as Error).message);
      } finally {
        if (pageRequest === request) {
          pageRequest = undefined;
          if (!lifetime.signal.aborted) setPaging(false);
        }
      }
    };
    // Pace only the live assistant tail. History and reconnect snapshots are complete.
    let messages: Message[] = [];
    let shown = 0;
    let typing: number | undefined;
    const segmenter =
      typeof Intl.Segmenter === 'function'
        ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
        : undefined;
    function draw(animate = true) {
      typing = undefined;
      const last = messages.at(-1);
      if (
        !animate ||
        !last ||
        last.kind !== 'agent' ||
        !segmenter ||
        document.hidden ||
        matchMedia('(prefers-reduced-motion: reduce)').matches
      ) {
        shown = last?.kind === 'agent' ? last.text.length : 0;
        render(messages);
        return;
      }
      const remaining = last.text.length - shown;
      if (remaining > 0) {
        const step = Math.ceil(remaining / 6);
        const part = segmenter.segment(last.text.slice(shown)).containing(step - 1)!;
        shown += part.index + part.segment.length;
      }
      if (shown >= last.text.length) {
        render(messages);
        return;
      }
      render([...messages.slice(0, -1), { ...last, text: last.text.slice(0, shown) }]);
      typing = window.setTimeout(draw, matchMedia('(max-width:760px)').matches ? 66 : 32);
    }
    function updateMessages(data: EventData, initialSnapshot: boolean) {
      const animate = !initialSnapshot && !data.reset && data.state.busy;
      if (!data.reset && !data.items.length && data.from === messages.length) {
        if (!animate && typing !== undefined) {
          clearTimeout(typing);
          draw(false);
        }
        return;
      }
      const previous = messages.at(-1);
      const count = messages.length;
      messages = [...messages.slice(0, data.from), ...data.items];
      const last = messages.at(-1);
      if (
        !animate ||
        last?.kind !== 'agent' ||
        count !== messages.length ||
        previous?.kind !== 'agent' ||
        !last.text.startsWith(previous.text)
      ) {
        clearTimeout(typing);
        typing = undefined;
        shown = 0;
      }
      if (typing === undefined) draw(animate);
    }
    function stop() {
      clearTimeout(timer);
      clearTimeout(initialTimer);
      opening?.abort();
      historyRequest?.abort();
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
        if (appliedVersion === undefined) {
          receivedState = false;
          messages = [];
          await refreshHistory(request.signal);
        }
        if (request.signal.aborted) return;
        opening = undefined;
        const query = new URLSearchParams({ id, compact: '1' });
        if (history && appliedVersion === undefined) {
          // Read-only history is already displayed. Ask for state only until a live room replaces it.
          query.set('version', '0');
          query.set('start', '0');
        } else if (appliedVersion !== undefined) {
          query.set('version', String(appliedVersion));
          query.set('start', String(start));
          if (liveId) query.set('liveId', liveId);
        }
        const stream = new EventSource('/api/events?' + query);
        source = stream;
        let initialSnapshot = true;
        // The server sends a heartbeat every 15s, including during model inference.
        function alive() {
          if (source !== stream) return;
          lastEvent = Date.now();
          clearTimeout(timer);
          timer = window.setTimeout(retry, 40000);
        }
        initialTimer = window.setTimeout(retry, 60000);
        stream.addEventListener('ping', alive);
        stream.onmessage = (e) => {
          if (source !== stream) return;
          alive();
          let data: EventData;
          try { data = JSON.parse(e.data); }
          catch { retry('无法解析对话更新，请重试'); return; }
          // Switching between stored history and a live subscription is expected.
          // Keep backoff for repeated failures before the first snapshot.
          if (data.resync && !initialSnapshot) {
            appliedVersion = undefined;
            void connect();
            return;
          }
          if (data.resync || (appliedVersion !== undefined &&
              (data.liveId !== liveId || data.version === undefined || data.from > start + messages.length))) {
            appliedVersion = undefined;
            retry();
            return;
          }
          clearTimeout(initialTimer);
          failures = 0;
          if (data.title) setTitle(data.title);
          if (appliedVersion !== undefined && data.version !== undefined && data.version < appliedVersion) return;
          setState(data.state);
          setStatus('');
          if (data.liveId) setNativeSession('');
          liveId = data.liveId;
          receivedState = true;
          if (appliedVersion !== undefined && data.version !== undefined) {
            if (data.version >= appliedVersion) {
              if (data.version > appliedVersion && pageRequest)
                changeDuringPage = Math.min(changeDuringPage, data.from);
              appliedVersion = data.version;
              updateMessages({ ...data, from: Math.max(0, data.from - start),
                items: data.items.slice(Math.max(0, start - data.from)) }, initialSnapshot);
            }
          } else {
            updateMessages(data, initialSnapshot);
          }
          initialSnapshot = false;
          if (appliedVersion === undefined && data.reset && history?.liveId !== liveId) {
            void refreshHistory(lifetime.signal).catch((error) => {
              if (!lifetime.signal.aborted) setError((error as Error).message);
            });
          }
          if (previousState && (previousState.busy !== data.state.busy || previousState.released !== data.state.released ||
              previousState.asyncWaiting !== data.state.asyncWaiting || previousState.questions.length !== data.state.questions.length))
            onChange();
          previousState = data.state;
        };
        stream.onerror = () => {
          if (source === stream) retry();
        };
      } catch (e) {
        if (request.signal.aborted) return;
        if (e instanceof ApiError && e.status === 404 && onMissing?.(id)) return;
        retry((e as Error).message);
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
      lifetime.abort();
      pageRequest?.abort();
      loadOlder.current = null;
      stop();
      clearTimeout(typing);
      window.removeEventListener('offline', offline);
      window.removeEventListener('online', resume);
      window.removeEventListener('pageshow', resume);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [id, version]);
  async function release() {
    setError('');
    setReleasing(true);
    try {
      const result = await api<{ sessionId: string }>('release', { id });
      setNativeSession(result.sessionId);
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setReleasing(false);
    }
  }
  async function resumeInWeb() {
    setError('');
    setResuming(true);
    try {
      await api('resume', { id });
      setNativeSession('');
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setResuming(false);
    }
  }
  const bottom = () => {
    const el = scroll.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
      sticky.current = true;
      setAway(false);
      unreadCount(0);
    }
  };
  useLayoutEffect(() => {
    const before=currentItems.current;
    currentItems.current=items;
    if (!sticky.current && !restoreScroll.current && before.length && items.length>before.length) {
      const added=items.slice(before.length).filter(m=>m.kind==='agent'||m.kind==='asyncPrompt'||m.kind==='notice').length;
      if (added) unreadCount(n=>n+added);
    }
    const previous = restoreScroll.current;
    const element = scroll.current;
    if (previous && element) {
      restoreScroll.current = undefined;
      element.scrollTop = previous.top + element.scrollHeight - previous.height;
    }
  }, [items, state]);
  useEffect(() => {
    const root = scroll.current;
    const trigger = olderTrigger.current;
    if (!older || !root || !trigger || paging || olderError || drawer || typeof IntersectionObserver === 'undefined')
      return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) loadOlder.current?.();
      },
      { root, rootMargin: '160px 0px 0px' },
    );
    observer.observe(trigger);
    return () => observer.disconnect();
  }, [older, paging, olderError, drawer]);
  useLayoutEffect(() => {
    const element = scroll.current;
    const content = transcript.current;
    if (!element || !content) return;
    // One writer follows the tail on actual size changes, never on token/state updates.
    let lastHeight = 0;
    let lastWidth = 0;
    let space = 0;
    let wasBusy = false;
    const resized = () => {
      const { clientHeight, clientWidth } = element;
      const height = content.offsetHeight;
      const busy = content.hasAttribute('data-generating');
      // A tool group can collapse while the answer is streaming. Let subsequent lines
      // consume the vacated space instead of moving the entire conversation back down.
      const reserve = mobile && clientWidth === lastWidth && height > clientHeight &&
        (space > 0 || (sticky.current && (busy || wasBusy)))
        ? Math.min(sticky.current ? 96 : space, Math.max(0, lastHeight + space - height)) : 0;
      if (space !== reserve) {
        space = reserve;
        element.style.setProperty('--stream-space', space + 'px');
      }
      lastWidth = clientWidth;
      lastHeight = height;
      wasBusy = busy;
      const { scrollHeight } = element;
      scrollSize.current = { viewport: clientHeight, content: scrollHeight };
      const distance = scrollHeight - clientHeight - element.scrollTop;
      if (sticky.current) {
        if (distance > 1) element.scrollTop = scrollHeight;
      } else if (distance <= 1) {
        sticky.current = true;
        setAway(false);
        unreadCount(0);
      } else {
        setAway(true);
      }
    };
    const observer = new ResizeObserver(resized);
    observer.observe(element);
    observer.observe(content);
    resized();
    return () => {
      observer.disconnect();
      element.style.removeProperty('--stream-space');
    };
  }, [mobile]);
  return (
    <section className="chat" inert={drawer}>
      <header>
        <button aria-label="切换侧栏" className="desktop icon" onClick={toggle}>
          <PanelLeft />
        </button>
        <div className="grow crumbs">
          <small>
            {deviceName(deviceOf(entry.target))} / {projectName(entry.target)}
          </small>
          <span>/</span>
          <strong>{title || '新对话'}</strong>
        </div>
        {entry.target && !entry.target.endsWith('/' + deviceWorkspaceScope) &&
          <Preview ref={preview} target={entry.target} capabilities={capabilities} />}
        {state.canRelease && !resuming && !status && (
          <button className="icon" aria-label="释放给原生客户端" title="释放给原生客户端"
            disabled={releasing} onClick={() => void release()}>
            <Terminal />
          </button>
        )}
        <button className="icon" aria-label="重新连接" onClick={() => {
          setNativeSession('');
          reconnect((v) => v + 1);
        }}>
          <RefreshCw />
        </button>
      </header>
      <div
        className="scroll"
        ref={scroll}
        onScroll={(e) => {
          const el = e.currentTarget;
          const { viewport, content } = scrollSize.current;
          // A resize can dispatch scroll before the observer has restored the bottom position.
          if (sticky.current && (viewport !== el.clientHeight || content !== el.scrollHeight)) return;
          sticky.current = el.scrollHeight - el.clientHeight - el.scrollTop < followDistance;
          setAway(!sticky.current);
          if(sticky.current)unreadCount(0);
        }}
      >
        <article
          ref={transcript}
          data-generating={state.busy || undefined}
          onClick={(e) => {
            const summary = (e.target as Element).closest('.acp-turn-activity summary, .acp-answer > summary');
            if (summary?.parentElement instanceof HTMLDetailsElement && !summary.parentElement.open) {
              sticky.current = false;
            }
            follow(e);
          }}
          onAuxClick={(e) => {
            if (e.button === 1) follow(e);
          }}
        >
          {!items.length && !state.questions.length && !status && (
            <div className="empty">
              <Mark />
              <h2>{label(entry.agent)}</h2>
              <span>{entry.cwd}</span>
            </div>
          )}
          {older && (
            <button ref={olderTrigger} disabled={paging} onClick={() => loadOlder.current?.()}>
              {paging ? '正在读取…' : olderError ? '重试加载更早的消息' : '加载更早的消息'}
            </button>
          )}
          {older && olderError && <small role="alert">{olderError}</small>}
          <div className="acp-chat transcript">
            <Transcript items={items} pending={state.questions} groupActivity compact={mobile}
              resolveImage={resolveImage}
              renderAsyncPrompt={(item) => (
                <AsyncQuestion key={id + item.callId} id={id} item={item}
                  disabled={!!status || !!state.released || !!state.queued} onChange={onChange} />
              )} />
            {!mobile && state.questions.map((q) => (
              <Ask
                key={q.id}
                disabled={!!status}
                q={q}
                reply={async (answer) => {
                  await api('answer', { id, question: q.id, answer });
                  onChange();
                }}
              />
            ))}
          </div>
          {state.busy && !state.questions.length && (
            <GenerationStatus items={items} compact={mobile}/>
          )}
        </article>
      </div>
      <footer>
        {mobile && state.questions.length>0 && <div className="mobile-approval acp-chat">
          {state.questions.map(q=><Ask key={id+q.id} q={q} disabled={!!status} reply={async answer=>{
            await api('answer',{id,question:q.id,answer});onChange();
          }}/>)}
        </div>}
        {!!state.asyncWaiting && (
          <button className="async-jump" onClick={() => {
            const card = transcript.current?.querySelector('.async-question[data-waiting]');
            if (card) {
              sticky.current = false;
              card.scrollIntoView({ block: 'center' });
            } else loadOlder.current?.();
          }}>{state.asyncWaiting} 项待回答{state.queued ? ' · 请先处理排队消息' : ''}</button>
        )}
        {away && (
          <button className="down icon" aria-label="回到底部" onClick={bottom}>
            <ArrowDown />{unread>0 && <span className="unread">{unread>99?"99+":unread}</span>}
          </button>
        )}
        {status && <small>{status}</small>}
        {(state.released || resuming) && (
          <div className="line">
            <small className="grow">{entry.agent === 'gemini'
              ? '继续会话后将加载 Gemini 历史，请先关闭设备上正在使用此会话的终端。'
              : '此会话未连接到 Web'}</small>
            <button className="primary" disabled={resuming || releasing || !!status} onClick={() => void resumeInWeb()}>
              {resuming ? '正在恢复…' : '在 Web 继续'}
            </button>
          </div>
        )}
        {nativeSession && <small>在设备上打开 <code>{entry.agent.includes('codex')
          ? 'codex resume ' + nativeSession
          : entry.agent === 'gemini' ? 'gemini --resume ' + nativeSession : nativeSession}</code></small>}
        {(error || (state.error && !state.released)) && <div role="alert">{error || state.error}</div>}
        {entry.target && (
          <div hidden={state.released || resuming}>
            <Composer
              entry={entry}
              state={state}
              status={releasing ? '正在释放会话…' : status}
              drawer={drawer}
              bottom={bottom}
              onChange={onChange}
            />
          </div>
        )}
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
const emptyHome: Home = {
  sessions: [], more: false, projects: [], devices: [], discoveryError: false,
  features: { devices: false, login: false },
};
function directChatDevice(id: string) {
  const params = new URLSearchParams(location.search);
  if (params.has('pair') || params.has('file')) return undefined;
  return /^s\/([\w.-]{1,64})\/[\w.-]{1,64}\/[^/]+$/.exec(id)?.[1];
}
const lastConversationKey = 'cocell.last-conversation';
const lastAgentKey = (device: string) => 'cocell.last-agent.' + device;

function standaloneApp() {
  return matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

function restoreLastConversation() {
  if (location.pathname !== '/' || location.search || location.hash || !standaloneApp()) return;
  try {
    const id = localStorage.getItem(lastConversationKey);
    if (!id || !directChatDevice(id)) return;
    history.replaceState(history.state, '', '#' + id);
    return id;
  } catch {}
}

function App({ restoredConversation }: { restoredConversation?: string }) {
  const [homeResponse, setHome] = useState<Home | null>();
  const signedOut = useRef(false);
  const restoring = useRef(restoredConversation);
  const lastOpened = useRef('');
  const [target, pick] = useState('');
  const [lastAgents, setLastAgents] = useState<Partial<Record<string, string>>>({});
  const [projectTab, setProjectTab] = useState<'active' | 'completed' | 'archived'>('active');
  const [tab, setTab] = useState<'recent' | 'projects'>('recent');
  const [onlyCurrentProject, setOnlyCurrentProject] = useState(false);
  const [recentSort, setRecentSort] = useState<RecentSort>(() => {
    try { return localStorage.getItem('cocell.recent-sort') === 'created' ? 'created' : 'updated'; }
    catch { return 'updated'; }
  });
  const [query, search] = useState('');
  const [error, setError] = useState('');
  const [homeError, setHomeError] = useState('');
  const [pending, setPending] = useState('');
  const [notice, setNotice] = useState('');
  const [navigation, setNavigation] = useState<NavigationPanel>();
  const [switching, setSwitching] = useState('');
  const [switchError, setSwitchError] = useState('');
  const agentLookup = useRef<AbortController>(undefined);
  const agentTrigger = useRef<HTMLButtonElement>(null);
  const [narrow, setNarrow] = useState(() => matchMedia('(max-width:760px)').matches);
  useEffect(() => {
    const media = matchMedia('(max-width:760px)');
    const update = () => setNarrow(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  const [drawer, showDrawer] = useState(false);
  useEffect(() => {
    if (!drawer && !navigation) return;
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        if (navigation === 'devices' && !narrow) agentTrigger.current?.focus();
        if (navigation === 'devices') cancelAgentLookup();
        showDrawer(false);
        setNavigation(undefined);
      }
    };
    const wide = matchMedia('(min-width:761px)');
    const close = () => showDrawer(false);
    wide.addEventListener('change', close);
    window.addEventListener('keydown', escape);
    return () => {
      wide.removeEventListener('change', close);
      window.removeEventListener('keydown', escape);
    };
  }, [drawer, navigation, narrow]);
  const [collapsed, collapse] = useState(false);
  const [hash, setHash] = useState(location.hash.slice(1));
  const [extra, setExtra] = useState<Entry>();
  const [sync, setSync] = useState<{ target?: string; agent?: string }>();
  const limit = useRef(100);
  const timer = useRef<number>(0);
  const homeRequest = useRef<{ key: string; controller: AbortController; promise: Promise<void> }>(undefined);
  const page = route(hash);
  const sessionDevice = directChatDevice(page.session);
  const directSession = sessionDevice ? page.session : '';
  const home = homeResponse ?? (homeResponse === undefined && directSession ? emptyHome : homeResponse);
  const homeReady = !!homeResponse;
  const drawerOpen=useRef(drawer);
  useEffect(()=>{
    drawerOpen.current=drawer;
    if (drawer && !document.hidden) void load();
  },[drawer]);
  const shell = useMobileViewport(!!home);
  const entry =
    home?.sessions.find((s) => matchesSession(s, page.session)) ||
    (matchesSession(home?.selected, page.session) ? home?.selected : undefined) ||
    (matchesSession(extra, page.session) ? extra : undefined) ||
    (directSession ? { id: directSession, target: '', cwd: '', agent: '', title: '', updated: 0 } : undefined);
  const device = homeResponse?.features.devices === false ? 'local' : entry?.target ? deviceOf(entry.target) : sessionDevice || page.device;
  const activeDevice = useRef('');
  activeDevice.current = device;
  const devices = home?.devices ?? [];
  const deviceOnline = devices.some((item) => item.id === device && item.online);
  let lastDevice: string | null = null;
  try { lastDevice = localStorage.getItem('cocell.last-device'); } catch {}
  const initialDevice = home?.features.devices
    ? (devices.find(({ id, online }) => online && id === lastDevice) ?? devices.find(({ online }) => online))?.id
    : undefined;

  function openedConversation(entry: Entry) {
    if (signedOut.current || location.hash !== '#' + entry.id) return;
    setExtra(entry);
    restoring.current = undefined;
    if (lastOpened.current === entry.id || !standaloneApp()) return;
    lastOpened.current = entry.id;
    try { localStorage.setItem(lastConversationKey, entry.id); } catch {}
  }

  function missingConversation(id: string) {
    if (restoring.current !== id || location.hash !== '#' + id) return false;
    restoring.current = undefined;
    try {
      if (localStorage.getItem(lastConversationKey) === id) localStorage.removeItem(lastConversationKey);
    } catch {}
    history.replaceState(history.state, '', '/');
    window.dispatchEvent(new Event('hashchange'));
    return true;
  }

  function cancelAgentLookup() {
    agentLookup.current?.abort();
    agentLookup.current = undefined;
    setSwitching('');
  }

  async function switchAgent(id: string, replace = false) {
    cancelAgentLookup();
    setSwitchError('');
    const controller = new AbortController();
    agentLookup.current = controller;
    setSwitching(id);
    const source = location.hash;
    try {
      const params = new URLSearchParams({ device: id, sort: 'updated', limit: '1' });
      const result = await api<Home>('home?' + params, undefined,
        AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]));
      if (controller.signal.aborted || location.hash !== source) return;
      if (result.login) {
        window.dispatchEvent(new Event('signedout'));
        return;
      }
      if (!result.devices.some((item) => item.id === id && item.online))
        throw Error('该 Agent 已离线，请刷新后重试');
      const latest = result.sessions[0];
      const address = latest?.id ?? deviceHref(id).slice(1) + '/new';
      pick('');
      search('');
      setTab('recent');
      setProjectTab('active');
      collapse(false);
      limit.current = 100;
      setExtra(latest);
      setNavigation(undefined);
      showDrawer(false);
      if (replace) {
        history.replaceState(history.state, '', '#' + address);
        window.dispatchEvent(new Event('hashchange'));
      } else if (location.hash !== '#' + address) location.hash = address;
    } catch (error) {
      if (!controller.signal.aborted && location.hash === source)
        setSwitchError((error as Error).message);
    } finally {
      if (agentLookup.current === controller) {
        agentLookup.current = undefined;
        setSwitching('');
      }
    }
  }

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (!hash && !params.has('pair') && !params.has('file') && initialDevice)
      void switchAgent(initialDevice, true);
  }, [hash, initialDevice]);
  useEffect(() => {
    if (device && device !== 'local') {
      try { localStorage.setItem('cocell.last-device', device); } catch {}
    }
  }, [device]);
  useEffect(() => {
    document.title = device ? deviceName(device) + ' · CoCell' : 'CoCell';
  }, [device]);
  function cancelHome() {
    homeRequest.current?.controller.abort();
    homeRequest.current = undefined;
  }
  async function load() {
    if (signedOut.current) return;
    const source = location.hash;
    const current = route(source.slice(1));
    const sessionDevice = directChatDevice(current.session);
    const params = new URLSearchParams({
      view: 'agent',
      device: sessionDevice ?? current.device,
      selected: sessionDevice ? '' : current.session,
      limit: String(limit.current),
      sort: recentSort,
    });
    const key = 'home?' + params;
    if (homeRequest.current?.key === key) return homeRequest.current.promise;
    cancelHome();
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(35000)]);
    const isCurrent = () => !controller.signal.aborted && !signedOut.current && location.hash === source;
    const promise = (async () => {
      try {
        const h = await api<Home>(key, undefined, signal);
        if (!isCurrent()) return;
        if (h.login) {
          window.dispatchEvent(new Event('signedout'));
          return;
        }
        setHomeError('');
        setHome(h);
      } catch (error) {
        if (isCurrent()) setHomeError((error as Error).message);
      } finally {
        if (homeRequest.current?.controller === controller) homeRequest.current = undefined;
      }
    })();
    homeRequest.current = { key, controller, promise };
    return promise;
  }
  const soon = () => {
    clearTimeout(timer.current);
    timer.current = window.setTimeout(load, 450);
  };
  useEffect(() => {
    const logout = () => {
      cancelAgentLookup();
      showDrawer(false);
      setNavigation(undefined);
      signedOut.current = true;
      loginGeneration++;
      readings.clear();
      cancelHome();
      clearTimeout(timer.current);
      setHome(null);
      setExtra(undefined);
      setError('');
      setHomeError('');
    };
    const nav = () => {
      showDrawer(false);
      cancelAgentLookup();
      setNavigation(undefined);
      cancelHome();
      clearTimeout(timer.current);
      const nextHash = location.hash.slice(1);
      if (nextHash !== restoring.current) restoring.current = undefined;
      if (nextHash !== lastOpened.current) lastOpened.current = '';
      const next = route(nextHash);
      setHash(nextHash);
      setSync(undefined);
      if (!next.session && next.device !== activeDevice.current) {
        pick('');
        search('');
        setTab('recent');
        setProjectTab('active');
        collapse(false);
        setExtra(undefined);
        limit.current = 100;
      }
      if (home !== null) void load();
      setError('');
      setHomeError('');
      setNotice('');
    };
    window.addEventListener('signedout', logout);
    window.addEventListener('hashchange', nav);
    if (homeResponse !== null) void load();
    const id = setInterval(() => {
      if (!document.hidden && home !== null && (!matchMedia('(max-width:760px)').matches || !route(location.hash.slice(1)).session || drawerOpen.current)) void load();
    }, 12000);
    return () => {
      clearInterval(id);
      clearTimeout(timer.current);
      cancelHome();
      window.removeEventListener('signedout', logout);
      window.removeEventListener('hashchange', nav);
    };
  }, [homeResponse === null, recentSort]);
  const all = (home?.projects || []).filter((p) => deviceOf(p.target) === device);
  const changing = all.some((p) => p.status === 'pending');
  useEffect(() => {
    if (!changing) return;
    // A restore runs asynchronously. Refresh discovery only while the job is pending.
    const controller = new AbortController();
    let timer: number;
    const poll = async () => {
      try {
        if (!document.hidden) {
          await api(
            'refresh',
            {},
            AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
          );
          if (!controller.signal.aborted) await load();
        }
      } catch {
        // Regular home polling still reports connection failures.
      }
      if (!controller.signal.aborted) timer = window.setTimeout(poll, 3000);
    };
    timer = window.setTimeout(poll, 1400);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [changing, device]);
  const projects = all.filter((p) => p.status !== 'archived');
  const activeProjects = projects.filter((p) => p.status === 'active');
  const groups = {
    active: projects.filter((p) => p.status !== 'completed'),
    completed: projects.filter((p) => p.status === 'completed'),
    archived: all.filter((p) => p.status === 'archived'),
  };
  const project = activeProjects.find((p) => p.target === target) ||
    activeProjects.find((p) => p.online) || activeProjects[0];
  // Keep a draft on its original project when the catalog refreshes.
  useEffect(() => {
    if (project && !target && !entry) pick(project.target);
  }, [project?.target, target, entry]);
  if (home === null)
    return (
      <Login
        done={() => {
          signedOut.current = false;
          setHome(undefined);
        }}
      />
    );
  if (!home)
    return (
      <main className="login">
        {homeError && page.session ? (
          <div>
            <p role="alert">{homeError}</p>
            <button onClick={load}>重试</button>
            <a href="/">返回对话</a>
          </div>
        ) : homeError ? <button onClick={load}>{navigator.onLine?'加载失败，重试':'当前离线，联网后重试'}</button> : <LoaderCircle className="spin" />}
      </main>
    );
  const params = new URLSearchParams(location.search);
  const pairingCode = params.get('pair');
  if (home.features.devices && pairingCode !== null) return <DevicePairing code={pairingCode} />;
  const file = params.get('file'),
    fileTarget = params.get('target');
  if (file && fileTarget && !fileTarget.endsWith('/' + deviceWorkspaceScope))
    return (
      <div className="preview standalone">
        <Browser
          target={fileTarget}
          initial={file}
          line={Number(params.get('line')) || undefined}
          exitHref={'/' + (location.hash || (home.features.devices ? deviceHref(deviceOf(fileTarget)) : ''))}
        />
      </div>
    );
  const sessions = home.sessions.filter((s) => deviceOf(s.target) === device);
  let lastAgent = lastAgents[device];
  if (lastAgent === undefined) {
    try { lastAgent = localStorage.getItem(lastAgentKey(device)) ?? undefined; } catch {}
  }
  const agents = project?.agents ?? [];
  const selected = lastAgent && agents.includes(lastAgent)
    ? lastAgent
    : agents.find((name) => name === 'codex') ?? agents[0];
  const showNew = page.create;
  const match = (s: string) => s.toLowerCase().includes(query.toLowerCase());
  function select(t: string) {
    pick(t);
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
  function showHistory(current?: string, tool?: string) {
    setNotice('');
    setSync({ target: current, agent: tool });
  }
  const available = !!project?.online && !!selected;
  const currentProject = entry ? entry.target : project?.conversationTarget ?? project?.target;
  const filterByProject = onlyCurrentProject && !!currentProject;
  const recent = sessions.filter((s) =>
    (!filterByProject || s.target === currentProject) &&
    match(s.title + ' ' + deviceOf(s.target) + '/' + projectName(s.target) + ' ' + s.agent));
  const filtered = groups[projectTab].filter((p) => match(p.target));
  const onlineProjectCount = all.filter((p) => p.online).length;
  async function projectAction(target: string, action: string) {
    await api('project-status', { target, action });
    // Connector publishes a fresh snapshot on its next scan.
    for (const wait of [300, 900, 1500]) {
      if (device !== activeDevice.current) return;
      await new Promise((resolve) => setTimeout(resolve, wait));
      const { status } = await api<{ status?: string }>('refresh', { target });
      await load();
      if (status === 'failed') throw Error('项目操作失败，请检查设备');
      if (
        status === 'pending' ||
        status ===
          (action === 'archive' ? 'archived' : action === 'complete' ? 'completed' : 'active')
      )
        return;
    }
    setNotice('设备已接收请求，请刷新查看进度');
  }
  async function createProject(name: string) {
    const target = device + '/' + name;
    await projectAction(target, 'create');
    if (device !== activeDevice.current) return;
    setProjectTab('active');
    newChat(target);
  }
  const changeStatus = (p: Project, archive = false) =>
    run('status', async () => {
      await projectAction(
        p.target,
        archive ? 'archive' : p.status === 'active' ? 'complete' : 'restore',
      );
      if (device !== activeDevice.current) return;
      if (archive || p.status !== 'active') setProjectTab(archive ? 'archived' : 'active');
      await load();
    });
  const refresh = () =>
    run('refresh', async () => {
      await api('refresh', {});
      await load();
    });
  const logout = () =>
    run('logout', async () => {
      await api('logout', {});
      try { localStorage.removeItem(lastConversationKey); } catch {}
      location.hash = '';
      window.dispatchEvent(new Event('signedout'));
    });
  const showNavigation = (panel?: NavigationPanel) => {
    showDrawer(false);
    if (panel !== 'devices') cancelAgentLookup();
    setSwitchError('');
    setNavigation(panel);
  };
  const navigationBar = (
    <MobileNavigation
      device={device}
      canSwitch={home.features.devices}
      conversationsOpen={!!device && (drawer || (!entry && !showNew && tab === 'recent'))}
      panel={navigation}
      showPanel={showNavigation}
      conversations={() => {
        setNavigation(undefined);
        setTab('recent');
        search('');
        if (!device && initialDevice) void switchAgent(initialDevice, true);
        else if (entry || showNew) showDrawer(!drawer);
      }}
    />
  );
  const settingsPage = navigation === 'settings' && (
    <AppSettings
      devices={home.features.devices}
      refresh={refresh}
      logout={home.features.login ? logout : undefined}
      signingOut={pending === 'logout'}
      error={error}
      close={() => setNavigation(undefined)}
    />
  );
  const inlineAgentPicker = navigation === 'devices' && !narrow && hash !== 'devices';
  const modalOpen = !!navigation && !inlineAgentPicker;
  const navOpen = drawer || modalOpen;
  const agentPicker = navigation === 'devices' && (
    <AgentPicker inline={inlineAgentPicker} devices={devices} current={device} switching={switching} error={switchError}
      select={(id) => void switchAgent(id)} close={() => showNavigation()} />
  );
  if (hash === 'devices' && home.features.devices)
    return (
      <main ref={shell} className="agent-home">
        <div className="picker-inner" inert={!!navigation}>
          <Brand />
          <Devices projects={home.projects} refresh={refresh} />
        </div>
        {settingsPage}
        {navigationBar}
        {agentPicker}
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
      {homeReady ? <aside inert={modalOpen}>
        <div className="top">
          <Brand />
          {drawer && (
            <button className="icon" aria-label="关闭导航" onClick={() => showDrawer(false)}>
              <X />
            </button>
          )}
        </div>
        {home.features.devices && (
          <div className="sidebar-agent">
            <button type="button" ref={agentTrigger} className="switch-agent" aria-label="切换 Agent"
              aria-expanded={inlineAgentPicker} aria-controls={inlineAgentPicker ? 'agent-picker' : undefined}
              onClick={() => showNavigation(inlineAgentPicker ? undefined : 'devices')}>
              <span className={'dot ' + (deviceOnline ? 'live' : '')} />
              <strong className="grow">{device ? deviceName(device) : '选择 Agent'}</strong>
              切换 <ArrowLeftRight />
            </button>
            {inlineAgentPicker && agentPicker}
          </div>
        )}
        {!device && (
          <p role={error || switchError ? 'alert' : 'status'}>
            {error || switchError || (switching ? '正在打开 Agent…' : '请选择在线 Agent')}
          </p>
        )}
        <button className="new new-session" disabled={!device} onClick={() => newChat(entry?.target || target)}>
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
        {tab === 'recent' && (
          <label className="recent-project-filter">
            <input
              type="checkbox"
              checked={filterByProject}
              disabled={!currentProject}
              onChange={(e) => setOnlyCurrentProject(e.currentTarget.checked)}
            />
            只展示当前项目对话
          </label>
        )}
        {tab === 'recent' && (
          <div className="history-sync">
            <button
              disabled={!all.some((p) => p.online)}
              onClick={() =>
                showHistory(
                  all.find((p) => p.target === entry?.target)?.target ?? (showNew ? project?.target : undefined),
                  entry?.agent ?? selected,
                )
              }
            >
              <History />
              原生对话
            </button>
            <select
              aria-label="近期对话排序"
              value={recentSort}
              onChange={(event) => {
                const sort = event.currentTarget.value === 'created' ? 'created' : 'updated';
                limit.current = 100;
                try { localStorage.setItem('cocell.recent-sort', sort); } catch {}
                setRecentSort(sort);
              }}
            >
              <option value="updated">按更新时间</option>
              <option value="created">按创建时间</option>
            </select>
          </div>
        )}
        {tab === 'recent' && home.recentError && <small className="warn">近期对话暂时无法同步</small>}
        {home.discoveryError && <small className="warn">连接 CoCell 失败</small>}
        {error && !showNew && <p role="alert">{error}</p>}

        {tab === 'projects' && deviceOnline && (
          <NewProject key={device} device={device} submit={createProject} />
        )}
        {tab === 'projects' && (
          <div className="project-filter">
            {(['active', 'completed', 'archived'] as const).map((status) => (
              <button
                key={status}
                aria-pressed={projectTab === status}
                onClick={() => setProjectTab(status)}
              >
                {{ active: '进行中', completed: '已完成', archived: '已归档' }[status]}{' '}
                {groups[status].length}
              </button>
            ))}
          </div>
        )}
        <div className="list">
          {tab === 'recent' ? (
            recent.length ? (
              recent.map((s) => (
                <a
                  key={s.id}
                  className={'row ' + (matchesSession(s, hash) ? 'current' : '')}
                  onClick={() => showDrawer(false)}
                  href={'#' + sessionHash(s)}
                  aria-current={matchesSession(s, hash) ? 'page' : undefined}
                  title={[s.title || '新对话', projectName(s.target), label(s.agent), date(recentSort === 'created' ? s.created ?? s.updated : s.updated)]
                    .filter(Boolean)
                    .join(' · ')}
                >
                  <MessageSquare />
                  <span className="grow session-title">
                    {s.title || '新对话'} · {projectName(s.target)}
                    {label(s.agent) !== 'Codex' && ' · ' + label(s.agent)}
                  </span>
                  {s.waiting && <em>待回复</em>}
                  {s.busy && <LoaderCircle className="spin" aria-label="生成中" />}
                </a>
              ))
            ) : (
              <div className="empty">
                <MessagesSquare />
                {query ? '未找到对话' : filterByProject ? '暂无当前项目的近期对话' : '暂无近期对话'}
              </div>
            )
          ) : filtered.length ? (
            filtered.map((p) => (
              <div className="project-item" key={p.target}>
                <button
                  className="row"
                  disabled={
                    p.status === 'archived' || p.status === 'pending' || p.status === 'failed'
                  }
                  onClick={() => p.status === 'completed' ? showHistory(p.target) : newChat(p.target)}
                >
                  <span className={'dot ' + (p.online ? 'live' : '')} />
                  <div className="grow">
                    <strong>{projectName(p.target)}</strong>
                    <small>
                      {p.status === 'active'
                        ? p.online
                          ? p.agents.map(label).join(' / ')
                          : '离线'
                        : p.status === 'pending'
                          ? '正在处理…'
                          : p.status === 'failed'
                            ? '操作失败 · 请检查设备'
                            : p.status === 'completed'
                              ? '已完成 · 满 24 小时归档'
                              : '已归档'}
                    </small>
                  </div>
                </button>
                {(p.status === 'active' || p.status === 'completed') && p.managed != null && p.connected && (
                  <button
                    className="project-action"
                    aria-label={'立即归档 ' + projectName(p.target)}
                    disabled={!!pending}
                    onClick={() => changeStatus(p, true)}
                  >
                    归档
                  </button>
                )}
                {p.managed != null && (
                  <button
                    className="project-action"
                    disabled={
                      !!pending || !p.connected || p.status === 'pending' || p.status === 'failed'
                    }
                    aria-label={(p.status === 'active' ? '标记完成 ' : '恢复 ') + projectName(p.target)}
                    onClick={() => changeStatus(p)}
                  >
                    {p.status === 'active'
                      ? '完成'
                      : p.status === 'pending'
                        ? '处理中'
                        : p.status === 'failed'
                          ? '失败'
                          : '恢复'}
                  </button>
                )}
              </div>
            ))
          ) : (
            <div className="empty">
              <Folder />
              {query
                ? '没有匹配的项目'
                : {
                    active: '暂无进行中的项目',
                    completed: '暂无已完成项目',
                    archived: '暂无归档项目',
                  }[projectTab]}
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
          <button className="desktop" onClick={() => showNavigation('settings')}>
            <Settings />
            设置
          </button>
        </div>
        <div className="bottom">
          <span className={'dot ' + (deviceOnline ? 'live' : '')} />
          {home.discoveryError
            ? '连接中断'
            : onlineProjectCount + ' 个项目在线'}
        </div>
      </aside> : (
        <aside>
          <div className="top"><Brand /></div>
          <div className="empty">
            {homeError ? (
              <><p role="alert">{homeError}</p><button onClick={load}>重新加载导航</button></>
            ) : <p role="status">正在加载导航…</p>}
          </div>
        </aside>
      )}
      {homeReady && sync && (
        <HistorySync
          projects={all}
          target={sync.target}
          initialAgent={sync.agent}
          close={() => setSync(undefined)}
          open={async (target, agent, sid) => {
            const opened = await api<Entry>('open', { target, agent, sid });
            setExtra(opened);
            const address = sessionHash(opened);
            if (location.hash === '#' + address) void load();
            else location.hash = address;
          }}
        />
      )}
      {entry ? (
        <Chat
          key={entry.id}
          capabilities={entry.capabilities ?? home.projects.find((p) => p.target === entry.target)?.capabilities}
          drawer={navOpen}
          entry={entry}
          onEntry={openedConversation}
          onMissing={missingConversation}
          toggle={() => collapse((c) => !c)}
          onChange={soon}
        />
      ) : (
        <section className="start" inert={navOpen}>
          <header>
            <button
              aria-label="切换侧栏"
              className="desktop icon"
              onClick={() => collapse((c) => !c)}
            >
              <PanelLeft />
            </button>
            <div className="grow">
              {device ? deviceName(device) + ' · 工作区' : '工作区'}
            </div>
            {project && (
              <Preview key={project.target} target={project.target} capabilities={project.capabilities} />
            )}
          </header>
          <div className="startbody">
            <div className="panel">
              <div className="hero">
                <Mark />
              </div>
              <h1>新对话</h1>
              {!project && deviceOnline && (
                <NewProject key={device} device={device} submit={createProject} />
              )}
              {project && (
                <>
                  <label htmlFor="project">项目</label>
                  <select id="project" value={project.target} onChange={(e) => select(e.target.value)}>
                    {activeProjects.map((p) => (
                      <option key={p.target} value={p.target}>
                        {projectName(p.target)}
                        {p.online ? '' : ' · 离线'}
                      </option>
                    ))}
                  </select>
                  <small className="path">{project.cwd}</small>
                  <label>对话工具</label>
                  <div className="agents">
                    {project.agents.map((a) => (
                      <button
                        className={selected === a ? 'selected' : ''}
                        key={a}
                        onClick={() => {
                          setLastAgents((current) => ({ ...current, [device]: a }));
                          try { localStorage.setItem(lastAgentKey(device), a); } catch {}
                          setNotice('');
                        }}
                      >
                        {label(a)}
                        {selected === a && <Check />}
                      </button>
                    ))}
                  </div>
                </>
              )}
              {!available && (
                <p className="warn">
                  {!project
                    ? deviceOnline ? '暂无进行中的项目。' : device ? '设备离线，请检查连接。' : '请选择设备。'
                    : !project.online
                      ? '项目离线，重连后可查看原生对话。'
                      : '请检查设备的 Agent 服务是否可用。'}
                </p>
              )}
              {project && selected && available && (showNew || !narrow) && (
                <FirstMessage
                  key={project.target + '/' + selected}
                  target={project.target}
                  agent={selected}
                  drawer={navOpen}
                  created={(e) => {
                    setExtra(e);
                    location.hash = sessionHash(e);
                  }}
                />
              )}
              {error && <p role="alert">{error}</p>}
              {project && (
                <div className="between">
                  <strong>项目对话</strong>
                  <button disabled={!available || !!pending} onClick={() => showHistory(project.target, selected)}>
                    <History />
                    原生对话
                  </button>
                </div>
              )}
              {notice && <small>{notice}</small>}
              {sessions
                .filter((s) => s.target === (project?.conversationTarget ?? project?.target) && s.agent === selected)
                .map((s) => (
                  <a className="row" href={'#' + sessionHash(s)} key={s.id}>
                    <div className="grow">
                      <strong>{s.title || '新对话'}</strong>
                    </div>
                    <time>{date(recentSort === 'created' ? s.created ?? s.updated : s.updated)}</time>
                  </a>
                ))}
            </div>
          </div>
        </section>
      )}
      {homeReady && settingsPage}
      {homeReady && navigationBar}
      {homeReady && !inlineAgentPicker && agentPicker}
    </main>
  );
}
if (new URL(import.meta.url).pathname.startsWith('/assets/') && 'serviceWorker' in navigator && window.isSecureContext && window.top === window.self) {
  window.addEventListener('load',()=>{
    const build=new URL(import.meta.url).pathname.split('/').pop();
    void navigator.serviceWorker.register('/sw.js?build='+build).catch(()=>{});
  },{once:true});
}
createRoot(document.getElementById('root')!).render(<Suspense fallback={<main className="empty">加载中…</main>}><App restoredConversation={restoreLastConversation()} /></Suspense>);
