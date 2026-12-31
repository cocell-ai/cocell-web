import type { ServerResponse } from 'node:http';
import { PassThrough } from 'node:stream';
import { summary } from './compact.ts';
import type { EventData, RecentPage, RecentSort } from '../shared.ts';
import { acceptsNewConversation, conversationTarget, refresh } from './catalog.ts';
import { Problem } from './problem.ts';
import type { PromptInput } from './prompt.ts';
import { streamEvents } from './response-encoding.ts';
import { active, conversation, create, draft, draftSkills, history, importConversation, reconcileWorkers,
  resumeRoom, send, subscribe } from './room.ts';
import { entry, recent, visible } from './sessions.ts';

export async function recentPage(device: string, limit: number, sort: RecentSort, selected: string,
  signal: AbortSignal): Promise<RecentPage> {
  const { rows, more, row } = await recent(device, limit, sort, selected, signal);
  if (selected && !row) throw new Problem('未找到这段近期对话，请从原生对话列表打开', 404);
  return {
    more,
    selected: row && visible(row),
    sessions: rows.map((item) => {
      const room = active(item.id);
      return { ...visible(item), busy: !!room?.busy, waiting: !!(room?.pending.size || room?.asyncWaiting) };
    }),
  };
}

async function requireEntry(id: string, signal: AbortSignal) {
  const row = await entry(id, signal);
  if (!row) throw new Problem('找不到对话，请从原生对话列表重新打开', 404);
  return row;
}

export async function chatHistory(id: string, query: URLSearchParams, signal: AbortSignal) {
  const cursor = query.get('cursor') || undefined;
  if (cursor && cursor.length > 4096) throw new Problem('无效的分页参数');
  const version = query.get('version');
  if (version !== null && (!/^\d+$/.test(version) || !Number.isSafeInteger(Number(version))))
    throw new Problem('无效的对话版本');
  const row = await requireEntry(id, signal);
  return conversation(row, cursor, query.get('window') === '1', version === null ? undefined : Number(version), signal, query.get('compact') === '1');
}

export async function chatEvents(res: ServerResponse, id: string, query: URLSearchParams,
  signal: AbortSignal, acceptEncoding?: string) {
  const version = query.get('version');
  const start = query.get('start');
  const position = version === null ? undefined :
    { liveId: query.get('liveId') || '', version: Number(version), start: Number(start) };
  if (position && (!/^\d+$/.test(version!) || !/^\d+$/.test(start || '') || position.liveId.length > 64 ||
    !Number.isSafeInteger(position.version) || !Number.isSafeInteger(position.start)))
    throw new Problem('无效的对话订阅位置');
  const row = await requireEntry(id, signal);
  signal.throwIfAborted();
  const stream = new PassThrough();
  stream.write('event: ping\ndata: 1\n\n');
  const compact = query.get('compact') === '1';
  const project = summary(row.id);
  let pending: EventData | undefined;
  let timer: NodeJS.Timeout | undefined;
  function flush() {
    clearTimeout(timer);
    timer = undefined;
    if (!pending || stream.destroyed) return;
    const data = compact ? {...pending, items:pending.items.map(project)} : pending;
    pending = undefined;
    if (stream.readableLength + stream.writableLength > 2 * 1024 * 1024) stream.destroy();
    else stream.write('data: ' + JSON.stringify(data) + '\n\n');
  }
  let initial = true;
  const unsubscribe = subscribe(row, (data) => {
    // Each patch replaces a suffix. Preserve the unchanged prefix of any buffered patch.
    if (pending && !data.reset && !data.resync && data.liveId === pending.liveId && data.from > pending.from) {
      pending = {...data, from:pending.from, items:[...pending.items.slice(0,data.from-pending.from),...data.items]};
    } else pending = data;
    if (!compact || initial || data.reset || data.resync || !data.state.busy || data.state.questions.length ||
        data.state.asyncWaiting || data.state.error) flush();
    else timer ??= setTimeout(flush, 85);
    initial = false;
  }, position);
  const heartbeat = setInterval(() => stream.write('event: ping\ndata: 1\n\n'), 15000);
  try {
    await streamEvents(stream, res, signal, acceptEncoding);
  } finally {
    clearTimeout(timer);
    clearInterval(heartbeat);
    unsubscribe();
    stream.destroy();
  }
}

export async function refreshChat() {
  await refresh();
  await reconcileWorkers();
}

export async function chatAction(action: string, b: PromptInput & Record<string, any>, signal: AbortSignal) {
  await refreshChat();
  signal.throwIfAborted();
  const source = typeof b.target === 'string' ? b.target : '';
  if ((action === 'new' || action === 'draft') && !acceptsNewConversation(source))
    throw new Problem('请从进行中的项目新建对话', 409);
  const target = conversationTarget(source);
  if (target === undefined) throw new Problem('项目目录当前不可用', 503);
  if ((action === 'new' || action === 'draft') && !acceptsNewConversation(target))
    throw new Problem('请从进行中的项目新建对话', 409);
  if (action === 'new') return visible(await create(target, b.agent, b));
  if (action === 'draft') return draft(target, b.agent, b.modelOptions === true);
  if (action === 'skills' && !b.id) return draftSkills(target, b.agent);
  if (action === 'history/list') {
    if (b.cursor !== undefined && typeof b.cursor !== 'string') throw new Problem('无效的分页参数');
    return history(target, b.agent, b.cursor);
  }
  if (action === 'open') {
    if (typeof b.sid !== 'string' || !b.sid || b.sid.length > 512)
      throw new Problem('无效的原生会话 ID');
    return importConversation(target, b.agent, b.sid);
  }
  const row = await requireEntry(b.id, signal);
  if (action === 'resume') {
    await resumeRoom(row);
    return {};
  }
  if (action === 'send') return visible(await send(row, b));
  const interactive = action === 'options' || (action === 'answer' && typeof b.asyncId === 'string');
  const room = active(row.id) ?? (interactive ? await resumeRoom(row) : undefined);
  if (!room) {
    if (action === 'skills') return draftSkills(row.target, row.agent);
    throw new Problem('当前会话没有进行中的 Web 交互', 409);
  }
  switch (action) {
    case 'skills':
      return room.skills;
    case 'options':
      if (b.configId) await room.configure(b.configId, b.value);
      return room.options;
    case 'queue':
      if (b.text !== undefined && (typeof b.text !== 'string' || !b.text.trim())) throw new Problem('请填写消息');
      room.queue(b.text?.trim(), b.expected);
      break;
    case 'cancel':
      await room.cancel();
      break;
    case 'answer':
      if (typeof b.asyncId === 'string') {
        if (!b.answer || typeof b.answer !== 'object') throw new Problem('请填写回答');
        await room.answerAsync(b.asyncId, b.answer);
        break;
      }
      if (!b.answer || typeof b.answer !== 'object' || !room.answer(b.question, b.answer))
        throw new Problem('问题已失效');
      break;
    case 'release':
      return room.releaseForNative();
    default:
      throw new Problem('未知对话操作', 404);
  }
  return {};
}
