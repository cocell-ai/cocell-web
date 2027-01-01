import type { ChatItem } from './state';
import { promptLabel, sameTitle } from './labels';

type ResponseItem = Extract<ChatItem, { kind: 'response' }>;
type Choice = { const: string; title: string };
type AnswerField = {
  title?: string;
  oneOf?: Choice[];
  enum?: string[];
  items?: { anyOf?: Choice[]; enum?: string[] };
};

export function ResponseCard({ item: { request, response } }: { item: ResponseItem }) {
  if (request.type === 'permission' && response.type === 'permission') {
    const label = request.request.options.find((o) => o.optionId === response.optionId)?.name;
    return (
      <div className="acp-response">
        <small>已处理授权</small>
        <strong>{request.request.toolCall.title || '工具调用'}</strong>
        <div>{label ? promptLabel(label) : response.optionId}</div>
      </div>
    );
  }
  if (request.type !== 'question' || response.type !== 'answer') return null;
  if (response.content === null) {
    return (
      <div className="acp-response">
        <small>已取消回答</small>
        <strong>{promptLabel(request.message)}</strong>
      </div>
    );
  }
  const answers = Object.entries(response.content);
  return (
    <details className="acp-response acp-answer" open>
      <summary>
        <strong>{promptLabel(request.message)}</strong>
        <small>我的回答</small>
      </summary>
      {!answers.length && <div>未填写可选项</div>}
      {answers.map(([key, value]) => {
        const field = request.schema.properties?.[key] as AnswerField | undefined;
        const label = field?.title || (answers.length > 1 ? key : undefined);
        const choices = field?.oneOf ?? field?.items?.anyOf;
        const display = (v: string | number | boolean) => {
          if (typeof v === 'boolean') return v ? '是' : '否';
          const option = choices?.find((o) => o.const === v);
          if (option) return promptLabel(option.title);
          return (field?.enum ?? field?.items?.enum)?.includes(String(v))
            ? promptLabel(String(v))
            : String(v);
        };
        return (
          <div key={key}>
            {label && !sameTitle(label, request.message) && <span>{promptLabel(label)} · </span>}
            {Array.isArray(value) ? value.map(display).join('、') : display(value)}
          </div>
        );
      })}
    </details>
  );
}
