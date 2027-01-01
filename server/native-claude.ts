import { modelSettings, selectSetting, speedSetting } from '../shared.ts';
import { randomUUID } from 'node:crypto';
import type { NativeRpc } from './native-rpc.ts';
import type { NativeAdapter, NativeHooks } from './native-types.ts';
import { writerProblem } from './problem.ts';

function promptError(error: unknown): never {
  switch ((error as { code?: number })?.code) {
    case -32004: throw writerProblem('Claude', 'busy');
    case -32005: throw writerProblem('Claude', 'unknown');
    case -32006: throw writerProblem('Claude', 'stale');
    default: throw error;
  }
}

type Turn = { resolve: (value: any) => void; reject: (error: Error) => void };
type Session = {
  cwd: string;
  turn?: Turn;
  streamed: boolean;
  streamMessageId?: string;
  loading: boolean;
  events: any[];
  permissions: Map<string, AbortController>;
  historyIds: Set<string>;
  replayUntil: number;
  interrupted: boolean;
  compaction?: string;
  tasks: Map<string, { terminal?: string; isAgent: boolean }>;
  pendingTasks: Map<string, any>;
};

function renderBlocks(emit: NativeHooks['update']) {
  return function blocks(id: string, role: string, content: any, messageId?: string, streamed = false) {
    const parts = typeof content === 'string' ? [{ type: 'text', text: content }] : content;
    if (!Array.isArray(parts)) return;
    for (const block of parts) {
      if (block.type === 'text' && !streamed && block.text) {
        emit(id, {
          sessionUpdate: role === 'user' ? 'user_message_chunk' : 'agent_message_chunk',
          content: { type: 'text', text: block.text },
          messageId,
        });
      } else if (block.type === 'thinking' && !streamed && block.thinking) {
        emit(id, {
          sessionUpdate: 'agent_thought_chunk',
          content: { type: 'text', text: block.thinking },
          messageId,
        });
      } else if (block.type === 'image' && block.source?.type === 'base64') {
        emit(id, {
          sessionUpdate: 'user_message_chunk',
          content: { type: 'image', mimeType: block.source.media_type, data: block.source.data },
          messageId,
        });
      } else if (block.type === 'tool_use') {
        emit(id, {
          sessionUpdate: 'tool_call',
          toolCallId: block.id,
          title: block.name,
          status: 'in_progress',
          rawInput: block.input,
        });
      } else if (block.type === 'tool_result') {
        const value = typeof block.content === 'string' ? block.content : JSON.stringify(block.content ?? '');
        emit(id, {
          sessionUpdate: 'tool_call_update',
          toolCallId: block.tool_use_id,
          status: block.is_error ? 'failed' : 'completed',
          content: [{ type: 'content', content: { type: 'text', text: value } }],
        });
      }
    }
  };
}

