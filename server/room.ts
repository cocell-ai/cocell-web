import { decodeReply, encodeReply } from './async-prompts.ts';
import { nativeCommand } from './native-config.ts';
import { NativeRpc } from './native-rpc.ts';
import { socketPath } from './mode.ts';
import type { NativeAdapter, NativeHooks } from './native-types.ts';
import { randomUUID } from 'node:crypto';
import type { SessionUpdate, SessionConfigOption, ElicitationSchema, ElicitationContentValue } from '@cocell/acp-chat';
import { initialState, reduceEvent } from '@cocell/acp-chat/state';
import type { ChatEvent } from '@cocell/acp-chat';
import type { AsyncPrompt, ConversationHistory, EventData, Question, Skill } from '../shared.ts';
import { discoveryError, projectAt, refreshWorkspace } from './catalog.ts';
import { change, markOpened, remember, visible, type NativeEntry as Entry } from './sessions.ts';
import { preparePrompt, promptParts, type FirstPrompt, type PromptInput } from './prompt.ts';
import { summary } from './compact.ts';
import { transcriptPage, TranscriptVersions } from './transcript-window.ts';
import { NativeSessionInUse, Problem } from './problem.ts';

type InitializeResponse = {
  steering: boolean;
  agentCapabilities?: {
    loadSession?: boolean;
    promptCapabilities?: { image?: boolean; embeddedContext?: boolean };
    sessionCapabilities?: { list?: object; close?: object };
  };
};
type ListSessionsResponse = {
  sessions: Array<{ sessionId: string; cwd: string; title?: string; updatedAt?: string; timeLabel?: string }>;
  nextCursor?: string | null;
};
type PromptResponse = { stopReason: 'end_turn' | 'cancelled' | 'max_tokens' | 'max_turn_requests' | 'refusal' };
type NativeConnection = {
  signal: AbortSignal;
  close(): void;
  agent: {
    request(method: 'initialize', params: unknown, options?: { cancellationSignal?: AbortSignal }): Promise<InitializeResponse>;
    request(method: 'session/list', params: unknown, options?: { cancellationSignal?: AbortSignal }): Promise<ListSessionsResponse>;
    request(method: 'session/new', params: unknown, options?: { cancellationSignal?: AbortSignal }): Promise<{ sessionId: string; configOptions?: SessionConfigOption[] }>;
    request(method: 'session/load', params: unknown, options?: { cancellationSignal?: AbortSignal }): Promise<{ configOptions?: SessionConfigOption[]; readOnly?: boolean }>;
    request(method: 'session/set_config_option', params: unknown, options?: { cancellationSignal?: AbortSignal }): Promise<{ configOptions?: SessionConfigOption[] }>;
    request<T = any>(method: string, params?: unknown, options?: { cancellationSignal?: AbortSignal }): Promise<T>;
    notify(method: string, params?: unknown): Promise<void>;
  };
};

type Answer = {
  option?: string;
  content?: Record<string, ElicitationContentValue>;
  decline?: boolean;
};
type Listener = (event: EventData) => void;
const rooms = new Map<string, Room>();
const loading = new Map<string, Promise<Room>>();
export function active(id: string) {
  return rooms.get(id);
}

export function deviceRooms(device: string) {
  return [...rooms.values()].filter(r => r.entry.target.split('/')[0] === device).map(r => ({
    id: r.entry.id, sid: r.entry.sid, agent: r.entry.agent, last: r.last,
    busy: r.busy || !!r.queued || r.changing, pending: !!(r.pending.size || r.asyncWaiting),
    releasable: r.closeSupported && r.canRelease && !r.asyncWaiting,
  }));
}

const subscribers = new Map<string, Set<Listener>>();
function inactive(e: Entry, error?: string): EventData {
  const init = shared.get(e.target + '/' + e.agent)?.capabilities?.promptCapabilities;
  return { reset: true, from: 0, items: [], title: e.title, state: {
    busy: false, questions: [], released: e.released, error,
    image: init?.image, embeddedContext: init?.embeddedContext,
  } };
}
function publish(id: string, data: EventData) {
  for (const listener of subscribers.get(id) ?? []) listener(data);
}
type TranscriptPosition = { liveId: string; version: number; start: number };

export function subscribe(e: Entry, listener: Listener, position?: TranscriptPosition) {
  projectFor(e.target, e.agent, e.cwd);
  let listeners = subscribers.get(e.id);
  if (!listeners) subscribers.set(e.id, listeners = new Set());
  let sentVersion = position?.version ?? -1;
  const deliver: Listener = (data) => {
    if (!position) return listener(data);
    if (data.liveId !== position.liveId || data.version === undefined)
      return listener({ ...inactive(e, data.state.error), resync: true });
    if (data.version <= sentVersion) return;
    sentVersion = data.version;
    listener(data);
  };
  listeners.add(deliver);
  const room = active(e.id);
  if (!position) {
    listener(room ? { ...room.snapshot(), reset: true } : inactive(e));
  } else if (!room && !position.liveId) {
    listener({ ...inactive(e), version: 0 });
  } else {
    const from = room?.liveId === position.liveId
      ? room.versions.from(position.version, room.items.length) : undefined;
    if (!room || from === undefined || position.start > room.items.length) {
      listener({ ...inactive(e), resync: true });
    } else {
      const start = Math.max(from, position.start);
      const patch = room.snapshot(start);
      const budget = transcriptPage(room.items).start;
      if (start < budget) {
        listener({ ...inactive(e), resync: true });
      } else {
        listener(patch);
        sentVersion = room.versions.current;
      }
    }
  }
  return () => {
    listeners.delete(deliver);
    if (!listeners.size) subscribers.delete(e.id);
  };
}

