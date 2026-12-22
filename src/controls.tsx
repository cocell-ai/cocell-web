import { imageUrlLimit } from '../shared';
import { settingLabel } from '@cocell/acp-chat';
import {
  isValidElement,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import type { SessionConfigOption } from '@agentclientprotocol/sdk/unstable';
import { ChevronDown, Copy, X } from 'lucide-react';
import 'highlight.js/styles/github.css';

export function Code({
  children,
  source,
  language,
  numbered,
  line,
}: {
  children?: ReactNode;
  source?: string;
  language?: string;
  numbered?: boolean;
  line?: number;
}) {
  const code = isValidElement<{ children?: ReactNode; className?: string }>(children)
    ? children.props
    : undefined;
  const text = source ?? String(code?.children ?? '');
  const lang = language ?? code?.className?.replace(/^language-/, '');
  const count = numbered ? text.split('\n', 30001).length : 0;
  const selected = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    selected.current?.scrollIntoView({ block: 'center' });
  }, [line, text]);
  const [html, setHtml] = useState('');
  const [label, setLabel] = useState('复制');
  useEffect(() => {
    setHtml('');
    if (!lang || text.length > 60000) return;
    let disposed = false;
    const timer = setTimeout(
      () =>
        void import('highlight.js/lib/common')
          .then(({ default: hl }) => {
            if (!disposed && hl.getLanguage(lang))
              setHtml(hl.highlight(text, { language: lang }).value);
          })
          .catch(() => {}),
      180,
    );
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [lang, text]);
  return (
    <div className="snippet">
      <div className="line">
        <small>{lang || '纯文本'}</small>
        <button
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(text);
              setLabel('已复制');
            } catch {
              setLabel('请手动复制');
            }
          }}
        >
          <Copy />
          {label}
        </button>
      </div>
      <pre className={numbered ? 'numbered' : undefined}>
        {count > 0 && count <= 30000 && (
          <span aria-hidden="true" className="gutter">
            {Array.from({ length: count }, (_, i) => i + 1).join('\n')}
          </span>
        )}
        {line && line > 0 && line <= count && (
          <span
            className="selected-line"
            aria-hidden="true"
            ref={selected}
            style={{ top: (line - 1) * 1.8 + 'em' }}
          />
        )}
        {html ? <code dangerouslySetInnerHTML={{ __html: html }} /> : <code>{text}</code>}
      </pre>
    </div>
  );
}
type SelectOption = Extract<SessionConfigOption, { type: 'select' }>;
type ChoiceLabel = (name: string, value: string) => string;

const thoughtLabels = new Map([
  ['xhigh', '极高'],
  ['max', '最大'],
  ['ultra', '超强'],
]);
const thoughtLabel = (name: string) => thoughtLabels.get(name.toLowerCase()) ?? settingLabel(name);
const modelLabel: ChoiceLabel = (name, value) =>
  value.startsWith('gpt-') && /^\d/.test(name) ? `GPT-${name}` : name;

function choicesFor(option: SelectOption) {
  return option.options.flatMap((entry) => ('options' in entry ? entry.options : [entry]));
}

function selectedName(option?: SelectOption, format: ChoiceLabel = settingLabel) {
  if (!option) return '';
  const current = choicesFor(option).find((choice) => choice.value === option.currentValue);
  return format(current?.name ?? option.currentValue, option.currentValue);
}

type SettingFieldProps = {
  option: SelectOption;
  onSelect: (value: string) => void;
};

