import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialState, reduceEvent } from '../src/state.ts';
const start = { type: 'start' };
const tool = (patch) => ({
  type: 'update',
  update: { sessionUpdate: 'tool_call_update', toolCallId: 'abc', ...patch },
});
test('late tool updates preserve position, null retains a field and [] clears content', () => {
  const events = [
    start,
    tool({
      title: 'demo',
      rawOutput: 'output',
      content: [{ type: 'content', content: { type: 'text', text: 'partial' } }],
    }),
    { type: 'stop', reason: 'end_turn' },
    start,
    tool({ title: null, rawOutput: null, content: [], status: 'completed' }),
  ];
  const { items } = events.reduce(reduceEvent, initialState);
  assert.equal(items.length, 1);
  assert.equal(items[0].tool.title, 'demo');
  assert.equal(items[0].tool.rawOutput, 'output');
  assert.deepEqual(items[0].tool.content, []);
});
test('questions outlive a normal turn, resolving one preserves siblings, and cancelling clears them', () => {
  const events = [
    start,
    tool({ status: 'in_progress' }),
    ...['a', 'b'].map((id) => ({ type: 'question', id, message: id, schema: {} })),
    { type: 'stop', reason: 'end_turn' },
  ];
  const stopped = events.reduce(reduceEvent, initialState);
  assert.equal(stopped.busy, false);
  assert.deepEqual(stopped.pending.map((q) => q.id), ['a', 'b']);
  const response = { type: 'answer', id: 'a', content: { confirmed: true } };
  const state = reduceEvent(stopped, { type: 'resolved', id: 'a', response });
  assert.deepEqual(state.items.at(-1), { kind: 'response', request: stopped.pending[0], response });
  assert.deepEqual(
    state.pending.map((q) => q.id),
    ['b'],
  );
  const ended = reduceEvent(state, { type: 'stop', reason: 'cancelled' });
  assert.equal(ended.items[0].interrupted, true);
  assert.deepEqual(ended.pending, []);
});

test('compaction chunks append, a snapshot replaces them and an empty summary clears it', () => {
  const apply = (s, u) =>
    reduceEvent(s, { type: 'update', update: { compactionId: 'compact', ...u } });
  const chunk = (text) => ({
    sessionUpdate: 'compaction_summary_chunk',
    content: { type: 'text', text },
  });
  const done = { sessionUpdate: 'compaction_update', status: 'completed' };
  const partial = apply(apply(initialState, chunk('part')), chunk('ial'));
  assert.equal(partial.items[0].text, 'partial');
  const final = apply(partial, { ...done, summary: [{ type: 'text', text: 'whole' }] });
  assert.equal(final.items.length, 1);
  assert.equal(final.items[0].text, 'whole');
  assert.equal(apply(final, { ...done, summary: [] }).items[0].text, '');
});
test('late child state patches its original card without resuming the parent', () => {
  const child = (patch) => ({
    type: 'update',
    update: { sessionUpdate: 'subagent_update', sessionId: 'child', ...patch },
  });
  const s = [
    start,
    child({ title: 'review', description: 'read', state: { state: 'running' } }),
    { type: 'stop', reason: 'end_turn' },
    child({ description: null, state: { state: 'idle', stopReason: 'error' } }),
  ].reduce(reduceEvent, initialState);
  assert.equal(s.busy, false);
  assert.equal(s.items.length, 1);
  assert.equal(s.items[0].child.title, 'review');
  assert.equal(s.items[0].child.description, null);
  assert.equal(s.items[0].child.state.stopReason, 'error');
});
