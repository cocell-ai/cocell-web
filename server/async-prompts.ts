import type { AsyncPrompt } from '../shared.ts';
import { Problem } from './problem.ts';

const declined = 'The user declined to answer this question.';
const open = '<send_user_message_question_reply>';
const close = '</send_user_message_question_reply>';

export function asyncPrompt(item: any): AsyncPrompt | undefined {
  if (item.delivery !== 'async' || typeof item.id !== 'string' || !item.id ||
      !Array.isArray(item.questions) || !item.questions.length ||
      !item.questions.every((q: any) => typeof q?.title === 'string' && q.title.trim() &&
        (q.options == null || (Array.isArray(q.options) && q.options.every((o: unknown) => typeof o === 'string')))))
    return;
  return { callId: item.id, questions: item.questions, status: 'open' };
}

export function encodeReply(prompt: AsyncPrompt, input: { answers?: unknown; decline?: boolean }) {
  const values = input.decline === true ? prompt.questions.map(() => declined) : input.answers;
  if (!Array.isArray(values) || values.length !== prompt.questions.length ||
      values.some((v) => typeof v !== 'string' || !v.trim())) throw new Problem('请逐项填写回答');
  const replies = prompt.questions.map(({ title }, i) => ({
    questionItemId: JSON.stringify(['request_user_input_async', prompt.callId, i]),
    question: title, answer: values[i].trim(),
  }));
  const text = open + '\n' + JSON.stringify(replies) + '\n' + close;
  if (text.length > 120000) throw new Problem('回答太长，请缩短后再试');
  return text;
}

// Only a complete, matching native user input can resolve an existing card.
export function decodeReply(text: string, find: (id: string) => AsyncPrompt | undefined): AsyncPrompt | undefined {
  text = text.trim();
  if (!text.startsWith(open) || !text.endsWith(close)) return;
  try {
    const value = JSON.parse(text.slice(open.length, -close.length));
    const rows = Array.isArray(value) ? value : [value];
    const [, id] = JSON.parse(rows[0].questionItemId);
    const prompt = find(id);
    if (!prompt || rows.length !== prompt.questions.length) return;
    const answers: string[] = [];
    for (const row of rows) {
      const key = JSON.parse(row.questionItemId);
      if (!Array.isArray(key) || key.length !== 3 || key[0] !== 'request_user_input_async' || key[1] !== id ||
          !Number.isInteger(key[2]) || key[2] < 0 || key[2] >= rows.length || answers[key[2]] !== undefined ||
          prompt.questions[key[2]].title !== row.question || typeof row.answer !== 'string' || !row.answer.trim()) return;
      answers[key[2]] = row.answer;
    }
    return { ...prompt, status: 'answered', answers, declined: answers.every((answer) => answer === declined) };
  } catch {
    return;
  }
}
