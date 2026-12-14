import {
  availableCopies,
  ownPickCopy,
  type Pool,
  type Swap,
  swapOrLose,
} from './copies.js';
import type { DraftSize } from './draft-size.js';
import { currentTurn } from './turn.js';

/**
 * What a lost card does to a player's queue, whose rest stays in order
 * either way: under pause queue the queue is set to queue paused; under
 * pick next it stays queue picking.
 */
export type StealBehavior = 'PauseQueue' | 'PickNext';

/**
 * A plan board, which players see as a deck board (ADR 0018): the mainboard
 * or the sideboard.
 */
export type PlanBoard = 'Mainboard' | 'Sideboard';

/** A pick: the seat that made it and the pool card it picked. */
export interface SeatPick {
  /** 0-based index into the seat order. */
  seat: number;
  card: string;
}

/**
 * What losing a card did to its queue: set it queue paused, under pause
 * queue; or left it as it was, so it stayed queue picking, under pick next,
 * or stayed queue paused.
 */
export type QueueLoss =
  'QueuePaused' | 'StayedQueuePicking' | 'StayedQueuePaused';

/** A queued card and the plan board it sits on. */
export interface QueuedCopy {
  card: string;
  board: PlanBoard;
  /**
   * Never on a queued row: a lost row's effects add it (`LostQueuedCard`),
   * so a caller's row that carried its own would have it overwritten.
   */
  queueLoss?: never;
}

/**
 * The row of a card a queue lost, with every field the caller's row
 * carries, and what losing it did to the queue. A row can't carry a
 * `queueLoss` of its own (`QueuedCopy`), so nothing here overwrites one.
 */
export type LostQueuedCard<Row extends QueuedCopy = QueuedCopy> = Row & {
  queueLoss: QueueLoss;
};

/**
 * A seat's queue state: its queued copies, in order, each on its deck
 * board, its steal behavior, and whether it is queue paused. Cards are pool
 * card ids. Each queued copy is a row of the caller's, `Row`, which may
 * carry fields of its own (the api's queued position); the engine keeps
 * them on every row it leaves in a queue or names as taken out.
 */
export interface SeatQueue<Row extends QueuedCopy = QueuedCopy> {
  /** The queued copies, in order. */
  queue: readonly Row[];
  /** What a card lost from the queue does to it. */
  stealBehavior: StealBehavior;
  /** Whether the queue is queue paused, making no queued picks. */
  queuePaused: boolean;
}

/** One seat's queue state after a pick, and what the pick did to it. */
export interface QueueAfterPick<
  Row extends QueuedCopy = QueuedCopy,
> extends SeatQueue<Row> {
  /** The picked card and the copy swapped in for it, if one was. */
  swapped?: Swap;
  /** The picked card's row, if this queue lost it: no copy was available for the queue. */
  lost?: LostQueuedCard<Row>;
}

/** What a pick does to every queue, and where it lands in its picker's deck. */
export interface QueuesAfterPick<Row extends QueuedCopy = QueuedCopy> {
  /** Each seat's queue state after the pick, indexed by seat. */
  queues: QueueAfterPick<Row>[];
  /** The plan board the pick lands on in its picker's deck. */
  landsOn: PlanBoard;
  /**
   * The row that left the picker's own queue, as `ownPickCopy` names it:
   * the picked card or the queued copy of it that left instead. None when
   * the picker's queue held no copy of it.
   */
  ownCopy?: Row;
}

/** A pick, what it does to every queue, and where it lands. */
export interface PickEffects<
  Row extends QueuedCopy = QueuedCopy,
> extends QueuesAfterPick<Row> {
  pick: SeatPick;
}

/**
 * What a pick does to `queues`, each seat's queue state, indexed by seat.
 * The queued copy the pick accounts for, as `ownPickCopy` says, leaves the
 * picker's queue, so the queue doesn't pick a second copy. The pick lands
 * on that copy's plan board, or the mainboard when it accounts for none,
 * which the result gives as `landsOn`. The copies are those in
 * `pool` that are not `picked`. In each other queue holding it, it is
 * swapped for a copy or lost, as `swapOrLose` says; swapped or lost, the
 * rest of the queue stays in order. A swapped-in copy takes the stolen
 * copy's plan board. A loss sets a queue picking queue paused, unless its
 * steal behavior is pick next. Nothing else changes a queue's state. Every
 * row keeps the fields the caller's row carries: each row left in a queue,
 * a swapped-in row (the stolen row's, with the new card), the lost row in
 * `lost` and the picker's copy that left, as `ownCopy`.
 * `picked` is the cards picked already, with or without this one. Cards are
 * pool card ids.
 */
