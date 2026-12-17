import { Question, type Pending } from '@cocell/acp-chat';

export function Ask({ q, reply }: { q: Pending; reply: (answer: object) => Promise<void> }) {
  return (
    <div className="acp-chat question">
      <Question
        item={q}
        act={async (action) => {
          if (action.type === 'answer')
            await reply(action.content === null ? { decline: true } : { content: action.content });
          else if (action.type === 'permission') await reply({ option: action.optionId });
        }}
      />
    </div>
  );
}
