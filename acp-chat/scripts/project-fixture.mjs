import { createHash } from 'node:crypto';

const chatUpdates = new Set([
  'agent_message_chunk',
  'agent_thought_chunk',
  'user_message_chunk',
  'tool_call',
  'tool_call_update',
  'plan',
  'plan_update',
  'plan_removed',
  'config_option_update',
  'usage_update',
  'notice',
  'compaction_update',
  'compaction_summary_chunk',
  'subagent_update',
]);
const stopReasons = new Set([
  'end_turn',
  'cancelled',
  'max_tokens',
  'max_turn_requests',
  'refusal',
]);

const codexKinds = {
  'notify:session/update': 'update',
  'request:session/request_permission': 'permission',
  'request:elicitation/create': 'question',
  'response:session/new': 'open',
  'response:session/load': 'open',
  'response:session/prompt': 'stop',
};
const claudeKinds = {
  sessionUpdate: 'update',
  requestPermission: 'permission',
  createElicitation: 'question',
  newSession: 'open',
  loadSession: 'open',
  promptResponse: 'stop',
};

// Older fixture revisions split the child metadata and state into two events.
// Normalize only at this test boundary. Preserve the original state for inspection.
function currentUpdate(u) {
  if (!u?.subagentSessionId) return u;
  const sessionId = u.subagentSessionId;
  if (u.sessionUpdate === 'subagent_spawned')
    return { sessionUpdate: 'subagent_update', sessionId, title: u.name, description: u.task };
  if (u.sessionUpdate !== 'subagent_state_update') return u;
  const stopReason = { completed: 'end_turn', failed: 'error', cancelled: 'cancelled' }[u.state];
  return {
    sessionUpdate: 'subagent_update',
    sessionId,
    state: stopReason ? { state: 'idle', stopReason } : { state: u.state },
    _meta: { fixtureState: u.state },
  };
}

function readRecords(family, raw, path) {
  return raw
    .trimEnd()
    .split('\n')
    .map((text, index) => {
      const line = index + 1;
      try {
        const entry = JSON.parse(text);
        if (family === 'codex') {
          if (typeof entry.direction !== 'string' || typeof entry.method !== 'string') {
            throw new Error('expected direction and method');
          }
          const label = `${entry.direction}:${entry.method}`;
          return { kind: codexKinds[label], label, body: entry.params, line };
        }
        if (typeof entry.kind !== 'string') throw new Error('expected kind');
        return { kind: claudeKinds[entry.kind], label: entry.kind, body: entry.payload, line };
      } catch (error) {
        throw new Error(`${path}:${line}: ${error.message}`, { cause: error });
      }
    });
}

function sessionFor(records) {
  return (
    records.find((r) => r.kind === 'open' && r.body?.sessionId)?.body.sessionId ??
    records.find((r) => r.body?.update?.sessionUpdate === 'user_message_chunk')?.body.sessionId ??
    records.find(
      (r) =>
        (r.kind === 'update' || r.kind === 'permission' || r.kind === 'question') &&
        r.body?.sessionId,
    )?.body.sessionId
  );
}

export function projectFixture({ family, repository, revision, profile, path }, raw) {
  const records = readRecords(family, raw, path);
  const sessionId = sessionFor(records);
  const scenario = path.slice(path.lastIndexOf('/') + 1, -'.jsonl'.length);
  const id = `${family}-${profile}-${scenario}`;
  const name = `${family === 'codex' ? 'Codex' : 'Claude'} · ${profile} · ${scenario.replaceAll('-', ' ')}`;
  const events = [];
  const sourceLines = [];
  const synthetic = [];
  const ignored = new Map();
  const hasPrompt = records.some((r) => r.kind === 'stop');
  let prompting = false;

  function ignore(label) {
    ignored.set(label, (ignored.get(label) ?? 0) + 1);
  }

  function emit(event, line, turnEvent = true) {
    if (hasPrompt && turnEvent && !prompting) {
      synthetic.push({ index: events.length, reason: '快照省略了客户端发出的 prompt' });
      events.push({ type: 'start' });
      sourceLines.push(null);
      prompting = true;
    }
    events.push(event);
    sourceLines.push(line);
  }

  for (const { kind, label, body, line } of records) {
    if (
      (kind === 'update' || kind === 'permission' || kind === 'question') &&
      body?.sessionId !== sessionId
    ) {
      ignore('other-session');
      continue;
    }
    switch (kind) {
      case 'open':
        if (Array.isArray(body?.configOptions)) {
          emit(
            {
              type: 'update',
              update: { sessionUpdate: 'config_option_update', configOptions: body.configOptions },
            },
            line,
            false,
          );
        } else {
          ignore(label);
        }
        break;
      case 'update': {
        const update = currentUpdate(body?.update);
        if (typeof update?.sessionUpdate !== 'string')
          throw new Error(`${path}:${line}: missing session update`);
        if (chatUpdates.has(update.sessionUpdate)) {
          const turnEvent =
            update.sessionUpdate !== 'config_option_update' &&
            update.sessionUpdate !== 'usage_update';
          emit({ type: 'update', update }, line, turnEvent);
        } else {
          ignore(`update:${update.sessionUpdate}`);
        }
        break;
      }
      case 'permission':
        if (!Array.isArray(body?.options) || !body?.toolCall)
          throw new Error(`${path}:${line}: invalid permission request`);
        emit({ type: 'permission', id: `${id}:${line}`, request: body }, line);
        break;
      case 'question':
        if (body?.mode === 'form' && body.requestedSchema && typeof body.message === 'string') {
          emit(
            {
              type: 'question',
              id: `${id}:${line}`,
              message: body.message,
              schema: body.requestedSchema,
            },
            line,
          );
        } else {
          ignore(`elicitation:${body?.mode ?? 'unknown'}`);
        }
        break;
      case 'stop':
        if (!stopReasons.has(body?.stopReason))
          throw new Error(`${path}:${line}: unknown stop reason ${body?.stopReason}`);
        emit({ type: 'stop', reason: body.stopReason }, line);
        prompting = false;
        break;
      default:
        ignore(label);
    }
  }

  return {
    id,
    name,
    source: {
      repository,
      revision,
      profile,
      path,
      sha256: createHash('sha256').update(raw).digest('hex'),
      records: records.length,
    },
    events,
    sourceLines,
    synthetic,
    ignored: Object.fromEntries(ignored),
  };
}
