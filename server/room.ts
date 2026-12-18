import { projectMcpServers } from './cellbox.ts';
import { spawn } from 'node:child_process';
import { Readable, Writable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import {
  client,
  ndJsonStream,
  type ClientConnection,
  type InitializeResponse,
  type NewSessionRequest,
  type SessionUpdate,
  type SessionConfigOption,
  type ElicitationSchema,
  type ElicitationContentValue,
} from '@agentclientprotocol/sdk/unstable';
import { initialState, reduceEvent } from '@cocell/acp-chat/state';
import type { ChatEvent } from '@cocell/acp-chat';
import type { Entry, EventData, Question, Skill, TextAttachment } from '../shared.ts';
import { cli, env, projects, tracksExec } from './catalog.ts';
import { change, save, entry, indexedSessions } from './storage.ts';

export class Problem extends Error {}
type Answer = {
  option?: string;
  content?: Record<string, ElicitationContentValue>;
  decline?: boolean;
};
type Listener = (event: EventData) => void;
const rooms = new Map<string, Room>();
const loading = new Map<string, Promise<Room>>();
let workers = 0;
export function active(id: string) {
  return rooms.get(id);
}
export function open(e: Entry) {
  const room = active(e.id);
  if (room) return Promise.resolve(room);
  if (!loading.has(e.id))
    loading.set(
      e.id,
      start(e.target, e.agent, e).finally(() => loading.delete(e.id)),
    );
  return loading.get(e.id)!;
}

type FirstPrompt = {
  requestId: string;
  text: string;
  image?: string;
  file?: TextAttachment;
  configOptions?: { configId: string; value: string }[];
};
function validatePrompt(room: Room, text: string, image?: string, file?: TextAttachment) {
  if (
    typeof text !== 'string' ||
    text.length > 120000 ||
    (!text.trim() && !image && !file) ||
    (image !== undefined && typeof image !== 'string')
  )
    throw new Problem('请填写消息');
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

const creating = new Map<string, Promise<Entry>>();
export async function create(target: string, agent: string, first: FirstPrompt) {
  if (
    typeof first.requestId !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(first.requestId)
  )
    throw new Problem('请刷新页面后发送首条消息');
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
  const id = first.requestId;
  const existing = await entry(id);
  if (existing) {
    if (existing.target !== target || existing.agent !== agent) throw new Problem('重复请求');
    return existing;
  }
  if (!creating.has(id)) {
    creating.set(
      id,
      start(target, agent, undefined, first)
        .then((room) => room.entry)
        .finally(() => creating.delete(id)),
    );
  }
  const created = await creating.get(id)!;
  if (created.target !== target || created.agent !== agent) throw new Problem('重复请求');
  return created;
}

export async function draft(target: string, agent: string) {
  const project = projects().find((p) => p.target === target);
  if (!project?.online || !project.agents.includes(agent)) throw new Problem('项目或工具不可用');
  const worker = acquire(target, agent);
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
    if (!worker.key) worker.close();
  }
}
export function draftSkills(target: string, agent: string) {
  const project = projects().find((p) => p.target === target);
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

// Re-read the requested page on confirmation. Never trust browser-supplied paths or titles.
export async function history(target: string, agent: string, cursor?: string, ids?: string[]) {
  const project = projects().find((p) => p.target === target);
  if (!project?.online || !project.agents.includes(agent)) throw new Problem('项目或工具不可用');
  const { cwd } = project;
  const worker = acquire(target, agent);
  try {
    const init = await worker.ready;
    if (!init.agentCapabilities?.sessionCapabilities?.list)
      throw new Problem('该工具不支持对话列表');
    const page = await worker.conn.agent.request('session/list', { cwd, cursor }, deadline());
    const items = page.sessions
      .filter((s) => s.cwd === cwd)
      .map((s) => ({
        sid: s.sessionId,
        title: (s.title || '').slice(0, 120),
        updated: Date.parse(s.updatedAt || '') || 0,
      }));
    if (ids) {
      const selected = new Set(ids);
      const rows = items.filter((s) => selected.has(s.sid));
      if (rows.length !== selected.size || !rows.length)
        throw new Problem('列表已变化，请重新选择对话');
      await Promise.all(rows.map((s) => save(target, cwd, agent, s.sid, s.title, s.updated)));
      return { count: rows.length };
    }
    const indexed = await indexedSessions(
      target,
      cwd,
      agent,
      items.map((s) => s.sid),
    );
    return {
      sessions: items.map((s) => ({ ...s, indexed: indexed.has(s.sid) })),
      next: page.nextCursor,
    };
  } finally {
    if (!worker.key) worker.close();
  }
}

async function start(target: string, agent: string, e?: Entry, first?: FirstPrompt) {
  const project = projects().find((p) => p.target === target);
  if (!project?.online) throw new Problem('项目离线，请刷新后再试');
  if (!project.agents.includes(agent)) throw new Problem('项目未注册该 ACP 命令');
  if (e && e.cwd !== project.cwd) throw new Problem('工作目录已改变，无法打开原对话');
  const worker = acquire(target, agent);
  const r = new Room(worker);
  try {
    const init = await worker.ready;
    r.embeddedContext = !!init.agentCapabilities?.promptCapabilities?.embeddedContext;
    r.image = !!init.agentCapabilities?.promptCapabilities?.image;
    const api = worker.conn.agent;
    const cwd = project.cwd;
    const mcpServers = projectMcpServers(target, cwd);
    if (e) {
      if (!init.agentCapabilities?.loadSession) throw new Problem('该 Agent 不支持历史回放');
      worker.bind(r, e);
      const response = await api.request(
        'session/load',
        { cwd, mcpServers, sessionId: e.sid },
        deadline(),
      );
      r.options = response.configOptions ?? [];
    } else {
      if (!first) throw new Problem('请填写首条消息');
      validatePrompt(r, first.text, first.image, first.file);
      const configOptions = init.agentCapabilities?.sessionCapabilities?.options
        ? first.configOptions
        : undefined;
      const params: NewSessionRequest = { cwd, mcpServers, configOptions };
      const response = await api.request('session/new', params, deadline());
      if (worker.closed || r.closed) throw new Problem('Agent 已断开');
      r.options = response.configOptions ?? [];
      const text = first.text.trim();
      worker.bind(
        r,
        await save(
          target,
          cwd,
          agent,
          response.sessionId,
          text.split('\n')[0] || first.file?.name || '[图片]',
          Date.now(),
          first.requestId,
        ),
      );
      r.send(text, first.image, first.file);
    }
    if (worker.closed || r.closed) throw new Problem('Agent 已断开');
    rooms.set(r.entry.id, r);
    return r;
  } catch (err) {
    r.close();
    if (err instanceof Problem) throw err;
    throw new Problem('ACP 连接失败，请检查适配器、登录状态和项目权限');
  }
}
function deadline() {
  return { cancellationSignal: AbortSignal.timeout(30000), stopWaitingOnCancel: true };
}
// Only explicitly shared commands have a common executable and trust boundary
// across a device. Ordinary Host registrations remain isolated.
const shared = new Map<string, Worker>();
function sharedKey(target: string, agent: string) {
  // A device-wide process cannot tell the Connector which project is busy.
  if (tracksExec(target)) return '';
  return agent.startsWith('shared-') ? target.split('/')[0] + '/' + agent : '';
}
function acquire(target: string, agent: string) {
  const key = sharedKey(target, agent);
  const existing = shared.get(key);
  if (existing) return existing;
  if (workers >= 16) throw new Problem('连接数已达上限，请稍后再试');
  const worker = new Worker(target, agent, key);
  if (key) shared.set(key, worker);
  return worker;
}
export function warm() {
  const wanted = new Set<string>();
  for (const p of projects())
    if (p.online)
      for (const agent of p.agents) {
        const key = sharedKey(p.target, agent);
        if (!key || wanted.has(key)) continue;
        wanted.add(key);
        if (!shared.has(key) && workers < 16) {
          void acquire(p.target, agent).ready.catch(() =>
            console.warn('ACP initialization failed', key),
          );
        }
      }
  for (const [key, worker] of shared) if (!wanted.has(key) && !worker.sessions.size) worker.close();
}
class Worker {
  conn: ClientConnection;
  child: ReturnType<typeof spawn>;
  ready: Promise<InitializeResponse>;
  sessions = new Map<string, Room>();
  // Some agents publish their commands before session/new returns its session ID.
  private earlyCommands = new Map<string, SessionUpdate>();
  closed = false;
  key: string;
  constructor(target: string, agent: string, key: string) {
    this.key = key;
    const child = spawn(cli, ['exec', target, '--', agent], { env, stdio: 'pipe' });
    this.child = child;
    workers++;
    child.stderr.resume();
    child.stdin.on('error', () => {});
    child.once('error', () => this.close('无法执行 CoCell CLI'));
    child.once('close', () => this.close('Agent 连接中断，请重新打开对话'));
    const stream = ndJsonStream(
      Writable.toWeb(child.stdin),
      Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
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
    );
    this.ready.catch(() => this.close('Agent 初始化失败'));
  }
  bind(room: Room, entry: Entry) {
    if (this.closed || this.sessions.has(entry.sid)) throw new Problem('会话已占用或 Agent 已断开');
    room.entry = entry;
    this.sessions.set(entry.sid, room);
    const early = this.earlyCommands.get(entry.sid);
    if (early) {
      this.earlyCommands.delete(entry.sid);
      room.update(early);
    }
  }
  release(room: Room) {
    if (!this.key) {
      this.close();
      return;
    }
    if (!room.entry || this.sessions.get(room.entry.sid) !== room) return;
    const sessionId = room.entry.sid;
    this.sessions.delete(sessionId);
    if (!this.closed)
      void this.ready
        .then((init) => {
          if (init.agentCapabilities?.sessionCapabilities?.close)
            return this.conn.agent.request('session/close', { sessionId }, deadline());
        })
        .catch(() => console.warn('ACP session close failed', this.key));
  }
  close(reason = 'Agent 连接中断，请重新打开对话') {
    if (this.closed) return;
    this.closed = true;
    workers--;
    if (this.key) shared.delete(this.key);
    for (const r of this.sessions.values()) r.close(reason);
    this.sessions.clear();
    this.conn.close();
    this.child.kill();
    const timer = setTimeout(() => this.child.kill('SIGKILL'), 5000).unref();
    this.child.once('close', () => clearTimeout(timer));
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
  listeners = new Set<Listener>();
  pending = new Map<string, { q: Question; resolve: (a: Answer) => void }>();
  busy = false;
  image = false;
  embeddedContext = false;
  skillsVersion = 0;
  skills: Skill[] = [];
  queued?: string;
  context?: number;
  options: SessionConfigOption[] = [];
  changing = false;
  async configure(configId: string, value: string) {
    const option = this.options.find((o) => o.id === configId);
    if (this.busy || this.changing) throw new Problem('请等待当前操作完成');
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
  error?: string;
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
    if (text && (!this.busy || this.queued)) throw new Problem('队列已变化，请确认后再发送');
    this.queued = text;
    this.emit();
  }
  send(text: string, image?: string, file?: TextAttachment) {
    validatePrompt(this, text, image, file);
    if (this.changing) throw new Problem('请等待设置完成');
    if (this.busy) throw new Problem('当前对话正在生成');
    this.error = undefined;
    this.busy = true;
    change(this.entry, this.entry.title, true);
    this.apply({ type: 'start' });
    this.update({
      sessionUpdate: 'user_message_chunk',
      content: {
        type: 'text',
        text: (image ? '[图片] ' : '') + (file ? '[文件 ' + file.name + '] ' : '') + text,
      },
    });
    let completed = false;
    void this.conn.agent
      .request('session/prompt', {
        sessionId: this.entry.sid,
        prompt: [
          ...(image
            ? [{ type: 'image' as const, data: image.split(',')[1], mimeType: 'image/jpeg' }]
            : []),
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
      .finally(() => {
        this.busy = false;
        const next = this.queued;
        this.queued = undefined;
        if (next && completed && !this.closed) this.send(next);
        else if (next && !this.closed) {
          this.update({
            sessionUpdate: 'notice',
            severity: 'warning',
            title: '未发送排队消息：' + next,
          });
        }
        this.emit();
      });
  }
  cancel() {
    return this.conn.agent.notify('session/cancel', { sessionId: this.entry.sid });
  }
  snapshot(from = 0): EventData {
    return {
      from,
      items: this.items.slice(from),
      state: {
        busy: this.busy,
        image: this.image,
        embeddedContext: this.embeddedContext,
        skillsVersion: this.skillsVersion,
        queued: this.queued,
        context: this.context,
        questions: [...this.pending.values()].map((v) => v.q),
        error: this.error,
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
      for (const l of this.listeners) l(data);
    }, 45);
  }
  close(reason?: string) {
    if (this.closed) return;
    this.closed = true;

    if (this.entry && rooms.get(this.entry.id) === this) rooms.delete(this.entry.id);
    for (const id of this.pending.keys()) this.answer(id, {});
    this.busy = false;
    this.error = reason;
    this.emit();
    this.worker.release(this);
  }
}
setInterval(() => {
  for (const r of rooms.values()) {
    const age = Date.now() - r.last;
    if ((r.busy || r.pending.size) && age > 3600000) r.close('长时间未收到消息，请重新打开对话');
    else if (!r.busy && !r.pending.size && !r.listeners.size && age > 120000) r.close();
  }
}, 30000).unref();