// The native cursor selects a batch. end pages within that batch when one turn
// exceeds the browser's byte or message budget. No reader owns a live session.
type HistoryCursor = { cursor?: string; end?: number; anchor?: string };
function decodeCursor(value?: string): HistoryCursor {
  if (!value) return {};
  try {
    if (!value.startsWith('h.')) throw Error();
    const { cursor, end, anchor } = JSON.parse(Buffer.from(value.slice(2), 'base64url').toString());
    if ((cursor !== undefined && typeof cursor !== 'string') ||
        (end !== undefined && (!Number.isSafeInteger(end) || end < 1)) ||
        (anchor !== undefined && typeof anchor !== 'string') || (!cursor && !end)) throw Error();
    return { cursor, end, anchor };
  } catch {
    throw new Problem('对话分页已更新，请刷新后重试', 409);
  }
}

async function storedHistory(e: Entry, token?: string, signal?: AbortSignal, compact = false): Promise<ConversationHistory | undefined> {
  const position = decodeCursor(token);
  const worker = acquire(e.target, e.agent);
  const timeout = AbortSignal.timeout(30000);
  const cancel = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    await worker.ready;
    if (!worker.read) {
      if (token) throw new Problem('对话分页已更新，请刷新后重试', 409);
      // Require an explicit resume before loading an agent that writes during replay.
      e.released = true;
      return { entry: visible(e), items: [], released: true };
    }
    const snapshot = new Room(worker, true);
    const seen = new Set<string>();
    snapshot.entry = e;
    for (;;) {
      cancel.throwIfAborted();
      const result = await worker.read({ sessionId: e.sid, cwd: e.cwd, cursor: position.cursor }, {
        update: (_, update) => snapshot.update(update),
        prompt: (_, prompt) => snapshot.addPrompt(prompt),
        receipt: (_, text) => snapshot.receiveReply(text),
      }, cancel);
      projectFor(e.target, e.agent, e.cwd);
      if (result.active) return;
      if ((position.anchor && result.anchor !== position.anchor) || (position.end ?? 0) > snapshot.items.length)
        throw new Problem('对话分页已更新，请刷新后重试', 409);
      if (!snapshot.items.length && result.next) {
        if (seen.has(result.next) || position.cursor === result.next) throw new Problem('无效的历史分页', 502);
        seen.add(result.next);
        position.cursor = result.next;
        continue;
      }
      const page = transcriptPage(snapshot.items, position.end, compact ? summary(e.id, token) : undefined);
      const next = page.start ? { cursor: position.cursor, end: page.start, anchor: result.anchor } :
        result.next ? { cursor: result.next } : undefined;
      return { entry: visible(e), items: page.items, released: e.released || undefined,
        next: next && 'h.' + Buffer.from(JSON.stringify(next)).toString('base64url') };
    }
  } catch (error) {
    if (error instanceof Problem) throw error;
    throw new Problem('无法读取原生对话历史，请重试', timeout.aborted ? 504 : 503);
  } finally {
    worker.inFlight--;
  }
}

export async function conversation(e: Entry, cursor?: string, windowed = false, version?: number,
  signal?: AbortSignal, compact = false): Promise<ConversationHistory> {
  projectFor(e.target, e.agent, e.cwd);
  let room = active(e.id);
  if (!room && windowed) {
    const page = await storedHistory(e, cursor, signal, compact);
    if (page) return page;
    if (cursor) throw new Problem('对话正在更新，请刷新后重试', 409);
    // A live turn needs its stream and outstanding permission requests reattached.
    signal?.throwIfAborted();
    room = await resumeRoom(e);
  }
  const current = room?.entry ?? e;
  const base = { entry: visible(current), liveId: room?.liveId, released: current.released || undefined };
  if (!windowed) {
    if (cursor) throw new Problem('对话分页已更新，请刷新后重试', 409);
    return { ...base, items: [] };
  }
  let end = room?.items.length ?? 0;
  if (cursor) {
    const [liveId, index, extra] = cursor.split('.');
    end = Number(index);
    if (!room || liveId !== room.liveId || extra !== undefined || !/^\d+$/.test(index || '') ||
        !Number.isSafeInteger(end) || end <= 0 || end > room.items.length)
      throw new Problem('对话分页已更新，请刷新后重试', 409);
    if (version !== undefined && (room.versions.from(version, room.items.length) ?? -1) < end)
      throw new Problem('更早的消息正在更新，请重试', 409);
  }
  if (!room) return { ...base, items: [], start: 0, version: 0 };
  const page = transcriptPage(room.items, end, compact ? summary(e.id,cursor) : undefined);
  return { ...base, ...page, version: room.versions.current,
    next: page.start ? room.liveId + '.' + page.start : undefined };
}

export async function resumeRoom(entry: Entry, first?: FirstPrompt) {
  let room = active(entry.id);
  if (room?.readOnly && first) { room.close(); room = undefined; }
  if (room?.isReleasing) throw new Problem('会话正在释放，请稍后重试', 409);
  const current = room ?? loading.get(entry.id);
  if (current) {
    const loaded = await current;
    if (loaded.readOnly && first) throw new NativeSessionInUse();
    return loaded;
  }
  const pending = start(entry.target, entry.agent, entry, first).finally(() => loading.delete(entry.id));
  loading.set(entry.id, pending);
  return pending;
}

export async function send(e: Entry, input: PromptInput) {
  const first = preparePrompt(input);
  const room = await resumeRoom(e, first);
  await room.submit(first);
  return room.entry;
}

