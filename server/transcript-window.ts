import type { Message } from '../shared.ts';

const pageItems = 40;
const pageBytes = 256 * 1024;
const retainedChanges = 256;

export function transcriptPage(items: readonly Message[], end = items.length, project?: (item: Message) => Message) {
  if (project) {
    const page: Message[] = [];
    let turns = 0, bytes = 2;
    while (end > page.length && page.length < 320) {
      const item = project(items[end - page.length - 1]);
      const size = Buffer.byteLength(JSON.stringify(item)) + 1;
      if (page.length && bytes + size > pageBytes) break;
      page.push(item);
      bytes += size;
      if (item.kind === 'user') {
        const prior=items[end-page.length-1];
        if (prior?.kind==='user' && (prior.image || item.image)) continue;
        if (++turns === 4) break;
      }
    }
    return { start: end - page.length, items: page.reverse() };
  }
  let start = end;
  let bytes = 2;
  while (start > 0 && end - start < pageItems) {
    const size = Buffer.byteLength(JSON.stringify(items[start - 1])) + 1;
    // Always return one item so a single large attachment cannot block paging.
    if (start < end && bytes + size > pageBytes) break;
    bytes += size;
    start--;
  }
  return { start, items: items.slice(start, end) };
}

export class TranscriptVersions {
  #version = 0;
  #changes: number[] = [];

  get current() { return this.#version; }

  change(from: number) {
    this.#version++;
    this.#changes.push(from);
    if (this.#changes.length > retainedChanges) this.#changes.shift();
  }

  from(version: number, length: number) {
    const distance = this.#version - version;
    if (!Number.isSafeInteger(version) || distance < 0 || distance > this.#changes.length) return;
    let from = length;
    for (let i = this.#changes.length - distance; i < this.#changes.length; i++) {
      from = Math.min(from, this.#changes[i]);
    }
    return from;
  }
}
