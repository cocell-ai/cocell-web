import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, ApiError } from './api.ts';
import './async-question.css';

import type { AsyncPrompt as Item } from '../shared';

type Props = {
  id: string;
  item: Item;
  disabled?: boolean;
  onChange: () => void;
};

function readDraft(key: string, count: number): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    if (Array.isArray(saved)) {
      return Array.from({ length: count }, (_, index) =>
        typeof saved[index] === 'string' ? saved[index] : '',
      );
    }
  } catch {}
  return Array.from({ length: count }, () => '');
}

export function AsyncQuestion({ id, item, disabled, onChange }: Props) {
  const key = 'cocell.async-question/' + encodeURIComponent(id) + '/' + encodeURIComponent(item.callId);
  const [draft, setDraft] = useState(() => readDraft(key, item.questions.length));
  const [submitting, setSubmitting] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);

  useEffect(() => {
    setDraft(readDraft(key, item.questions.length));
    setUncertain(false);
    setError('');
  }, [key, item.questions.length]);

  useEffect(() => {
    if (item.status === 'answered') {
      try { localStorage.removeItem(key); } catch {}
    }
  }, [item.status, key]);

  function change(index: number, value: string) {
    setDraft((previous) => {
      const next = [...previous];
      next[index] = value;
      try { localStorage.setItem(key, JSON.stringify(next)); } catch {}
      return next;
    });
  }

  async function submit(decline: boolean) {
    if (lock.current || disabled || item.status !== 'open' || uncertain) return;
    if (!decline && draft.some((answer) => !answer.trim())) {
      setError('请回答每个问题，或选择拒绝回答。');
      return;
    }
    lock.current = true;
    setSubmitting(true);
    setError('');
    try {
      await api('answer', {
        id,
        asyncId: item.callId,
        answer: decline ? { decline: true } : { answers: draft.map((answer) => answer.trim()) },
      });
      setUncertain(true);
      onChange();
    } catch (cause) {
      if (cause instanceof ApiError && cause.status >= 400 && cause.status < 500 && cause.status !== 408 && cause.status !== 409 && cause.status !== 429) {
        setError(cause.message);
      } else {
        setUncertain(true);
        setError('提交结果暂不明确，请刷新状态后再操作。');
        onChange();
      }
    } finally {
      lock.current = false;
      setSubmitting(false);
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submit(false);
  }
  async function checkStatus() {
    try {
      await api('answer', { id, asyncId: item.callId, answer: { checkOnly: true } });
      location.reload();
    } catch {
      setError('读取原生记录失败，请稍后重试。');
    }
  }

  const answered = item.status === 'answered';
  const waiting = submitting || item.status === 'sending';
  const unknown = !answered && (uncertain || item.status === 'unknown');
  const locked = !!disabled || waiting || answered || unknown;

  return (
    <form className="acp-question async-question" data-waiting={!answered || undefined} onSubmit={onSubmit}>
      <strong>Agent 提问</strong>
      {item.questions.map((question, index) => (
        <fieldset key={index} disabled={locked}>
          <legend>{question.title}</legend>
          {question.options?.map((option, optionIndex) => (
            <label className="acp-choice async-question-choice" key={optionIndex}>
              <input
                type="radio"
                name={key + '/' + index}
                checked={(answered ? item.answers?.[index] : draft[index]) === option}
                onChange={() => change(index, option)}
              />
              <span>{option}</span>
            </label>
          ))}
          {!answered && (
            <textarea
              aria-label={question.options?.length ? question.title + '，其他回答' : question.title}
              placeholder={question.options?.length ? '或输入其他回答' : '输入回答'}
              value={question.options?.includes(draft[index]) ? '' : draft[index] ?? ''}
              onChange={(event) => change(index, event.target.value)}
              rows={2}
            />
          )}
          {answered && !item.declined && <p>{item.answers?.[index] || '未提供回答'}</p>}
        </fieldset>
      ))}
      {answered ? (
        <small role="status">{item.declined ? '已拒绝回答' : '已回答'}</small>
      ) : (
        <>
          <div className="async-question-actions">
            <button type="submit" disabled={locked}>提交回答</button>
            <button type="button" disabled={locked} onClick={() => void submit(true)}>拒绝回答</button>
            {unknown && <button type="button" onClick={() => void checkStatus()}>刷新状态</button>}
          </div>
          {waiting && <small role="status">正在提交…</small>}
          {unknown && <small role="status">正在确认提交结果，请刷新状态。</small>}
          {error && <small role="alert">{error}</small>}
        </>
      )}
    </form>
  );
}