function validatePrompt(room: Room, { images, file }: FirstPrompt) {
  if (
    file !== undefined &&
    (!room.embeddedContext ||
      !file ||
      typeof file.name !== 'string' ||
      !/^[^/\\\x00-\x1f]{1,200}$/.test(file.name) ||
      ['.', '..'].includes(file.name) ||
      /[\uD800-\uDFFF]/u.test(file.name) ||
      typeof file.text !== 'string' ||
      !file.text.length ||
      file.text.includes('\0') ||
      Buffer.byteLength(file.text) > 128 * 1024)
  )
    throw new Problem('请添加 128 KB 以内的 UTF-8 文本文件');

  if (images.length && !room.image) throw new Problem('当前对话不支持此图片');
}

export async function create(target: string, agent: string, input: PromptInput) {
  const first = preparePrompt(input);
  if (
    first.configOptions !== undefined &&
    (!Array.isArray(first.configOptions) ||
      first.configOptions.length > 32 ||
      first.configOptions.some(
        (o) => typeof o?.configId !== 'string' || typeof o.value !== 'string',
      ))
  )
    throw new Problem('无效的对话设置');
  const room = await start(target, agent, undefined, first);
  return room.entry;
}

export async function draft(target: string, agent: string, includeModels = false) {
  const { cwd } = projectFor(target, agent);
  const worker = acquire(target, agent);
  try {
    const init = await worker.ready;
    const capabilities = init.agentCapabilities;
    return {
      image: !!capabilities?.promptCapabilities?.image,
      embeddedContext: !!capabilities?.promptCapabilities?.embeddedContext,
      models: includeModels ? await worker.draftModels(cwd, init) : undefined,
    };
  } finally {
    worker.inFlight--;
  }
}
export function draftSkills(target: string, agent: string) {
  const project = projectAt(target);
  if (!project?.online || !project.agents.includes(agent)) return [];
  return (
    [...rooms.values()]
      .filter(
        (r) =>
          r.entry.target === target &&
          r.entry.agent === agent &&
          r.entry.cwd === project.cwd &&
          r.skillsVersion,
      )
      .sort((a, b) => b.last - a.last)[0]?.skills ?? []
  );
}

async function withSessionList<T>(target: string, agent: string,
  run: (list: (cursor?: string) => Promise<ListSessionsResponse>, cwd: string) => Promise<T>) {
  const { cwd } = projectFor(target, agent);
  const native = nativeCommand(target, agent);
  const worker = native?.list ? undefined : acquire(target, agent);
  const options = deadline();
  try {
    if (worker && !(await worker.ready).agentCapabilities?.sessionCapabilities?.list)
      throw new Problem('该 Agent 不支持列出原生对话', 501);
    const list = async (cursor?: string) => {
      projectFor(target, agent, cwd);
      options.cancellationSignal.throwIfAborted();
      if (native?.list && cursor !== undefined) throw new Problem('无效的会话分页参数');
      const page: ListSessionsResponse = native?.list
        ? await native.list(target.split('/')[0], native.command, cwd, options.cancellationSignal, socketPath)
        : await worker!.conn.agent.request('session/list', { cwd, cursor }, options);
      projectFor(target, agent, cwd);
      return { ...page, sessions: page.sessions.filter((session) =>
        session.cwd === cwd && session.sessionId && session.sessionId.length <= 512) };
    };
    return await run(list, cwd);
  } catch (err) {
    if (err instanceof Problem) throw err;
    if (options.cancellationSignal.aborted) throw new Problem('读取原生对话列表超时，请重试', 504);
    throw new Problem('无法读取原生对话列表，请检查 Agent 和设备状态', 503);
  } finally {
    if (worker) worker.inFlight--;
  }
}

export function history(target: string, agent: string, cursor?: string) {
  return withSessionList(target, agent, async (list) => {
    const page = await list(cursor);
    return {
      sessions: page.sessions.map((session) => ({
        id: session.sessionId, title: (session.title || '').slice(0, 120),
        updated: Date.parse(session.updatedAt || '') || 0, timeLabel: session.timeLabel,
      })),
      next: page.nextCursor || undefined,
    };
  });
}

export function importConversation(target: string, agent: string, sid: string) {
  return withSessionList(target, agent, async (list, cwd) => {
    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await list(cursor);
      const session = page.sessions.find((item) => item.sessionId === sid);
      if (session) {
        const row = remember({ target, cwd, agent, sid, title: (session.title || '').slice(0, 120),
          // CLI lists with only relative times use the import time for Web recents.
          updated: session.timeLabel ? Date.now() : Date.parse(session.updatedAt || '') || 0 });
        await markOpened(row);
        return visible(row);
      }
      cursor = page.nextCursor || undefined;
      if (cursor && seen.has(cursor)) throw new Problem('Agent 返回了重复的对话分页游标', 502);
      if (cursor) seen.add(cursor);
    } while (cursor);
    throw new Problem('在此项目中找不到原生对话', 404);
  });
}

export function projectFor(target: string, agent: string, cwd?: string) {
  const project = projectAt(target);
  if (!project?.online) throw new Problem('项目离线，请刷新后再试', 503);
  if (!project.agents.includes(agent)) throw new Problem('该设备未配置此 Agent', 403);
  if (cwd !== undefined && cwd !== project.cwd) throw new Problem('工作目录已改变，无法打开原对话', 403);
  return project;
}

