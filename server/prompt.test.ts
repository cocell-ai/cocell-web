import assert from 'node:assert/strict';
import { test } from 'node:test';
import { imageUrlLimit } from '../shared.ts';
import { promptBodyLimit } from './chat-http.ts';
import { preparePrompt, promptParts } from './prompt.ts';

const prefix = 'data:image/jpeg;base64,';
const images = ['AA==', 'AQ==', 'Ag==', 'Aw=='].map((s) => prefix + s);

test('a single prompt preserves image order, file and caption', () => {
  const file = { name: 'a b.txt', text: 'content' };
  const parts = promptParts(preparePrompt({ text: ' caption ', images, file }));
  assert.deepEqual(parts, [
    ...images.map((url) => ({ type: 'image', mimeType: 'image/jpeg', data: url.slice(prefix.length) })),
    { type: 'resource', resource: { uri: 'attachment://local/a%20b.txt', mimeType: 'text/plain', text: 'content' } },
    { type: 'text', text: 'caption' },
  ]);
});

test('image-only messages accept legacy and array inputs, but never silently drop invalid images', () => {
  const image = images[0];
  assert.deepEqual(preparePrompt({ text: '', image }), preparePrompt({ text: '', images: [image] }));
  assert.equal(promptParts(preparePrompt({ text: '', images })).length, 4);
  assert.throws(() => preparePrompt({ text: ' ', images: [] }));
  assert.throws(() => preparePrompt({ text: 'hi', images, image }));
  for (const invalid of [[...images, image], [image, 'bad'], [prefix + '123!'], [prefix + 'A'.repeat(imageUrlLimit)]])
    assert.throws(() => preparePrompt({ text: 'hi', images: invalid }));
});

test('four maximum-size JPEG data URLs and a text file fit the upload budget', () => {
  const url = prefix + 'A'.repeat(Math.floor((imageUrlLimit - prefix.length) / 4) * 4);
  const body = { images: Array(4).fill(url), text: '图'.repeat(120000),
    file: { name: 'file.txt', text: 'a'.repeat(128 * 1024) } };
  assert.equal(preparePrompt(body).images.length, 4);
  assert.ok(Buffer.byteLength(JSON.stringify(body)) < promptBodyLimit);
});
