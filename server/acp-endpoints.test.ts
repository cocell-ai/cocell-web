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

test('Web discovers agents by full device and project and reports an unavailable ACP directory', async (t) => {
  let acpStatus = 200;
  const projects = [
    { device: 'first', project: 'work', cwd: '/first', commands: [], online: true },
    { device: 'second', project: 'work', cwd: '/second', commands: [], online: true },
  ];
  const server = createServer((req, res) => {
    assert.equal(req.headers.authorization, 'Bearer web-discovery-fixture-token');
    if (req.url === '/v1/projects') return res.end(JSON.stringify(projects));
    if (req.url === '/v1/devices') return res.end(JSON.stringify([
      { id: 'first', online: true }, { id: 'unregistered', online: true }, { id: 'empty', online: true },
      { id: 'revoked', online: false, revokedAt: '2026-12-22T00:00:00Z' },
    ]));
    assert.equal(req.url, '/v1/acp');
    res.writeHead(acpStatus);
    res.end(JSON.stringify(acpStatus === 200 ? {
      routes: [
        { device: 'first', project: 'work', agent: 'codex-acp' },
        { device: 'unregistered', project: '@device', agent: 'codex-acp', cwd: '/device/workspaces' },
        { device: 'invalid', project: '@device', agent: 'codex-acp', cwd: 'relative' },
      ],
    } : { error: 'Unknown endpoint' }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const env = {
    COCELL_URL: 'ws://127.0.0.1:' + address.port,
    COCELL_WEB_TOKEN: 'web-discovery-fixture-token',
    COCELL_WEB_MODE: 'collaborative',
    COCELL_DEVICE_TOKEN: undefined,
    COCELL_CLIENT_CERT: undefined,
    COCELL_CLIENT_KEY: undefined,
  };
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key];
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }

  const catalog = await import('./catalog.ts');
  await catalog.refresh();
  assert.deepEqual(catalog.projectAt('first/work'), { cwd: '/first', online: true, agents: ['codex-acp'] });
  assert.deepEqual(catalog.projectAt('second/work'), { cwd: '/second', online: true, agents: [] });
  assert.deepEqual(catalog.projectAt('unregistered/@device'), { cwd: '/device/workspaces', online: true, agents: ['codex-acp'] });
  assert.deepEqual(catalog.projects().map((project) => project.target), ['first/work', 'second/work']);
  assert.deepEqual(catalog.devices, [
    { id: 'empty', online: true }, { id: 'first', online: true }, { id: 'unregistered', online: true },
  ]);
  assert.equal(catalog.projectAt('invalid/@device'), undefined);

  acpStatus = 404;
  await catalog.refresh();
  assert.equal(catalog.discoveryError, false);
  assert.equal(catalog.acpDiscoveryError, true);
  assert.deepEqual(catalog.projectAt('first/work')?.agents, []);
  assert.equal(catalog.projectAt('first/work')?.online, true);
  assert.equal(catalog.projectAt('unregistered/@device'), undefined);
});
