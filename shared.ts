import type { ChatItem as Message, Pending as Question } from '@cocell/acp-chat';
export type { Message, Question };
export type Project = {
  target: string;
  cwd: string;
  agents: string[];
  online: boolean;
  connected?: boolean;
  status: 'active' | 'completed' | 'archived' | 'pending' | 'failed';
  managed?: boolean;
  admin?: boolean;
  capabilities?: { files?: true; ports?: true };
  completedAt: number | null;
};
export type Entry = {
  id: string;
  target: string;
  cwd: string;
  agent: string;
  title: string;
  updated: number;
};
export type HistoryPage = {
  sessions: Pick<Entry, 'id' | 'title' | 'updated'>[];
  next?: string | null;
};
export type Recent = Entry & { busy?: boolean; waiting?: boolean };
export type Skill = { name: string; description: string };
export type TextAttachment = { name: string; text: string };
export type State = {
  skillsVersion?: number;
  embeddedContext?: boolean;
  busy: boolean;
  image?: boolean;
  queued?: string;
  context?: number;
  questions: Question[];
  error?: string;
};
export type EventData = {
  reset?: boolean;
  from: number;
  items: Message[];
  state: State;
  title: string;
};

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
