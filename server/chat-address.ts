import { deviceWorkspaceScope } from '../shared.ts';

const name = /^[\w.-]{1,64}$/;

export function targetDevice(target: unknown) {
  if (typeof target !== 'string') return;
  const [device, project, extra] = target.split('/');
  if (extra === undefined && name.test(device) &&
      (project === deviceWorkspaceScope || name.test(project ?? ''))) return device;
}

export function chatAddress(device: string, agent: string, sid: string) {
  if (!name.test(device) || !name.test(agent) || !sid || sid.length > 512)
    throw Error('Invalid native session identity');
  return 's/' + device + '/' + agent + '/' + encodeURIComponent(sid);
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
