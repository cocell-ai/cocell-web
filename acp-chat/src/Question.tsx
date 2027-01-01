import { promptLabel, sameTitle } from './labels';
import { useState } from 'react';
import type { ElicitationContentValue, EnumOption } from './types';
import type { ChatAction } from './contract';
import type { Pending } from './state';

type Field = {
  type: string;
  title?: string;
  description?: string;
  default?: ElicitationContentValue;
  enum?: string[];
  oneOf?: EnumOption[];
  items?: { enum?: string[]; anyOf?: EnumOption[] };
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
};

function FieldControl({
  name,
  field,
  required,
}: {
  name: string;
  field: Field;
  required: boolean;
}) {
  const label = promptLabel(field.title || name);
  const value = field.default;
  const multiple = field.type === 'array';
  const choices = multiple ? field.items?.anyOf : field.oneOf;
  const options = multiple ? field.items?.enum : field.enum;
  if (choices || options) {
    const values: EnumOption[] = choices ?? options!.map((v) => ({ const: v, title: v }));
    return values.map((o) => (
      <label key={o.const} className="acp-choice">
        <input
          type={multiple ? 'checkbox' : 'radio'}
          name={name}
          value={o.const}
          defaultChecked={Array.isArray(value) ? value.includes(o.const) : value === o.const}
          required={required && !multiple}
        />
        <span>
          {promptLabel(o.title)}
          {o.description && <small>{promptLabel(o.description)}</small>}
        </span>
      </label>
    ));
  }
  if (field.type === 'boolean') {
    return (
      <select aria-label={label} name={name} required={required} defaultValue={String(value ?? '')}>
        <option value="">请选择</option>
        <option value="true">是</option>
        <option value="false">否</option>
      </select>
    );
  }
  const numeric = field.type === 'integer' || field.type === 'number';
  if (!numeric && field.type !== 'string') return <span role="alert">暂不支持此字段</span>;
  if (!numeric && !field.pattern) {
    return (
      <textarea
        rows={2}
        name={name}
        aria-label={label}
        required={required}
        defaultValue={String(value ?? '')}
        minLength={field.minLength}
        maxLength={field.maxLength}
      />
    );
  }
  return (
    <input
      name={name}
      aria-label={label}
      required={required}
      defaultValue={String(value ?? '')}
      type={numeric ? 'number' : 'text'}
      min={field.minimum}
      max={field.maximum}
      step={field.type === 'integer' ? 1 : 'any'}
      minLength={field.minLength}
      maxLength={field.maxLength}
      pattern={field.pattern}
    />
  );
}

export function Question({
  item,
  act,
  heading = '向你提问',
  disabled = false,
}: {
  item: Pending;
  heading?: string;
  disabled?: boolean;
  act: (x: ChatAction) => void | Promise<void>;
}) {
  const [saving, save] = useState(false);
  const [error, fail] = useState('');
  async function respond(action: ChatAction) {
    if (disabled || saving) return;
    save(true);
    fail('');
    try {
      await act(action);
    } catch {
      save(false);
      fail('提交失败，请重试');
    }
    // Only the host can resolve this request. While pending, suppress duplicate submissions.
  }
  const feedback = error ? (
    <div role="alert">{error}</div>
  ) : saving ? (
    <small role="status">正在提交…</small>
  ) : null;
  if (item.type === 'permission') {
    const { toolCall, options } = item.request;
    const detail =
      typeof toolCall.rawInput === 'string'
        ? toolCall.rawInput
        : JSON.stringify(toolCall.rawInput, null, 2);
    return (
      <section className="acp-question">
        <small>请求授权</small>
        <strong>{toolCall.title || '工具调用'}</strong>
        {detail && <pre>{detail}</pre>}
        {toolCall.locations?.map((l, i) => (
          <div key={i}>
            {l.path}
            {l.line != null ? ' · ' + l.line : ''}
          </div>
        ))}
        {options.map((o) => (
          <button
            type="button"
            key={o.optionId}
            disabled={disabled || saving}
            onClick={() => void respond({ type: 'permission', id: item.id, optionId: o.optionId })}
          >
            {promptLabel(o.name)}
          </button>
        ))}
        {feedback}
      </section>
    );
  }
  const schema = item.schema;
  const fields = Object.entries(schema.properties || {}) as [string, Field][];
  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const content: Record<string, ElicitationContentValue> = Object.create(null);
    for (const [key, field] of fields) {
      const raw = data.get(key);
      if (field.type === 'array') {
        const values = data.getAll(key).map(String);
        if (!values.length && !schema.required?.includes(key)) continue;
        if (!field.items?.enum && !field.items?.anyOf) return fail('暂不支持此字段');
        if (!values.length && schema.required?.includes(key)) return fail('请填写必填项');
        if (values.length < (field.minItems ?? 0) || values.length > (field.maxItems ?? Infinity))
          return fail('请检查多选数量');
        content[key] = values;
      } else if (raw != null && raw !== '') {
        content[key] =
          field.type === 'boolean'
            ? raw === 'true'
            : field.type === 'number' || field.type === 'integer'
              ? Number(raw)
              : String(raw);
      } else if (schema.required?.includes(key)) return fail('请填写必填项');
    }
    void respond({ type: 'answer', id: item.id, content });
  }
  return (
    <form className="acp-question" onSubmit={submit}>
      <div className="acp-question-heading">
        <strong>{heading}</strong>
        <small>{saving ? '正在提交…' : '等待回答'}</small>
      </div>
      <div className="acp-prompt">{promptLabel(item.message)}</div>
      {fields.map(([key, field]) => {
        const required = schema.required?.includes(key) ?? false;
        const label = promptLabel(field.title || key);
        const repeated = sameTitle(label, promptLabel(item.message));
        return (
          <fieldset
            key={key}
            disabled={disabled || saving}
            aria-label={repeated ? label : undefined}
          >
            {!repeated && (
              <legend>
                {label}
                {required && ' *'}
              </legend>
            )}
            {field.description && <small>{promptLabel(field.description)}</small>}
            <FieldControl name={key} field={field} required={required} />
          </fieldset>
        );
      })}
      {error && feedback}
      <button type="submit" disabled={disabled || saving}>
        提交
      </button>
      <button
        type="button"
        disabled={disabled || saving}
        onClick={() => void respond({ type: 'answer', id: item.id, content: null })}
      >
        取消
      </button>
    </form>
  );
}
