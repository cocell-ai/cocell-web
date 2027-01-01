import { NativeSessionInUse } from './problem.ts';
import { modelSettings, selectSetting, speedSetting, type ModelChoice } from '../shared.ts';
import { asyncPrompt } from './async-prompts.ts';
import { codexRequest } from './native-questions.ts';
import { codexActivity } from './codex-activity.ts';
import type { HistoryHooks, NativeAdapter, NativeHooks } from './native-types.ts';
import type { NativeRpc } from './native-rpc.ts';

const access = {
  'read-only': '只读',
  'workspace-write': '工作区写入',
  agent: '工作区写入 · 自动审核',
  'agent-full-access': '完全访问（无需审批）',
};

function accessMode(response: any) {
  const sandbox = response.sandbox;
  if (sandbox?.type === 'dangerFullAccess' && response.approvalPolicy === 'never') return 'agent-full-access';
  if (response.approvalPolicy !== 'on-request' || sandbox?.networkAccess) return 'custom';
  if (sandbox?.type === 'readOnly') return 'read-only';
  if (sandbox?.type === 'workspaceWrite')
    return response.approvalsReviewer === 'user' ? 'workspace-write' : 'agent';
  return 'custom';
}

function accessParams(mode: string) {
  if (mode === 'agent-full-access')
    return { approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' } };
  return {
    approvalPolicy: 'on-request', approvalsReviewer: mode === 'agent' ? 'auto_review' : 'user',
    sandboxPolicy: mode === 'read-only' ? { type: 'readOnly', networkAccess: false } : {
      type: 'workspaceWrite', networkAccess: false, writableRoots: [],
      excludeTmpdirEnvVar: false, excludeSlashTmp: false,
    },
  };
}

function codexRenderer(hooks: HistoryHooks) {
  const parentByChild = new Map<string, string>();
  const compactions = new Map<string, Set<string>>();
  const asyncItems = new Set<string>();
  const activity = codexActivity(hooks);
  const streamed = new Set<string>();
  function update(id: string, value: any) {
    hooks.update(id, value);
  }

  function childStatus(parent: string, child: string, status: string, metadata = {}) {
    const reason: Record<string, string> = {
      completed: 'end_turn', errored: 'error', failed: 'error', notFound: 'error',
      interrupted: 'cancelled', shutdown: 'cancelled',
    };
    const stopReason = reason[status];
    if (stopReason) parentByChild.delete(child);
    else parentByChild.set(child, parent);
    update(parent, {
      sessionUpdate: 'subagent_update', sessionId: child, ...metadata,
      state: stopReason ? { state: 'idle', stopReason } : { state: 'running' },
    });
  }

  function item(id: string, value: any, completed: boolean, history = false) {
    if (!value) return;
    if (value.type === 'agentMessage') {
      if (value.delivery === 'async') {
        if (!completed) { asyncItems.add(value.id); return; }
        asyncItems.delete(value.id);
        const prompt = asyncPrompt(value);
        if (prompt) hooks.prompt(id, prompt);
        else if (value.text) update(id, { sessionUpdate: 'notice', title: value.text });
      } else if (completed && !streamed.has(value.id) && value.text) {
        update(id, { sessionUpdate: 'agent_message_chunk', messageId: value.id,
          content: { type: 'text', text: value.text } });
      }
      return;
    }
    if (value.type === 'userMessage' && completed) {
      const parts = value.content ?? [];
      if (parts.length === 1 && parts[0].type === 'text' && hooks.receipt(id, parts[0].text)) return;
      if (!history) return;
      for (const content of value.content ?? []) {
        if (content.type === 'text') {
          update(id, { sessionUpdate: 'user_message_chunk', messageId: value.id, content: { type: 'text', text: content.text } });
        } else if (content.type === 'image' && typeof content.url === 'string') {
          const image = /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/.exec(content.url);
          if (image) update(id, { sessionUpdate: 'user_message_chunk', content: {
            type: 'image', mimeType: image[1], data: image[2],
          } });
          else update(id, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '[图片]' } });
        } else if (content.type === 'localImage') {
          update(id, { sessionUpdate: 'user_message_chunk', content: {
            type: 'text', text: '[图片 ' + content.path + ']',
          } });
        }
      }
    }
    if (value.type === 'contextCompaction') {
      const current = compactions.get(id) ?? new Set<string>();
      if (completed) current.delete(value.id);
      else current.add(value.id);
      if (current.size) compactions.set(id, current);
      else compactions.delete(id);
      update(id, { sessionUpdate: 'compaction_update', compactionId: value.id,
        status: completed ? 'completed' : 'in_progress' });
    }
    if (value.type === 'collabAgentToolCall') {
      for (const childId of value.receiverThreadIds ?? []) {
        const agent = value.agentsStates?.[childId];
        const status = agent?.status ?? (completed && value.status === 'failed' ? 'errored' : 'running');
        childStatus(id, childId, status, {
          ...(value.prompt && { description: value.prompt }),
          ...(value.model && { title: value.model }),
        });
      }
    }
    if (value.type === 'subAgentActivity' && value.agentThreadId) {
      childStatus(id, value.agentThreadId, value.kind, {
        ...(value.agentPath && { title: value.agentPath }),
      });
    }
    activity.item(id, value, completed, history);
  }

  function replay(id: string, turns: any[]) {
    for (const turn of turns) {
      for (const entry of turn.items ?? []) item(id, entry, true, true);
      if (turn.status === 'interrupted')
        update(id, { sessionUpdate: 'notice', title: '已停止生成' });
    }
  }
  return { item, replay, update, childStatus, streamed, activity, asyncItems, compactions, parentByChild };
}

