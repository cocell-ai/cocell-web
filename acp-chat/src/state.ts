import type {
  SessionConfigOption,
  ToolCallUpdate,
  PlanEntry,
  SessionUpdate,
  StopReason,
  SubagentUpdate,
  ContentBlock,
} from './types';
import type { ChatEvent, RequestResponse } from './contract';

export type AsyncPrompt = {
  callId: string;
  questions: { title: string; options?: string[] | null }[];
  status: 'open' | 'sending' | 'answered' | 'unknown';
  answers?: string[];
  declined?: boolean;
};

export type ChatItem =
  | { kind: 'asyncPrompt'; prompt: AsyncPrompt }
  | {
      kind: 'user' | 'agent' | 'thought';
      text: string;
      messageId?: string | null;
      image?: { data: string; mimeType: string; url?: string; width?: number; height?: number; size?: number };
    }
  | { kind: 'tool'; tool: ToolCallUpdate; detail?: string; interrupted?: boolean }
  | { kind: 'plan'; entries: PlanEntry[]; planId?: string; text?: string }
  | { kind: 'child'; child: SubagentUpdate }
  | { kind: 'compaction'; id: string; status: string; text: string; error?: string | null }
  | { kind: 'response'; request: Pending; response: RequestResponse }
  | { kind: 'notice'; text: string };

export type Pending = Extract<ChatEvent, { type: 'question' | 'permission' }>;
export type ChatState = {
  items: ChatItem[];
  turnStart: number;
  busy: boolean;
  options: SessionConfigOption[];
  pending: Pending[];
  usage?: { used: number; size: number };
};

export const initialState: ChatState = {
  items: [],
  turnStart: 0,
  busy: false,
  options: [],
  pending: [],
};

const stopLabels: Record<StopReason, string> = {
  end_turn: '',
  cancelled: '已停止生成',
  max_tokens: '已达到输出长度限制',
  max_turn_requests: '已达到本轮请求上限',
  refusal: 'Agent 拒绝了本次请求',
};

function replace(state: ChatState, index: number, item: ChatItem): ChatState {
  const items = state.items.slice();
  items[index < 0 ? items.length : index] = item;
  return { ...state, items };
}
function notice(state: ChatState, text: string) {
  return replace(state, -1, { kind: 'notice', text });
}

function summaryText(block: ContentBlock) {
  return block.type === 'text' ? block.text : '[非文本内容]';
}

