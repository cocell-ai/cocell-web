import type { ChatAction, ChatEvent, ChatState, RequestResponse } from '../src';
import { initialState, reduceEvent } from '../src';
import { config, reply, settings, start, stop, thought, update } from './scenarios';

export type Player = {
  state: ChatState;
  events: ChatEvent[];
  cursor: number;
  playing: boolean;
  responses?: ReadonlyMap<string, RequestResponse>;
};

export function replay(events: ChatEvent[], cursor = events.length): Player {
  const empty = reduceEvent(initialState, settings(config));
  const state = events.slice(0, cursor).reduce(reduceEvent, empty);
  return { state, events, cursor, playing: false };
}

export function next(player: Player): Player {
  const { events, cursor, state } = player;
  if (cursor >= events.length) return { ...player, playing: false };
  return {
    ...player,
    state: reduceEvent(state, events[cursor]),
    cursor: cursor + 1,
    playing: player.playing && cursor + 1 < events.length,
  };
}

// Interactive actions branch from the visible event. No timers, clients or model calls in the library.
export function act(player: Player, action: ChatAction): Player {
  const { events, cursor, state } = player;
  const history = events.slice(0, cursor);
  switch (action.type) {
    case 'configure': {
      const options = state.options.map((o) =>
        o.id === action.configId && o.type === 'select' ? { ...o, currentValue: action.value } : o,
      );
      const changed = settings(options);
      return {
        ...player,
        events: [...history, changed, ...events.slice(cursor)],
        cursor: cursor + 1,
        state: reduceEvent(state, changed),
      };
    }
    case 'cancel':
      return replay([...history, { type: 'stop', reason: 'cancelled' }]);
    case 'answer':
    case 'permission': {
      const text =
        action.type === 'answer'
          ? action.content
            ? '已收到你的选择。'
            : '已取消回答。'
          : action.optionId === 'yes'
            ? '已允许本次模拟操作。'
            : '本次操作已拒绝。';
      return replay([
        ...history,
        { type: 'resolved', id: action.id, response: action },
        reply(text),
        stop,
      ]);
    }
    case 'send': {
      const input = action.prompt.map((content) =>
        update({ sessionUpdate: 'user_message_chunk', content }),
      );
      const now = [...history, start, ...input];
      const scripted = [
        thought('检查消息格式。'),
        thought('准备模拟回复。'),
        ...['消息已收到。', '这是本地', '模拟回复，', '没有连接', '真实模型。'].map((t) =>
          reply(t),
        ),
        stop,
      ];
      return { ...replay([...now, ...scripted], now.length), playing: true };
    }
  }
}