async function start(target: string, agent: string, e?: Entry, first?: FirstPrompt) {
  const project = projectFor(target, agent, e?.cwd);
  const worker = acquire(target, agent);
  const r = new Room(worker);
  try {
    const init = await worker.ready;
    r.embeddedContext = !!init.agentCapabilities?.promptCapabilities?.embeddedContext;
    r.image = !!init.agentCapabilities?.promptCapabilities?.image;
    r.closeSupported = !!init.agentCapabilities?.sessionCapabilities?.close;
    const api = worker.conn.agent;
    const cwd = project.cwd;
    if (e) {
      if (first) validatePrompt(r, first);
      if (!init.agentCapabilities?.loadSession) throw new Problem('该 Agent 不支持加载对话历史', 501);
      await worker.waitForSession(e.sid);
      projectFor(target, agent, cwd);
      worker.bind(r, e);
      const response = await api.request('session/load', { cwd, sessionId: e.sid }, deadline())
        .catch((error) => {
          if (worker.sessions.get(e.sid) === r) worker.sessions.delete(e.sid);
          throw error;
        });
      r.options = response.configOptions ?? [];
      r.readOnly = !!response.readOnly;
      if (r.readOnly) r.closeSupported = false;
      if (r.readOnly && first) throw new NativeSessionInUse();
    } else {
      if (!first) throw new Problem('请填写首条消息');
      validatePrompt(r, first);
      projectFor(target, agent, cwd);
      const response = await api.request('session/new', { cwd }, deadline());
      if (worker.closed || r.closed) throw new Problem('Agent 已断开');
      r.options = response.configOptions ?? [];
      worker.modelOptions = { cwd, result: Promise.resolve(r.options.filter((o): o is SelectOption => o.type === 'select')) };
      const text = first.text;
      const created = Date.now();
      worker.bind(
        r,
        remember({ target, cwd, agent, sid: response.sessionId,
          title: (text.split('\n')[0] || first.file?.name || '[图片]').slice(0, 120), created, updated: created }),
      );
      if (first.model !== undefined) {
        const option = r.options.find(isModelOption);
        if (!supportsConfigValue(option, first.model)) throw new Problem('所选模型已不可用，请重新选择');
        if (option.currentValue !== first.model) {
          await r.configure(option.id, first.model);
          if (r.options.find((item) => item.id === option.id)?.currentValue !== first.model)
            throw new Problem('Agent 未能切换到所选模型');
        }
      }
      // Remembered preferences are best-effort. An explicit draft selection takes precedence.
      for (const category of ['model', 'effort'] as const) {
        if (category === 'model' && first.model !== undefined) continue;
        const preference = first.preferences?.[category];
        if (typeof preference !== 'string') continue;
        const option = r.options.find((item) => category === 'model'
          ? isModelOption(item)
          : item.category === 'thought_level' || item.id === 'reasoning_effort');
        if (option && supportsConfigValue(option, preference) && option.currentValue !== preference)
          await r.configure(option.id, preference);
      }
      for (const { configId, value } of first.configOptions ?? []) {
        const option = r.options.find((item) => item.id === configId);
        if (!supportsConfigValue(option, value)) throw new Problem('所选会话设置已不可用，请重新选择');
        if (option.currentValue !== value) await r.configure(configId, value);
        if (r.options.find((item) => item.id === configId)?.currentValue !== value)
          throw new Problem('Agent 未能应用所选会话设置');
      }
      await markOpened(r.entry);
      await r.send(first);
    }
    if (worker.closed || r.closed) throw new Problem('Agent 已断开');
    projectFor(target, agent, cwd);
    rooms.set(r.entry.id, r);
    r.entry.released = false;
    publish(r.entry.id, { ...r.snapshot(), reset: true });
    return r;
  } catch (err) {
    const reason = (err as { data?: { reason?: string } })?.data?.reason;
    if (reason === 'thread_active_writer') {
      if (e) e.released = true;
      r.close();
      throw new NativeSessionInUse();
    }
    r.close();
    if (err instanceof Problem) throw err;
    throw new Problem('Agent 连接失败，请检查服务、登录状态和项目权限', 503);
  } finally {
    worker.inFlight--;
  }
}
function deadline() {
  return { cancellationSignal: AbortSignal.timeout(30000), stopWaitingOnCancel: true };
}

const shared = new Map<string, Worker>();
function acquire(target: string, agent: string) {
  const key = target + '/' + agent;
  let worker = shared.get(key);
  if (worker) shared.delete(key);
  else {
    if (shared.size >= 16) {
      const idle = [...shared.values()].find((candidate) => candidate.idle);
      if (!idle) throw new Problem('连接数已达上限，请稍后再试');
      idle.close();
    }
    worker = new Worker(target, agent, key);
  }
  shared.set(key, worker);
  worker.lastUsed = Date.now();
  worker.inFlight++;
  return worker;
}

const idleTimeout = 30 * 60_000;
function expireIdle() {
  const cutoff = Date.now() - idleTimeout;
  for (const room of rooms.values()) {
    if (room.last > cutoff || !room.canRelease || room.asyncWaiting) continue;
    if (room.items.some((item) => item.kind === 'child' &&
        (item.child.state?.state === 'running' || item.child.state?.state === 'requires_action'))) continue;
    room.close();
  }
  for (const worker of shared.values()) {
    if (worker.idle && worker.lastUsed <= cutoff) worker.close();
  }
}
setInterval(expireIdle, 30_000).unref();

export async function reconcileWorkers() {
  if (discoveryError) return;
  const activeTargets = new Set(Array.from(rooms.values(), (room) => room.entry.target));
  await Promise.all(Array.from(activeTargets, refreshWorkspace));
  for (const room of rooms.values()) {
    const { target, cwd, agent } = room.entry;
    const project = projectAt(target);
    if (!project?.online || project.cwd !== cwd || !project.agents.includes(agent))
      room.close('项目已变更或离线，请重新打开对话');
  }
  for (const worker of shared.values()) {
    const project = projectAt(worker.target);
    if (worker.idle && (!project?.online || !project.agents.includes(worker.agent))) worker.close();
  }
}

export function closeWorkers() {
  for (const worker of shared.values()) worker.close();
}

