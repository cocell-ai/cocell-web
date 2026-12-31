import type { NativeHooks } from './native-types.ts';

export async function codexRequest(hooks: NativeHooks, signal: AbortSignal, method: string, params: any) {
  const source = params.childThreadId ? '子 Agent ' + params.childThreadId.slice(-8) + ' · ' : '';
  if (method === 'item/tool/requestUserInput') {
    const properties: Record<string, unknown> = {};
    for (const question of params.questions) {
      properties[question.id] = {
        type: 'string',
        title: question.question,
        ...(question.isSecret && { 'x-sensitive': true }),
        ...(question.isOther && { 'x-other': true }),
        ...(question.options?.length && {
          oneOf: question.options.map((option: any) => ({
            const: option.label, title: option.label, description: option.description,
          })),
        }),
      };
    }
    const response = await hooks.ask('elicitation/create', {
      sessionId: params.threadId, mode: 'form', message: source + 'Codex 需要补充信息',
      requestedSchema: { type: 'object', properties, required: params.questions.map((q: any) => q.id) },
    }, signal);
    const answers: Record<string, { answers: string[] }> = {};
    if (response?.action === 'accept') {
      for (const question of params.questions) {
        const answer = response.content?.[question.id];
        if (typeof answer === 'string') answers[question.id] = { answers: [answer] };
      }
    }
    return { answers };
  }

  if (method === 'mcpServer/elicitation/request') {
    if (params.mode === 'url') {
      const response = await hooks.ask('elicitation/url', { ...params, sessionId: params.threadId }, signal);
      return { action: response.action, content: null, _meta: null };
    }
    if (!['form', 'openai/form', 'openaiForm'].includes(params.mode) ||
        params.requestedSchema?.type !== 'object' || !params.requestedSchema?.properties) {
      await hooks.ask('session/request_permission', {
        sessionId: params.threadId,
        toolCall: { toolCallId: params.elicitationId ?? 'mcp', title: '暂不支持此 MCP 请求',
          rawInput: { server: params.serverName, message: params.message } },
        options: [{ optionId: 'cancel', name: '关闭', kind: 'reject_once' }],
      }, signal);
      return { action: 'cancel', content: null, _meta: null };
    }
    const response = await hooks.ask('elicitation/create', {
      sessionId: params.threadId, mode: 'form', message: params.message,
      requestedSchema: params.requestedSchema,
    }, signal);
    return { action: response?.action ?? 'cancel', content: response?.content ?? null, _meta: null };
  }

  if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') {
    const available = method === 'item/fileChange/requestApproval'
      ? ['accept', 'acceptForSession', 'decline', 'cancel']
      : params.availableDecisions ?? ['accept', 'acceptForSession', 'decline', 'cancel'];
    const labels: Record<string, [string, string]> = {
      accept: ['允许一次', 'allow_once'], acceptForSession: ['本次会话允许', 'allow_always'],
      decline: ['拒绝', 'reject_once'], cancel: ['取消', 'reject_once'],
    };
    const choices = available.flatMap((decision: any, index: number) => {
      if (typeof decision === 'string' && labels[decision])
        return [{ id: decision, name: labels[decision][0], kind: labels[decision][1], decision }];
      if (decision?.acceptWithExecpolicyAmendment)
        return [{ id: 'decision-' + index, name: '允许并更新命令规则', kind: 'allow_always', decision }];
      if (decision?.applyNetworkPolicyAmendment)
        return [{ id: 'decision-' + index, name: '应用网络规则', kind: 'allow_always', decision }];
      return [];
    });
    if (!choices.length) return { decision: 'cancel' };
    const response = await hooks.ask('session/request_permission', {
      sessionId: params.threadId,
      toolCall: { toolCallId: params.approvalId ?? params.itemId,
        title: source + (params.command ?? params.reason ?? '文件修改'), rawInput: params },
      options: choices.map(({ id, name, kind }: any) => ({ optionId: id, name, kind })),
    }, signal);
    const selected = response?.outcome?.outcome === 'selected' ? response.outcome.optionId : 'cancel';
    return { decision: choices.find((choice: any) => choice.id === selected)?.decision ?? 'cancel' };
  }

  if (method === 'item/permissions/requestApproval') {
    const response = await hooks.ask('session/request_permission', {
      sessionId: params.threadId,
      toolCall: { toolCallId: params.itemId, title: source + (params.reason ?? '权限请求'), rawInput: params.permissions },
      options: [
        { optionId: 'turn', name: '本轮允许', kind: 'allow_once' },
        { optionId: 'session', name: '本次会话允许', kind: 'allow_always' },
        { optionId: 'deny', name: '拒绝', kind: 'reject_once' },
      ],
    }, signal);
    const choice = response?.outcome?.outcome === 'selected' ? response.outcome.optionId : 'deny';
    const requested = params.permissions ?? {};
    const permissions = choice === 'turn' || choice === 'session'
      ? { ...(requested.network && { network: requested.network }),
          ...(requested.fileSystem && { fileSystem: requested.fileSystem }) }
      : {};
    return { permissions, scope: choice === 'session' ? 'session' : 'turn' };
  }

  if (method === 'item/tool/call')
    return { contentItems: [{ type: 'inputText', text: '客户端未配置此工具' }], success: false };
  throw new Error('Unsupported Codex request: ' + method);
}
