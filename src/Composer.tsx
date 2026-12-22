import { ComposerMenu, Suggestions, useSkills } from './ComposerMenu';
import { ImageDrafts, useAttachments } from './ComposerImage';
import { Settings } from './controls';
import { X, ListPlus, FileText, Sparkles } from 'lucide-react';

import { ArrowUp, LoaderCircle, Square } from 'lucide-react';
import { useState, useEffect, useRef, useLayoutEffect } from 'react';
import type { SessionConfigOption } from '@agentclientprotocol/sdk/unstable';
import { api } from './api';
import type { Entry, State } from '../shared';
import { deviceOf } from './AgentPicker';
type Scope = Pick<Entry, 'target' | 'agent'>;
type Options = SessionConfigOption[];
type Load = (id?: string, value?: string) => Promise<Options>;
type Initial = { configId: string; value: string };
type Props = {
  entry: Scope & { id?: string };
  state: State;
  drawer: boolean;
  status: string;
  onChange?: () => void;
  bottom?: () => void;
  loadDraft?: Load;
  initial?: () => Initial[];
  created?: (entry: Entry) => void;
};
export function Composer({
  entry,
  state,
  drawer,
  status,
  bottom,
  onChange,
  initial,
  loadDraft,
  created,
}: Props) {
  const { id } = entry;
  const [error, setError] = useState('');
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const settings: Load = async (configId, value) => {
    const options = loadDraft
      ? await loadDraft(configId, value)
      : await api<Options>('options', { id, configId, value });
    if (configId) remember(entry, options, configId);
    return options;
  };
  const draftKey = 'cocell.draft.' + (id || entry.target + '/' + entry.agent);
  const [draft, setDraft] = useState(() => {
    try {
      return localStorage.getItem(draftKey) || '';
    } catch {
      return '';
    }
  });
  useEffect(() => {
    try {
      if (draft) localStorage.setItem(draftKey, draft);
      else localStorage.removeItem(draftKey);
    } catch {}
  }, [draftKey, draft]);
  const [sending, setSending] = useState(false);
  const [changing, setChanging] = useState(false);
  const attachments = useAttachments(!!state.image, !!state.embeddedContext, drawer, sending);
  const { images, file, reading, notice, area, clear, removeAt, removeFile } = attachments;
  const picker = useSkills(entry, state.skillsVersion, area, draft, setDraft);
  const text = [...picker.selected, draft.trim()].filter(Boolean).join(' ');
  const hasAttachment = !!(images.length || file);
  const cannotSend =
    (!text && !hasAttachment) ||
    (!!images.length && !state.image) ||
    (!!file && !state.embeddedContext) ||
    sending ||
    reading ||
    changing ||
    !!status ||
    !!(state.busy && (hasAttachment || (state.queued && !state.steerTurn)));
  useLayoutEffect(() => {
    const el = area.current;
    if (!el || CSS.supports('field-sizing', 'content')) return;
    el.style.height = 'auto';
    el.style.height = el.scrollHeight + 'px';
  }, [area, draft]);
  async function send(afterTurn = false) {
    if (cannotSend || (afterTurn && state.queued)) return;
    setSending(true);
    setError('');
    try {
      if (!id) {
        const source = location.hash;
        const result = await api<Entry>('new', {
          target: entry.target,
          agent: entry.agent,
          text,
          images: images.length ? images : undefined,
          file,
          configOptions: initial?.(),
        });
        try {
          if (localStorage.getItem(draftKey) === draft) localStorage.removeItem(draftKey);
        } catch {}
        if (mounted.current && source === location.hash) created?.(result);
      } else if (state.busy && state.steerTurn && !afterTurn) {
        await api('steer', { id, text, turn: state.steerTurn });
      } else if (state.busy) {
        await api('queue', { id, text });
      } else {
        await api('send', { id, text, images: images.length ? images : undefined, file });
      }
      clear();
      removeFile();
      picker.select([]);
      picker.close();
      setDraft((value) => (value === draft ? '' : value));
      bottom?.();
      onChange?.();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(false);
    }
  }
  return (
    <>
      {' '}
      {error && <div role="alert">{error}</div>}
      {state.queued && (
        <div className="line attachment">
          <small className="grow">待发送 · {state.queued}</small>
          <button
            className="icon"
            aria-label="撤销排队"
            onClick={() =>
              api('queue', { id })
                .then(() => setDraft((v) => [v, state.queued].filter(Boolean).join('\n')))
                .catch((e) => setError(e.message))
            }
          >
            <X />
          </button>
        </div>
      )}
      <div
        className="compose"
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('Files')) e.preventDefault();
        }}
        onDrop={attachments.drop}
      >
        <Suggestions picker={picker} />
        {(picker.selected.length > 0 || file) && (
          <div className="draft-chips">
            {picker.selected.map((name) => (
              <button
                key={name}
                disabled={sending}
                aria-label={'移除 ' + name}
                onClick={() => picker.select((prev) => prev.filter((n) => n !== name))}
              >
                <Sparkles />
                <span>{name.slice(1)}</span>
                <X />
              </button>
            ))}
            {file && (
              <button disabled={sending} aria-label="移除文件" onClick={removeFile}>
                <FileText />
                <span>{file.name}</span>
                <X />
              </button>
            )}
          </div>
        )}
        {images.length > 0 && (
          <ImageDrafts images={images} removeAt={removeAt} sending={sending} />
        )}
        {reading && (
          <div className="image-note" role="status">
            正在读取附件…
          </div>
        )}
        {notice && (
          <div className="image-note" role="alert">
            {notice}
          </div>
        )}
        {hasAttachment && state.busy && <div className="image-note">本轮结束后可发送附件</div>}
        <textarea
          ref={area}
          rows={1}
          readOnly={!id && sending}
          value={draft}
          placeholder={
            state.steerTurn ? '输入消息插入当前轮次…' : state.busy ? '输入下一条消息…' :
              images.length ? '说说你想了解什么…' : '描述任务或提出问题…'
          }
          aria-label="消息"
          onChange={(e) => picker.change(e.target)}
          onBlur={() => picker.setToken(undefined)}
          onClick={() => picker.setToken(undefined)}
          onKeyDown={(e) => {
            if (picker.key(e)) return;
            if (
              e.key === 'Enter' &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing &&
              matchMedia('(pointer:fine)').matches
            ) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <div className="toolbar">
          <ComposerMenu
            picker={picker}
            attachments={attachments}
            images={!!state.image}
            files={!!state.embeddedContext}
            disabled={sending || reading || !!status}
          />
          <div className="grow" />
          {!status && (id || loadDraft) && (
            <Settings disabled={state.busy || sending} onBusyChange={setChanging} load={settings} eager={!id} />
          )}
          {state.busy && text && !state.queued && (
            <button
              className="icon"
              disabled={cannotSend}
              aria-label="排队发送"
              title="本轮完成后发送"
              onClick={() => void send(true)}
            >
              <ListPlus />
            </button>
          )}
          {state.steerTurn && text && (
            <button className="icon primary" aria-label="插入当前轮次" title="插入当前轮次"
              disabled={cannotSend} onClick={() => void send()}>
              <ArrowUp />
            </button>
          )}
          {state.busy ? (
            <button
              className="icon stop"
              aria-label="停止生成"
              onClick={() => api('cancel', { id }).catch((e) => setError(e.message))}
            >
              <Square size={15} fill="currentColor" />
            </button>
          ) : (
            <button className="icon primary" aria-label="发送" disabled={cannotSend} onClick={() => void send()}>
              {!id && sending ? <LoaderCircle className="spin" /> : <ArrowUp />}
            </button>
          )}
        </div>
      </div>
    </>
  );
}

