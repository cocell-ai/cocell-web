import { stripVTControlCharacters } from 'node:util';
import { openDeviceExec } from '@cocell/cli/api';
import { Problem } from './problem.ts';

// Gemini CLI 0.44 and 0.74 print text even with --output-format json.
// Match the final UUID and relative time, never the mutable numeric index.
const row = /^\s*(\d+)\. (.*) \(([^()]+)\) \[([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})\]$/i;

export function parseGeminiSessions(stdout: string, cwd: string) {
  const text = stripVTControlCharacters(stdout).trim();
  if (text === 'No previous sessions found for this project.') return [];
  const [header, ...lines] = text.split(/\r?\n/);
  const count = /^Available sessions for this project \((\d+)\):$/.exec(header);
  const invalid = () => new Problem('无法解析 Gemini 会话列表，请检查 CLI 版本和输出格式', 502);
  if (!count || Number(count[1]) !== lines.length) throw invalid();
  const seen = new Set<string>();
  return lines.map((line, index) => {
    const match = row.exec(line.trimEnd());
    if (!match || Number(match[1]) !== index + 1 || seen.has(match[4])) throw invalid();
    const [, , title, timeLabel, sessionId] = match;
    seen.add(sessionId);
    return { cwd, sessionId, title, timeLabel };
  }).reverse();
}

export async function listGeminiSessions(device: string, command: string, cwd: string,
  signal: AbortSignal, socketPath?: string) {
  const child = openDeviceExec(device, command, ['--list-sessions', cwd], signal, socketPath);
  child.stderr.resume();
  child.stdin.end();
  async function output() {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of child.stdout) {
      if ((size += chunk.length) > 4 * 1024 * 1024) throw new Problem('Gemini 会话列表过大', 502);
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
  }
  try {
    const [status, stdout] = await Promise.all([child.done, output()]);
    if (status !== 0) throw new Problem('读取 Gemini 会话失败，请检查设备上的命令和登录状态', 502);
    return { sessions: parseGeminiSessions(stdout, cwd) };
  } finally {
    child.close();
  }
}
