import type { SessionUpdate } from '@cocell/acp-chat';
import { modelSettings, selectSetting } from '../shared.ts';
import type { NativeRpc } from './native-rpc.ts';
import type { NativeAdapter, NativeHooks } from './native-types.ts';
import { Problem, writerProblem } from './problem.ts';

type Session = {
  sessionId?: string;
  models?: { currentModelId: string; availableModels: { modelId: string; name: string; description?: string }[] };
  modes?: { currentModeId: string; availableModes: { id: string; name: string }[] };
};

function settings({ models, modes }: Session) {
  const options = models ? modelSettings(models.availableModels.map(({ modelId, name, description }) =>
    ({ value: modelId, name, description })), models.currentModelId) : [];
  if (modes) {
    const labels: Record<string, string> = {
      default: '默认审批', autoEdit: '自动批准编辑', plan: '计划（只读）', yolo: '自动批准所有工具',
    };
    options.push(selectSetting('mode', '权限模式', modes.currentModeId,
      Object.fromEntries(modes.availableModes.map(({ id, name }) => [id, labels[id] ?? name]))));
  }
  return options;
}

async function initialize(rpc: NativeRpc, signal?: AbortSignal) {
  const result = await rpc.request<{
    protocolVersion: number;
    agentInfo?: { version?: string };
    agentCapabilities: { sessionCapabilities?: { close?: object } };
  }>('initialize', {
    protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'co-cell-web', version: '0.1.0' },
  }, signal);
  if (result.protocolVersion !== 1) throw new Problem('Gemini CLI 的 ACP 协议版本不兼容', 502);
  return result;
}

// ACP replay includes the CLI's environment preamble and synthetic tool responses.
function updates(emit: NativeHooks['update']) {
  return (method: string, params: { sessionId: string; update: SessionUpdate }) => {
    if (method !== 'session/update') return;
    const { sessionId, update } = params;
    if (update.sessionUpdate === 'user_message_chunk' && update.content.type === 'text') {
      const text = update.content.text;
      if ((text.startsWith('<session_context>\nThis is the Gemini CLI.') && text.endsWith('</session_context>')) ||
          /^\[Function Response: [\w.-]+\]$/.test(text)) return;
    }
    emit(sessionId, update);
  };
}

export function geminiAdapter(rpc: NativeRpc, hooks: NativeHooks): NativeAdapter {
  let nativeClose = false;
  let version: string | undefined;
  const turns = new Map<string, AbortController>();
  async function guard(action: 'acquire' | 'check' | 'record' | 'release', sessionId: string, cwd?: string) {
    const status = await rpc.request('cocell/guard', { action, sessionId, cwd }, undefined, 5000)
      .catch(() => 'unknown');
    if (status === 'project')
      throw new Problem('当前项目有 Gemini 进程，无法确定它使用的会话。请先退出该进程后重试。', 409);
    if (status !== 'ok')
      throw writerProblem('Gemini', status === 'busy' || status === 'stale' ? status : 'unknown');
  }

  async function prompt(params: any) {
    const { sessionId } = params;
    const turn = new AbortController();
    turns.set(sessionId, turn);
    try {
      // ACP has no prompt acknowledgement. The preflight is the last point
      // at which we can reject without forwarding the user's input.
      const result = await rpc.request('session/prompt', params, undefined, 60 * 60 * 1000);
      await guard('record', sessionId);
      return result;
    } catch (err) {
      if (err instanceof Error && err.name === 'TimeoutError' && !rpc.signal.aborted)
        rpc.notify('session/cancel', { sessionId });
      throw err;
    } finally {
      turn.abort();
      turns.delete(sessionId);
    }
  }
  rpc.onNotification = updates(hooks.update);
  rpc.onRequest = async (method, params) => {
    if (method !== 'session/request_permission') throw Error('Unsupported Gemini request');
    const turn = turns.get(params.sessionId);
    if (!turn || turn.signal.aborted) return { outcome: { outcome: 'cancelled' } };
    return hooks.ask(method, params, AbortSignal.any([rpc.signal, turn.signal]));
  };

  return {
    async request(method, params, signal) {
      const { sessionId } = params;
      switch (method) {
        case 'initialize': {
          const result = await initialize(rpc, signal);
          version = result.agentInfo?.version;
          const capabilities = result.agentCapabilities;
          nativeClose = !!capabilities.sessionCapabilities?.close;
          // On older Gemini versions release the local guard and require
          // a fresh ACP session/load before this session can be used again.
          capabilities.sessionCapabilities = { ...capabilities.sessionCapabilities, close: {} };
          return { agentCapabilities: capabilities, steering: false };
        }
        case 'session/new':
        case 'session/load': {
          // 0.44.1 can acknowledge load while dropping all prior messages
          // from the model context and appending fresh headers to the log.
          if (method === 'session/load' && version === '0.44.1')
            throw new Problem('Gemini CLI 0.44.1 恢复时可能丢失上下文，已暂停恢复。请升级设备上的 Gemini CLI 后重试。', 409);
          // Loading an existing session can append to its transcript.
          if (method === 'session/load') await guard('acquire', sessionId, params.cwd);
          let owned = method === 'session/load' ? sessionId : undefined;
          try {
            const session = await rpc.request<Session>(method, { ...params, mcpServers: [] }, signal);
            if (method === 'session/new') {
              if (!session.sessionId) throw Error('Missing Gemini session ID');
              await guard('acquire', session.sessionId, params.cwd);
              owned = session.sessionId;
            } else {
              if (session.sessionId && session.sessionId !== sessionId) throw Error('Unexpected Gemini session ID');
              await guard('record', sessionId);
            }
            return { sessionId: owned, configOptions: settings(session) };
          } catch (error) {
            if (owned) await guard('release', owned).catch(() => {});
            throw error;
          }
        }
        case 'session/set_config_option': {
          const { configId, value } = params;
          if (configId === 'model') await rpc.request('session/set_model', { sessionId, modelId: value }, signal);
          else if (configId === 'mode') await rpc.request('session/set_mode', { sessionId, modeId: value }, signal);
          else throw Error('Unknown Gemini setting');
          return {};
        }
        case '_session/beginPrompt':
        case 'session/prompt': {
          await guard('check', sessionId);
          signal?.throwIfAborted();
          const completion = prompt(params);
          return method === '_session/beginPrompt' ? { completion } : completion;
        }
        case 'session/close':
          if (turns.has(sessionId)) throw new Problem('请等待当前操作完成', 409);
          if (nativeClose) await rpc.request(method, params, signal);
          await guard('release', sessionId);
          return {};
        default:
          throw new Problem('Gemini CLI 不支持此操作', 501);
      }
    },
    async notify(method, params) {
      if (method !== 'session/cancel') throw new Problem('Gemini CLI 不支持此操作', 501);
      turns.get(params.sessionId)?.abort();
      rpc.notify(method, params);
    },
  };
}
