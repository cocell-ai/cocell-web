import { deviceWorkspaceScope } from '../shared.ts';

const name = /^[\w.-]{1,64}$/;

export function targetDevice(target: unknown) {
  if (typeof target !== 'string') return;
  const [device, project, extra] = target.split('/');
  if (extra === undefined && name.test(device) &&
      (project === deviceWorkspaceScope || name.test(project ?? ''))) return device;
}

export function agentRoute(agent: string) {
  switch (agent) {
    case 'codex-acp': return 'codex';
    case 'shared-codex-acp': return 'shared-codex';
    case 'claude-agent-acp': return 'claude-code';
    case 'shared-claude-agent-acp': return 'shared-claude-code';
    default: return agent;
  }
}

export function chatAddress(device: string, agent: string, sid: string) {
  const tool = agentRoute(agent);
  if (!name.test(device) || !name.test(tool) || !sid || sid.length > 512)
    throw Error('Invalid native session identity');
  return 's/' + device + '/' + tool + '/' + encodeURIComponent(sid);
}

export function chatDevice(id: unknown) {
  if (typeof id !== 'string' || id.length > 6200) return;
  const match = /^s\/([\w.-]{1,64})\/[\w.-]{1,64}\/([^/]+)$/.exec(id);
  if (!match) return;
  try {
    const sid = decodeURIComponent(match[2]);
    if (sid && sid.length <= 512 && encodeURIComponent(sid) === match[2]) return match[1];
  } catch {
    return;
  }
}
