import type { ChatItem as Message, Pending as Question, SessionConfigOption } from '@cocell/acp-chat';
export type { Message, Question };
export type { AsyncPrompt } from '@cocell/acp-chat';
export const deviceWorkspaceScope = '@device';
export type DeviceStatus = { id: string; online: boolean };
export type Project = {
  target: string;
  conversationTarget?: string;
  cwd: string;
  agents: string[];
  online: boolean;
  connected?: boolean;
  status: 'active' | 'completed' | 'archived' | 'pending' | 'failed';
  managed?: boolean;
  capabilities?: { files?: true; ports?: true };
  completedAt: number | null;
};
export type Entry = {
  id: string;
  target: string;
  capabilities?: Project['capabilities'];
  cwd: string;
  agent: string;
  title: string;
  created?: number;
  updated: number;
};
export type HistoryPage = {
  sessions: (Pick<Entry, 'id' | 'title' | 'updated'> & { timeLabel?: string })[];
  next?: string | null;
};
export type ConversationHistory = {
  entry: Entry;
  items: Message[];
  next?: string;
  liveId?: string;
  start?: number;
  version?: number;
  released?: boolean;
};
export type Recent = Entry & { busy?: boolean; waiting?: boolean };
export type RecentSort = 'created' | 'updated';
export type RecentPage = { sessions: Recent[]; more: boolean; selected?: Entry };
export type ModelPreferences = { model?: string; effort?: string };
export type Skill = { name: string; description: string };
export const imageLimit = 4;
export const imageUrlLimit = 1_500_000;
export const imageMimeTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
export type TextAttachment = { name: string; text: string };
export type State = {
  skillsVersion?: number;
  embeddedContext?: boolean;
  busy: boolean;
  steering?: boolean;
  canRelease?: boolean;
  released?: boolean;
  image?: boolean;
  queued?: string;
  context?: number;
  questions: Question[];
  asyncWaiting?: number;
  error?: string;
};
export type EventData = {
  reset?: boolean;
  resync?: boolean;
  version?: number;
  liveId?: string;
  from: number;
  items: Message[];
  state: State;
  title: string;
};

const mediaTypes = new Map(Object.entries({
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon', pdf: 'application/pdf',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', m4v: 'video/mp4',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', flac: 'audio/flac',
}));

export function filePreviewType(path: string) {
  return mediaTypes.get(path.split('.').at(-1)?.toLowerCase() || '');
}

// A local hostname is a display alias. Cellbox receives only the project's port and path.
export function localService(href: string) {
  if (!/^(?:http:)?\/\//i.test(href)) return;
  try {
    const url = new URL(href, 'http://localhost');
    const host = url.hostname.replace(/\.$/, '');
    if (url.username || url.password || url.port === '0') return;
    if (
      ['localhost', '127.0.0.1', '0.0.0.0', '[::1]'].includes(host) ||
      /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+local$/.test(host)
    )
      return url;
  } catch {
    return;
  }
}

// Keep the available levels on each model so a draft can switch models without opening a session.
export type ModelChoice = {
  value: string;
  name: string;
  description?: string | null;
  efforts?: string[];
  defaultEffort?: string;
  fast?: boolean;
  autoMode?: boolean;
};

export function modelSettings(choices: ModelChoice[], current: string, effort?: string): SessionConfigOption[] {
  const model = choices.find((choice) => choice.value === current);
  const settings: SessionConfigOption[] = [{
    id: 'model', name: '模型', category: 'model', type: 'select', currentValue: current, options: choices,
  }];
  const levels = model?.efforts;
  if (levels?.length) {
    const selected = [effort, model?.defaultEffort].find((value) => value && levels.includes(value));
    settings.push({
      id: 'reasoning_effort', name: '推理强度', category: 'thought_level', type: 'select',
      currentValue: selected ?? levels[0], options: levels.map((value) => ({ name: value, value })),
    });
  }
  return settings;
}

export function selectSetting(id: string, name: string, currentValue: string, labels: Record<string, string>): SessionConfigOption {
  return { id, name, type: 'select', currentValue,
    options: Object.entries(labels).map(([value, name]) => ({ value, name })) };
}

export function speedSetting(fast: boolean) {
  return selectSetting('fast_mode', '快速模式', fast ? 'on' : 'off', { off: '关闭', on: '开启' });
}
