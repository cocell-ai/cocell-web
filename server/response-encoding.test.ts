import { strict as assert } from 'node:assert';
import { once } from 'node:events';
import { createServer, get, type IncomingMessage, type Server } from 'node:http';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { createGunzip, gunzipSync } from 'node:zlib';
import { acceptsGzip, encodedJSON, streamEvents } from './response-encoding.ts';

async function request(server: Server, encoding: string): Promise<IncomingMessage> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address === 'object');
  return new Promise((resolve, reject) => {
    get({ host: '127.0.0.1', port: address.port, headers: { 'Accept-Encoding': encoding } }, resolve)
      .on('error', reject);
  });
}

test('gzip negotiation gives explicit exclusions precedence over wildcard', () => {
  assert.equal(acceptsGzip('br, GZIP; q=0.7'), true);
  assert.equal(acceptsGzip('gzip;q=0, *;q=1'), false);
  assert.equal(acceptsGzip('x-gzip'), false);
  assert.equal(acceptsGzip('*;q=0.1'), true);
  assert.equal(acceptsGzip(), false);
});

test('conversation JSON negotiates gzip without changing no-store', { timeout: 3000 }, async (t) => {
  const data = { body: 'Hello! '.repeat(200) };
  const server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    void encodedJSON(res, data, req.headers['accept-encoding']).catch((error) => res.destroy(error));
  });
  t.after(() => { server.closeAllConnections(); server.close(); });
  const response = await request(server, 'gzip');
  assert.equal(response.headers.vary, 'Accept-Encoding');
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.headers['content-encoding'], 'gzip');
  const chunks: Buffer[] = [];
  for await (const chunk of response) chunks.push(chunk);
  assert.deepEqual(JSON.parse(gunzipSync(Buffer.concat(chunks)).toString()), data);
});

test('compressed SSE delivers a heartbeat while the upstream source stays open', { timeout: 3000 }, async (t) => {
  const source = new PassThrough();
  const controller = new AbortController();
  const ping = 'event: ping\ndata: 1\n\n';
  const server = createServer((req, res) => {
    void streamEvents(source, res, controller.signal, req.headers['accept-encoding']).catch(() => {});
    source.write(ping);
  });
  t.after(() => { controller.abort(); server.closeAllConnections(); server.close(); });
  const response = await request(server, 'gzip');
  assert.equal(response.headers['content-encoding'], 'gzip');
  const unzip = response.pipe(createGunzip());
  const [data] = await once(unzip, 'data');
  assert.equal(data.toString(), ping);
  assert.equal(source.writableEnded, false);
  source.end();
  unzip.resume();
  await once(unzip, 'end');
});