function SelectField({
  option,
  onSelect,
  label = settingLabel(option.name),
  headline = false,
  disabled = false,
  format = settingLabel,
}: SettingFieldProps & {
  label?: string;
  headline?: boolean;
  disabled?: boolean;
  format?: ChoiceLabel;
}) {
  const choices = choicesFor(option);
  const missing = !choices.some((choice) => choice.value === option.currentValue);
  return (
    <label className={headline ? 'settings-field settings-model' : 'settings-field'}>
      {!headline && <span>{label}</span>}
      <span className="settings-select">
        {headline && (
          <span className="settings-model-value">{selectedName(option, format) || label}</span>
        )}
        <select
          aria-label={label}
          value={option.currentValue}
          disabled={disabled || !choices.length}
          onChange={(e) => onSelect(e.currentTarget.value)}
        >
          {missing && (
            <option value={option.currentValue} disabled>
              {selectedName(option, format) || '暂无可用选项'}
            </option>
          )}
          {option.options.map((entry) =>
            'options' in entry ? (
              <optgroup key={entry.group} label={settingLabel(entry.name)}>
                {entry.options.map((choice) => (
                  <option key={choice.value} value={choice.value}>
                    {format(choice.name, choice.value)}
                  </option>
                ))}
              </optgroup>
            ) : (
              <option key={entry.value} value={entry.value}>
                {format(entry.name, entry.value)}
              </option>
            ),
          )}
        </select>
        <ChevronDown aria-hidden="true" />
      </span>
    </label>
  );
}