function preferenceKey(scope: Scope) {
  return 'cocell.model.' + deviceOf(scope.target) + '/' + scope.agent;
}
function preference(o: SessionConfigOption) {
  if (o.category === 'model' || o.id === 'model') return 'model';
  if (o.category === 'thought_level' || o.id === 'reasoning_effort') return 'effort';
}
function preferences(scope: Scope): { model?: string; effort?: string } {
  try {
    const data = JSON.parse(localStorage.getItem(preferenceKey(scope)) || '{}');
    return { model: data.model, effort: data.effort };
  } catch {
    return {};
  }
}
function remember(scope: Scope, options: Options, configId: string) {
  const option = options.find((o) => o.id === configId);
  if (!option || option.type !== 'select') return;
  const key = preference(option);
  if (!key) return;
  try {
    localStorage.setItem(
      preferenceKey(scope),
      JSON.stringify({ ...preferences(scope), [key]: option.currentValue }),
    );
  } catch {}
}

type DraftInfo = { image?: boolean; embeddedContext?: boolean; options: Options };
export function FirstMessage({
  target,
  agent,
  drawer,
  created,
}: Scope & { drawer: boolean; created: (entry: Entry) => void }) {
  const [info, setInfo] = useState<DraftInfo>();
  const [warning, warn] = useState('');
  const selected = useRef(new Map<string, string>());
  useEffect(() => {
    const controller = new AbortController();
    void api<DraftInfo>(
      'draft',
      { target, agent },
      AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
    )
      .then((info) => {
        if (controller.signal.aborted) return;
        const values = preferences({ target, agent });
        for (const o of info.options) {
          const key = preference(o);
          const value = key && values[key];
          if (o.type !== 'select' || !value) continue;
          const valid = o.options.some((group) =>
            ('options' in group ? group.options : [group]).some((v) => v.value === value),
          );
          if (valid) selected.current.set(o.id, value);
          else warn('上次选择的模型或思考强度不可用，将使用可用默认值。');
        }
        setInfo(info);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        warn('无法预读设置，发送时使用 Agent 默认值。');
        setInfo({ options: [] });
      });
    return () => controller.abort();
  }, [target, agent]);

  const load: Load = async (id, value) => {
    if (id && value !== undefined) selected.current.set(id, value);
    return (info?.options ?? []).map((o) =>
      o.type === 'select'
        ? { ...o, currentValue: selected.current.get(o.id) ?? o.currentValue }
        : o,
    );
  };
  function initial() {
    const entries = [...selected.current].map(([configId, value]) => ({ configId, value }));
    const model = info?.options.find((o) => preference(o) === 'model');
    return entries.sort(
      (a, b) => Number(b.configId === model?.id) - Number(a.configId === model?.id),
    );
  }
  return (
    <div className="first-message">
      {!info && <small role="status">正在读取对话设置…</small>}
      {warning && <small>{warning}</small>}
      <Composer
        entry={{ target, agent }}
        drawer={drawer}
        status={info ? '' : '正在读取设置'}
        state={{
          busy: false,
          questions: [],
          image: info?.image,
          embeddedContext: info?.embeddedContext,
        }}
        created={created}
        initial={initial}
        loadDraft={info?.options.length ? load : undefined}
      />
    </div>
  );
}
