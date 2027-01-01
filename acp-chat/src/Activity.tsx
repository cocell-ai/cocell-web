import { Bot, Layers } from 'lucide-react';
import type { SubagentUpdate } from './types';
import type { ChatItem } from './state';

function childStatus({ state }: SubagentUpdate) {
  switch (state?.state) {
    case 'running':
      return '执行中';
    case 'requires_action':
      return '等待操作';
    case 'idle':
      switch (state.stopReason) {
        case 'end_turn':
          return '已完成';
        case 'error':
          return '执行失败';
        case 'cancelled':
          return '已停止';
        case 'refusal':
          return '已拒绝';
        case 'max_tokens':
        case 'max_turn_requests':
          return '已达上限';
        default:
          return '空闲';
      }
    default:
      return '状态未知';
  }
}
function compactionStatus(status: string) {
  switch (status) {
    case 'in_progress':
      return '正在压缩上下文';
    case 'completed':
      return '上下文已压缩';
    case 'cancelled':
      return '已停止压缩';
    case 'failed':
      return '压缩失败';
    default:
      return '上下文压缩';
  }
}
export function Activity({ item }: { item: Extract<ChatItem, { kind: 'child' | 'compaction' }> }) {
  if (item.kind === 'child') {
    const { child } = item;
    return (
      <details className="acp-details acp-child">
        <summary>
          <Bot />
          <strong>{child.title || '子 Agent'}</strong>
          <span>{childStatus(child)}</span>
        </summary>
        <p>{child.description || '暂无任务说明'}</p>
      </details>
    );
  }
  const label = (
    <>
      <Layers />
      {compactionStatus(item.status)}
    </>
  );
  if (!item.error && !item.text) return <div className="acp-compaction">{label}</div>;
  return (
    <details className="acp-compaction">
      <summary>{label}</summary>
      {item.error && <p role="alert">{item.error}</p>}
      {item.text && <p>{item.text}</p>}
    </details>
  );
}
