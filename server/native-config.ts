import { claudeAdapter } from './native-claude.ts';
import { codexAdapter } from './native-codex.ts';
import { listGeminiSessions } from './gemini-sessions.ts';
import { geminiAdapter } from './native-gemini.ts';

const commands = new Map([
  ['codex', { command: 'codex-app-server', adapter: codexAdapter }],
  ['claude-code', { command: 'claude-app-server', adapter: claudeAdapter }],
  ['gemini', { command: 'gemini-acp', adapter: geminiAdapter, list: listGeminiSessions }],
]);

function configuration() {
  const value = JSON.parse(process.env.COCELL_NATIVE_AGENTS ?? '{}');
  const configured = new Map<string, string[]>();
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Invalid COCELL_NATIVE_AGENTS');
  for (const [device, agents] of Object.entries(value)) {
    if (
      !/^[\w-][\w.-]{0,63}$/.test(device) ||
      !Array.isArray(agents) ||
      !agents.length ||
      !agents.every((agent) => commands.has(agent))
    )
      throw Error('Invalid COCELL_NATIVE_AGENTS entry');
    configured.set(device, [...new Set(agents)]);
  }
  return configured;
}

const configured = configuration();

// An explicit Web allow-list takes precedence. Unconfigured devices can opt in
// by registering the manager and the corresponding native proxy commands.
const managed = new Map<string,string[]>();
export function discoverManaged(rows: {id:string; commands?: string[]}[]) {
  managed.clear();
  for (const row of rows) {
    if (!row.commands?.includes('cocell-manager')) continue;
    managed.set(row.id, [...commands].filter(([, { command }]) => row.commands!.includes(command)).map(([name])=>name));
  }
}
export function nativeAgents(target: string) {
  const device = target.split('/')[0];
  return configured.get(device) ?? managed.get(device);
}

export function nativeCommand(target: string, agent: string) {
  if (nativeAgents(target)?.includes(agent)) return commands.get(agent);
}