class Worker {
  conn: NativeConnection;
  ready: Promise<InitializeResponse>;
  capabilities?: InitializeResponse['agentCapabilities'];
  modelOptions?: { cwd: string; result: Promise<SelectOption[]> };
  supportsSteering = false;
  sessions = new Map<string, Room>();
  private closingSessions = new Map<string, Promise<unknown>>();
  inFlight = 0;
  get idle() {
    return this.inFlight === 0 && !this.sessions.size && !this.closingSessions.size;
  }
  // Some agents publish their commands before session/new returns its session ID.
  private earlyCommands = new Map<string, SessionUpdate>();
  closed = false;
  readonly read: NativeAdapter['read'];
  lastUsed = Date.now();
  readonly target: string;
  readonly agent: string;
  readonly key: string;
  constructor(target: string, agent: string, key: string) {
    this.target = target;
    this.agent = agent;
    this.key = key;
    const hooks: NativeHooks = {
      prompt: (id, prompt) => this.sessions.get(id)?.addPrompt(prompt),
      receipt: (id, text) => this.sessions.get(id)?.receiveReply(text) ?? false,
      update: (sessionId, update) => {
        const room = this.sessions.get(sessionId);
        if (room) room.update(update);
        else if (update.sessionUpdate === 'available_commands_update') {
          if (this.earlyCommands.size >= 16)
            this.earlyCommands.delete(this.earlyCommands.keys().next().value!);
          this.earlyCommands.set(sessionId, update);
        }
      },
      busy: (sessionId, value, reason) => this.sessions.get(sessionId)?.nativeBusy(value, reason),
      ask: async (method, params, signal) => {
        const room = this.sessions.get(params.sessionId);
        if (method === 'session/request_permission') {
          const a = await room?.ask({ type: 'permission', id: randomUUID(), request: params }, signal);
          return {
            outcome: a?.option
              ? { outcome: 'selected', optionId: a.option }
              : { outcome: 'cancelled' },
          };
        }
        if (room && method === 'elicitation/url') {
          const link = typeof params.url === 'string' && URL.parse(params.url);
          if (!link || link.protocol !== 'https:' || link.username || link.password) {
            room.update({ sessionUpdate: 'notice', severity: 'warning', title: '外部验证链接无效，仅支持 HTTPS' });
            return { action: 'cancel' };
          }
          const answer = await room.ask({
            type: 'question', id: randomUUID(), message: params.message || '外部验证',
            schema: { type: 'object', properties: {} }, externalUrl: link.href,
          }, signal);
          return { action: answer.content?.confirmed === true ? 'accept' : answer.decline ? 'decline' : 'cancel' };
        }
        if (!room || params.mode !== 'form' || !params.requestedSchema) return { action: 'cancel' };
        const a = await room.ask({
          id: randomUUID(),
          type: 'question',
          message: params.message,
          schema: params.requestedSchema as ElicitationSchema,
        }, signal);
        return a.content
          ? { action: 'accept', content: a.content }
          : { action: a.decline ? 'decline' : 'cancel' };
      },
    };
    const native = nativeCommand(target, agent);
    if (!native) throw new Problem('该设备未配置此 Agent', 403);
    const rpc = new NativeRpc(target.split('/')[0], native.command, socketPath);
    const adapter = native.adapter(rpc, hooks);
    this.read = adapter.read;
    this.conn = {
      signal: rpc.signal,
      close: () => rpc.close(),
      agent: {
        request: (method: string, params?: unknown, options?: { cancellationSignal?: AbortSignal }) =>
          adapter.request(method, params, options?.cancellationSignal),
        notify: (method: string, params?: unknown) => adapter.notify(method, params),
      },
    };
    this.conn.signal.addEventListener('abort', () => this.close('Agent 已断开，请重新打开对话'), {
      once: true,
    });

    this.ready = this.conn.agent.request('initialize', {}, deadline()).then((init) => {
      this.capabilities = init.agentCapabilities;
      this.supportsSteering = init.steering;
      return init;
    });
    this.ready.catch(() => this.close('Agent 初始化失败'));
  }
  draftModels(cwd: string, init: InitializeResponse) {
    if (this.modelOptions?.cwd === cwd) return this.modelOptions.result;
    const pending = this.conn.agent.request('session/new', { cwd }, deadline())
      .then(async ({ sessionId, configOptions }) => {
        this.earlyCommands.delete(sessionId);
        if (init.agentCapabilities?.sessionCapabilities?.close) {
          await this.conn.agent.request('session/close', { sessionId }, deadline())
            .catch(() => console.warn('Model discovery session close failed', this.key));
        }
        projectFor(this.target, this.agent, cwd);
        return (configOptions ?? []).filter((o): o is SelectOption => o.type === 'select');
      })
      .catch((error) => {
        if (this.modelOptions?.result === pending) this.modelOptions = undefined;
        if (error instanceof Problem) throw error;
        throw new Problem('无法读取可用模型，请重试', 503);
      });
    this.modelOptions = { cwd, result: pending };
    return pending;
  }
  bind(room: Room, entry: Entry) {
    if (this.closed) throw new Problem('Agent 已断开', 503);
    if (this.sessions.has(entry.sid)) throw new Problem('会话已通过另一入口打开，请先在原入口释放', 409);
    room.entry = entry;
    this.sessions.set(entry.sid, room);
    const early = this.earlyCommands.get(entry.sid);
    if (early) {
      this.earlyCommands.delete(entry.sid);
      room.update(early);
    }
  }
  waitForSession(sessionId: string) {
    return this.closingSessions.get(sessionId);
  }
  release(room: Room) {
    if (!room.entry || this.sessions.get(room.entry.sid) !== room) return;
    const sessionId = room.entry.sid;
    this.sessions.delete(sessionId);
    if (!this.closed && !room.readOnly) {
      const closing = this.ready
        .then((init) => {
          if (init.agentCapabilities?.sessionCapabilities?.close)
            return this.conn.agent.request('session/close', { sessionId }, deadline());
        })
        .catch(() => console.warn('Agent session close failed', this.key))
        .finally(() => this.closingSessions.delete(sessionId));
      this.closingSessions.set(sessionId, closing);
    }
  }
  close(reason = 'Agent 连接中断，请重新打开对话') {
    if (this.closed) return;
    this.closed = true;
    if (shared.get(this.key) === this) shared.delete(this.key);
    for (const r of this.sessions.values()) r.close(reason);
    this.sessions.clear();
    this.conn.close();
  }
}
type SelectOption = Extract<SessionConfigOption, { type: 'select' }>;

