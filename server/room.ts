import { openDeviceExec } from '@cocell/cli/api';
import { Readable, Writable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import {
  client,
  ndJsonStream,
  type ClientConnection,
  type InitializeResponse,
  type NewSessionRequest,
  type PromptResponse,
  type SessionUpdate,
  type SessionConfigOption,
  type ElicitationSchema,
  type ElicitationContentValue,
} from '@agentclientprotocol/sdk/unstable';
import { initialState, reduceEvent } from '@cocell/acp-chat/state';
import type { ChatEvent } from '@cocell/acp-chat';
import type { ConversationHistory, EventData, Question, Skill, TextAttachment } from '../shared.ts';
import { configuredAgents, discoveryError, executionDevice, executionSocket, projectAt } from './device-catalog.ts';
import { change, historyCursor, markOpened, readHistoryCursor, remember, visible, type NativeEntry as Entry } from './sessions.ts';
import { Problem } from './problem.ts';
import { hasNativeHistory, nativeHistory, nativeSessions, type NativeHistory } from './native-history.ts';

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

const subscribers = new Map<string, Set<Listener>>();
function inactive(e: Entry, error?: string): EventData {
  const init = shared.get(e.agent)?.capabilities?.promptCapabilities;
  return { reset: true, from: 0, items: [], title: e.title, state: {
    busy: false, questions: [], released: e.released, error,
    image: init?.image, embeddedContext: init?.embeddedContext,
  } };
}
function publish(id: string, data: EventData) {
  for (const listener of subscribers.get(id) ?? []) listener(data);
}
export function subscribe(e: Entry, listener: Listener) {
  projectFor(e.target, e.agent, e.cwd);
  let listeners = subscribers.get(e.id);
  if (!listeners) subscribers.set(e.id, listeners = new Set());
  listeners.add(listener);
  const room = active(e.id);
  listener(room ? { ...room.snapshot(), reset: true } : inactive(e));
  return () => {
    listeners.delete(listener);
    if (!listeners.size) subscribers.delete(e.id);
  };
}
export async function conversation(e: Entry, token?: string): Promise<ConversationHistory> {
  projectFor(e.target, e.agent, e.cwd);
  let room = active(e.id);
  if (!room && !token && isClaude(e.agent)) room = await resumeRoom(e);
  const [cursor, liveId] = (token && readHistoryCursor(e.id, token)) || [];
  if (token && (!cursor || (liveId ?? undefined) !== room?.liveId))
    throw new Problem('对话状态或分页已更新，请刷新历史后重试', 409);
  let page = await historyPage(e, room, cursor);
  if (room !== active(e.id)) {
    // A room may take over or release while the native page is in flight.
    if (cursor) throw new Problem('对话状态已更新，请刷新历史后重试', 409);
    room = active(e.id);
    page = await historyPage(e, room);
    if (room !== active(e.id)) throw new Problem('对话状态已更新，请刷新历史后重试', 409);
  }
  const row = remember({ ...e, title: (page.title || e.title).slice(0, 120), created: page.created || e.created,
    updated: page.updated || e.updated });
  return { entry: visible(row), items: page.items,
    next: page.next ? historyCursor(e.id, page.next, room?.liveId) : undefined, liveId: room?.liveId };
}
async function historyPage(e: Entry, room?: Room, cursor?: string) {
  if (!room || cursor) return nativeHistory(e, cursor);
  if (!hasNativeHistory(e.agent)) return room.anchor;
  try {
    const older = room.anchor.next ? await nativeHistory(e, room.anchor.next) : await nativeHistory(e, undefined, 0);
    return { ...older, items: [...older.items, ...room.anchor.items] };
  } catch (error) {
    // A newly created Codex thread can be in memory before its first prompt is persisted.
    if (room.created && error instanceof Problem && error.status === 404) return room.anchor;
    throw error;
  }
}
function isClaude(agent: string) {
  return agent === 'claude-agent-acp' || agent === 'shared-claude-agent-acp';
}

function resumeRoom(entry: Entry, first?: FirstPrompt) {
  const current = active(entry.id) ?? loading.get(entry.id);
  if (current) return current;
  const pending = start(entry.target, entry.agent, entry, first).finally(() => loading.delete(entry.id));
  loading.set(entry.id, pending);
  return pending;
}

export async function send(e: Entry, input: FirstPrompt) {
  const text = typeof input.text === 'string' ? input.text.trim() : input.text;
  validateText(text, input.image, input.file);
  const room = await resumeRoom(e, { ...input, text });
  room.send(text, input.image, input.file);
  return room.entry;
}

type FirstPrompt = {
  text: string;
  image?: string;
  file?: TextAttachment;
  configOptions?: { configId: string; value: string }[];
};
function validateText(text: string, image?: string, file?: TextAttachment) {
  if (
    typeof text !== 'string' ||
    text.length > 120000 ||
    (!text.trim() && !image && !file) ||
    (image !== undefined && typeof image !== 'string')
  )
    throw new Problem('请填写消息');
}
function validatePrompt(room: Room, text: string, image?: string, file?: TextAttachment) {
  validateText(text, image, file);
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

  if (image && (!room.image || !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(image)))
    throw new Problem('当前对话不支持此图片');
}

export async function create(target: string, agent: string, first: FirstPrompt) {
  if (typeof first.text !== 'string' || (!first.text.trim() && !first.image && !first.file))
    throw new Problem('请填写消息');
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

export async function draft(target: string, agent: string) {
  const project = projectFor(target, agent);
  const worker = acquire(agent);
  try {
    const init = await worker.ready;
    const capabilities = init.agentCapabilities;
    const response = capabilities?.sessionCapabilities?.options
      ? await worker.conn.agent.request('session/options', { cwd: project.cwd }, deadline())
      : undefined;
    return {
      image: !!capabilities?.promptCapabilities?.image,
      embeddedContext: !!capabilities?.promptCapabilities?.embeddedContext,
      options: response?.configOptions ?? [],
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

export async function history(target: string, agent: string, cursor?: string) {
  const { cwd } = projectFor(target, agent);
  const page = await nativeSessions(agent, cwd, cursor);
  const sessions = page.sessions.filter(({ sid }) => sid && sid.length <= 512)
    .map(({ sid, title, updated }) => ({ id: sid, title: title.slice(0, 120), updated }));
  return { sessions, next: page.next };
}

export async function importConversation(target: string, agent: string, sid: string) {
  const { cwd } = projectFor(target, agent);
  const loaded = await nativeHistory({ id: '', target, cwd, agent, sid, updated: 0, title: '' });
  const row = remember({ target, cwd, agent, sid, title: loaded.title.slice(0, 120),
    created: loaded.created, updated: loaded.updated });
  markOpened(row);
  return visible(row);
}

export function projectFor(target: string, agent: string, cwd?: string) {
  const project = projectAt(target);
  if (!project?.online) throw new Problem('项目离线，请刷新后再试', 503);
  if (!project.agents.includes(agent)) throw new Problem('该设备未配置此 ACP 工具', 403);
  if (cwd !== undefined && cwd !== project.cwd) throw new Problem('工作目录已改变，无法打开原对话', 403);
  return project;
}

async function start(target: string, agent: string, e?: Entry, first?: FirstPrompt) {
  const project = projectFor(target, agent, e?.cwd);
  const worker = acquire(agent);
  const r = new Room(worker);
  try {
    const init = await worker.ready;
    r.embeddedContext = !!init.agentCapabilities?.promptCapabilities?.embeddedContext;
    r.image = !!init.agentCapabilities?.promptCapabilities?.image;
    r.steeringSupported = (init._meta?.steering as { supported?: boolean } | undefined)?.supported === true;
    r.closeSupported = !!init.agentCapabilities?.sessionCapabilities?.close;
    const api = worker.conn.agent;
    const cwd = project.cwd;
    if (e) {
      if (first) validatePrompt(r, first.text, first.image, first.file);
      const replay = isClaude(agent);
      if (!replay) {
        const meta = await nativeHistory(e, undefined, 0);
        e.created ??= meta.created;
      }
      await worker.waitForSession(e.sid);
      projectFor(target, agent, cwd);
      const resume = !replay && init.agentCapabilities?.sessionCapabilities?.resume;
      if (!resume && !init.agentCapabilities?.loadSession) throw new Problem('该 Agent 不支持恢复对话');
      worker.bind(r, e);
      r.loadingHistory = !replay;
      const response = await api.request(resume ? 'session/resume' : 'session/load',
        { cwd, mcpServers: [], sessionId: e.sid }, deadline());
      r.loadingHistory = false;
      r.options = response.configOptions ?? [];
      // Capture the saved boundary while this worker owns the native writer and
      // before sending. The continuation is exclusive of this one saved item.
      if (!replay) r.anchor = await nativeHistory(e, undefined, 1);
    } else {
      if (!first) throw new Problem('请填写首条消息');
      r.created = true;
      validatePrompt(r, first.text, first.image, first.file);
      const configOptions = init.agentCapabilities?.sessionCapabilities?.options
        ? first.configOptions
        : undefined;
      projectFor(target, agent, cwd);
      const params: NewSessionRequest = { cwd, mcpServers: [], configOptions };
      const response = await api.request('session/new', params, deadline());
      if (worker.closed || r.closed) throw new Problem('Agent 已断开');
      r.options = response.configOptions ?? [];
      const text = first.text.trim();
      const created = Date.now();
      worker.bind(
        r,
        remember({ target, cwd, agent, sid: response.sessionId,
          title: (text.split('\n')[0] || first.file?.name || '[图片]').slice(0, 120), created, updated: created }),
      );
      markOpened(r.entry);
      r.send(text, first.image, first.file);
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
      if (e && worker.sessions.get(e.sid) === r) worker.sessions.delete(e.sid);
      r.close();
      throw new Problem('原生客户端正在使用这段对话，请在另一端释放后重试。草稿已保留', 409);
    }
    r.close();
    if (err instanceof Problem) throw err;
    throw new Problem('ACP 连接失败，请检查适配器、登录状态和项目权限', 503);
  } finally {
    worker.inFlight--;
  }
}
function deadline() {
  return { cancellationSignal: AbortSignal.timeout(30000), stopWaitingOnCancel: true };
}
const shared = new Map<string, Worker>();
function acquire(agent: string) {
  const key = agent;
  let worker = shared.get(key);
  if (worker) shared.delete(key);
  else {
    if (shared.size >= 16) {
      const idle = [...shared.values()].find((candidate) => candidate.idle);
      if (!idle) throw new Problem('连接数已达上限，请稍后再试');
      idle.close();
    }
    worker = new Worker(agent);
  }
  shared.set(key, worker);
  worker.inFlight++;
  return worker;
}

let initializedAgents = new Set<string>();
export function warmWorkers() {
  if (discoveryError) return;
  const agents = new Set(configuredAgents());
  for (const agent of agents) {
    if (!hasNativeHistory(agent) || initializedAgents.has(agent) || shared.has(agent)) continue;
    try { acquire(agent).inFlight--; }
    catch { console.warn('ACP initialization unavailable', agent); }
  }
  initializedAgents = agents;
  for (const worker of shared.values()) {
    if (!agents.has(worker.key) && worker.idle) worker.close();
  }
}
export function reconcileWorkers() {
  if (discoveryError) return;
  for (const room of rooms.values()) {
    const { target, cwd, agent } = room.entry;
    const project = projectAt(target);
    if (!project?.online || project.cwd !== cwd || !project.agents.includes(agent))
      room.close('项目已变更或离线，请重新打开对话');
  }
}

export function closeWorkers() {
  for (const worker of shared.values()) worker.close();
}
class Worker {
  conn: ClientConnection;
  execution: ReturnType<typeof openDeviceExec>;
  ready: Promise<InitializeResponse>;
  capabilities?: InitializeResponse['agentCapabilities'];
  sessions = new Map<string, Room>();
  private closingSessions = new Map<string, Promise<unknown>>();
  inFlight = 0;
  get idle() {
    return this.inFlight === 0 && !this.sessions.size && !this.closingSessions.size;
  }
  // Some agents publish their commands before session/new returns its session ID.
  private earlyCommands = new Map<string, SessionUpdate>();
  closed = false;
  key: string;
  constructor(agent: string) {
    this.key = agent;
    const execution = openDeviceExec(executionDevice, agent, [], undefined, executionSocket);
    this.execution = execution;
    execution.stderr.resume();
    execution.stdin.on('error', () => {});
    const closed = () => this.close('Agent 连接中断，请重新打开对话');
    void execution.done.then(closed, closed);
    const stream = ndJsonStream(
      Writable.toWeb(execution.stdin),
      Readable.toWeb(execution.stdout) as ReadableStream<Uint8Array>,
    );
    this.conn = client()
      .onNotification('session/update', ({ params }) => {
        const room = this.sessions.get(params.sessionId);
        if (room) room.update(params.update);
        else if (params.update.sessionUpdate === 'available_commands_update') {
          if (this.earlyCommands.size >= 16)
            this.earlyCommands.delete(this.earlyCommands.keys().next().value!);
          this.earlyCommands.set(params.sessionId, params.update);
        }
      })
      .onRequest('session/request_permission', async ({ params, signal }) => {
        const room = this.sessions.get(params.sessionId);
        if (!room) return { outcome: { outcome: 'cancelled' } };
        const a = await room.ask({ type: 'permission', id: randomUUID(), request: params }, signal);
        return {
          outcome: a.option
            ? { outcome: 'selected', optionId: a.option }
            : { outcome: 'cancelled' },
        };
      })
      .onRequest('elicitation/create', async ({ params, signal }) => {
        const room =
          'sessionId' in params && typeof params.sessionId === 'string'
            ? this.sessions.get(params.sessionId)
            : undefined;
        if (!room || params.mode !== 'form' || !params.requestedSchema) return { action: 'cancel' };
        const a = await room.ask(
          {
            id: randomUUID(),
            type: 'question',
            message: params.message,
            schema: params.requestedSchema as ElicitationSchema,
          },
          signal,
        );
        return a.content
          ? { action: 'accept', content: a.content }
          : { action: a.decline ? 'decline' : 'cancel' };
      })
      .connect(stream);
    this.conn.signal.addEventListener('abort', () => this.close('Agent 已断开，请重新打开对话'), {
      once: true,
    });

    this.ready = this.conn.agent.request(
      'initialize',
      {
        protocolVersion: 1,
        clientCapabilities: { elicitation: { form: {} }, session: { notices: {} } },
        clientInfo: { name: 'co-cell-web', version: '0.1.0' },
      },
      deadline(),
    ).then((init) => {
      this.capabilities = init.agentCapabilities;
      return init;
    });
    this.ready.catch(() => this.close('Agent 初始化失败'));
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
    if (!this.closed) {
      const closing = this.ready
        .then((init) => {
          if (init.agentCapabilities?.sessionCapabilities?.close)
            return this.conn.agent.request('session/close', { sessionId }, deadline());
        })
        .catch(() => console.warn('ACP session close failed', this.key))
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
    this.execution.close();
  }
}
export class Room {
  worker: Worker;
  constructor(worker: Worker) {
    this.worker = worker;
  }
  get conn() {
    return this.worker.conn;
  }
  entry!: Entry;
  private transcript = initialState;
  get items() {
    return this.transcript.items;
  }
  private apply(event: ChatEvent) {
    const old = this.items;
    this.transcript = reduceEvent(this.transcript, event);
    if (old === this.items) return this.emit();
    let from = 0;
    while (from < old.length && old[from] === this.items[from]) from++;
    this.emit(from);
  }
  readonly liveId = randomUUID();
  anchor: NativeHistory = { title: '', updated: 0, items: [] };
  created = false;
  loadingHistory = false;
  pending = new Map<string, { q: Question; resolve: (a: Answer) => void }>();
  busy = false;
  image = false;
  embeddedContext = false;
  steeringSupported = false;
  closeSupported = false;
  private turn?: string;
  private steering?: Promise<void>;
  private releasing = false;
  get canRelease() {
    return !this.closed && !this.busy && !this.pending.size && !this.changing && !this.queued && !this.releasing;
  }
  skillsVersion = 0;
  skills: Skill[] = [];
  queued?: string;
  context?: number;
  options: SessionConfigOption[] = [];
  changing = false;
  async configure(configId: string, value: string) {
    const option = this.options.find((o) => o.id === configId);
    if (this.busy || this.changing || this.releasing) throw new Problem('请等待当前操作完成');
    if (
      option?.type !== 'select' ||
      !option.options.some((o) =>
        'options' in o ? o.options.some((v) => v.value === value) : o.value === value,
      )
    )
      throw new Problem('这个选项不可用');
    this.changing = true;
    try {
      const result = await this.conn.agent.request(
        'session/set_config_option',
        { sessionId: this.entry.sid, configId, value },
        deadline(),
      );
      this.options = result.configOptions;
    } catch {
      throw new Problem('Agent 未能切换设置');
    } finally {
      this.changing = false;
    }
  }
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
      this.apply(q);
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
    // ACP can finish a turn before an asynchronous form is answered.
    // The live callback remains authoritative after the reducer clears pending.
    if (!this.transcript.pending.some((q) => q.id === id)) this.apply(pending.q);
    pending.resolve(a);
    this.apply({
      type: 'resolved',
      id,
      response: a.option
        ? { type: 'permission', id, optionId: a.option }
        : a.content || a.decline
          ? { type: 'answer', id, content: a.content ?? null }
          : undefined,
    });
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
    if (u.sessionUpdate === 'config_option_update') this.options = u.configOptions;
    if (u.sessionUpdate === 'usage_update' && u.size > 0) {
      this.context = Math.round((100 * u.used) / u.size);
      this.emit();
    }
    if (u.sessionUpdate === 'session_info_update') {
      if (u.title) change(this.entry, u.title, false);
      this.emit();
      return;
    }
    if (this.loadingHistory) return;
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
  queue(text?: string) {
    if (this.releasing || (text && (!this.busy || this.queued))) throw new Problem('队列已变化，请确认后再发送');
    this.queued = text;
    this.emit();
  }
  send(text: string, image?: string, file?: TextAttachment) {
    const { target, agent, cwd } = this.entry;
    projectFor(target, agent, cwd);
    validatePrompt(this, text, image, file);
    if (this.changing || this.releasing) throw new Problem('请等待当前操作完成');
    if (this.busy) throw new Problem('当前对话正在生成', 409);
    this.busy = true;
    this.turn = randomUUID();
    change(this.entry, this.entry.title, true);
    this.apply({ type: 'start' });
    const imagePart = image ? { type: 'image' as const, data: image.split(',')[1], mimeType: 'image/jpeg' } : undefined;
    if (imagePart) this.update({ sessionUpdate: 'user_message_chunk', content: imagePart });
    const caption = (file ? '[文件 ' + file.name + '] ' : '') + text;
    if (caption) this.update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: caption } });
    let completed = false;
    void this.conn.agent
      .request<PromptResponse>('session/prompt', {
        sessionId: this.entry.sid,
        prompt: [
          ...(imagePart ? [imagePart] : []),
          ...(file
            ? [
                {
                  type: 'resource' as const,
                  resource: {
                    uri: 'attachment://local/' + encodeURIComponent(file.name),
                    mimeType: 'text/plain',
                    text: file.text,
                  },
                },
              ]
            : []),
          ...(text ? [{ type: 'text' as const, text }] : []),
        ],
      })
      .then((r) => {
        completed = r.stopReason === 'end_turn';
        this.apply({ type: 'stop', reason: r.stopReason });
      })
      .catch(() => {
        if (!this.closed)
          this.apply({ type: 'error', message: '生成失败，请检查模型和 Agent 连接' });
      })
      .finally(async () => {
        this.turn = undefined;
        await this.steering?.catch(() => {});
        this.busy = false;
        const next = this.queued;
        this.queued = undefined;
        if (next && completed && !this.closed) {
          try {
            this.send(next);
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
      });
  }
  async steer(turn: unknown, text: string) {
    projectFor(this.entry.target, this.entry.agent, this.entry.cwd);
    validatePrompt(this, text);
    if (!this.steeringSupported) throw new Problem('当前 Agent 不支持插入消息');
    if (typeof turn !== 'string' || turn !== this.turn || this.closed || this.steering)
      throw new Problem('这一轮已结束或正在插入另一条消息，请检查对话后重试', 409);
    this.steering = this.conn.agent.request<{ outcome: string }>('_session/steering', {
      sessionId: this.entry.sid,
      prompt: [{ type: 'text', text }],
      _meta: { steering: { idleBehavior: 'promptRequired' } },
    }, deadline()).catch(() => {
      throw new Problem('无法确认消息是否已插入，请先检查对话');
    }).then(({ outcome }) => {
      if (outcome === 'promptRequired') throw new Problem('这轮已无法接收插入消息，草稿已保留');
      if (outcome !== 'injected') throw new Problem('Agent 未确认消息已插入，请先检查对话');
      change(this.entry, this.entry.title, true);
      if (!this.closed) this.update({ sessionUpdate: 'user_message_chunk', messageId: randomUUID(),
        content: { type: 'text', text } });
    }).finally(() => { this.steering = undefined; });
    return this.steering;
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
      liveId: this.liveId,
      items: this.items.slice(from),
      state: {
        busy: this.busy,
        steerTurn: this.steeringSupported ? this.turn : undefined,
        canRelease: this.closeSupported && this.canRelease,
        released: this.entry?.released || undefined,
        image: this.image,
        embeddedContext: this.embeddedContext,
        skillsVersion: this.skillsVersion,
        queued: this.queued,
        context: this.context,
        questions: [...this.pending.values()].map((v) => v.q),
      },
      title: this.entry?.title || '',
    };
  }
  emit(from = Infinity) {
    this.last = Date.now();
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
    if (this.busy && !this.worker.closed) void this.cancel()?.catch(() => {});
    this.busy = false;
    if (wasActive) publish(this.entry.id, inactive(this.entry, reason));
    if (!this.releasing) this.worker.release(this);
  }
}
