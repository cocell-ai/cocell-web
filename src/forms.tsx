import { Question, type Pending } from '@cocell/acp-chat';

export function Ask({
  q,
  reply,
  disabled,
}: {
  q: Pending;
  disabled: boolean;
  reply: (answer: object) => Promise<void>;
}) {
  return (
    <Question
      heading="CoCell 想问你"
      disabled={disabled}
      item={q}
      act={async (action) => {
        if (action.type === 'answer')
          await reply(action.content === null ? { decline: true } : { content: action.content });
        else if (action.type === 'permission') await reply({ option: action.optionId });
      }}
    />
  );
}
