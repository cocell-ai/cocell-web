import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { agent, client } from '@agentclientprotocol/sdk';
import { createNodeHttpHandler, createNodeWebSocketUpgradeHandler } from '@agentclientprotocol/sdk/experimental/node';
import { AcpServer } from '@agentclientprotocol/sdk/experimental/server';
import { WebSocketServer } from 'ws';
import { acpStream, gatewayEndpoints, parseAcpEndpoints } from './acp-endpoints.ts';

test('ACP endpoint configuration selects an exact project and excludes plaintext remote URLs', () => {
  const key = 'personal/cells/test-agent';
  const endpoint = parseAcpEndpoints(JSON.stringify({
    [key]: { url: 'wss://example.test/v1/acp/' + key, token: 'fixture-token' },
  })).get(key);
  assert.equal(endpoint?.url.protocol, 'wss:');
  assert.equal(endpoint?.token, 'fixture-token');
  for (const url of ['ws://example.test/acp', 'https://name:secret@example.test/acp', 'file:///tmp/agent']) {
    assert.throws(() => parseAcpEndpoints(JSON.stringify({ [key]: { url } })));
  }
});

test('gateway URLs are derived from the authenticated CoCell origin and route names', () => {
  const endpoints = gatewayEndpoints([
    { device: 'personal', project: 'cells', agent: 'codex-acp' },
    { device: 'personal', project: '../other', agent: 'codex-acp' },
  ], 'https://cocell.example.test:8443/metadata', 'fixture-token');
  assert.equal(endpoints.size, 1);
  assert.equal(endpoints.get('personal/cells/codex-acp')?.url.href,
    'wss://cocell.example.test:8443/v1/acp/personal/cells/codex-acp');
  assert.equal(endpoints.get('personal/cells/codex-acp')?.token, 'fixture-token');
  assert.throws(() => gatewayEndpoints([], 'http://cocell.example.test', 'fixture-token'));
});

for (const protocol of ['http', 'ws']) {
  test('standard ACP initializes and opens a session over ' + protocol, async () => {
    const acp = new AcpServer({ createAgent: () => agent()
      .onRequest('initialize', () => ({ protocolVersion: 1 }))
      .onRequest('session/new', ({ params }) => {
        assert.equal(params.cwd, '/fixture');
        return { sessionId: 'fixture-session' };
      }) });
    const ws = new WebSocketServer({ noServer: true });
    const handle = createNodeHttpHandler(acp);
    const upgrade = createNodeWebSocketUpgradeHandler(acp, ws);
    const server = createServer((req, res) => {
      if (req.headers.authorization !== 'Bearer fixture-token') return res.writeHead(401).end();
      handle(req, res);
    });
    server.on('upgrade', (req, socket, head) => {
      if (req.headers.authorization !== 'Bearer fixture-token') return socket.destroy();
      upgrade(req, socket, head);
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const url = new URL(protocol + '://127.0.0.1:' + address.port + '/acp');
    const connection = client().connect(acpStream({ url, token: 'fixture-token' }));
    const options = { cancellationSignal: AbortSignal.timeout(4000), stopWaitingOnCancel: true };
    try {
      const result = await connection.agent.request('initialize', { protocolVersion: 1 }, options);
      assert.equal(result.protocolVersion, 1);
      const opened = await connection.agent.request('session/new', { cwd: '/fixture', mcpServers: [] }, options);
      assert.equal(opened.sessionId, 'fixture-session');
    } finally {
      connection.close();
      await acp.close();
      for (const socket of ws.clients) socket.terminate();
      ws.close();
      server.close();
      server.closeAllConnections();
    }
  });
}
