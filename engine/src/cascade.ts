import type { DraftPicks } from './pick.js';
import type { Pool } from './copies.js';
import {
  nextQueuedPick,
  type PickEffects,
  type QueuedCopy,
  type SeatQueue,
  type TurnState,
} from './queue.js';

/**
 * The picks a cascade makes, each with its effects: one after another, the
 * pick `nextQueuedPick` says the queue of the seat whose turn it is makes.
 * `seats` are each seat's queue state as the cascade starts, indexed by
 * seat; a bot's queue is empty, as a bot picks on its own timer. A seat
 * with an empty queue stops the cascade, and so does a seat whose queue is
 * queue paused. Each pick is applied as `applyPick` says, and the turn
 * state it leaves is the next pick's. After each pick, queues change as
 * `queuesAfterPick` says: a queued copy of the picked card may be swapped
 * for another copy, or lost. Under pause queue, a lost card pauses that
 * queue, so the cascade stops at that seat's next turn; under pick next,
 * the queue stays queue picking and its rest carries on. Each queued row
 * keeps the fields the caller's row carries. Cards are pool card ids, as in
 * `pool` and `picked`.
 */
export function cascade<Row extends QueuedCopy = QueuedCopy>(
  draft: DraftPicks,
  seats: readonly SeatQueue<Row>[],
  pool: Pool,
): PickEffects<Row>[] {
  let state: TurnState<Row> = { queues: seats, picked: draft.picked };
  const picks: PickEffects<Row>[] = [];
  for (;;) {
    const applied = nextQueuedPick(draft, state, pool);
    if (!applied) return picks;
    picks.push(applied.effects);
    state = applied.next;
  }
}
