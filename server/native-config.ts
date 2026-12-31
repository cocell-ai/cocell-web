const commands = new Map([
  ['codex', 'codex-app-server'],
  ['claude-code', 'claude-app-server'],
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

export function nativeAgents(target: string) {
  return configured.get(target.split('/')[0]);
}

export function nativeCommand(target: string, agent: string) {
  if (nativeAgents(target)?.includes(agent)) return commands.get(agent);
}