function isModelOption(option: SessionConfigOption): option is SelectOption {
  return option.type === 'select' && (option.category === 'model' || option.id === 'model');
}

function supportsConfigValue(option: SessionConfigOption | undefined, value: string): option is SelectOption {
  return option?.type === 'select' && option.options.some((item) =>
    'options' in item ? item.options.some((choice) => choice.value === value) : item.value === value);
}

export class Room {
  worker: Worker;
  private readonly snapshotOnly: boolean;
  constructor(worker: Worker, snapshotOnly = false) {
    this.snapshotOnly = snapshotOnly;
    this.worker = worker;
  }
  get conn() {
    return this.worker.conn;
  }
  entry!: Entry;
  private transcript = { items: initialState.items, turnStart: initialState.turnStart };
  get items() {
    return this.transcript.items;
  }
  private apply(event: ChatEvent, request?: Question) {
    const old = this.items;
    const { items, turnStart } = reduceEvent({ ...initialState, ...this.transcript,
      pending: request ? [request] : initialState.pending }, event);
    this.transcript = { items, turnStart };
    if (this.snapshotOnly) return;
    if (old === this.items) return this.emit();
    let from = 0;
    while (from < old.length && old[from] === this.items[from]) from++;
    this.emit(from);
  }
  readonly liveId = randomUUID();
  readonly versions = new TranscriptVersions();
  pending = new Map<string, { q: Question; resolve: (a: Answer) => void }>();
  private promptIndex(callId: string) {
    return this.items.findIndex((item) => item.kind === 'asyncPrompt' && item.prompt.callId === callId);
  }
  private promptFor(callId: string) {
    const item = this.items[this.promptIndex(callId)];
    return item?.kind === 'asyncPrompt' ? item.prompt : undefined;
  }
  private setPrompt(prompt: AsyncPrompt) {
    const index = this.promptIndex(prompt.callId);
    const items = this.items.slice();
    const at = index < 0 ? items.length : index;
    if (index < 0) this.asyncWaiting++;
    if (prompt.status === 'answered') this.asyncWaiting--;
    items[at] = { kind: 'asyncPrompt', prompt };
    this.transcript = { ...this.transcript, items };
    this.emit(at);
  }
  addPrompt(prompt: AsyncPrompt) {
    if (!this.promptFor(prompt.callId)) this.setPrompt(prompt);
  }
  asyncWaiting = 0;
  receiveReply(text: string) {
    const prompt = decodeReply(text, id => this.promptFor(id));
    if (!prompt) return false;
    if (this.promptFor(prompt.callId)?.status !== 'answered') this.setPrompt(prompt);
    return true;
  }
  async answerAsync(callId: string, input: { answers?: unknown; decline?: boolean; checkOnly?: boolean }) {
    const prompt = this.promptFor(callId);
    if (prompt && input.checkOnly === true) {
      if (prompt.status === 'unknown')
        await this.conn.agent.request('_session/checkAnswer', { sessionId: this.entry.sid }, deadline());
      return;
    }
    if (this.readOnly) throw new NativeSessionInUse();
    if (!prompt || prompt.status !== 'open') throw new Problem('该问题已提交或已失效', 409);
    if (this.closed || this.changing || this.releasing || this.steering || this.queued)
      throw new Problem('当前对话暂时无法接收回答，请稍后重试', 422);
    const { target, agent, cwd, sid } = this.entry;
    projectFor(target, agent, cwd);
    const text = encodeReply(prompt, input);
    this.steering = true;
    this.setPrompt({ ...prompt, status: 'sending' });
    try {
      await this.conn.agent.request('_session/answer', {
        sessionId: sid, prompt: [{ type: 'text', text }],
      }, deadline());
      this.receiveReply(text);
      change(this.entry, this.entry.title, true);
    } catch (error: any) {
      if (this.promptFor(callId)?.status === 'answered') return;
      if (error instanceof Problem || typeof error?.code === 'number') {
        this.setPrompt(prompt);
        if (error instanceof Problem) throw error;
        throw new Problem('Agent 未接收回答，请稍后重试', 422);
      }
      this.setPrompt({ ...prompt, status: 'unknown' });
      throw new Problem('未确认提交结果，请核对原生历史', 502);
    } finally {
      this.steering = false;
      this.emit();
    }
  }
  busy = false;
  private prompting = false;

  nativeBusy(value: boolean, reason?: 'cancelled' | 'error') {
    // A locally submitted turn finishes through its prompt promise. A reattached turn has no such promise.
    if (this.prompting || this.busy === value || this.closed) return;
    this.busy = value;
    if (value) this.apply({ type: 'start' });
    else {
      if (reason === 'cancelled') this.apply({ type: 'stop', reason });
      if (reason === 'error') this.apply({ type: 'error', message: '生成失败，请检查模型和 Agent 连接' });
      this.finishTurn(!reason);
    }
  }

