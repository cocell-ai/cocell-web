import type { Message } from '../shared.ts';
import { codexRead, CodexReadError } from './codex-history.ts';
import { Problem } from './problem.ts';
import type { NativeEntry } from './sessions.ts';

export type NativeHistory = { title: string; created?: number; updated: number; items: Message[]; next?: string };
type Session = { sid: string; title: string; created?: number; updated: number };
type Source = 'items' | 'turns' | 'legacy';
type ThreadItem = { id: string; type: string; [key: string]: unknown };
type Turn = { id: string; items: ThreadItem[] };
type Thread = { id: string; cwd: string; name?: string; preview?: string; createdAt?: number; updatedAt: number; turns: Turn[] };
type ThreadPage<T> = { data: T[]; nextCursor?: string | null };
const pageSize = 40;

export function hasNativeHistory(agent: string) {
  return agent === 'codex-acp' || agent === 'shared-codex-acp';
}
function requireCodex(agent: string) {
  if (hasNativeHistory(agent)) return;
  const name = agent === 'claude-agent-acp' || agent === 'shared-claude-agent-acp' ? 'Claude' : '该 Agent';
  throw new Problem(name + ' 的原生只读历史尚未实现', 501);
}
function trimmed(value: unknown, limit = 12000) {
  return typeof value !== 'string' ? '' : value.length > limit ? value.slice(0, limit) + '…' : value;
}
function bounded(value: unknown) {
  const serialized = JSON.stringify(value);
  return serialized && serialized.length > 12000 ? trimmed(serialized) : value;
}
function tool(id: string, title: string, input: unknown, output: unknown, failed = false): Message {
  return { kind: 'tool', tool: { toolCallId: id,
    title: trimmed(title, 500), status: failed ? 'failed' : 'completed', rawInput: bounded(input), rawOutput: bounded(output) } };
}
function codexMessage(item: ThreadItem): Message[] {
  const { id, type } = item;
  const message = (kind: 'user' | 'agent' | 'thought', value: unknown): Message[] => {
    const text = trimmed(value, 120000);
    return text ? [{ kind, text, messageId: id }] : [];
  };
  switch (type) {
    case 'userMessage': {
      const content = item.content as { type: string; text?: string; name?: string; url?: string }[];
      const parts: Message[] = [];
      let text: string[] = [];
      function flush() {
        parts.push(...message('user', text.join('\n')));
        text = [];
      }
      for (const part of content) {
        const image = part.type === 'image' && typeof part.url === 'string' && part.url.length <= 2 * 1024 * 1024
          ? /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/i.exec(part.url)
          : null;
        if (image) {
          flush();
          parts.push({ kind: 'user', text: '[图片]', image: { mimeType: image[1], data: image[2] }, messageId: id });
        } else {
          text.push((part.type === 'text' ? part.text : part.name ||
            (part.type.toLowerCase().includes('image') ? '[图片]' : '[附件]')) ?? '');
        }
      }
      flush();
      return parts;
    }
    case 'agentMessage': return message('agent', item.text);
    case 'plan': {
      const text = trimmed(item.text, 120000);
      return text ? [{ kind: 'plan', planId: id, entries: [], text }] : [];
    }
    case 'reasoning': return message('thought', [item.summary, item.content].flat(2).filter(Boolean).join('\n'));
    case 'commandExecution': return [tool(id, String(item.command || '命令'), undefined, item.aggregatedOutput, item.status === 'failed' || (typeof item.exitCode === 'number' && item.exitCode !== 0))];
    case 'fileChange': return [tool(id, '文件修改', undefined, item.changes, item.status === 'failed')];
    case 'functionCallOutput': return [tool(id, String(item.name), undefined, item.output)];
    case 'mcpToolCall':
    case 'dynamicToolCall':
    case 'collabAgentToolCall': return [tool(id, String(item.tool), item.arguments ?? item.prompt, item.result ?? item.error ?? item.contentItems, item.status === 'failed')];
    case 'webSearch': return [tool(id, 'Web 搜索', item.query, item.action)];
    case 'contextCompaction': return [{ kind: 'compaction', id, status: 'completed', text: '上下文已压缩' }];
    default: return [];
  }
}
function invalidCursor() { return new Problem('历史分页已失效，请刷新后重试', 409); }
function absent() { return new Problem('找不到该项目的原生对话', 404); }
function unsupported(error: unknown) {
  return error instanceof CodexReadError && (error.code === -32601 || /pagination (?:is )?not supported|does not support (?:item|turn) pagination|unsupported.*(?:pagination|storage)/i.test(error.message));
}
function cursorValue(source: Source, token?: string | null) {
  return token ? source + ':' + token : undefined;
}
function olderItems<T extends { id: string }>(records: T[], size: number, cursor?: string) {
  const end = cursor ? records.findIndex((record) => record.id === cursor) : records.length;
  if (end < 0) throw invalidCursor();
  const start = Math.max(0, end - size);
  return { data: records.slice(start, end), next: start > 0 ? records[start].id : undefined };
}
async function metadata(e: NativeEntry) {
  const { thread } = await codexRead<{ thread: Thread }>('thread/read', { threadId: e.sid });
  if (thread.cwd !== e.cwd) throw absent();
  return { title: thread.name || thread.preview || '', created: thread.createdAt && thread.createdAt * 1000,
    updated: thread.updatedAt * 1000 };
}
async function codexHistory(e: NativeEntry, cursor: string | undefined, size: number): Promise<NativeHistory> {
  const threadId = e.sid;
  const meta = await metadata(e);
  if (!size) return { ...meta, items: [] };
  const [source, ...rest] = cursor?.split(':') || [];
  const token = rest.join(':');
  if (cursor && (!token || !['items', 'turns', 'legacy'].includes(source))) throw invalidCursor();
  if (!source || source === 'items') {
    try {
      const page = await codexRead<ThreadPage<{ item: ThreadItem }>>('thread/items/list', {
        threadId, limit: size, sortDirection: 'desc', cursor: token || undefined,
      });
      return { ...meta, items: page.data.reverse().flatMap(({ item }) => codexMessage(item)), next: cursorValue('items', page.nextCursor) };
    } catch (error) {
      if (source || !unsupported(error)) throw error;
    }
  }
  if (!source || source === 'turns') {
    try {
      const page = await codexRead<ThreadPage<Turn>>('thread/turns/list', {
        threadId, limit: size === 1 ? 1 : 4, sortDirection: 'desc', itemsView: 'full', cursor: token || undefined,
      });
      return { ...meta, items: page.data.reverse().flatMap((turn) => turn.items.flatMap(codexMessage)), next: cursorValue('turns', page.nextCursor) };
    } catch (error) {
      if (source || !unsupported(error)) throw error;
    }
  }
  const full = await codexRead<{ thread: Thread }>('thread/read', { threadId, includeTurns: true });
  const page = olderItems(full.thread.turns.flatMap((turn) => turn.items), size, token);
  return { ...meta, items: page.data.flatMap(codexMessage), next: cursorValue('legacy', page.next) };
}
export async function nativeHistory(e: NativeEntry, cursor?: string, size = pageSize): Promise<NativeHistory> {
  requireCodex(e.agent);
  try {
    return await codexHistory(e, cursor, size);
  } catch (error) {
    if (error instanceof Problem) throw error;
    if (error instanceof CodexReadError) {
      if (cursor && /cursor|anchor|pagination/i.test(error.message)) throw invalidCursor();
      if ((/not (?:found|materialized)|no rollout|unknown thread/i.test(error.message) || error.code === -32002)) throw absent();
    }
    throw new Problem('无法读取原生历史，请检查 Agent 和设备状态', 503);
  }
}
export async function nativeSessions(agent: string, cwd: string, cursor?: string): Promise<{ sessions: Session[]; next?: string }> {
  requireCodex(agent);
  try {
    const page = await codexRead<ThreadPage<Thread>>('thread/list', {
      cwd, cursor, limit: 40, sortKey: 'updated_at', sourceKinds: ['cli', 'vscode', 'appServer', 'unknown', 'exec'],
    });
    return { sessions: page.data.filter((row) => row.cwd === cwd).map((row) => ({ sid: row.id,
      title: row.name || row.preview || '', created: row.createdAt && row.createdAt * 1000,
      updated: row.updatedAt * 1000 })), next: page.nextCursor || undefined };
  } catch (error) {
    if (error instanceof Problem) throw error;
    if (cursor && error instanceof CodexReadError && /cursor|pagination/i.test(error.message)) throw invalidCursor();
    throw new Problem('无法读取原生对话列表，请检查 Agent 和设备状态', 503);
  }
}
