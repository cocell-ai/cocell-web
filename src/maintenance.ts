import { api } from './api';
export const names = { cocell: 'CoCell', codex: 'Codex', claude: 'Claude Code', host: 'Claude App Server', gemini: 'Gemini CLI' };
export type Component = keyof typeof names;
export const components = Object.keys(names) as Component[];
export const actions = {
  update: '升级',
  install: '安装',
  rollback: '回退',
  restart: '重启',
  start: '启动',
  stop: '停止',
  enable: '开机自启',
  disable: '关闭自启',
  remove: '卸载',
  automatic: '开启每日更新',
  manual: '关闭每日更新',
};
export type Action = keyof typeof actions;
export const strategies = {
  idle: '空闲时执行',
  now: '立即执行 · 有任务时退出',
  force: '强制执行 · 可能中断对话',
};
export const journal = {
  ...actions,
  settings: '修改配置',
  skill: '保存 Skill',
  mcp: '保存 MCP',
  write: '写入文件',
  probe: '模型测试',
  delete: '移除配置',
};
export type Job = {
  id: string;
  started: number;
  updated: number;
  component: Component;
  action: keyof typeof journal;
  version?: string;
  status: string;
  message: string;
};
export type App = {
  id: Component;
  version: string;
  automatic: boolean;
  managed?: boolean;
  previous?: string;
  service: { state: string; enabled: boolean; pid: number; started: string; memory: number };
  sessions: { id: string; busy: boolean; pending: boolean }[] | null;
};
export type Overview = {
  manager: string;
  hostname: string;
  user: string;
  os: string;
  arch: string;
  kernel: string;
  environment: string;
  uptime: number;
  cpu: string;
  cores: number;
  usage: number | null;
  load: number[];
  memory: number;
  free: number;
  swap: number;
  swapFree: number;
  disks: { path: string; total: number; free: number }[];
  ip: string[];
  proxy: boolean;
  gpu: string;
  access: { terminal?: boolean; files?: boolean };
  apps: App[];
  latency: number;
  rooms: {
    id: string;
    sid: string;
    agent: string;
    busy: boolean;
    pending: boolean;
    last: number;
    releasable: boolean;
  }[];
};
export function manage<T>(device: string, op: string, params: object = {}, signal?: AbortSignal) {
  return api<T>(
    'maintenance',
    { ...params, device, op },
    signal ?? AbortSignal.timeout(op === 'probe' ? 65000 : 30000),
  );
}
export async function overview(device: string, signal?: AbortSignal) {
  const start = performance.now();
  const value = await manage<Overview>(device, 'overview', {}, signal);
  if (
    !Array.isArray(value?.apps) ||
    !Array.isArray(value.disks) ||
    !Array.isArray(value.rooms) ||
    !value.access
  )
    throw Error('设备管理器返回的数据无效');
  return { ...value, latency: Math.round(performance.now() - start) };
}
export const short = (v?: string) =>
  v === 'external' ? '本机安装' : v?.match(/^[0-9a-f]{40}/) ? v.slice(0, 9) : v || '未安装';
export function bytes(n: number) {
  if (!n) return '0 B';
  const scale = Math.max(0, Math.min(4, Math.floor(Math.log(n) / Math.log(1024))));
  return (n / 1024 ** scale).toFixed(scale > 1 ? 1 : 0) + ' ' + ['B', 'KB', 'MB', 'GB', 'TB'][scale];
}
export const percent = (total: number, free: number) => (total ? Math.round((1 - free / total) * 100) : 0);
export async function pool(targets: string[], work: (id: string) => Promise<void>) {
  let index = 0;
  await Promise.all(
    Array.from({ length: Math.min(3, targets.length) }, async () => {
      while (index < targets.length) await work(targets[index++]);
    }),
  );
}
