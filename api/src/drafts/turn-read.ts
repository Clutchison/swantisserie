import type {
  PlanBoard,
  Pool,
  QueuedCardAt,
  SeatQueue,
  TurnState,
} from 'engine';
import type { Prisma } from '../generated/prisma/client.js';
import { EVENT_PLAYER } from './draft-events.js';
import { SEAT_ORDER, type Transaction } from './draft-shapes.js';

/** A queued card as its row holds it: positions are lowest first, not necessarily consecutive. */
export interface QueuedRow {
  poolCardId: string;
  position: number;
  /** The plan board it sits on. */
  board: PlanBoard;
}

/**
 * A seat's queue state as a turn holds it: the engine's, with each queued
 * card as its row, which holds its plan board.
 */
export type TurnQueue = Omit<SeatQueue, 'queue'> & {
  queue: QueuedRow[];
};

const TURN_PLAYER = {
  id: true,
  userId: true,
  ...EVENT_PLAYER,
} satisfies Prisma.PlayerSelect;

/** A player as a turn reads them: who they are. */
export type TurnPlayer = Prisma.PlayerGetPayload<{
  select: typeof TURN_PLAYER;
}>;

/**
 * What a turn reads of a draft, once, under the draft row lock: everything
 * the engine needs to check its picks and work out what they do. Each pick
 * the turn makes updates it as it updates the database, so a turn never
 * reads the draft again, however many picks its cascade makes. The
 * players, pool and names stay as read; the queues and picked cards change
 * with each pick.
 */
export interface TurnRead {
  /** The players by seat; seats are 0..n-1 once started, so indexes are the engine's seats. */
  readonly players: readonly TurnPlayer[];
  /**
   * Each player's queue state, by seat: its queued cards' rows, its steal
   * behavior, and whether it is queue paused, by the player or by a loss;
   * replaced after each pick.
   */
  queues: TurnQueue[];
  /** The pool as the engine sees it, offering copies in id order. */
  readonly pool: Pool;
  /** Each pool card's name, by pool card id. */
  readonly names: ReadonlyMap<string, string>;
  /** The pool cards picked so far, in pick order; replaced after each pick. */
  picked: readonly string[];
}

/**
 * The engine's view of the turn: its turn state, with each queued card as
 * the engine's row, which carries the card's position and plan board
 * through the engine's step, and the pool.
 */
export function engineView({ queues, pool, picked }: TurnRead): {
  state: TurnState<QueuedCardAt>;
  pool: Pool;
} {
  return {
    state: {
      queues: queues.map(({ queue, ...state }) => ({
        ...state,
        queue: queue.map(toQueuedCardAt),
      })),
      picked,
    },
    pool,
  };
}

/**
 * Sets `turnRead` from `next`, the turn state the engine's step leaves
 * after a pick: each seat's queue state, its rows back as the api's, and the
 * cards picked so far.
 */
export function setTurnReadFrom(
  turnRead: TurnRead,
  next: TurnState<QueuedCardAt>,
): void {
  turnRead.queues = next.queues.map(
    ({ queue, stealBehavior, queuePaused }) => ({
      queue: queue.map(toQueuedRow),
      stealBehavior,
      queuePaused,
    }),
  );
  turnRead.picked = next.picked;
}

/** A queued card's row as the engine's row: `poolCardId` as `card`. */
export function toQueuedCardAt({
  poolCardId,
  position,
  board,
}: QueuedRow): QueuedCardAt {
  return { card: poolCardId, position, board };
}

/** The engine's queued row as the api's: `card` as `poolCardId`. */
function toQueuedRow({ card, position, board }: QueuedCardAt): QueuedRow {
  return { poolCardId: card, position, board };
}

/** Reads the draft for a turn; the caller holds the draft row lock. */
export async function readTurn(
  tx: Transaction,
  draftId: string,
): Promise<TurnRead> {
  const players = await tx.player.findMany({
    where: { draftId },
    orderBy: SEAT_ORDER,
    select: {
      ...TURN_PLAYER,
      stealBehavior: true,
      queuePaused: true,
      queue: {
        orderBy: { position: 'asc' },
        select: { poolCardId: true, position: true, board: true },
      },
    },
  });
  const cards = await tx.poolCard.findMany({
    where: { draftId },
    orderBy: { id: 'asc' },
    select: {
      id: true,
      oracleId: true,
      name: true,
      // Stryker disable next-line ObjectLiteral: an empty relation select returns every scalar field, `number` included, and only `number` orders `TurnRead`'s picked cards.
      pick: {
        select: { number: true },
      },
    },
  });
  return {
    players: players.map(({ id, userId, user }) => ({ id, userId, user })),
    queues: players.map(({ queue, stealBehavior, queuePaused }) => ({
      queue,
      stealBehavior,
      queuePaused,
    })),
    pool: new Map(cards.map((card) => [card.id, card.oracleId])),
    names: new Map(cards.map((card) => [card.id, card.name])),
    picked: cards
      .flatMap(({ id, pick }) => (pick ? [{ id, number: pick.number }] : []))
      .sort((a, b) => a.number - b.number)
      .map((card) => card.id),
  };
}
