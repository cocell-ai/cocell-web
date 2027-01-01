/** Values exchanged between a chat host and its presentation components. */
export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string }
  | { type: 'audio'; data: string; mimeType: string }
  | { type: 'resource_link'; uri: string; name: string }
  | { type: 'resource'; resource: unknown };

export type ElicitationContentValue = string | number | boolean | string[];
export type EnumOption = { const: string; title: string; description?: string | null };
export type ElicitationProperty = {
  type: string;
  title?: string | null;
  description?: string | null;
  enum?: string[];
  oneOf?: EnumOption[];
  [key: string]: unknown;
};
export type ElicitationSchema = {
  type?: 'object';
  title?: string | null;
  description?: string | null;
  properties?: Record<string, ElicitationProperty>;
  required?: string[] | null;
};
export type ToolCallUpdate = {
  toolCallId: string;
  title?: string | null;
  kind?: string | null;
  status?: 'pending' | 'in_progress' | 'completed' | 'failed' | null;
  content?: ({ type: 'content'; content: ContentBlock } |
    { type: 'diff'; path: string; oldText?: string | null; newText?: string | null } |
    { type: 'terminal'; terminalId: string } |
    { type: 'session'; sessionId: string })[] | null;
  locations?: { path: string; line?: number | null }[] | null;
  rawInput?: unknown;
  rawOutput?: unknown;
};
export type RequestPermissionRequest = {
  sessionId: string;
  toolCall: ToolCallUpdate;
  options: { optionId: string; name: string; kind: string }[];
};
export type SelectValue = { value: string; name: string; description?: string | null };
export type SessionConfigOption = {
  id: string;
  name: string;
  description?: string | null;
  category?: string | null;
} & ({ type: 'select'; currentValue: string; options: (SelectValue | { group: string; name: string; options: SelectValue[] })[] } |
  { type: 'boolean'; currentValue: boolean });
export type PlanEntry = { content: string; priority: 'high' | 'medium' | 'low'; status: 'pending' | 'in_progress' | 'completed' };
export type StopReason = 'end_turn' | 'cancelled' | 'max_tokens' | 'max_turn_requests' | 'refusal';
export type SubagentUpdate = {
  sessionId: string;
  title?: string | null;
  description?: string | null;
  state?: { state: 'running' | 'requires_action' | 'idle'; stopReason?: string | null } | null;
};
export type SessionUpdate =
  | ({ sessionUpdate: 'tool_call' | 'tool_call_update' } & ToolCallUpdate)
  | ({ sessionUpdate: 'subagent_update' } & SubagentUpdate)
  | { sessionUpdate: 'agent_message_chunk' | 'user_message_chunk' | 'agent_thought_chunk'; content: ContentBlock; messageId?: string | null }
  | { sessionUpdate: 'compaction_update'; compactionId: string; status: string; error?: string | null; summary?: ContentBlock[] | null }
  | { sessionUpdate: 'compaction_summary_chunk'; compactionId: string; content: ContentBlock }
  | { sessionUpdate: 'config_option_update'; configOptions: SessionConfigOption[] }
  | { sessionUpdate: 'usage_update'; used: number; size: number }
  | { sessionUpdate: 'notice'; title?: string | null; description?: string | null; severity?: string | null }
  | { sessionUpdate: 'plan'; entries: PlanEntry[] }
  | { sessionUpdate: 'plan_update'; plan: { planId: string; content: string } | { planId: string; entries: PlanEntry[] } }
  | { sessionUpdate: 'plan_removed'; planId: string }
  | { sessionUpdate: 'available_commands_update'; availableCommands: { name: string; description: string }[] }
  | { sessionUpdate: 'current_mode_update'; currentModeId: string }
  | { sessionUpdate: 'session_info_update'; title?: string | null };