function ThoughtLevel({ option, onSelect }: SettingFieldProps) {
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const [preview, setPreview] = useState<number>();
  const choices = choicesFor(option);
  const current = choices.findIndex((choice) => choice.value === option.currentValue);
  const showRange = choices.length > 1 && current >= 0;
  const index = preview ?? current;
  const commit = useEffectEvent((index: number) => {
    setPreview(undefined);
    const choice = choices[index];
    if (choice) onSelect(choice.value);
  });

  useEffect(() => {
    if (!showRange) return;
    const slider = input.current!;
    // The native change event fires when the drag is committed.
    const onChange = () => commit(slider.valueAsNumber);
    slider.addEventListener('change', onChange);
    return () => slider.removeEventListener('change', onChange);
  }, [showRange]);

  if (!showRange) {
    return (
      <SelectField option={option} onSelect={onSelect} label="思考强度" format={thoughtLabel} />
    );
  }
  const name = thoughtLabel(choices[index]?.name ?? '');
  return (
    <div className="settings-effort">
      <div className="settings-effort-heading">
        <label className="settings-field" htmlFor={id}>
          思考强度
        </label>
        <span aria-hidden="true">{name}</span>
      </div>
      <div className="settings-scale" style={{ '--steps': choices.length } as CSSProperties}>
        <input
          id={id}
          ref={input}
          type="range"
          min={0}
          max={choices.length - 1}
          value={index}
          aria-valuetext={name}
          onChange={(e) => setPreview(e.currentTarget.valueAsNumber)}
          onBlur={() => setPreview(undefined)}
          onPointerCancel={() => setPreview(undefined)}
        />
        <div className="settings-ticks" aria-hidden="true">
          {choices.map((choice, i) => (
            <span key={choice.value} className={index === i ? 'current' : undefined}>
              {thoughtLabel(choice.name)}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

export function Settings({
  load,
  disabled,
  onBusyChange,
  eager = true,
}: {
  load: (configId?: string, value?: string) => Promise<SessionConfigOption[]>;
  disabled: boolean;
  onBusyChange?: (busy: boolean) => void;
  eager?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const pending = useRef(false);
  const id = useId();
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState<SelectOption[]>([]);
  const [busy, setBusy] = useState<'read' | 'write'>();
  const [error, setError] = useState('');
  const model =
    options.find((o) => o.category === 'model') ?? options.find((o) => o.id === 'model');
  const effort =
    options.find((o) => o.category === 'thought_level') ??
    options.find((o) => o.id === 'reasoning_effort');
  const other = options.filter((o) => o !== model && o !== effort);
  const modelName = selectedName(model, modelLabel);
  const effortName = selectedName(effort, thoughtLabel);

  async function update(option?: SelectOption, value?: string) {
    if (pending.current || (option && (disabled || option.currentValue === value))) return;
    pending.current = true;
    setBusy(option ? 'write' : 'read');
    setError('');
    if (option) onBusyChange?.(true);
    try {
      setOptions((await load(option?.id, value)).filter((o) => o.type === 'select'));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      pending.current = false;
      setBusy(undefined);
      if (option) onBusyChange?.(false);
    }
  }

  const refresh = useEffectEvent(() => void update());
  useEffect(() => {
    if (eager) refresh();
  }, [eager]);

  function position() {
    const panel = dialog.current;
    const button = trigger.current;
    if (!panel || !button) return;
    const { top, right, bottom } = button.getBoundingClientRect();
    const spaceAbove = top - 20;
    const { clientHeight, clientWidth } = document.documentElement;
    const spaceBelow = clientHeight - bottom - 20;
    const below = spaceAbove < 240 && spaceBelow > spaceAbove;
    panel.style.setProperty('--settings-right', `${Math.max(12, clientWidth - right)}px`);
    panel.style.setProperty('--settings-top', below ? `${bottom + 8}px` : 'auto');
    panel.style.setProperty('--settings-bottom', below ? 'auto' : `${clientHeight - top + 8}px`);
    panel.style.setProperty('--settings-space', `${below ? spaceBelow : spaceAbove}px`);
  }

  useEffect(() => {
    if (!open) return;
    window.addEventListener('resize', position);
    const compose = trigger.current?.closest('.compose');
    const observer = new ResizeObserver(position);
    if (compose) observer.observe(compose);
    return () => {
      window.removeEventListener('resize', position);
      observer.disconnect();
    };
  }, [open]);

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="model-picker"
        title={[modelName, effortName].filter(Boolean).join(' · ') || '会话设置'}
        aria-label="会话设置"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => {
          position();
          dialog.current?.showModal();
          setOpen(true);
          void update();
        }}
      >
        <span className="model-picker-name">{modelName || '模型设置'}</span>
        {effortName && <span className="model-picker-effort">{effortName}</span>}
        <ChevronDown aria-hidden="true" />
      </button>
      <dialog
        id={id}
        className="composer-settings"
        aria-label="会话设置"
        ref={dialog}
        onClose={() => {
          setOpen(false);
          trigger.current?.focus({ preventScroll: true });
        }}
        onClick={(e) => {
          if (e.target === e.currentTarget) dialog.current?.close();
        }}
      >
        {open && (
          <div className="composer-settings-content">
            <div className="composer-settings-heading">
              {model ? (
                <SelectField
                  option={model}
                  label="模型"
                  headline
                  disabled={disabled || !!busy}
                  format={modelLabel}
                  onSelect={(value) => void update(model, value)}
                />
              ) : (
                <h2>会话设置</h2>
              )}
              <button
                type="button"
                className="icon"
                aria-label="关闭设置"
                autoFocus
                onClick={() => dialog.current?.close()}
              >
                <X />
              </button>
            </div>
            <fieldset disabled={disabled || !!busy}>
              {effort && (
                <ThoughtLevel
                  key={effort.id}
                  option={effort}
                  onSelect={(value) => void update(effort, value)}
                />
              )}
              {!!other.length && (
                <details className="settings-more">
                  <summary>
                    高级设置 <ChevronDown aria-hidden="true" />
                  </summary>
                  {other.map((option) => (
                    <SelectField
                      key={option.id}
                      option={option}
                      onSelect={(value) => void update(option, value)}
                    />
                  ))}
                </details>
              )}
            </fieldset>
            {error ? (
              <div role="alert">{error}</div>
            ) : busy ? (
              <small role="status">{busy === 'write' ? '正在保存设置…' : '正在读取设置…'}</small>
            ) : !options.length ? (
              <small>当前 Agent 没有可调整的选项</small>
            ) : (
              disabled && <small>生成结束后可调整</small>
            )}
          </div>
        )}
      </dialog>
    </>
  );
}
export async function picture(file: Blob) {
  if (!file.type.startsWith('image/') || file.size > 20 * 1024 * 1024)
    throw Error('请选择 20 MB 以内的图片');
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const url = canvas.toDataURL('image/jpeg', 0.82);
  if (url.length > imageUrlLimit) throw Error('图片过大，请裁剪后发送');
  return url;
}