function applyUpdate(state: ChatState, u: SessionUpdate): ChatState {
  switch (u.sessionUpdate) {
    case 'subagent_update': {
      const index = state.items.findIndex(
        (x) => x.kind === 'child' && x.child.sessionId === u.sessionId,
      );
      const last = state.items[index];
      // Child metadata uses null to clear a value. Omitted fields remain unchanged.
      const child = last?.kind === 'child' ? { ...last.child, ...u } : u;
      return replace(state, index, { kind: 'child', child });
    }
    case 'compaction_update':
    case 'compaction_summary_chunk': {
      const id = u.compactionId;
      const index = state.items.findIndex((x) => x.kind === 'compaction' && x.id === id);
      const previous = state.items[index];
      const item =
        previous?.kind === 'compaction'
          ? previous
          : { kind: 'compaction' as const, id, text: '', status: 'in_progress' };
      if (u.sessionUpdate === 'compaction_summary_chunk')
        return replace(state, index, { ...item, text: item.text + summaryText(u.content) });
      return replace(state, index, {
        ...item,
        status: u.status,
        error: u.error,
        text: u.summary?.map(summaryText).join('') ?? item.text,
      });
    }
    case 'config_option_update':
      return { ...state, options: u.configOptions };
    case 'usage_update':
      return { ...state, usage: { used: u.used, size: u.size } };
    case 'notice':
      return notice(state, [u.title, u.description].filter(Boolean).join('\n'));
    case 'agent_message_chunk':
    case 'user_message_chunk':
    case 'agent_thought_chunk': {
      const kind =
        u.sessionUpdate === 'agent_message_chunk'
          ? 'agent'
          : u.sessionUpdate === 'user_message_chunk'
            ? 'user'
            : 'thought';
      if (u.content.type === 'image') {
        const { data, mimeType } = u.content;
        return replace(state, -1, {
          kind,
          text: '[图片]',
          image: { data, mimeType },
          messageId: u.messageId,
        });
      }
      const text = u.content.type === 'text' ? u.content.text : '[非文本内容]';
      const last = state.items.at(-1);
      const messageId = u.messageId ?? null;
      if (
        state.items.length > state.turnStart &&
        last?.kind === kind &&
        !last.image &&
        last.messageId === messageId
      ) {
        return replace(state, state.items.length - 1, { ...last, text: last.text + text });
      }
      return replace(state, -1, { kind, text, messageId });
    }
    case 'tool_call':
    case 'tool_call_update': {
      // Updates may arrive out of order. Keep the first position and merge partial fields.
      const index = state.items.findLastIndex(
        (x) => x.kind === 'tool' && x.tool.toolCallId === u.toolCallId,
      );
      const previous = state.items[index];
      // A null optional tool field means no change. Empty content explicitly clears it.
      const fields = Object.fromEntries(Object.entries(u).filter(([, v]) => v != null));
      const tool: ToolCallUpdate = previous?.kind === 'tool' ? { ...previous.tool, ...fields } : u;
      return replace(state, index, { kind: 'tool', tool });
    }
    case 'plan':
    case 'plan_update':
    case 'plan_removed': {
      const plan = u.sessionUpdate === 'plan_update' ? u.plan : u;
      const planId = 'planId' in plan ? plan.planId : undefined;
      const index = state.items.findLastIndex(
        (x, i) =>
          x.kind === 'plan' &&
          x.planId === planId &&
          (planId !== undefined || i >= state.turnStart),
      );
      if ('entries' in plan)
        return replace(state, index, { kind: 'plan', planId, entries: plan.entries });
      if ('content' in plan)
        return replace(state, index, {
          kind: 'plan',
          planId,
          entries: [{ content: plan.content, status: 'pending', priority: 'medium' }],
        });
      if (index < 0) return state;
      return {
        ...state,
        items: state.items.toSpliced(index, 1),
        turnStart: state.turnStart - Number(index < state.turnStart),
      };
    }
    default:
      return state;
  }
}

export function reduceEvent(state: ChatState, event: ChatEvent): ChatState {
  switch (event.type) {
    case 'start':
      return { ...state, busy: true, turnStart: state.items.length };
    case 'stop':
    case 'error': {
      const text = event.type === 'error' ? event.message : stopLabels[event.reason];
      const interrupted = event.type === 'error' || event.reason === 'cancelled';
      const items = interrupted
        ? state.items.map((item, i) =>
            i >= state.turnStart &&
            item.kind === 'tool' &&
            item.tool.status !== 'completed' &&
            item.tool.status !== 'failed'
              ? { ...item, interrupted: true }
              : item,
          )
        : state.items;
      const ended = { ...state, items, busy: false, pending: interrupted ? [] : state.pending };
      return text ? notice(ended, text) : ended;
    }
    case 'permission':
    case 'question':
      return { ...state, pending: [...state.pending.filter((x) => x.id !== event.id), event] };
    case 'resolved': {
      const request = state.pending.find((x) => x.id === event.id);
      if (!request) return state;
      const response = event.response;
      if (
        response &&
        (response.id !== event.id || (response.type === 'answer') !== (request.type === 'question'))
      )
        return state;
      const next = { ...state, pending: state.pending.filter((x) => x.id !== event.id) };
      return response ? replace(next, -1, { kind: 'response', request, response }) : next;
    }
    case 'update':
      return applyUpdate(state, event.update);
  }
}