export function queuesAfterPick<Row extends QueuedCopy>(
  pick: SeatPick,
  queues: readonly SeatQueue<Row>[],
  { pool, picked }: { pool: Pool; picked: readonly string[] },
): QueuesAfterPick<Row> {
  const copies = availableCopies(pick.card, pool, picked);
  const queued = ownPickCopy(queues[pick.seat].queue, pick.card, copies);
  const after = queues.map(
    ({ queue, stealBehavior, queuePaused }, seat): QueueAfterPick<Row> => {
      if (seat === pick.seat) {
        return {
          queue: queue.filter((copy) => copy !== queued),
          stealBehavior,
          queuePaused,
        };
      }
      const { swapped, lost, ...rest } = swapOrLose(queue, pick.card, copies);
      if (lost === undefined) {
        return {
          queue: rest.queue,
          stealBehavior,
          queuePaused,
          ...(swapped && { swapped }),
        };
      }
      const queueLoss: QueueLoss = queuePaused
        ? 'StayedQueuePaused'
        : stealBehavior === 'PickNext'
          ? 'StayedQueuePicking'
          : 'QueuePaused';
      return {
        queue: rest.queue,
        stealBehavior,
        queuePaused: queueLoss !== 'StayedQueuePicking',
        lost: { ...lost, queueLoss },
      };
    },
  );
  return {
    queues: after,
    landsOn: queued?.board ?? 'Mainboard',
    ...(queued && { ownCopy: queued }),
  };
}

/**
 * A turn's state, as a pick changes it: each seat's queue state, indexed by
 * seat, and the cards picked so far, in pick order. Cards are pool card ids.
 */
export interface TurnState<Row extends QueuedCopy = QueuedCopy> {
  queues: readonly SeatQueue<Row>[];
  picked: readonly string[];
}

/** A pick's effects, and the turn state it leaves. */
export interface AppliedPick<Row extends QueuedCopy = QueuedCopy> {
  effects: PickEffects<Row>;
  next: TurnState<Row>;
}

/**
 * Applies `pick` to `state`, the turn state before it: the one step every
 * pick goes through. Returns the pick's effects, as `queuesAfterPick` says
 * with the copies in `pool` not yet picked, and the next turn state: each
 * seat's queue after the pick, the effects' `queues`, and the picks so far
 * with this one added. `state` itself is left as it was. Every row keeps
 * the fields the caller's row carries.
 */
export function applyPick<Row extends QueuedCopy>(
  state: TurnState<Row>,
  pick: SeatPick,
  pool: Pool,
): AppliedPick<Row> {
  const effects = {
    pick,
    ...queuesAfterPick(pick, state.queues, { pool, picked: state.picked }),
  };
  return {
    effects,
    next: { queues: effects.queues, picked: [...state.picked, pick.card] },
  };
}

/**
 * The pick that the queue of the seat whose turn it is makes at the turn
 * `state` is at, in a draft of `size`, applied to `state` as `applyPick`
 * says: its first queued card not yet picked. None once every pick is made,
 * or if that seat's queue is queue paused or holds no such card. Cards are
 * pool card ids, as in `pool` and `state.picked`.
 */
export function nextQueuedPick<Row extends QueuedCopy>(
  size: DraftSize,
  state: TurnState<Row>,
  pool: Pool,
): AppliedPick<Row> | undefined {
  const turn = currentTurn(size, state.picked.length);
  if (!turn) return undefined;
  const { queue, queuePaused } = state.queues[turn.seat];
  if (queuePaused) return undefined;
  const next = queue.find(({ card }) => !state.picked.includes(card));
  if (next === undefined) return undefined;
  return applyPick(state, { seat: turn.seat, card: next.card }, pool);
}

/** A queued card, its plan board, and its place in the queue: lowest first, not necessarily consecutive. */
export interface QueuedCardAt extends QueuedCopy {
  position: number;
}

/**
 * A player's queue, in order, once an undo puts back the cards its pick took
 * out of it. `queue` is the queue as it is now, and `takenOut` the cards the
 * pick took out, each where it was then, both lowest position first.
 * `restKept` is whether the rest of the queue stayed when they were taken
 * out: for a lost card, whether anything else stayed queued, so false for
 * the last card left in a queue; always true for the picker's own picked
 * card, or the queued copy of it that left instead; and false for a queue
 * cleared under clear queue, which picks no longer do but an undo of a pick
 * made before then still puts back. Cards taken out while the rest was kept
 * go back in their old place among the cards queued now: after those whose
 * positions come before them, so after as many as were ahead of them,
 * unless since reordered. Otherwise they come back at the front, in their
 * original order, ahead of anything queued since. A card both put back and
 * queued again since is held once, in the first of its two places, on the
 * plan board it has there. Every card keeps its plan board, so a taken-out
 * card goes back on the board it was on.
 */
export function queueAfterUndo(
  queue: readonly QueuedCardAt[],
  takenOut: readonly QueuedCardAt[],
  { restKept }: { restKept: boolean },
): QueuedCopy[] {
  const at =
    restKept && takenOut.length > 0
      ? queue.filter((queued) => queued.position < takenOut[0].position).length
      : 0;
  const held = new Set<string>();
  return queue.toSpliced(at, 0, ...takenOut).flatMap(({ card, board }) => {
    if (held.has(card)) return [];
    held.add(card);
    return [{ card, board }];
  });
}
