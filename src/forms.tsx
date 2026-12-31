import { useState } from 'react';
import { Question, type Pending } from '@cocell/acp-chat';

type Field = {
  type?: string;
  title?: string;
  description?: string;
  format?: string;
  enum?: string[];
  oneOf?: { const: string; title: string; description?: string }[];
  items?: { enum?: string[]; anyOf?: { const: string; title: string; description?: string }[] };
  'x-sensitive'?: boolean;
  'x-other'?: boolean;
};

function SpecialQuestion({ q, reply, disabled }: {
  q: Extract<Pending, { type: 'question' }>;
  disabled: boolean;
  reply: (answer: object) => Promise<void>;
}) {
  const [other, setOther] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const fields = Object.entries(q.schema.properties ?? {}) as [string, Field][];
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const content: Record<string, string | string[] | number | boolean> = {};
    for (const [name, field] of fields) {
      const selected = form.getAll(name).map(String).filter((value) => value !== '__cocell_other__');
      const custom = other[name] ? String(form.get(name + ':other') ?? '').trim() : '';
      const values = [...selected, ...(custom ? [custom] : [])];
      if (q.schema.required?.includes(name) && (!values.some(value => value.trim()) || (other[name] && !custom))) {
        setError('请填写必填项');
        return;
      }
      if (!values.length) continue;
      content[name] = field.type === 'array' ? values :
        field.type === 'boolean' ? values[0] === 'true' :
          field.type === 'number' || field.type === 'integer' ? Number(values[0]) : values[0];
    }
    setSaving(true);
    try { await reply({ content }); }
    catch { setError('提交失败，请重试'); setSaving(false); }
  }
  async function cancel() {
    setSaving(true);
    try { await reply({ decline: true }); }
    catch { setError('提交失败，请重试'); setSaving(false); }
  }
  return (
    <form className="acp-question" onSubmit={submit}>
      <strong>CoCell 想问你</strong>
      <div className="acp-prompt">{q.message}</div>
      {fields.map(([name, field]) => {
        const multiple = field.type === 'array';
        const choices = multiple ? field.items?.anyOf ?? field.items?.enum?.map((value) => ({ const: value, title: value, description: undefined }))
          : field.oneOf ?? field.enum?.map((value) => ({ const: value, title: value, description: undefined }));
        return (
          <fieldset key={name} disabled={disabled || saving}>
            <legend>{field.title || name}{q.schema.required?.includes(name) ? ' *' : ''}</legend>
            {field.description && <small>{field.description}</small>}
            {choices?.map((option) => (
              <label key={option.const} className="acp-choice">
                <input type={multiple ? 'checkbox' : 'radio'} name={name} value={option.const}
                  onChange={() => { if (!multiple) setOther({ ...other, [name]: false }); }} />
                <span>{option.title}{option.description && <small>{option.description}</small>}</span>
              </label>
            ))}
            {field['x-other'] && choices && (
              <label className="acp-choice">
                <input type={multiple ? 'checkbox' : 'radio'} name={name} value="__cocell_other__"
                  onChange={(event) => setOther({ ...other, [name]: event.target.checked })} />
                <span>其他</span>
              </label>
            )}
            {(!choices || other[name]) && (field.type === 'boolean' ?
              <select name={name} aria-label={field.title || name} defaultValue="">
                <option value="">请选择</option><option value="true">是</option><option value="false">否</option>
              </select> :
              <input name={choices ? name + ':other' : name} aria-label={field.title || name}
                type={field['x-sensitive'] || field.format === 'password' ? 'password'
                  : field.type === 'number' || field.type === 'integer' ? 'number' : 'text'}
                step={field.type === 'integer' ? 1 : 'any'}
                autoComplete={field['x-sensitive'] || field.format === 'password' ? 'off' : undefined} />)}
          </fieldset>
        );
      })}
      {error && <div role="alert">{error}</div>}
      <button type="submit" disabled={disabled || saving}>提交</button>
      <button type="button" disabled={disabled || saving} onClick={() => void cancel()}>取消</button>
    </form>
  );
}

export function Ask({ q, reply, disabled }: {
  q: Pending;
  disabled: boolean;
  reply: (answer: object) => Promise<void>;
}) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  if (q.type === 'question' && q.externalUrl) {
    async function respond(confirm: boolean) {
      setSubmitting(true);
      try { await reply(confirm ? { content: { confirmed: true } } : { decline: true }); }
      catch { setError('提交失败，请重试'); setSubmitting(false); }
    }
    return <div className="acp-question">
      <strong>{q.message}</strong>
      <p><a href={q.externalUrl} onClick={event => event.stopPropagation()} target="_blank" rel="noopener noreferrer">
        打开 {new URL(q.externalUrl).host} 完成验证
      </a></p>
      <button disabled={disabled || submitting} onClick={() => void respond(true)}>我已完成</button>
      <button disabled={disabled || submitting} onClick={() => void respond(false)}>拒绝</button>
      {error && <small role="alert">{error}</small>}
    </div>;
  }
  if (q.type === 'question' && Object.values(q.schema.properties ?? {}).some((value) => {
    const field = value as Field;
    return field['x-sensitive'] || field['x-other'] || field.format === 'password';
  })) return <SpecialQuestion q={q} reply={reply} disabled={disabled} />;
  return (
    <Question heading="CoCell 想问你" disabled={disabled} item={q} act={async (action) => {
      if (action.type === 'answer')
        await reply(action.content === null ? { decline: true } : { content: action.content });
      else if (action.type === 'permission') await reply({ option: action.optionId });
    }} />
  );
}
