import type { ChatEvent, RequestResponse } from '../src';
import { initialState, reduceEvent } from '../src';
import { type Player } from './playback';

// Local choices are an overlay, never mutations of the upstream recording.
export function checkpoint(
  events: ChatEvent[],
  position?: number,
  responses: Player['responses'] = new Map(),
): Player {
  const request = events.findIndex((e) => e.type === 'permission' || e.type === 'question');
  const end = position ?? (request < 0 ? events.length : request + 1);
  let p: Player = { state: initialState, events, cursor: 0, playing: false, responses };
  while (p.cursor < end) p = stepRecording(p);
  return p;
}
export function stepRecording(player: Player) {
  const e = player.events[player.cursor];
  if (!e) return { ...player, playing: false };
  let state = reduceEvent(player.state, e);
  if (e.type === 'question' || e.type === 'permission') {
    const response = player.responses?.get(e.id);
    if (response) state = reduceEvent(state, { type: 'resolved', id: e.id, response });
  }
  const cursor = player.cursor + 1;
  return {
    ...player,
    state,
    cursor,
    playing: player.playing && cursor < player.events.length && !state.pending.length,
  };
}
export function dismiss(player: Player, response: RequestResponse) {
  return {
    ...player,
    playing: false,
    responses: new Map(player.responses).set(response.id, response),
    state: reduceEvent(player.state, { type: 'resolved', id: response.id, response }),
  };
}
