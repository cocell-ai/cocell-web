import type { NativeHooks } from './native-types.ts';

// Converts Codex activity to the existing chat event vocabulary.
export function codexActivity(hooks: Pick<NativeHooks, 'update'>) {
  const outputs = new Map<string, string>();
  const thoughts = new Set<string>();
  const plans = new Map<string, string>();
  const limit = 65536;

  function update(threadId: string, value: any) {
    hooks.update(threadId, value);
  }

  function toolOutput(item: any) {
    if (item.type === 'commandExecution')
      return [typeof item.exitCode === 'number' ? 'Exit code ' + item.exitCode : item.status,
        item.aggregatedOutput ?? outputs.get(item.id)].filter(Boolean).join('\n');
    if (item.type === 'fileChange') return item.changes ?? outputs.get(item.id);
    if (item.type === 'mcpToolCall') return item.error ?? item.result ?? outputs.get(item.id);
    if (item.type === 'dynamicToolCall') return item.contentItems ?? outputs.get(item.id);
    if (item.type === 'webSearch') return item.results ?? item.action;
    return item;
  }

  function item(threadId: string, value: any, completed: boolean, history: boolean): boolean {
    if (!value) return false;
    if (value.type === 'reasoning') {
      if (completed && (!thoughts.has(value.id) || history)) {
        const text = (value.summary?.length ? value.summary : value.content ?? []).join('\n');
        if (text) update(threadId, { sessionUpdate: 'agent_thought_chunk',
          messageId: value.id, content: { type: 'text', text } });
      }
      if (completed) thoughts.delete(value.id);
      return true;
    }
    if (value.type === 'plan') {
      if (completed && value.text) update(threadId, {
        sessionUpdate: 'plan_update', plan: { planId: value.id, content: value.text },
      });
      if (completed) plans.delete(value.id);
      return true;
    }
    const kinds = ['commandExecution', 'fileChange', 'mcpToolCall', 'dynamicToolCall',
      'webSearch', 'imageGeneration', 'imageView', 'sleep'];
    if (!kinds.includes(value.type)) return false;
    if (value.type === 'imageGeneration') {
      const { result, ...metadata } = value;
      // Keep the payload out of both tool input and output, including failed generations.
      value = metadata;
      if (completed && typeof result === 'string' && value.status === 'completed') {
        const data = result.replace(/^data:image\/(?:png|jpeg|webp|gif);base64,/i, '');
        const mimeType = data.startsWith('iVBORw0KGgo') ? 'image/png' :
          data.startsWith('/9j/') ? 'image/jpeg' : data.startsWith('R0lGOD') ? 'image/gif' :
          data.startsWith('UklGR') && Buffer.from(data.slice(0, 16), 'base64').toString('ascii', 8, 12) === 'WEBP' ? 'image/webp' : undefined;
        if (mimeType) update(threadId, { sessionUpdate: 'agent_message_chunk', messageId: value.id,
          content: { type: 'image', mimeType, data } });
      }
    }
    const failed = ['failed', 'declined', 'interrupted', 'error'].includes(value.status) ||
      value.success === false || !!value.failure ||
      (typeof value.exitCode === 'number' && value.exitCode !== 0);
    const title = value.command ?? value.name ?? value.tool ?? value.query ??
      (value.type === 'imageGeneration' ? '生成图片' : value.type === 'imageView' ? '查看图片' : value.type);
    update(threadId, {
      sessionUpdate: completed ? 'tool_call_update' : 'tool_call',
      toolCallId: value.id,
      title,
      status: completed ? (failed ? 'failed' : 'completed') : 'in_progress',
      rawInput: value.type === 'commandExecution' ? value.cwd : value,
      ...(completed && { rawOutput: toolOutput(value) }),
    });
    if (completed) outputs.delete(value.id);
    return true;
  }

  function notification(method: string, params: any): boolean {
    const id = params?.threadId;
    if (!id) return false;
    if (method === 'item/reasoning/summaryTextDelta' || method === 'item/reasoning/textDelta') {
      thoughts.add(params.itemId);
      update(id, { sessionUpdate: 'agent_thought_chunk', messageId: params.itemId,
        content: { type: 'text', text: params.delta } });
      return true;
    }
    if (method === 'item/commandExecution/outputDelta' || method === 'item/fileChange/outputDelta' ||
        method === 'item/mcpToolCall/progress') {
      const chunk = method === 'item/mcpToolCall/progress' ? params.message + '\n' : params.delta;
      const output = ((outputs.get(params.itemId) ?? '') + chunk).slice(-limit);
      outputs.set(params.itemId, output);
      update(id, { sessionUpdate: 'tool_call_update', toolCallId: params.itemId, rawOutput: output });
      return true;
    }
    if (method === 'item/fileChange/patchUpdated') {
      update(id, { sessionUpdate: 'tool_call_update', toolCallId: params.itemId, rawOutput: params.changes });
      return true;
    }
    if (method === 'turn/diff/updated') {
      update(id, { sessionUpdate: 'tool_call_update', toolCallId: 'turn-diff-' + params.turnId,
        title: '文件差异', status: 'completed', rawOutput: params.diff });
      return true;
    }
    if (method === 'turn/plan/updated') {
      update(id, { sessionUpdate: 'plan', entries: params.plan.map((step: any) => ({
        content: step.step, priority: 'medium', status: step.status === 'inProgress' ? 'in_progress' : step.status,
      })) });
      return true;
    }
    if (method === 'item/plan/delta') {
      const text = ((plans.get(params.itemId) ?? '') + params.delta).slice(-limit);
      plans.set(params.itemId, text);
      update(id, { sessionUpdate: 'plan_update', plan: { planId: params.itemId, content: text } });
      return true;
    }
    if (method === 'thread/tokenUsage/updated') {
      const usage = params.tokenUsage;
      if (usage?.modelContextWindow > 0 && usage.last)
        update(id, { sessionUpdate: 'usage_update', used: usage.last.totalTokens, size: usage.modelContextWindow });
      return true;
    }
    if (method === 'error') {
      update(id, { sessionUpdate: 'notice', title: params.willRetry ? '请求失败，正在重试' : '请求失败',
        description: params.error?.message });
      return true;
    }
    if (method === 'model/rerouted') {
      update(id, { sessionUpdate: 'notice', title: '模型已切换',
        description: params.fromModel + ' → ' + params.toModel });
      return true;
    }
    if (method === 'thread/status/changed' && params.status?.type === 'systemError') {
      update(id, { sessionUpdate: 'notice', title: 'Agent 状态异常' });
      return true;
    }
    return false;
  }

  return { item, notification };
}