export function claudeAdapter(rpc: NativeRpc, hooks: NativeHooks): NativeAdapter {
  const sessions = new Map<string, Session>();

  function emit(id: string, update: any) {
    hooks.update(id, update);
  }

  const blocks = renderBlocks(emit);

  function handleMessage(id: string, message: any, replay = false, stillBusy = false) {
    const session = sessions.get(id);
    if (!session || !message) return;
    if (message.uuid && session.historyIds.delete(message.uuid)) return;
    if (message.parent_tool_use_id != null) return;
    if (message.type === 'stream_event') {
      const event = message.event;
      if (event?.type === 'message_start') session.streamMessageId = event.message?.id;
      if (event?.type === 'content_block_delta') {
        const delta = event.delta;
        const text = delta?.text ?? delta?.thinking;
        if (typeof text === 'string' && text) {
          session.streamed = true;
          emit(id, {
            sessionUpdate: delta.type === 'thinking_delta' ? 'agent_thought_chunk' : 'agent_message_chunk',
            content: { type: 'text', text },
            messageId: session.streamMessageId,
          });
        }
      }
    } else if (message.type === 'assistant') {
      blocks(id, 'assistant', message.message?.content, message.uuid, session.streamed);
      session.streamed = false;
      session.streamMessageId = undefined;
    } else if (message.type === 'user') {
      // Web already renders outgoing user input. Tool results still update tool state.
      const content = message.message?.content;
      if (replay) blocks(id, 'user', content, message.uuid);
      else if (Array.isArray(content))
        blocks(
          id,
          'user',
          content.filter((part: any) => part.type === 'tool_result'),
          message.uuid,
        );
    } else if (message.type === 'system' && message.subtype === 'status') {
      if (message.status === 'compacting' && !session.compaction) {
        session.compaction = randomUUID();
        emit(id, { sessionUpdate: 'compaction_update', compactionId: session.compaction, status: 'in_progress' });
      } else if (session.compaction && message.compact_result === 'failed') {
        emit(id, { sessionUpdate: 'compaction_update', compactionId: session.compaction,
          status: 'failed', error: message.compact_error });
        session.compaction = undefined;
      }
    } else if (message.type === 'system' && message.subtype === 'compact_boundary') {
      const compactionId = session.compaction ?? message.uuid ?? randomUUID();
      emit(id, { sessionUpdate: 'compaction_update', compactionId, status: 'completed' });
      session.compaction = undefined;
    } else if (message.type === 'system' && ['task_started', 'task_progress', 'task_updated', 'task_notification'].includes(message.subtype)) {
      const taskId = message.task_id;
      if (typeof taskId !== 'string' || message.skip_transcript || message.ambient) return;
      let task = session.tasks.get(taskId);
      if (!task && message.subtype === 'task_started') {
        const isAgent = message.task_type === 'local_agent' || !!message.subagent_type;
        task = { isAgent };
        session.tasks.set(taskId, task);
        if (isAgent) {
          emit(id, { sessionUpdate: 'subagent_update', sessionId: taskId, title: message.description || '子 Agent',
            description: message.prompt || message.description, state: { state: 'running' } });
          const pending = session.pendingTasks.get(taskId);
          if (pending) {
            session.pendingTasks.delete(taskId);
            handleMessage(id, pending, replay);
          }
        }
      }
      if (!task) {
        if (message.subtype === 'task_notification') session.pendingTasks.set(taskId, message);
        return;
      }
      if (!task.isAgent) return;
      const status = message.subtype === 'task_notification' ? message.status : message.patch?.status;
      const stopReason = status === 'completed' ? 'end_turn' : status === 'failed' ? 'error' :
        status === 'stopped' || status === 'killed' ? 'cancelled' : undefined;
      if (stopReason && !task.terminal) {
        task.terminal = stopReason;
        emit(id, { sessionUpdate: 'subagent_update', sessionId: taskId,
          state: { state: 'idle', stopReason }, ...(message.summary && { description: message.summary }) });
      } else if (!task.terminal && message.subtype === 'task_progress' && message.summary) {
        emit(id, { sessionUpdate: 'subagent_update', sessionId: taskId, description: message.summary });
      }
    } else if (message.type === 'tool_progress') {
      emit(id, {
        sessionUpdate: 'tool_call_update',
        toolCallId: message.tool_use_id,
        title: message.tool_name,
        status: 'in_progress',
      });
    } else if (message.type === 'result') {
      session.streamed = false;
      if (stillBusy) return;
      if (!replay) hooks.busy(id, false, session.interrupted ? 'cancelled' : message.is_error ? 'error' : undefined);
      if (session.compaction && message.is_error) {
        emit(id, { sessionUpdate: 'compaction_update', compactionId: session.compaction,
          status: session.interrupted ? 'cancelled' : 'failed' });
        session.compaction = undefined;
      }
      const turn = session.turn;
      session.turn = undefined;
      if (session.interrupted) turn?.resolve({ stopReason: 'cancelled' });
      else if (message.is_error) turn?.reject(new Error(message.result || message.errors?.join('; ') || message.subtype || 'Claude failed'));
      else turn?.resolve({ stopReason: 'end_turn' });
      session.interrupted = false;
    }
  }

  async function permission(id: string, request: any) {
    const session = sessions.get(id);
    if (!session || session.permissions.has(request.permissionId)) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, rpc.signal]);
    session.permissions.set(request.permissionId, controller);
    try {
      if (request.kind === 'elicitation') {
        const elicitation = request.request;
        let result: any = { action: 'cancel' };
        if (elicitation.mode === 'url') {
          result = await hooks.ask('elicitation/url', { ...elicitation, sessionId: id }, signal);
        } else if ((!elicitation.mode || elicitation.mode === 'form') &&
            elicitation.requestedSchema?.type === 'object' && elicitation.requestedSchema.properties) {
          result = await hooks.ask('elicitation/create', {
            sessionId: id, mode: 'form', message: elicitation.message,
            requestedSchema: elicitation.requestedSchema,
          }, signal);
        } else {
          await hooks.ask('session/request_permission', {
            sessionId: id,
            toolCall: { toolCallId: request.permissionId, title: '暂不支持此 MCP 请求',
              rawInput: { server: elicitation.serverName, message: elicitation.message } },
            options: [{ optionId: 'cancel', name: '关闭', kind: 'reject_once' }],
          }, signal);
        }
        if (signal.aborted || !session.permissions.has(request.permissionId)) return;
        await rpc.request('permission/respond', { sessionId: id, permissionId: request.permissionId,
          result: { action: result?.action ?? 'cancel', ...(result?.content && { content: result.content }) } });
        return;
      }
      if (request.toolName === 'AskUserQuestion' && Array.isArray(request.input?.questions)) {
        const questions = request.input.questions;
        const properties: Record<string, unknown> = {};
        const required: string[] = [];
        for (const [index, question] of questions.entries()) {
          const key = 'question' + index;
          const choices = (question.options ?? []).map((option: any) => ({
            const: option.label,
            title: option.label,
            description: option.description,
          }));
          properties[key] = question.multiSelect
            ? { type: 'array', title: question.question, items: { anyOf: choices }, 'x-other': true }
            : { type: 'string', title: question.question, oneOf: choices, 'x-other': true };
          required.push(key);
        }
        const answer = await hooks.ask(
          'elicitation/create',
          {
            sessionId: id,
            mode: 'form',
            message: '请回答以下问题',
            requestedSchema: { type: 'object', properties, required },
          },
          signal,
        );
        if (rpc.signal.aborted || !session.permissions.has(request.permissionId)) return;
        if (answer?.action === 'accept' && answer.content) {
          const answers: Record<string, string> = {};
          for (const [index, question] of questions.entries()) {
            const selected = answer.content['question' + index];
            const values = Array.isArray(selected) ? selected : selected ? [selected] : [];
            answers[question.question] = values.join(', ');
          }
          await rpc.request('permission/respond', {
            sessionId: id,
            permissionId: request.permissionId,
            result: { behavior: 'allow', updatedInput: { ...request.input, answers } },
          });
        } else {
          await rpc.request('permission/respond', {
            sessionId: id,
            permissionId: request.permissionId,
            result: { behavior: 'deny', message: '用户取消了回答' },
          });
        }
        return;
      }
      const answer = await hooks.ask(
        'session/request_permission',
        {
          sessionId: id,
          toolCall: {
            toolCallId: request.toolUseId ?? request.permissionId,
            title: request.title || request.toolName,
            rawInput: { ...request.input, ...(request.blockedPath && { blockedPath: request.blockedPath }),
              ...(request.decisionReason && { decisionReason: request.decisionReason }),
              ...(request.agentId && { agentId: request.agentId }),
              ...(request.description && { description: request.description }) },
          },
          options: [
            { optionId: 'allow', name: '允许', kind: 'allow_once' },
            ...(request.suggestions?.length ? [{ optionId: 'session', name: '本次会话允许', kind: 'allow_always' }] : []),
            { optionId: 'deny', name: '拒绝', kind: 'reject_once' },
          ],
        },
        signal,
      );
      if (rpc.signal.aborted || !session.permissions.has(request.permissionId)) return;
      const allowed = answer?.outcome?.outcome === 'selected' && ['allow', 'session'].includes(answer.outcome.optionId);
      await rpc.request('permission/respond', {
        sessionId: id,
        permissionId: request.permissionId,
        result: allowed
          ? { behavior: 'allow', updatedInput: request.input, ...(answer.outcome.optionId === 'session' && { updatedPermissions: request.suggestions }) }
          : { behavior: 'deny', message: '用户拒绝了请求' },
      });
    } finally {
      session.permissions.delete(request.permissionId);
    }
  }

  function event(params: any) {
    const session = sessions.get(params?.sessionId);
    if (!session) return;
    if (session.loading) {
      session.events.push(params);
      return;
    }
    if (params.type === 'message')
      handleMessage(params.sessionId, params.message, params.seq <= session.replayUntil, params.busy === true);
    else if (params.type === 'permission' && params.seq > session.replayUntil) {
      void permission(params.sessionId, params.permission).catch(() => rpc.close());
    } else if (params.type === 'permission_end') {
      session.permissions.get(params.permissionId)?.abort();
      session.permissions.delete(params.permissionId);
    } else if (params.type === 'error') {
      session.turn?.reject(new Error(params.message));
      session.turn = undefined;
      if (params.seq > session.replayUntil) hooks.busy(params.sessionId, false, 'error');
    }
  }

  rpc.onNotification = (method, params) => {
    if (method === 'session/event') event(params);
  };
  rpc.signal.addEventListener(
    'abort',
    () => {
      for (const session of sessions.values()) {
        session.turn?.reject(new Error('Claude connection closed'));
        session.turn = undefined;
      }
    },
    { once: true },
  );

  async function attach(id: string, cwd: string, history: boolean) {
    const session: Session = {
      cwd,
      streamed: false,
      loading: true,
      events: [],
      permissions: new Map(),
      historyIds: new Set(),
      replayUntil: 0,
      interrupted: false,
      tasks: new Map(),
      pendingTasks: new Map(),
    };
    sessions.set(id, session);
    try {
      let full = false;
      const subscription = await rpc
        .request<any>('session/subscribe', { sessionId: id, ...(history && { after: 0 }) })
        .catch((error) => {
          if (!history || error.code !== -32003) throw error;
          full = true;
          return rpc.request<any>('session/subscribe', { sessionId: id });
        });
      session.replayUntil = history ? subscription.lastSeq : 0;
      if (history) {
        const result = await rpc.request<any>('session/history', { cwd, sessionId: id, full });
        for (const item of result.messages ?? []) {
          if (item.parent_tool_use_id != null) continue;
          if (typeof item.uuid === 'string') session.historyIds.add(item.uuid);
          const role = item.type ?? item.message?.role;
          if (role === 'user' || role === 'assistant') blocks(id, role, item.message?.content, item.uuid);
        }
      }
      session.loading = false;
      hooks.busy(id, !!subscription.busy);
      for (const request of subscription.pending ?? []) void permission(id, request).catch(() => rpc.close());
      const buffered = session.events.splice(0);
      let streamed: any[] = [];
      for (const item of buffered) {
        if (item.type === 'message' && item.message?.type === 'stream_event') {
          streamed.push(item);
          continue;
        }
        if (item.type === 'message' && item.message?.type === 'assistant') {
          if (!session.historyIds.has(item.message.uuid)) {
            for (const chunk of streamed) event(chunk);
          }
          streamed = [];
        }
        event(item);
      }
      for (const chunk of streamed) event(chunk);
    } catch (error) {
      sessions.delete(id);
      throw error;
    }
  }

  async function modelOptions(id: string) {
    const session = sessions.get(id);
    if (!session) return [];
    const result = await rpc.request<any>('session/models', { sessionId: id }).catch(() => undefined);
    if (!result?.models?.length) return [];
    const options = result.models.map((model: any) => ({
      value: model.value,
      name: model.displayName || model.value,
      fast: 'fast' in result && !result.fastDisabled && !!model.supportsFastMode,
      autoMode: !!model.supportsAutoMode,
      ...('effort' in result && model.supportedEffortLevels?.length && {
        efforts: ['auto', ...model.supportedEffortLevels], defaultEffort: 'auto',
      }),
      ...(model.description && { description: model.description }),
    }));
    const current = result.currentModel ?? options[0].value;
    const model = options.find((item: any) => item.value === current);
    const settings = modelSettings(options, current, result.effort);
    if (result.permissionModes) {
      const labels = {
        default: '默认', acceptEdits: '自动接受编辑', plan: '计划', dontAsk: '拒绝未授权操作',
        auto: '自动审核', bypassPermissions: '完全访问（跳过审批）',
      };
      const available = Object.entries(labels).filter(([key]) =>
        result.permissionModes.includes(key) && (key !== 'auto' || model?.autoMode));
      settings.push(selectSetting('mode', '访问模式', result.permissionMode, Object.fromEntries(available)));
    }
    if (model?.fast) settings.push(speedSetting(result.fast));
    return settings;
  }

  return {
    async read({ sessionId, cwd, cursor }, output, signal) {
      const result = await rpc.request<any>('session/history', { sessionId, cwd, full: true, cursor, limit: 80 }, signal);
      if (!cursor && result.active) return { active: true };
      const render = renderBlocks(output.update);
      for (const item of result.messages) {
        if (item.parent_tool_use_id != null) continue;
        const role = item.type ?? item.message?.role;
        if (role === 'user' || role === 'assistant') render(sessionId, role, item.message?.content, item.uuid);
      }
      return { active: false, next: result.nextCursor, anchor: result.messages.at(-1)?.uuid };
    },
    async request(method, params, signal) {
      switch (method) {
        case 'initialize':
          return {
            steering: true,
            agentCapabilities: {
              loadSession: true,
              promptCapabilities: { image: true, embeddedContext: true },
              sessionCapabilities: { list: {}, close: {} },
            },
          };
        case 'session/new': {
          const result = await rpc.request<any>('session/start', { cwd: params.cwd }, signal);
          await attach(result.sessionId, params.cwd, false);
          return { sessionId: result.sessionId, configOptions: await modelOptions(result.sessionId) };
        }
        case 'session/list': {
          const result = await rpc.request<any>(
            'session/list',
            { cwd: params.cwd, cursor: params.cursor },
            signal,
          );
          return {
            sessions: result.sessions.map((item: any) => ({ ...item, cwd: params.cwd })),
            nextCursor: result.nextCursor,
          };
        }
        case 'session/load':
          await rpc.request('session/resume', { cwd: params.cwd, sessionId: params.sessionId }, signal).catch(promptError);
          await attach(params.sessionId, params.cwd, true);
          return { configOptions: await modelOptions(params.sessionId) };
        case '_session/beginPrompt':
        case 'session/prompt': {
          const session = sessions.get(params.sessionId);
          if (!session || session.turn) throw new Error('Claude session unavailable or busy');
          const content = params.prompt.map((part: any) =>
            part.type === 'image'
              ? { type: 'image', source: { type: 'base64', media_type: part.mimeType, data: part.data } }
              : { type: 'text', text: part.type === 'resource' ? (part.resource?.text ?? '') : (part.text ?? '') },
          );
          const completion = new Promise((resolve, reject) => {
            session.turn = { resolve, reject };
          });
          // A disconnect may reject the turn before the send acknowledgement arrives.
          void completion.catch(() => {});
          try {
            await rpc.request(
              'session/send',
              { sessionId: params.sessionId, requestId: randomUUID(), message: { role: 'user', content } },
              signal,
            );
          } catch (error) {
            session.turn = undefined;
            promptError(error);
          }
          return method === '_session/beginPrompt' ? { completion } : completion;
        }
        case '_session/steering': {
          const content = params.prompt.map((part: any) => ({ type: 'text', text: part.text ?? '' }));
          try {
            await rpc.request('session/steer', { sessionId: params.sessionId, requestId: randomUUID(),
              message: { role: 'user', content } }, signal);
            return { outcome: 'injected' };
          } catch (error: any) {
            if (error?.code === -32002) return { outcome: 'promptRequired', reason: 'noRunningTurn' };
            promptError(error);
          }
        }
        case 'session/close':
          await rpc.request('session/close', { sessionId: params.sessionId }, signal);
          sessions.delete(params.sessionId);
          return {};
        case 'session/set_config_option': {
          const { sessionId, configId, value } = params;
          if (configId === 'mode') {
            const result = await rpc.request<any>('session/setPermissionMode', { sessionId, mode: value }, signal);
            if (result.mode !== value) throw new Error('Permission mode not applied');
          } else if (configId === 'fast_mode') {
            await rpc.request('session/setFastMode', { sessionId, fast: value === 'on' }, signal);
          } else if (configId === 'reasoning_effort') {
            await rpc.request('session/setEffort', { sessionId, effort: value === 'auto' ? null : value }, signal);
          } else if (configId === 'model') {
            await rpc.request('session/setModel', { sessionId, model: value }, signal);
          } else throw new Error('Unsupported model option');
          return { configOptions: await modelOptions(sessionId) };
        }
        default:
          throw new Error('Unsupported Claude operation: ' + method);
      }
    },
    async notify(method, params) {
      if (method === 'session/cancel') {
        const session = sessions.get(params.sessionId);
        if (session) session.interrupted = true;
        try { await rpc.request('session/interrupt', { sessionId: params.sessionId }); }
        catch (error) { if (session) session.interrupted = false; throw error; }
      }
    },
  };
}