  image = false;
  embeddedContext = false;
  closeSupported = false;
  private releasing = false;
  private steering = false;
  get isReleasing() { return this.releasing; }
  get canRelease() {
    return !this.closed && !this.busy && !this.steering && !this.pending.size && !this.changing && !this.queued && !this.releasing;
  }
  skillsVersion = 0;
  skills: Skill[] = [];
  queued?: string;
  context?: number;
  options: SessionConfigOption[] = [];
  changing = false;
  async configure(configId: string, value: string) {
    if (this.readOnly) throw new NativeSessionInUse();
    const option = this.options.find((o) => o.id === configId);
    if (this.busy || this.steering || this.changing || this.releasing) throw new Problem('请等待当前操作完成');
    if (!supportsConfigValue(option, value)) throw new Problem('这个选项不可用');
    this.changing = true;
    try {
      const result = await this.conn.agent.request(
        'session/set_config_option',
        { sessionId: this.entry.sid, configId, value },
        deadline(),
      );
      // Some native setters acknowledge the choice without returning a fresh option list.
      this.options = result.configOptions ?? this.options.map((item) =>
        item.id === configId && item.type === 'select' ? { ...item, currentValue: value } : item);
      this.last = Date.now();
    } catch {
      throw new Problem('Agent 未能切换设置');
    } finally {
      this.changing = false;
    }
  }
  readOnly = false;
  closed = false;
  last = Date.now();
  dirty = Infinity;
  flushTimer?: NodeJS.Timeout;
  ask(q: Question, signal: AbortSignal): Promise<Answer> {
    if (signal.aborted || this.closed) return Promise.resolve({});
    return new Promise((resolve) => {
      const abort = () => this.answer(q.id, {});
      signal.addEventListener('abort', abort, { once: true });
      this.pending.set(q.id, {
        q,
        resolve: (a) => {
          signal.removeEventListener('abort', abort);
          resolve(a);
        },
      });
      this.emit();
    });
  }
  answer(id: string, a: Answer) {
    const pending = this.pending.get(id);
    if (!pending) return false;
    if (
      a.content &&
      (pending.q.type !== 'question' || typeof a.content !== 'object' || Array.isArray(a.content))
    )
      return false;
    if (
      a.option &&
      (pending.q.type !== 'permission' ||
        !pending.q.request.options.some((o) => o.optionId === a.option))
    )
      return false;
    this.pending.delete(id);
    pending.resolve(a);
    let display = a.content;
    if (a.content && pending.q.type === 'question') {
      display = { ...a.content };
      for (const [key, schema] of Object.entries(pending.q.schema.properties ?? {})) {
        if (!Object.hasOwn(display, key)) continue;
        if (('x-sensitive' in schema && schema['x-sensitive'] === true) ||
            ('format' in schema && schema.format === 'password')) display[key] = '••••';
      }
    }
    this.apply({
      type: 'resolved',
      id,
      response: a.option
        ? { type: 'permission', id, optionId: a.option }
        : a.content || a.decline
          ? { type: 'answer', id, content: display ?? null }
          : undefined,
    }, pending.q.type === 'question' && pending.q.externalUrl ? { ...pending.q, externalUrl: undefined } : pending.q);
    return true;
  }
  update(u: SessionUpdate) {
    if (u.sessionUpdate === 'available_commands_update') {
      const skills = new Map<string, Skill>();
      for (const { name, description } of u.availableCommands) {
        if (/^\$[^\s$]{1,160}$/u.test(name))
          skills.set(name, { name, description: description.slice(0, 300) });
      }
      this.skills = [...skills.values()];
      this.skillsVersion++;
      this.emit();
      return;
    }
    if (u.sessionUpdate === 'config_option_update' || u.sessionUpdate === 'usage_update') {
      if (u.sessionUpdate === 'config_option_update') this.options = u.configOptions;
      else if (u.size > 0) this.context = Math.round((100 * u.used) / u.size);
      this.emit();
      return;
    }
    if (u.sessionUpdate === 'session_info_update') {
      if (u.title) change(this.entry, u.title, false);
      this.emit();
      return;
    }
    if (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') {
      const { rawInput, rawOutput, content, ...rest } = u;
      const limited = (v: unknown) => {
        const json = JSON.stringify(v);
        return json?.length > 12000 ? json.slice(0, 12000) + '…' : v;
      };
      if (content && JSON.stringify(content).length > 12000) {
        u = { ...rest, content: [], rawOutput: limited(content), rawInput: limited(rawInput) };
      } else
        u = {
          ...rest,
          content: content ?? undefined,
          rawInput: limited(rawInput),
          rawOutput: limited(rawOutput),
        };
    }
    this.apply({ type: 'update', update: u });
  }
  queue(text?: string, expected?: string) {
    if (this.releasing || (text ? !this.busy || this.steering || this.queued
      : !this.queued || (expected !== undefined && expected !== this.queued)))
      throw new Problem('队列已变化，请确认后再发送');
    this.queued = text;
    this.emit();
  }
  async submit(first: FirstPrompt) {
    if (this.readOnly) throw new NativeSessionInUse();
    if (this.closed) throw new Problem('Agent 已断开，请重新打开对话', 503);
    if (this.steering) throw new Problem('上一条消息仍在发送，请稍后再试', 409);
    if (!this.busy || !this.worker.supportsSteering) return this.send(first);
    const { target, agent, cwd, sid } = this.entry;
    projectFor(target, agent, cwd);
    if (this.changing || this.releasing || this.queued) throw new Problem('请等待当前操作完成', 409);
    if (first.images.length || first.file) throw new Problem('本轮结束后可发送附件', 409);

    this.steering = true;
    let result: { outcome?: string; reason?: string } | null;
    try {
      result = await this.conn.agent.request<typeof result>('_session/steering', {
        sessionId: sid,
        prompt: promptParts(first),
      }, deadline());
    } catch (error) {
      if (error instanceof Problem) throw error;
      throw new Problem('未确认插队结果，请先核对对话再试', 502);
    } finally {
      this.steering = false;
      this.emit();
    }

    if (result?.outcome === 'injected') {
      if (!this.closed) {
        change(this.entry, this.entry.title, true);
        // The adapters rely on the client to show its own user message.
        this.update({
          sessionUpdate: 'user_message_chunk',
          content: { type: 'text', text: first.text },
          messageId: randomUUID(),
        });
      }
      return;
    }
    if (result?.outcome !== 'promptRequired' || result.reason !== 'noRunningTurn')
      throw new Problem('未确认插队结果，请先核对对话再试', 502);
    if (this.closed) throw new Problem('Agent 已断开，未发送消息', 503);
    if (this.busy) this.queue(first.text);
    else await this.send(first);
  }

