import { settingLabel } from './labels';
import { readImage, type Attachment } from './images';
import { useState, useRef } from 'react';
import { ArrowUp, Square, ChevronDown, ImagePlus, X } from 'lucide-react';
import type { SessionConfigOption } from './types';
import type { ChatAction } from './contract';
function current(o?: SessionConfigOption) {
  if (!o || o.type !== 'select') return '';
  for (const option of o.options) {
    const values = 'options' in option ? option.options : [option];
    const match = values.find((x) => x.value === o.currentValue);
    if (match) return match.name;
  }
  return o.currentValue;
}
export function Composer({
  busy,
  options,
  onAction,
  usage,
  allowImages,
}: {
  allowImages: boolean;
  busy: boolean;
  options: SessionConfigOption[];
  onAction: (action: ChatAction) => void | Promise<void>;
  usage?: { used: number; size: number };
}) {
  const [draft, setDraft] = useState('');
  const [settings, showSettings] = useState(false);

  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [error, fail] = useState('');
  const [saving, save] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  async function attach(files: FileList) {
    if (!allowImages || saving || !files.length) return;
    save(true);
    fail('');
    try {
      const batch = Array.from(files);
      if (attachments.length + batch.length > 4) throw Error('每条消息最多添加 4 张图片');
      const images = await Promise.all(batch.map(readImage));
      setAttachments((prev) => [...prev, ...images]);
    } catch (e) {
      fail((e as Error).message);
    } finally {
      save(false);
    }
  }
  const canSend = !busy && !saving && (draft.trim() || attachments.length);
  async function dispatch(action: ChatAction) {
    if (saving) return;
    save(true);
    fail('');
    try {
      await onAction(action);
      if (action.type === 'send') {
        setDraft('');
        setAttachments([]);
      }
    } catch {
      fail('操作未完成，请重试');
    } finally {
      save(false);
    }
  }
  function send() {
    if (!canSend) return;
    void dispatch({
      type: 'send',
      prompt: draft.trim() ? [...attachments, { type: 'text', text: draft.trim() }] : attachments,
    });
  }
  const model = current(options.find((o) => o.category === 'model'));
  const effort = current(options.find((o) => o.category === 'thought_level'));
  return (
    <>
      {error && (
        <div className="acp-notice" role="alert">
          {error}
        </div>
      )}
      <div
        className="acp-box"
        onDragOver={(e) => {
          if (allowImages) e.preventDefault();
        }}
        onDrop={(e) => {
          if (allowImages) {
            e.preventDefault();
            void attach(e.dataTransfer.files);
          }
        }}
      >
        {attachments.length > 0 && (
          <div className="acp-attachments">
            {attachments.map((file, i) => (
              <button
                type="button"
                key={i}
                aria-label={'删除图片 ' + (i + 1)}
                disabled={saving}
                onClick={() => setAttachments(attachments.filter((_, n) => i !== n))}
              >
                <img alt="待发送" src={'data:' + file.mimeType + ';base64,' + file.data} />
                <X />
              </button>
            ))}
          </div>
        )}

        <textarea
          rows={1}
          readOnly={saving}
          onPaste={(e) => {
            if (allowImages && e.clipboardData.files.length) {
              e.preventDefault();
              void attach(e.clipboardData.files);
            }
          }}
          aria-label="消息"
          value={draft}
          placeholder="发送消息…"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (
              e.key === 'Enter' &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing &&
              matchMedia('(pointer:fine)').matches
            ) {
              e.preventDefault();
              send();
            }
          }}
        />
        <div className="acp-toolbar">
          {allowImages && (
            <>
              <input
                hidden
                ref={picker}
                type="file"
                multiple
                accept="image/png,image/jpeg,image/webp,image/gif"
                onChange={(e) => {
                  if (e.target.files) void attach(e.target.files);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                aria-label="添加图片"
                disabled={saving}
                onClick={() => picker.current?.click()}
              >
                <ImagePlus />
              </button>
            </>
          )}
          <span className="acp-spacer" />
          {options.length > 0 && (
            <div className="acp-settings">
              <button
                type="button"
                aria-label="会话设置"
                aria-expanded={settings}
                onClick={() => showSettings(!settings)}
              >
                {model || '会话设置'} {settingLabel(effort)} <ChevronDown />
              </button>
              {settings && (
                <div className="acp-settings-panel">
                  {options
                    .filter((o) => o.type === 'select')
                    .map(
                      (o) =>
                        o.type === 'select' && (
                          <label key={o.id}>
                            {settingLabel(o.name)}
                            <select
                              value={o.currentValue}
                              disabled={busy || saving}
                              onChange={(e) =>
                                void dispatch({
                                  type: 'configure',
                                  configId: o.id,
                                  value: e.target.value,
                                })
                              }
                            >
                              {o.options.map((v) =>
                                'options' in v ? (
                                  <optgroup key={v.group} label={settingLabel(v.name)}>
                                    {v.options.map((x) => (
                                      <option key={x.value} value={x.value}>
                                        {settingLabel(x.name)}
                                      </option>
                                    ))}
                                  </optgroup>
                                ) : (
                                  <option key={v.value} value={v.value}>
                                    {settingLabel(v.name)}
                                  </option>
                                ),
                              )}
                            </select>
                          </label>
                        ),
                    )}
                </div>
              )}
            </div>
          )}
          {busy ? (
            <button
              className="acp-send"
              aria-label="停止生成"
              type="button"
              disabled={saving}
              onClick={() => void dispatch({ type: 'cancel' })}
            >
              <Square />
            </button>
          ) : (
            <button
              className="acp-send"
              aria-label="发送"
              disabled={!canSend}
              type="button"
              onClick={send}
            >
              <ArrowUp />
            </button>
          )}
        </div>
      </div>
      {usage && usage.size > 0 && (
        <div className="acp-usage">上下文已用 {Math.round((usage.used / usage.size) * 100)}%</div>
      )}
    </>
  );
}
