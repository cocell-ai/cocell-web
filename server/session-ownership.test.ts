import assert from 'node:assert/strict';
import test from 'node:test';
import { claudeAdapter } from './native-claude.ts';
import { codexAdapter } from './native-codex.ts';
import { geminiAdapter } from './native-gemini.ts';
import { parseGeminiSessions } from './gemini-sessions.ts';
import type { NativeRpc } from './native-rpc.ts';
import type { NativeHooks } from './native-types.ts';

const sessionId = 'ca1ecafe-1234-1234-abcd-000000000000';
const params = { sessionId, cwd: '/app', prompt: [{ type: 'text', text: 'test' }] };
const hooks: NativeHooks = { busy() {}, prompt() {}, update() {}, receipt: () => false, async ask() { throw Error('Unexpected permission request'); } };
const rpc = (request: (method: string, input: any) => Promise<unknown>) =>
  ({ request, signal: new AbortController().signal }) as NativeRpc;

test('Codex rejects competing writers before accepting a turn and can retry after release', async () => {
  let busy = true;
  const adapter = codexAdapter(rpc(async method => {
    assert.equal(method, 'turn/start');
    if (busy) throw { data: { reason: 'thread_active_writer' } };
    return { turn: { id: 'turn' } };
  }), hooks);
  await assert.rejects(adapter.request('_session/beginPrompt', params), { status: 409 });
  busy = false;
  const turn = await adapter.request('_session/beginPrompt', params);
  assert.ok(turn.completion instanceof Promise);
});

test('Claude blocks an occupied resume and rejects stale or unverifiable sends without leaving a busy turn', async () => {
  let code = -32004;
  const adapter = claudeAdapter(rpc(async method => {
    if (method === 'session/resume' && !code) return { sessionId };
    if (method === 'session/subscribe') return { lastSeq: 0 };
    if (method === 'session/history') return { messages: [] };
    if (method === 'session/models') return {};
    throw { code };
  }), hooks);
  await assert.rejects(adapter.request('session/load', params), { status: 409, message: /正在使用/ });
  code = 0;
  await adapter.request('session/load', params);
  code = -32006;
  await assert.rejects(adapter.request('_session/beginPrompt', params), { status: 409, message: /已变化/ });
  code = -32005;
  await assert.rejects(adapter.request('_session/beginPrompt', params), { status: 409, message: /无法确认/ });
});

test('Gemini checks ownership before load and send and releases the lock on a failed load', async () => {
  const calls: string[] = [];
  let guard = 'busy';
  const adapter = geminiAdapter(rpc(async (method, input) => {
    calls.push(method === 'cocell/guard' ? input.action : method);
    if (method === 'cocell/guard') return guard;
    throw Error('offline');
  }), hooks);
  await assert.rejects(adapter.request('session/load', params), { status: 409 });
  guard = 'stale';
  await assert.rejects(adapter.request('_session/beginPrompt', params), { status: 409 });
  guard = 'ok';
  await assert.rejects(adapter.request('session/load', params), /offline/);
  assert.deepEqual(calls, ['acquire', 'check', 'acquire', 'session/load', 'release']);
});

test('Gemini 0.44.1 never receives a destructive session/load', async () => {
  const calls: string[] = [];
  const adapter = geminiAdapter(rpc(async method => {
    calls.push(method);
    return { protocolVersion: 1, agentInfo: { version: '0.44.1' }, agentCapabilities: {} };
  }), hooks);
  await adapter.request('initialize', {});
  await assert.rejects(adapter.request('session/load', params), { status: 409, message: /0\.44\.1/ });
  assert.deepEqual(calls, ['initialize']);
});

test('Gemini parses the final UUID despite ANSI or parentheses and refuses partial or duplicate lists', () => {
  const row = '标题 (a) [b] (2 hours ago) [' + sessionId + ']';
  const header = 'Available sessions for this project (2):\r\n';
  const parse = (s: string) => parseGeminiSessions(s, '/app');
  const list = parse(header.replace('(2)', '(1)') + '  1. \x1b[31m' + row + '\x1b[0m');
  assert.deepEqual(list, [{ cwd: '/app', sessionId, title: '标题 (a) [b]', timeLabel: '2 hours ago' }]);
  assert.throws(() => parse(header + '1. ' + row), { status: 502 });
  assert.throws(() => parse(header + '1. ' + row + '\n2. ' + row), { status: 502 });
});
