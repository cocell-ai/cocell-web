import { promptLabel, sameTitle } from './labels';
import { ResponseCard } from './ResponseCard';
import { Activity } from './Activity';
import { ChatImage } from './ChatImage';
import { memo, useState, useEffect, lazy, Suspense, type ReactNode } from 'react';
const RichText = lazy(() =>
  import('./Markdown')
    .then((m) => ({ default: m.Markdown }))
    .catch(() => ({
      default: memo(
        ({
          text,
        }: {
          text: string;
          onOpenLink?: LinkHandler;
          resolveImage?: (src: string) => string | undefined;
        }) => (
          <div className="acp-message" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
            {text}
          </div>
        ),
      ),
    })),
);
const Markdown = memo(function Markdown(props: React.ComponentProps<typeof RichText>) {
  const fallback = (
    <div className="acp-message" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
      {props.text}
    </div>
  );
  return (
    <Suspense fallback={fallback}>
      <RichText {...props} />
    </Suspense>
  );
});
function Turn({ summary, children }: { summary: ReactNode; children: ReactNode }) {
  const [expanded, set] = useState(false);
  return (
    <details className="acp-turn-activity" onToggle={(e) => set(e.currentTarget.open)}>
      {summary}
      {expanded && <div className="acp-turn-steps">{children}</div>}
    </details>
  );
}

import { Check, ChevronRight, CircleAlert, LoaderCircle, Terminal, Lightbulb } from 'lucide-react';
import type { ChatItem, Pending } from './state';

type LinkHandler = (href: string) => void;
type ImageValue = Extract<ChatItem, { text: string; kind: 'user' | 'agent' | 'thought' }>['image'];

type ToolItem = Extract<ChatItem, { kind: 'tool' }>;
type ActivityItem = Extract<ChatItem, { kind: 'tool' | 'child' | 'compaction' }>;

function activityStatus(item: ActivityItem) {
  switch (item.kind) {
    case 'tool':
      return item.interrupted ? 'interrupted' : (item.tool.status ?? 'pending');
    case 'compaction':
      return item.status;
    case 'child': {
      const state = item.child.state;
      if (state?.state === 'idle' && state.stopReason === 'error') return 'failed';
      return state?.state === 'running' ? 'in_progress' : state?.state;
    }
  }
}

function Image({ image }: { image?: ImageValue }) {
  if (image?.url?.startsWith('/api/detail?'))
    return <ChatImage url={image.url} alt="对话图片" width={image.width} height={image.height} />;
  if (
    !image ||
    !/^image\/(png|jpeg|webp|gif)$/i.test(image.mimeType) ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(image.data)
  )
    return null;
  return <img className="acp-image" src={`data:${image.mimeType};base64,${image.data}`} alt="对话图片" />;
}

function LongOutput({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  const limit = 4000,
    long = text.length > limit;
  return (
    <div className="acp-output">
      <pre>{long && !expanded ? text.slice(0, limit) + '\n…' : text}</pre>
      {long && (
        <button type="button" onClick={() => setExpanded(!expanded)}>
          {expanded ? '收起输出' : '展开完整输出'}
        </button>
      )}
    </div>
  );
}
function readable(input: unknown): string {
  if (typeof input === 'string') return input;
  if (input === undefined || input === null) return '';
  try {
    return JSON.stringify(input, null, 2);
  } catch {
    return '[无法显示]';
  }
}
const Tool = memo(function Tool({ item, onToggle }: { item: ToolItem; onToggle?: (open: boolean) => void }) {
  const [expanded, expand] = useState(false);
  const [loaded, set] = useState<{ url: string; tool: ToolItem['tool'] }>();
  const [error, fail] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const url = item.detail;
    if (!expanded || !url || !url.startsWith('/api/detail?')) return;
    const controller = new AbortController();
    fail(false);
    fetch(url, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]) })
      .then((r) => {
        if (!r.ok) throw Error();
        return r.json();
      })
      .then((tool) => {
        if (!controller.signal.aborted) set({ url, tool });
      })
      .catch(() => {
        if (!controller.signal.aborted) fail(true);
      });
    return () => controller.abort();
  }, [expanded, item.detail, attempt]);
  const t = loaded && loaded.url === item.detail ? loaded.tool : item.tool;
  const sections =
    t.content?.filter((c) => c.type === 'diff' || (c.type === 'content' && c.content.type === 'text')) ?? [];
  return (
    <details
      className="acp-details acp-tool"
      onToggle={(e) => {
        expand(e.currentTarget.open);
        if (!e.currentTarget.open) set(undefined);
        onToggle?.(e.currentTarget.open);
      }}
    >
      <summary>
        <Terminal /> {promptLabel(t.title || '工具调用')}
        <span className="acp-tool-status">
          {item.interrupted ? (
            '已中断'
          ) : t.status === 'completed' ? (
            <Check aria-label="完成" />
          ) : t.status === 'failed' ? (
            <CircleAlert aria-label="失败" />
          ) : t.status === 'in_progress' ? (
            <LoaderCircle aria-label="执行中" className="acp-spin" />
          ) : (
            '等待中'
          )}
        </span>
      </summary>
      {expanded && (
        <>
          {item.detail &&
            item.detail !== loaded?.url &&
            (error ? (
              <button onClick={() => retry((n) => n + 1)}>加载失败，重试详情</button>
            ) : (
              '正在读取详情…'
            ))}
          {item.detail && loaded?.url === item.detail && t.title !== item.tool.title && (
            <LongOutput text={t.title || ''} />
          )}
          {sections.map((c, i) =>
            c.type === 'diff' ? (
              <div key={i} className="acp-diff">
                <strong>{c.path}</strong>
                {c.oldText != null && (
                  <div className="acp-diff-old">
                    <LongOutput
                      text={c.oldText
                        .split('\n')
                        .map((x) => '- ' + x)
                        .join('\n')}
                    />
                  </div>
                )}
                {c.newText != null && (
                  <div className="acp-diff-new">
                    <LongOutput
                      text={c.newText
                        .split('\n')
                        .map((x) => '+ ' + x)
                        .join('\n')}
                    />
                  </div>
                )}
              </div>
            ) : c.type === 'content' && c.content.type === 'text' ? (
              <LongOutput key={i} text={c.content.text} />
            ) : null,
          )}
          {!sections.length && t.rawInput != null && (
            <div className="acp-tool-section">
              <strong>输入</strong>
              <LongOutput text={readable(t.rawInput)} />
            </div>
          )}
          {!sections.length && t.rawOutput != null && (
            <div className="acp-tool-section">
              <strong>输出</strong>
              <LongOutput text={readable(t.rawOutput)} />
            </div>
          )}
        </>
      )}
    </details>
  );
});

