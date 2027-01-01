import type { AsyncPrompt } from '../shared.ts';
import type { SessionUpdate } from '@cocell/acp-chat';

export interface NativeHooks {
  prompt(sessionId: string, prompt: AsyncPrompt): void;
  receipt(sessionId: string, text: string): boolean;
  update(sessionId: string, update: SessionUpdate): void;
  ask(method: string, params: any, signal: AbortSignal): Promise<any>;
  busy(sessionId: string, value: boolean, reason?: 'cancelled' | 'error'): void;
}

export type HistoryHooks = Pick<NativeHooks, 'prompt' | 'receipt' | 'update'>;
export interface NativeAdapter {
  // Omit when loading a session would modify native history.
  read?(params: { sessionId: string; cwd: string; cursor?: string }, output: HistoryHooks,
    signal: AbortSignal): Promise<{ active: boolean; next?: string; anchor?: string }>;
  request(method: string, params: any, signal?: AbortSignal): Promise<any>;
  notify(method: string, params: any): Promise<void>;
}