  async send(first: FirstPrompt) {
    const { text, images, file } = first;
    const { target, agent, cwd } = this.entry;
    projectFor(target, agent, cwd);
    validatePrompt(this, first);
    if (this.changing || this.releasing) throw new Problem('请等待当前操作完成');
    if (this.busy) throw new Problem('当前对话正在生成', 409);
    const params = { sessionId: this.entry.sid, prompt: promptParts(first) };
    // Keep the draft and transcript untouched until the adapter has checked
    // ownership and accepted the prompt. Generation continues asynchronously.
    let completion: Promise<PromptResponse>;
    this.steering = true;
    this.prompting = true;
    try {
      ({ completion } = await this.conn.agent.request<{ completion: Promise<PromptResponse> }>(
        '_session/beginPrompt', params, deadline()));
    } catch (error) {
      this.prompting = false;
      if (error instanceof Problem) throw error;
      throw new Problem('未确认发送结果，请先核对对话再试', 502);
    } finally {
      this.steering = false;
    }
    this.busy = true;
    change(this.entry, this.entry.title, true);
    this.apply({ type: 'start' });
    for (const content of images) this.update({ sessionUpdate: 'user_message_chunk', content });
    const caption = (file ? '[文件 ' + file.name + '] ' : '') + text;
    if (caption) this.update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: caption } });
    let completed = false;
    void completion
      .then((r) => {
        completed = r.stopReason === 'end_turn';
        this.apply({ type: 'stop', reason: r.stopReason });
      })
      .catch(() => {
        if (!this.closed)
          this.apply({ type: 'error', message: '生成失败，请检查模型和 Agent 连接' });
      })
      .finally(() => this.finishTurn(completed));
  }
  private finishTurn(completed: boolean) {
    this.prompting = false;
    this.busy = false;
    if (!completed) for (const id of this.pending.keys()) this.answer(id, {});
    const next = this.queued;
    this.queued = undefined;
    if (next && completed && !this.closed) {
      try {
        void this.send(preparePrompt({ text: next })).catch((error) => {
          if (!this.closed) this.update({
            sessionUpdate: 'notice', severity: 'warning',
            title: (error instanceof Problem ? error.message : '排队消息发送失败') + ' 排队消息：' + next,
          });
        });
      } catch {
        this.close('项目或工具已变更，未发送排队消息');
      }
    } else if (next && !this.closed) {
      this.update({
        sessionUpdate: 'notice',
        severity: 'warning',
        title: '未发送排队消息：' + next,
      });
    }
    this.emit();
  }
  async releaseForNative() {
    projectFor(this.entry.target, this.entry.agent, this.entry.cwd);
    if (!this.closeSupported) throw new Problem('当前 Agent 不支持释放会话');
    if (!this.canRelease)
      throw new Problem('请等待生成、待确认请求和队列处理完成', 409);
    this.releasing = true;
    const sessionId = this.entry.sid;
    try {
      await this.conn.agent.request('session/close', { sessionId }, deadline());
      this.worker.sessions.delete(sessionId);
      this.entry.released = true;
      this.close('会话已释放');
      return { sessionId };
    } catch {
      throw new Problem('Agent 未确认释放会话，请检查连接后重试');
    } finally {
      this.releasing = false;
      if (this.closed) this.worker.release(this);
    }
  }

  cancel() {
    if (!this.busy || this.releasing) return;
    return this.conn.agent.notify('session/cancel', { sessionId: this.entry.sid });
  }
  snapshot(from = 0): EventData {
    return {
      from,
      version: this.versions.current,
      liveId: this.liveId,
      items: this.items.slice(from),
      state: {
        busy: this.busy,
        steering: this.worker.supportsSteering || undefined,
        canRelease: this.closeSupported && this.canRelease,
        released: this.entry?.released || undefined,
        image: this.image,
        embeddedContext: this.embeddedContext,
        skillsVersion: this.skillsVersion,
        queued: this.queued,
        asyncWaiting: this.asyncWaiting || undefined,
        context: this.context,
        questions: [...this.pending.values()].map((v) => v.q),
      },
      title: this.entry?.title || '',
    };
  }
  emit(from = Infinity) {
    if (this.snapshotOnly) return;
    this.last = Date.now();
    this.versions.change(from);
    this.dirty = Math.min(this.dirty, from);
    this.flushTimer ??= setTimeout(() => {
      this.flushTimer = undefined;
      const data = this.snapshot(Math.min(this.dirty, this.items.length));
      this.dirty = Infinity;
      if (this.entry && active(this.entry.id) === this) publish(this.entry.id, data);
    }, 45);
  }
  close(reason?: string) {
    if (this.closed) return;
    this.closed = true;

    const wasActive = this.entry && active(this.entry.id) === this;
    if (wasActive) rooms.delete(this.entry.id);
    for (const id of this.pending.keys()) this.answer(id, {});
    this.busy = false;
    if (wasActive) publish(this.entry.id, inactive(this.entry, reason));
    if (!this.releasing) this.worker.release(this);
  }
}