// Some clients echo the question as a Markdown list immediately before the form.
// Only suppress a complete echo while its answer card is visible. Keep the raw event.
function echoesForm(text: string, request?: Pending) {
  if (request?.type !== 'question') return false;
  const [heading, ...lines] = text
    .trim()
    .split(/\r?\n/)
    .filter((x) => x.trim());
  if (!heading || !sameTitle(heading, request.message)) return false;
  const titles = new Set<string>();
  for (const field of Object.values(request.schema.properties ?? {})) {
    if (field.type !== 'string') continue;
    if (Array.isArray(field.oneOf)) for (const choice of field.oneOf) titles.add(choice.title);
    if (Array.isArray(field.enum)) for (const label of field.enum) titles.add(label);
  }
  return lines.every((line) => /^[-*]\s+/.test(line) && titles.has(line.slice(1).trim()));
}
export function Transcript({
  items,
  renderAsyncPrompt,
  resolveImage,
  pending,
  onOpenLink,
  groupActivity = false,
  compact = false,
}: {
  items: ChatItem[];
  resolveImage?: (src: string) => string | undefined;
  renderAsyncPrompt?: (prompt: import('./state').AsyncPrompt) => ReactNode;
  pending: Pending[];
  onOpenLink?: LinkHandler;
  groupActivity?: boolean;
  compact?: boolean;
}) {
  const rows: ReactNode[] = [];
  const fold = new Set<number>();
  if (compact && groupActivity) {
    let later = false,
      steps = false;
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i];
      if (
        item.kind === 'user' ||
        item.kind === 'asyncPrompt' ||
        item.kind === 'response' ||
        item.kind === 'notice'
      )
        later = steps = false;
      if (item.kind === 'tool' || item.kind === 'child' || item.kind === 'plan') steps = true;
      if (item.kind === 'agent' && !item.image && item.text.trim()) {
        if (later && steps && !item.text.includes('![')) fold.add(i);
        later = true;
      }
    }
  }
  let agentHeader = false;
  let activity: { key: number; position: number; rows: ReactNode[]; items: ActivityItem[] } | undefined;
  function addActivity(key: number, row: ReactNode, item?: ActivityItem) {
    if (!groupActivity) {
      rows.push(row);
      return;
    }
    activity ??= { key, position: rows.length, rows: [], items: [] };
    activity.rows.push(row);
    if (item) activity.items.push(item);
  }
  function finishActivity() {
    if (!activity) return;
    const count = activity.items.filter((item) => item.kind === 'tool').length;
    const children = activity.items.filter((item) => item.kind === 'child').length;
    const statuses = new Set(activity.items.map(activityStatus));
    const failed = statuses.has('failed');
    const status = failed
      ? '有失败'
      : statuses.has('interrupted')
        ? '有中断'
        : statuses.has('in_progress') || statuses.has('pending')
          ? '执行中'
          : '';
    rows.splice(
      activity.position,
      0,
      <Turn
        key={'turn-activity:' + activity.key}
        summary={
          <summary>
            <ChevronRight aria-hidden="true" />
            <span>
              执行过程{count ? ` · ${count} 次工具调用` : ''}
              {children ? ` · ${children} 个子 Agent` : ''}
            </span>
            {status && (
              <span className="acp-turn-status" data-failed={failed || undefined}>
                {status}
              </span>
            )}
          </summary>
        }
      >
        {activity.rows}
      </Turn>,
    );
    activity = undefined;
  }
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item.kind === 'asyncPrompt') {
      finishActivity();
      const prompt = item.prompt;
      rows.push(
        <div key={'prompt:' + prompt.callId}>
          {renderAsyncPrompt
            ? renderAsyncPrompt(prompt)
            : prompt.questions.map((question, index) => (
                <p key={index}>
                  {question.title} {prompt.answers?.[index]}
                </p>
              ))}
        </div>,
      );
      agentHeader = false;
      continue;
    }
    if (item.kind === 'agent' && !item.image) {
      const next = items[i + 1];
      const request =
        next?.kind === 'response' ? next.request : !next && pending.length === 1 ? pending[0] : undefined;
      if (echoesForm(item.text, request)) continue;
    }
    if (item.kind === 'user') {
      finishActivity();
      agentHeader = false;
      rows.push(
        <div key={i} className="acp-user">
          <Image image={item.image} />
          {item.text}
        </div>,
      );
      continue;
    }
    if (item.kind === 'response') {
      rows.push(<ResponseCard key={'response:' + i} item={item} />);
      continue;
    }
    if (item.kind === 'notice') {
      rows.push(
        <div className="acp-notice" key={i}>
          {item.text}
        </div>,
      );
      continue;
    }
    if (item.kind === 'child' || item.kind === 'compaction') {
      addActivity(
        i,
        <Activity
          key={item.kind === 'child' ? 'child:' + item.child.sessionId : 'compact:' + item.id}
          item={item}
        />,
        item,
      );
      continue;
    }
    if (item.kind === 'agent' && fold.has(i)) {
      addActivity(
        i,
        <Markdown key={i} text={item.text} onOpenLink={onOpenLink} resolveImage={resolveImage} />,
      );
      continue;
    }
    if (!agentHeader && (!groupActivity || item.kind === 'agent')) {
      rows.push(
        <div key={'header' + i} className="acp-mark">
          <span>‹/›</span>Agent
        </div>,
      );
      agentHeader = true;
    }
    if (item.kind === 'thought') {
      const start = i,
        thoughts = [item];
      while (items[i + 1]?.kind === 'thought') {
        i++;
        const next = items[i];
        if (next.kind === 'thought') thoughts.push(next);
      }
      addActivity(
        start,
        <details className="acp-details acp-thought" key={start}>
          <summary>
            <Lightbulb />
            <span>思考摘要{thoughts.length > 1 ? ' · ' + thoughts.length + ' 段' : ''}</span>
            <span className="acp-preview">
              {thoughts.findLast((t) => t.text.trim())?.text.slice(0, 100) || '暂无可显示的摘要'}
            </span>
          </summary>
          {thoughts.map((x, j) => (
            <div key={j}>
              <Image image={x.image} />
              <Markdown text={x.text} onOpenLink={onOpenLink} />
            </div>
          ))}
        </details>,
      );
    } else if (item.kind === 'tool') {
      if (groupActivity) {
        addActivity(i, <Tool key={'tool:' + item.tool.toolCallId} item={item} />, item);
        continue;
      }
      const tools = [item];
      while (items[i + 1]?.kind === 'tool') {
        i++;
        const next = items[i];
        if (next.kind === 'tool') tools.push(next);
      }
      rows.push(<ToolGroup key={'tools:' + item.tool.toolCallId} tools={tools} />);
    } else if (item.kind === 'plan')
      addActivity(
        i,
        <div className="acp-details" key={i}>
          <strong>计划</strong>
          {item.text && <Markdown text={item.text} onOpenLink={onOpenLink} />}
          {item.entries.map((x, j) => (
            <div key={j}>
              {x.status === 'completed' ? '✓' : '○'} {x.content}
            </div>
          ))}
        </div>,
      );
    else if (item.kind === 'agent')
      rows.push(
        <div key={i}>
          <Image image={item.image} />
          {(!item.image || item.text !== '[图片]') && (
            <Markdown text={item.text} onOpenLink={onOpenLink} resolveImage={resolveImage} />
          )}
        </div>,
      );
  }
  finishActivity();
  return <>{rows}</>;
}

function ToolGroup({ tools }: { tools: ToolItem[] }) {
  const [expanded, expand] = useState(false);
  const single = tools.length === 1;
  return (
    <div className={single ? undefined : 'acp-details acp-tool-group'}>
      {!single && (
        <button type="button" aria-expanded={expanded} onClick={() => expand(!expanded)}>
          <Terminal />
          工具调用 · {tools.length} 次{' '}
          <span className="acp-tool-status">
            {tools.some((x) => x.tool.status === 'failed')
              ? '有失败'
              : tools.some((x) => x.interrupted)
                ? '有中断'
                : tools.some(
                      (x) => !x.tool.status || x.tool.status === 'pending' || x.tool.status === 'in_progress',
                    )
                  ? '执行中'
                  : '已完成'}
          </span>
        </button>
      )}
      <div hidden={!single && !expanded}>
        {tools.map((t) => (
          <Tool key={t.tool.toolCallId} item={t} onToggle={single ? expand : undefined} />
        ))}
      </div>
    </div>
  );
}
