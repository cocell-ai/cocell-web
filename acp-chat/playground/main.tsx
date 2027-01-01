import '../src/chat.css';
import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ChevronLast, Pause, Play, RotateCcw, StepForward, X } from 'lucide-react';
import { AcpChat } from '../src';
import { scenarios as mock } from './scenarios';
import { upstream } from '../fixtures';
import { checkpoint, dismiss, stepRecording } from './recording';
import { act, next, replay } from './playback';
import './demo.css';
const scenarios = [...mock, ...upstream];
function load(scene: (typeof scenarios)[number], cursor?: number) {
  return upstream.includes(scene) ? checkpoint(scene.events, cursor) : replay(scene.events, cursor);
}

function Playground() {
  const [scene, choose] = useState(
    () => scenarios.find((s) => s.id === location.hash.slice(1)) ?? scenarios[0],
  );
  const [player, set] = useState(() => {
    const step = new URLSearchParams(location.search).get('step');
    return load(
      scene,
      step !== null && /^\d+$/.test(step) ? Math.min(Number(step), scene.events.length) : undefined,
    );
  });
  const failOnce = useRef(true);
  const [actionLog, log] = useState('');
  const recorded = upstream.includes(scene);
  const advance = recorded ? stepRecording : next;
  const [link, showLink] = useState('');
  const [epoch, reset] = useState(0);
  const { events, cursor, playing, state } = player;
  useEffect(() => {
    if (!playing) return;
    const timer = setTimeout(() => set(advance), events.length > 100 ? 35 : 380);
    return () => clearTimeout(timer);
  }, [playing, cursor, events, advance]);
  function restart(s: typeof scene) {
    failOnce.current = true;
    reset((v) => v + 1);
    showLink('');
    choose(s);
    log('');
    history.replaceState(null, '', location.pathname + '#' + s.id);
    set(load(s));
  }
  const done = cursor === events.length;
  const waiting = recorded && state.pending.length > 0;
  const rewind = (n: number) =>
    recorded ? checkpoint(events, n, player.responses) : replay(events, n);
  return (
    <main className="demo">
      <header className="demo-bar">
        <strong>ACP Chat</strong>
        <span className="badge">{recorded ? '快照' : '模拟'}</span>
        <select
          aria-label="场景"
          value={scene.id}
          onChange={(e) => restart(scenarios.find((s) => s.id === e.target.value)!)}
        >
          {[mock, upstream].map((group, i) => (
            <optgroup key={i} label={i ? '上游 ACP 快照' : '本地模拟'}>
              {group.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        <output aria-label="事件进度">
          {cursor} / {events.length}
        </output>
        <button title="重置场景" aria-label="重置场景" onClick={() => restart(scene)}>
          <RotateCcw />
        </button>
        <button
          disabled={!events.length || waiting}
          aria-label={playing ? '暂停' : done ? '回放' : '播放'}
          title={playing ? '暂停' : done ? '回放' : '播放'}
          onClick={() => {
            showLink('');
            set(done ? { ...rewind(0), playing: true } : { ...player, playing: !playing });
          }}
        >
          {playing ? <Pause /> : <Play />}
        </button>
        <button
          title="下一条事件"
          aria-label="下一条事件"
          disabled={done || playing || waiting}
          onClick={() => set(advance)}
        >
          <StepForward />
        </button>
        <button
          title="加载完整历史"
          aria-label="加载完整历史"
          disabled={done}
          onClick={() => set(rewind(events.length))}
        >
          <ChevronLast />
        </button>
      </header>
      {recorded && (
        <div className="record-note">
          {waiting
            ? '已暂停，选择仅用于本地验证。'
            : actionLog
              ? '本地操作已记录。继续回放将展示原始快照。'
              : '上游快照回放，未连接模型。'}
          {actionLog && (
            <details>
              <summary>查看操作</summary>
              <pre>{actionLog}</pre>
            </details>
          )}
        </div>
      )}
      <div className="demo-viewport">
        <AcpChat
          allowImages={!recorded}
          key={epoch}
          state={state}
          onAction={(action) => {
            if (scene.id === 'retry' && action.type === 'send' && failOnce.current) {
              failOnce.current = false;
              return Promise.reject(Error('模拟发送失败'));
            }
            if (!recorded) {
              set((p) => act(p, action));
              return;
            }
            log(JSON.stringify(action, null, 2));
            if (action.type === 'permission' || action.type === 'answer')
              set((p) => dismiss(p, action));
            else if (action.type === 'cancel') set((p) => ({ ...p, playing: false }));
          }}
          onOpenLink={showLink}
        />
        {link && (
          <aside className="demo-link" role="status">
            已拦截预览链接 {link}
            <button aria-label="关闭" onClick={() => showLink('')}>
              <X />
            </button>
          </aside>
        )}
      </div>
    </main>
  );
}
createRoot(document.getElementById('root')!).render(<Playground />);
