import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Message } from '../shared.ts';
import { transcriptPage, TranscriptVersions } from './transcript-window.ts';

const message = (text: string): Message => ({ kind: 'user', text });

test('history pages keep order, enforce a byte budget and can advance past one oversized item', () => {
  const items = Array.from({ length: 95 }, (_, index) => message(String(index)));
  const last = transcriptPage(items);
  const older = transcriptPage(items, last.start);
  assert.equal(last.start, 55);
  assert.equal(older.start, 15);
  assert.deepEqual([...older.items, ...last.items], items.slice(15));

  const large = Array.from({ length: 8 }, () => message('中'.repeat(50_000)));
  assert.deepEqual(transcriptPage(large), { start: 7, items: large.slice(7) });
  const oversized = message('x'.repeat(300_000));
  assert.deepEqual(transcriptPage([message('first'), oversized]), { start: 1, items: [oversized] });
});

test('reconnect replays the earliest changed index and expires gaps beyond retention', () => {
  const versions = new TranscriptVersions();
  versions.change(10);
  const initial = versions.current;
  versions.change(12);
  versions.change(Infinity);
  versions.change(9);
  assert.equal(versions.from(initial, 13), 9);
  assert.equal(versions.from(versions.current, 13), 13);
  assert.equal(versions.from(versions.current + 1, 13), undefined);
  for (let index = 0; index < 256; index++) versions.change(Infinity);
  assert.equal(versions.from(initial, 13), undefined);
  assert.equal(versions.from(versions.current - 1, 13), 13);
});
