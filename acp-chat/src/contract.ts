import type {
  ContentBlock,
  ElicitationContentValue,
  ElicitationSchema,
  RequestPermissionRequest,
  SessionUpdate,
  StopReason,
} from './types';

// The host owns session routing, transport and request lifetimes.
export type ChatEvent =
  | { type: 'start' }
  | { type: 'update'; update: SessionUpdate }
  | { type: 'permission'; id: string; request: RequestPermissionRequest }
  | { type: 'question'; id: string; message: string; schema: ElicitationSchema; externalUrl?: string }
  // Include the accepted action to retain a record. A bare resolution only dismisses.
  | { type: 'resolved'; id: string; response?: RequestResponse }
  | { type: 'stop'; reason: StopReason }
  | { type: 'error'; message: string };

export type ChatAction =
  | { type: 'send'; prompt: ContentBlock[] }
  | { type: 'cancel' }
  | { type: 'configure'; configId: string; value: string }
  | { type: 'permission'; id: string; optionId: string }
  | { type: 'answer'; id: string; content: Record<string, ElicitationContentValue> | null };

export type RequestResponse = Extract<ChatAction, { type: 'answer' | 'permission' }>;
