import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assetEncoding, assetCacheControl, gzipCached } from './static-assets.ts';

test('assetEncoding picks gzip only for acceptable text payloads', () => {
  assert.equal(assetEncoding('gzip', 5000), 'gzip');
  assert.equal(assetEncoding('GZIP, br, deflate', 5000), 'gzip');
  assert.equal(assetEncoding(null, 5000), undefined);
  assert.equal(assetEncoding(undefined, 5000), undefined);
  assert.equal(assetEncoding('br', 5000), undefined);
  assert.equal(assetEncoding('gzip;q=0, *;q=1', 5000), undefined);
  assert.equal(assetEncoding('gzip', 200), undefined);
  assert.equal(assetEncoding('gzip', 2 ** 21), undefined);
});

test('assetCacheControl pins hashed bundles and no-store elsewhere', () => {
  assert.equal(assetCacheControl('/assets/index-abc123.js'), 'public, max-age=31536000, immutable');
  assert.equal(assetCacheControl('/assets/index-XYZ_-9.css'), 'public, max-age=31536000, immutable');
  assert.equal(assetCacheControl('/'), 'no-store');
  assert.equal(assetCacheControl('/api/history'), 'no-store');
  assert.equal(assetCacheControl('/assets/evil.txt'), 'no-store');
  assert.equal(assetCacheControl('/assets/../index.js'), 'no-store');
});

test('gzipCached compresses once per key and yields valid gzip', () => {
  const source = Buffer.from('cocell 静态资源压缩测试 '.repeat(2000));
  const first = gzipCached('key-a', source);
  const second = gzipCached('key-a', source);
  assert.equal(first, second);
  assert.ok(first.length < source.length);
  assert.deepEqual([...first.subarray(0, 2)], [0x1f, 0x8b]);
});
