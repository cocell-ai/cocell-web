import { ComposerMenu, Suggestions, useSkills } from './ComposerMenu';
import { ImageDrafts, useAttachments } from './ComposerImage';
import { Settings } from './controls';
import { X, ListPlus, FileText, Sparkles } from 'lucide-react';

import { ArrowUp, LoaderCircle, Square } from 'lucide-react';
import { useState, useEffect, useRef, useLayoutEffect } from 'react';
import type { SessionConfigOption } from '@cocell/acp-chat';
import { api, ApiError } from './api';
import { modelSettings, speedSetting, type ModelChoice, type Entry, type ModelPreferences, type State } from '../shared';
import { deviceOf } from './AgentPicker';
type Scope = Pick<Entry, 'target' | 'agent'>;
type Options = SessionConfigOption[];
type Load = (id?: string, value?: string) => Promise<Options>;
type Props = {
  entry: Scope & { id?: string };
  state: State;
  drawer: boolean;
  status: string;
  onChange?: () => void;
  bottom?: () => void;
  created?: (entry: Entry) => void;
};
export function Composer({
  entry,
  state,
  drawer,
  status,
  bottom,
  onChange,
  created,
}: Props) {
  const { id } = entry;
  const [error, setError] = useState('');
  const [model, setModel] = useState<string>();
  const draftSettings = useRef(new Map<string, string>());
  const draftModels = useRef<Options>([]);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const settings: Load = async (configId, value) => {
    if (!id) {
      if (!configId) {
        const { models } = await api<DraftInfo>('draft', {
          target: entry.target, agent: entry.agent, modelOptions: true,
        });
        draftModels.current = models ?? [];
      }
      const option = draftModels.current.find((o) => o.id === 'model');
      if (option?.type !== 'select') return draftModels.current;
      const choices = option.options.flatMap((choice) => 'options' in choice ? choice.options : [choice]);
      const saved = preferences(entry);
      const chosen = configId === 'model' ? value : model ?? saved.model;
      const current = choices.find((choice) => choice.value === chosen)?.value ?? option.currentValue;
      const initial = draftModels.current.find((o) => o.id === 'reasoning_effort');
      const initialEffort = initial?.type === 'select' ? initial.currentValue : undefined;
      const effort = configId === 'reasoning_effort' ? value :
        draftSettings.current.get('reasoning_effort') ?? saved.effort ?? initialEffort;
      const settings = modelSettings(choices, current, effort);
      if (configId === 'model') {
        setModel(current);
        draftSettings.current.delete('reasoning_effort');
      }
      if (configId === 'reasoning_effort') remember(entry, settings, configId);
      if (configId && value && configId !== 'model')
        draftSettings.current.set(configId, value);
      const selected = choices.find((choice) => choice.value === current) as ModelChoice | undefined;
      for (const extra of draftModels.current) {
        if (extra.type !== 'select' || ['model', 'reasoning_effort'].includes(extra.id)) continue;
        if (extra.id === 'fast_mode' && !selected?.fast) {
          draftSettings.current.delete(extra.id);
          continue;
        }
        const options = extra.options.filter((item) => 'options' in item || item.value !== 'auto' || selected?.autoMode);
        const requested = draftSettings.current.get(extra.id);
        if (requested && !options.some((item) => 'value' in item && item.value === requested))
          draftSettings.current.delete(extra.id);
        settings.push({ ...extra, options, currentValue: draftSettings.current.get(extra.id) ?? extra.currentValue });
      }
      if (selected?.fast && !settings.some((item) => item.id === 'fast_mode'))
        settings.push(speedSetting(draftSettings.current.get('fast_mode') === 'on'));
      return settings;
    }
    const options = await api<Options>('options', { id, configId, value });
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
  const queue = state.busy && !state.steering;
  const sendLabel = queue ? '排队发送' : state.busy ? '插队发送' : '发送';
  const cannotSend =
    (!text && !hasAttachment) ||
    (!!images.length && !state.image) ||
    (!!file && !state.embeddedContext) ||
    sending ||
    reading ||
    changing ||
    !!status ||
    !!(state.busy && (hasAttachment || state.queued));
  useLayoutEffect(() => {
    const el = area.current;
    if (!el || CSS.supports('field-sizing', 'content')) return;
    el.style.height = 'auto';
    el.style.height = el.scrollHeight + 'px';
  }, [area, draft]);
  // On mobile, blurring the textarea can move the target before pointerup.
  function keepInputFocus(event: React.PointerEvent<HTMLElement>) {
    if (document.activeElement === area.current) event.preventDefault();
  }
  type Attempt = {requestId?:string; action:string; payload:object; draft:string; text:string; images:string[]; file:typeof file; at:number};
  const [retry,setRetry]=useState<Attempt>();
  const pendingRetry=retry && retry.draft===draft && retry.text===text && retry.images===images && retry.file===file ? retry : undefined;
  useEffect(()=>{if(retry && !pendingRetry)setRetry(undefined)},[retry,pendingRetry]);
  async function send(enqueue = queue, previous = pendingRetry) {
    if (cannotSend) return;
    setSending(true);
    setError('');
    const source = location.hash;
    const payload = !id ? {
      target: entry.target, agent: entry.agent, text, images:images.length?images:undefined,file,model,
      preferences:preferences(entry),
      configOptions:Array.from(draftSettings.current,([configId,value])=>({configId,value})),
    } : enqueue ? {id,text} : {id,text,images:images.length?images:undefined,file};
    const requestId = globalThis.crypto?.randomUUID?.();
    const attempt = previous ?? {requestId,action:!id?'new':enqueue?'queue':'send',
      payload,draft,text,images,file,at:Date.now()};
    try {
      if (previous && Date.now()-previous.at>540000) {
        setRetry(undefined);
        setError('重试已过期，请核对历史后再发送');
        return;
      }
      const result=await api<Entry>(attempt.action,{...attempt.payload,requestId:attempt.requestId},
        AbortSignal.timeout(hasAttachment?180000:45000));
      setRetry(undefined);
      if (!id) {
        try {
          if (localStorage.getItem(draftKey) === draft) localStorage.removeItem(draftKey);
        } catch {}
        if (mounted.current && source === location.hash) created?.(result);
      }
      clear();
      removeFile();
      picker.select([]);
      picker.close();
      setDraft((value) => (value === draft ? '' : value));
      bottom?.();
      onChange?.();
    } catch (e) {
      const uncertain = !(e instanceof ApiError) || e.status>=500;
      setRetry(uncertain && attempt.requestId?attempt:undefined);
      setError(uncertain?'未收到发送确认，消息可能已送达。请先核对对话。':(e as Error).message);
    } finally {
      setSending(false);
    }
  }
  return (
    <>
      {' '}
      {sending && <small role="status">{hasAttachment?'正在上传附件并发送…':'正在发送…'}</small>}
      {error && <div role="alert">{error} {pendingRetry && <button disabled={cannotSend} onPointerDown={keepInputFocus} onClick={()=>void send(queue,pendingRetry)}>重试发送</button>}</div>}
      {state.queued && (
        <div className="line attachment">
          <small className="grow">待发送 · {state.queued}</small>
          <button
            className="icon"
            aria-label="撤销排队"
            onPointerDown={keepInputFocus}
            onClick={() =>
              api('queue', { id, expected: state.queued })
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
          <>
            <ImageDrafts images={images} removeAt={removeAt} sending={sending || reading} />
            {attachments.canChoose && <label className="image-note image-original" onPointerDown={keepInputFocus}>
              <input type="checkbox" checked={attachments.original} disabled={sending||reading}
                onChange={e=>void attachments.choose(e.target.checked)} /> 原图
              <small> · {Math.ceil(images.reduce((n,img)=>n+img.length,0)/1024)} KB 待发送</small>
            </label>}
          </>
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
            state.busy ? (queue ? '输入下一条消息…' : '追加到当前轮…') :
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
          {!status && (
            <Settings disabled={state.busy || sending} onBusyChange={setChanging} load={settings} />
          )}
          {state.busy && state.steering && text && !state.queued && (
            <button
              type="button"
              className="icon"
              disabled={cannotSend}
              aria-label="排队发送"
              title="本轮完成后发送"
              onPointerDown={keepInputFocus}
              onClick={() => void send(true)}
            >
              <ListPlus />
            </button>
          )}
          {(!state.busy || (text && !state.queued)) && (
            <button
              type="button"
              className={queue ? 'icon' : 'icon primary'}
              disabled={cannotSend}
              aria-label={sendLabel}
              title={queue ? '本轮完成后发送' : state.busy ? '优先交给 Agent 处理' : undefined}
              onPointerDown={keepInputFocus}
              onClick={() => void send()}
            >
              {sending ? <LoaderCircle className="spin" /> : queue ? <ListPlus /> : <ArrowUp />}
            </button>
          )}
          {state.busy && (
            <button
              className="icon stop"
              aria-label="停止生成"
              onPointerDown={keepInputFocus}
              onClick={() => api('cancel', { id }).catch((e) => setError(e.message))}
            >
              <Square size={15} fill="currentColor" />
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
function preferences(scope: Scope): ModelPreferences {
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

type DraftInfo = { image?: boolean; embeddedContext?: boolean; models?: Options };
export function FirstMessage({
  target,
  agent,
  drawer,
  created,
}: Scope & { drawer: boolean; created: (entry: Entry) => void }) {
  const [info, setInfo] = useState<DraftInfo>();
  const [warning, warn] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void api<DraftInfo>(
      'draft',
      { target, agent },
      AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
    )
      .then((info) => {
        if (controller.signal.aborted) return;
        setInfo(info);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        warn('无法读取 Agent 能力，请重试连接。');
        setInfo({});
      });
    return () => controller.abort();
  }, [target, agent]);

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
      />
    </div>
  );
}
