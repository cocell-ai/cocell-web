import assert from 'node:assert/strict';
import { test } from 'node:test';
import { upstream, upstreamCases } from '../fixtures/index.ts';
import { initialState, reduceEvent } from '../src/state.ts';

function scenario(id) {
  const found = upstreamCases.find((fixture) => fixture.id === id);
  assert.ok(found, `Fixture ${id} is missing`);
  return found;
}

function replay(events) {
  return events.reduce(reduceEvent, initialState);
}

test('113 pinned ACP v1 snapshots replay offline and account for every source record', async (t) => {
  assert.equal(upstream.length, 113);
  assert.equal(new Set(upstream.map(({ id }) => id)).size, upstream.length);
  const repositories = Object.groupBy(upstreamCases, ({ source }) => source.repository);
  assert.equal(repositories['agentclientprotocol/codex-acp'].length, 72);
  assert.equal(repositories['agentclientprotocol/claude-agent-acp'].length, 41);

  for (const fixture of upstreamCases) {
    await t.test(fixture.id, () => {
      assert.ok(fixture.events.length > 0);
      assert.equal(fixture.sourceLines.length, fixture.events.length);
      assert.match(fixture.source.sha256, /^[a-f0-9]{64}$/);
      const observed = fixture.sourceLines.filter((line) => line !== null);
      const skipped = Object.values(fixture.ignored).reduce((sum, count) => sum + count, 0);
      assert.equal(observed.length + skipped, fixture.source.records);
      assert.ok(
        observed.every(
          (line, i) => line > (observed[i - 1] ?? 0) && line <= fixture.source.records,
        ),
      );
      assert.deepEqual(
        fixture.synthetic.map(({ index }) => index),
        fixture.sourceLines.flatMap((line, index) => (line === null ? [index] : [])),
      );
      for (const { index, reason } of fixture.synthetic) {
        assert.equal(fixture.events[index].type, 'start');
        assert.ok(reason);
      }
      assert.ok(!fixture.events.some((event) => event.type === 'resolved'));
      const state = replay(fixture.events);
      assert.equal(state.busy, false);
      const interruption = fixture.events.findLastIndex(
        (event) => event.type === 'error' || (event.type === 'stop' && event.reason === 'cancelled'),
      );
      const unanswered = fixture.events.slice(interruption + 1).filter(
        (event) => event.type === 'question' || event.type === 'permission',
      );
      assert.deepEqual(state.pending, unanswered);
    });
  }
});

test('Claude streaming thought and reply share a message ID without merging roles', () => {
  const { events } = scenario('claude-air-text-and-thinking');
  const state = replay(events);
  assert.deepEqual(
    state.items.map(({ kind, messageId, text }) => [kind, messageId, text]),
    [
      ['thought', 'msg_text', 'Let me think about it.'],
      ['agent', 'msg_text', 'Here is the answer.'],
    ],
  );
  assert.deepEqual(state.usage, { used: 2, size: 200000 });
  assert.equal(replay(events.slice(0, -1)).busy, true);
  assert.equal(state.busy, false);
});

test('Claude history filters the child session and stays intact when continuing', () => {
  const { events, ignored } = scenario('claude-air-session-load-replay');
  const prior = replay(events);
  assert.ok(ignored['other-session'] > 0);
  assert.equal(prior.busy, false);
  assert.deepEqual(
    prior.items.map((item) =>
      item.kind === 'tool'
        ? [item.tool.toolCallId, item.tool.status]
        : item.kind === 'child'
          ? [item.child.title, item.child.state.stopReason]
          : item.text,
    ),
    [
      'Fix the bug',
      'Check the file.',
      'I will edit it.',
      ['toolu_r_bash', 'completed'],
      ['toolu_r_edit', 'completed'],
      ['Explore', 'end_turn'],
      'Fixed.',
    ],
  );
  assert.equal(prior.options.find(({ id }) => id === 'mode')?.currentValue, 'auto');

  const next = {
    type: 'update',
    update: {
      sessionUpdate: 'agent_message_chunk',
      messageId: 'msg_r2',
      content: { type: 'text', text: 'A new turn.' },
    },
  };
  const continued = [{ type: 'start' }, next, { type: 'stop', reason: 'end_turn' }].reduce(
    reduceEvent,
    prior,
  );
  assert.deepEqual(continued.items.slice(0, -1), prior.items);
  assert.deepEqual(continued.items.at(-1), {
    kind: 'agent',
    messageId: 'msg_r2',
    text: 'A new turn.',
  });
  assert.equal(continued.busy, false);
});

test('Codex approval and the tool outcome are observable before the stop', () => {
  const { events, ignored } = scenario('codex-air-command-approval');
  const requestIndex = events.findIndex(({ type }) => type === 'permission');
  assert.ok(requestIndex >= 0);
  const permission = events[requestIndex];
  const awaiting = replay(events.slice(0, requestIndex + 1));
  assert.equal(awaiting.busy, true);
  assert.deepEqual(awaiting.pending, [permission]);
  assert.equal(permission.request.toolCall.toolCallId, 'cmd-a');
  assert.equal(permission.request.toolCall.rawInput.command, 'npm install');
  assert.deepEqual(
    permission.request.options.map(({ optionId }) => optionId),
    ['allow_once', 'allow_for_session', 'decline', 'cancel'],
  );
  assert.equal(ignored['codexResponse:item/commandExecution/requestApproval'], 1);
  const beforeStop = replay(events.slice(0, -1));
  assert.deepEqual(beforeStop.pending, [permission]);
  assert.deepEqual(
    beforeStop.items.map(({ tool }) => [tool.toolCallId, tool.status]),
    [['cmd-a', 'completed']],
  );
  assert.equal(replay(events).busy, false);
});

test('Claude elicitation preserves the original oneOf and observable continuation', () => {
  const { events } = scenario('claude-air-ask-user-question');
  const requestIndex = events.findIndex(({ type }) => type === 'question');
  assert.ok(requestIndex >= 0);
  const question = events[requestIndex];
  const awaiting = replay(events.slice(0, requestIndex + 1));
  assert.deepEqual(awaiting.pending, [question]);
  assert.equal(question.message, 'Which database?');
  assert.deepEqual(
    question.schema.properties.question_0.oneOf.map(({ const: value, title }) => [value, title]),
    [
      ['Postgres', 'Postgres'],
      ['Redis', 'Redis'],
    ],
  );
  const beforeStop = replay(events.slice(0, -1));
  assert.deepEqual(beforeStop.pending, [question]);
  assert.equal(beforeStop.items[0].tool.status, 'completed');
  assert.equal(replay(events).busy, false);
});

test('Codex command failure remains visible even when the prompt ends normally', () => {
  const { events } = scenario('codex-air-command-failed');
  assert.deepEqual(events.at(-1), { type: 'stop', reason: 'end_turn' });
  const state = replay(events);
  assert.equal(state.busy, false);
  assert.deepEqual(
    state.items.map(({ tool }) => [tool.toolCallId, tool.status, tool.title]),
    [['cmd-3', 'failed', 'cat missing.txt']],
  );
});