function checkWriter(error: any): never {
  if (error?.data?.reason === 'thread_active_writer' ||
      /\bthread [\w-]+ already has an active writer\b/i.test(error?.message ?? ''))
    throw new NativeSessionInUse('Codex');
  throw error;
}

// Translate Codex app-server events into the chat backend's session events.
export function codexAdapter(rpc: NativeRpc, hooks: NativeHooks): NativeAdapter {
  const { item, replay, update, childStatus, streamed, activity, asyncItems, compactions, parentByChild } = codexRenderer(hooks);
  const write = (method: string, params: object, signal?: AbortSignal) =>
    rpc.request(method, params, signal).catch(checkWriter);
  const turns = new Map<string, string>();
  const pending = new Map<string, { resolve: (value: any) => void; reject: (error: Error) => void }>();
  const requests = new Map<string | number, AbortController>();
  const cancelRequested = new Set<string>();
  // A resumed turn can start halfway through a message. Its remaining deltas omit
  // the prefix, but item/completed carries the complete text.
  const reattached = new Set<string>();
  const selectedModels = new Map<string, string>();
  const efforts = new Map<string, string>();
  const modes = new Map<string, {
    access: string; collaboration: string; fast: boolean;
  }>();
  let models: (ModelChoice & { fastTier?: string })[] = [];
  async function loadModels(id: string, response: any, signal?: AbortSignal) {
    try {
      const { data } = await rpc.request<any>('model/list', {}, signal);
      models = data.filter((m: any) => !m.hidden).map((m: any) => ({
        value: m.model, name: m.displayName || m.model, description: m.description,
        efforts: m.supportedReasoningEfforts?.map((level: any) => level.reasoningEffort),
        defaultEffort: m.defaultReasoningEffort,
        fastTier: m.serviceTiers?.find((tier: any) => ['priority', 'fast'].includes(tier.id))?.id ??
          m.additionalSpeedTiers?.find((id: string) => ['priority', 'fast'].includes(id)),
      }));
      selectedModels.set(id, response.model ?? data.find((m: any) => m.isDefault)?.model ?? models[0]?.value);
    } catch {
      if (response.model) selectedModels.set(id, response.model);
    }
    if (response.reasoningEffort) efforts.set(id, response.reasoningEffort);
    modes.set(id, {
      access: accessMode(response), collaboration: response.collaborationMode?.mode ?? 'default',
      fast: ['priority', 'fast'].includes(response.serviceTier),
    });
    return modelOptions(id);
  }

  function modelOptions(id: string) {
    const settings = models.length ? modelSettings(models.map((m) => ({ ...m, fast: !!m.fastTier })), selectedModels.get(id) ?? models[0].value, efforts.get(id)) : [];
    const mode = modes.get(id)!;
    settings.push(selectSetting('mode', '访问模式', mode.access === 'custom' ? '当前自定义策略' : mode.access, access));
    settings.push(selectSetting('collaboration_mode', '协作模式', mode.collaboration, { default: '默认', plan: '计划' }));
    if (models.find((model) => model.value === selectedModels.get(id))?.fastTier) settings.push(speedSetting(mode.fast));
    const level = settings.find((o) => o.id === 'reasoning_effort');
    if (level?.type === 'select') efforts.set(id, level.currentValue);
    else efforts.delete(id);
    return settings;
  }

  const promptInput = (prompt: any[]) =>
    prompt.map((part: any) => {
      if (part.type === 'text') return { type: 'text', text: part.text, text_elements: [] };
      if (part.type === 'image') return { type: 'image', url: 'data:' + part.mimeType + ';base64,' + part.data };
      if (part.type === 'resource' && typeof part.resource?.text === 'string')
        return {
          type: 'text',
          text: '[附件 ' + part.resource.uri + ']\n' + part.resource.text,
          text_elements: [],
        };
      throw new Error('Unsupported prompt content');
    });

  rpc.onNotification = (method, params) => {
    const id = params?.threadId;
    if (!id) return;
    if (method === 'item/agentMessage/delta') {
      if (reattached.has(id) || asyncItems.has(params.itemId)) return;
      streamed.add(params.itemId);
      update(id, { sessionUpdate: 'agent_message_chunk', messageId: params.itemId, content: { type: 'text', text: params.delta } });
    } else if (method === 'serverRequest/resolved') {
      requests.get(params.requestId)?.abort();
    } else if (method === 'item/started' || method === 'item/completed') {
      if (params.item?.type === 'agentMessage') reattached.delete(id);
      item(id, params.item, method === 'item/completed');
      if (method === 'item/completed') streamed.delete(params.item?.id);
    } else if (method === 'turn/started') {
      turns.set(id, params.turn.id);
      hooks.busy(id, true);
      if (cancelRequested.delete(id))
        void rpc.request('turn/interrupt', { threadId: id, turnId: params.turn.id }).catch(() =>
          update(id, { sessionUpdate: 'notice', title: '停止失败，请重试' }));
    } else if (method === 'turn/completed') {
      const parent = parentByChild.get(id);
      if (parent) childStatus(parent, id, params.turn.status);
      reattached.delete(id);
      for (const compactionId of compactions.get(id) ?? []) {
        update(id, { sessionUpdate: 'compaction_update', compactionId,
          status: params.turn.status === 'interrupted' ? 'cancelled' :
            params.turn.status === 'failed' ? 'failed' : 'completed' });
      }
      compactions.delete(id);
      turns.delete(id);
      cancelRequested.delete(id);
      const waiter = pending.get(id);
      pending.delete(id);
      hooks.busy(id, false, params.turn.status === 'interrupted' ? 'cancelled' :
        params.turn.status === 'failed' ? 'error' : undefined);
      if (params.turn.status === 'failed')
        waiter?.reject(new Error(params.turn.error?.message ?? 'Codex turn failed'));
      else waiter?.resolve({ stopReason: params.turn.status === 'interrupted' ? 'cancelled' : 'end_turn' });
    } else activity.notification(method, params);
  };

  rpc.onRequest = async (method, params, requestId) => {
    const controller = new AbortController();
    requests.set(requestId, controller);
    try {
      const parent = parentByChild.get(params.threadId);
      if (parent) update(parent, { sessionUpdate: 'subagent_update', sessionId: params.threadId,
        state: { state: 'requires_action' } });
      try {
        return await codexRequest(hooks, AbortSignal.any([rpc.signal, controller.signal]), method,
          parent ? { ...params, childThreadId: params.threadId, threadId: parent } : params);
      } finally {
        if (parent && parentByChild.get(params.threadId) === parent)
          childStatus(parent, params.threadId, 'running');
      }
    } finally {
      requests.delete(requestId);
    }
  };

  rpc.signal.addEventListener(
    'abort',
    () => {
      for (const waiter of pending.values()) waiter.reject(new Error('Codex connection closed'));
      pending.clear();
    },
    { once: true },
  );

  return {
    async read({ sessionId: threadId, cwd, cursor }, output, signal) {
      const { thread } = await rpc.request<any>('thread/read', { threadId, includeTurns: false }, signal);
      if (thread.cwd !== cwd) throw new Error('Conversation directory changed');
      if (!cursor && thread.status?.type === 'active') return { active: true };
      const page = await rpc.request<any>('thread/turns/list',
        { threadId, cursor, limit: 3, sortDirection: 'desc', itemsView: 'full' }, signal);
      if (!cursor && page.data.some((turn: any) => turn.status === 'inProgress')) return { active: true };
      const anchor = page.data[0]?.id;
      codexRenderer(output).replay(threadId, page.data.reverse());
      return { active: false, next: page.nextCursor ?? undefined, anchor };
    },
    async request(method, params, signal) {
      switch (method) {
        case 'initialize':
          await rpc.request(
            'initialize',
            { clientInfo: { name: 'co-cell-web', version: '0.1.0' }, capabilities: { experimentalApi: true } },
            signal,
          );
          rpc.notify('initialized', {});
          return {
            steering: true,
            agentCapabilities: {
              loadSession: true,
              promptCapabilities: { image: true, embeddedContext: true },
              sessionCapabilities: { list: {}, close: {} },
            },
          };
        case 'session/new': {
          const response: any = await rpc.request('thread/start', { cwd: params.cwd }, signal);
          const sessionId = response.thread.id;
          return { sessionId, configOptions: await loadModels(sessionId, response, signal) };
        }
        case 'session/list': {
          const response: any = await rpc.request(
            'thread/list',
            { cwd: params.cwd, cursor: params.cursor },
            signal,
          );
          return {
            sessions: response.data.map((thread: any) => ({
              sessionId: thread.id,
              cwd: thread.cwd,
              title: thread.preview,
              updatedAt: new Date(thread.updatedAt * 1000).toISOString(),
            })),
            nextCursor: response.nextCursor ?? undefined,
          };
        }
        case 'session/load': {
          const existing: any = await rpc.request(
            'thread/read',
            { threadId: params.sessionId, includeTurns: false },
            signal,
          );
          if (existing.thread.cwd !== params.cwd) throw new Error('Conversation directory changed');
          let response: any;
          let readOnly = false;
          try {
            response = await write('thread/resume', { threadId: params.sessionId, cwd: params.cwd }, signal);
          } catch (error) {
            if (!(error instanceof NativeSessionInUse)) throw error;
            const snapshot: any = await rpc.request('thread/read', { threadId: params.sessionId, includeTurns: true }, signal);
            if (snapshot.thread.cwd !== params.cwd) throw new Error('Conversation directory changed');
            response = snapshot;
            readOnly = true;
          }
          replay(params.sessionId, response.thread.turns ?? []);
          // A spawn item records the initial status. The final turn belongs to the child.
          const children = [...parentByChild].filter(([, parent]) => parent === params.sessionId);
          void (async () => {
            for (const [child, parent] of children.reverse()) {
              if (rpc.signal.aborted || signal?.aborted) break;
              if (parentByChild.get(child) !== parent) continue;
              const page = await rpc.request<any>('thread/turns/list',
                { threadId: child, limit: 1 }, signal).catch(() => undefined);
              const status = page?.data?.[0]?.status;
              if (status && parentByChild.get(child) === parent) childStatus(parent, child, status);
            }
          })();
          const active = response.thread.turns?.find((turn: any) => turn.status === 'inProgress');
          if (active && !readOnly) {
            reattached.add(params.sessionId);
            turns.set(params.sessionId, active.id);
            hooks.busy(params.sessionId, true);
          }
          return { configOptions: await loadModels(params.sessionId, response, signal), readOnly };
        }
        case 'session/set_config_option': {
          const { sessionId, configId, value } = params;
          const mode = modes.get(sessionId)!;
          const current = models.find((m) => m.value === selectedModels.get(sessionId));
          const update = (patch: object) => rpc.request('thread/settings/update', { threadId: sessionId, ...patch }, signal);
          if (configId === 'mode' && Object.hasOwn(access, value)) {
            await update(accessParams(value));
            mode.access = value;
          } else if (configId === 'collaboration_mode' && ['default', 'plan'].includes(value)) {
            await update({ collaborationMode: { mode: value, settings: {
              model: selectedModels.get(sessionId), reasoning_effort: efforts.get(sessionId) ?? null,
              developer_instructions: null,
            } } });
            mode.collaboration = value;
          } else if (configId === 'fast_mode' && ['on', 'off'].includes(value) && current?.fastTier) {
            await update({ serviceTier: value === 'on' ? current.fastTier : 'default' });
            mode.fast = value === 'on';
          } else if (configId === 'model' && models.some((model) => model.value === value)) {
            const next = models.find((model) => model.value === value)!;
            const effort = efforts.get(sessionId);
            const fast = mode.fast && !!next.fastTier;
            await update({ model: value, effort: effort && next.efforts?.includes(effort) ? effort : next.defaultEffort,
              ...(mode.fast && { serviceTier: fast ? next.fastTier : 'default' }) });
            mode.fast = fast;
            selectedModels.set(sessionId, value);
          } else if (configId === 'reasoning_effort' && current?.efforts?.includes(value)) {
            await update({ effort: value });
            efforts.set(sessionId, value);
          } else throw new Error('Unsupported session setting');
          return { configOptions: modelOptions(sessionId) };
        }
        case '_session/checkAnswer': {
          const id = params.sessionId;
          const { thread } = await rpc.request<any>('thread/read', { threadId: id, includeTurns: true }, signal);
          for (const turn of thread.turns ?? [])
            for (const entry of turn.items ?? [])
              if (entry.type === 'userMessage') item(id, entry, true);
          return {};
        }
        case '_session/answer': {
          const id = params.sessionId;
          const input = promptInput(params.prompt);
          const turnId = turns.get(id);
          if (turnId) {
            await write('turn/steer', { threadId: id, expectedTurnId: turnId, input }, signal);
          } else {
            if (pending.has(id)) throw Object.assign(Error('Turn starting'), { code: -32002 });
            await write('turn/start', { threadId: id, input }, signal);
          }
          return {};
        }
        case '_session/steering': {
          const turnId = turns.get(params.sessionId);
          if (!turnId) return { outcome: 'promptRequired', reason: 'noRunningTurn' };
          try {
            await write(
              'turn/steer',
              { threadId: params.sessionId, expectedTurnId: turnId, input: promptInput(params.prompt) },
              signal,
            );
          } catch (error: any) {
            if (error?.code === -32600 && /no active turn/i.test(error.message))
              return { outcome: 'promptRequired', reason: 'noRunningTurn' };
            throw error;
          }
          return { outcome: 'injected' };
        }
        case '_session/beginPrompt':
        case 'session/prompt': {
          const id = params.sessionId;
          if (pending.has(id)) throw new Error('A turn is already in progress');
          const input = promptInput(params.prompt);
          let resolve!: (value: any) => void;
          let reject!: (error: Error) => void;
          const result = new Promise((yes, no) => {
            resolve = yes;
            reject = no;
          });
          // The connection may close while turn/start is still in flight.
          // Attach a handler before awaiting that request to avoid an unhandled rejection.
          void result.catch(() => {});
          pending.set(id, { resolve, reject });
          try {
            const compact = input.length === 1 && input[0].type === 'text' && input[0].text === '/compact';
            const started: any = compact
              ? await write('thread/compact/start', { threadId: id }, signal)
              : await write('turn/start', { threadId: id, input }, signal);
            if (pending.has(id) && started.turn?.id) {
              turns.set(id, started.turn.id);
              if (cancelRequested.delete(id))
                await rpc.request('turn/interrupt', { threadId: id, turnId: started.turn.id });
            }
          } catch (error) {
            pending.delete(id);
            cancelRequested.delete(id);
            throw error;
          }
          return method === '_session/beginPrompt' ? { completion: result } : result;
        }
        case 'session/close':
          await rpc.request('thread/unsubscribe', { threadId: params.sessionId }, signal);
          selectedModels.delete(params.sessionId);
          efforts.delete(params.sessionId);
          modes.delete(params.sessionId);
          reattached.delete(params.sessionId);
          compactions.delete(params.sessionId);
          for (const [child, parent] of parentByChild)
            if (parent === params.sessionId) parentByChild.delete(child);
          turns.delete(params.sessionId);
          return {};
        default:
          throw new Error('Unsupported Codex operation: ' + method);
      }
    },
    async notify(method, params) {
      if (method === 'session/cancel') {
        const turnId = turns.get(params.sessionId);
        if (turnId) await rpc.request('turn/interrupt', { threadId: params.sessionId, turnId });
        else if (pending.has(params.sessionId)) cancelRequested.add(params.sessionId);
      }
    },
  };
}
