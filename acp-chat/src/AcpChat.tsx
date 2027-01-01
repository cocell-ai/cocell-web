import { ArrowDown } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import type { ChatAction } from './contract';
import type { ChatState } from './state';
import { Composer } from './Composer';
import { Question } from './Question';
import { Transcript } from './Transcript';
export function AcpChat({
  state,
  onAction,
  onOpenLink,
  allowImages = false,
}: {
  state: ChatState;
  onAction: (action: ChatAction) => void | Promise<void>;
  allowImages?: boolean;
  onOpenLink?: (href: string) => void;
}) {
  const scroll = useRef<HTMLDivElement>(null);
  const sticky = useRef(true);
  const [away, setAway] = useState(false);
  useLayoutEffect(() => {
    if (sticky.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [state.items, state.busy, state.pending]);
  return (
    <section className="acp-chat">
      <div
        className="acp-scroll"
        onLoadCapture={(event) => {
          if (sticky.current && event.target instanceof HTMLImageElement)
            event.currentTarget.scrollTop = event.currentTarget.scrollHeight;
        }}
        ref={scroll}
        onScroll={(e) => {
          const x = e.currentTarget;
          sticky.current = x.scrollHeight - x.scrollTop - x.clientHeight < 80;
          setAway(!sticky.current);
        }}
      >
        <div className="acp-items">
          <Transcript items={state.items} pending={state.pending} onOpenLink={onOpenLink} />
          {state.pending.map((q) => (
            <Question key={q.id} item={q} act={onAction} />
          ))}
          {state.busy && !state.pending.length && (
            <div role="status" className="acp-notice">
              {state.items.at(-1)?.kind === 'thought' ? '正在思考…' : '正在生成…'}
            </div>
          )}
        </div>
      </div>
      <div className="acp-composer">
        {away && (
          <button
            type="button"
            aria-label="回到底部"
            className="acp-down"
            onClick={() => {
              const el = scroll.current!;
              sticky.current = true;
              el.scrollTop = el.scrollHeight;
              setAway(false);
            }}
          >
            <ArrowDown />
          </button>
        )}
        <Composer
          allowImages={allowImages}
          busy={state.busy}
          options={state.options}
          usage={state.usage}
          onAction={onAction}
        />
      </div>
    </section>
  );
}
