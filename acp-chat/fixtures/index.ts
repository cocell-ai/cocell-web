import type { ChatEvent } from '../src/contract.ts';
import data from './upstream.json' with { type: 'json' };

export type UpstreamCase = {
  id: string;
  name: string;
  source: {
    repository: string;
    revision: string;
    profile: string;
    path: string;
    sha256: string;
    records: number;
  };
  events: ChatEvent[];
  /** Source record number per event, starting at one. Null marks a local event. */
  sourceLines: (number | null)[];
  synthetic: { index: number; reason: string }[];
  ignored: Partial<Record<string, number>>;
};

// Produced by scripts/sync-fixtures.mjs from the pinned Apache-2.0 sources.
export const upstreamCases: UpstreamCase[] = data as UpstreamCase[];
export const upstream: { id: string; name: string; events: ChatEvent[] }[] = upstreamCases;
