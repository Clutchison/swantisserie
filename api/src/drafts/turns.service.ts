import { Injectable } from '@nestjs/common';
import {
  type AppliedPick,
  applyPick,
  cascade,
  currentTurn,
  draftComplete,
  draftSize,
  pickProblem,
  type QueuedCardAt,
  queuePicksBeforeAnotherPlayerPicks,
  TURN_STATES,
} from 'engine';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  DraftGoneError,
  NotAPlayerError,
  PickRefusedError,
  UndoRefusedError,
} from './draft-errors.js';
import {
  type DraftEvent,
  EVENT_PLAYER,
  toEventPlayer,
} from './draft-events.js';
import { DraftLock, type LockedDraft } from './draft-lock.js';
import { DRAFT_SIZE_FIELDS, MADE_PICK, SEAT_ORDER } from './draft-shapes.js';
import { persistPickEffects, undoPickEffects } from './pick-effects.js';
import {
  checkStarted,
  lockQueue,
  QueueRefusedError,
} from './queue-refusals.js';
import {
  engineView,
  setTurnReadFrom,
  readTurn,
  type TurnRead,
} from './turn-read.js';

const PICK_LOG = {
  // Stryker disable next-line ObjectLiteral: a behaviour change the specs can't reach, not an equivalent mutant: picks are inserted in number order, imports included, and never updated while this read returns them, so the specs' database returns them in that order without it, but a real Postgres's vacuum can reorder rows.
  orderBy: { number: 'asc' },
  select: {
    number: true,
    // Stryker disable next-line ObjectLiteral: an empty relation select returns every scalar field, `userId` included, and the pick log reads only `userId`.
    player: {
      select: { userId: true },
    },
    poolCardId: true,
  },
} satisfies Prisma.PickFindManyArgs;

export type LoggedPick = Prisma.PickGetPayload<typeof PICK_LOG>;

/** A bot's turn: the pick it is to make in a draft. */
export interface BotTurn {
  draftId: string;
  /** The bot's user id. */
  userId: string;
  /** 1-based, counting every pick in the draft. */
  pick: number;
}

/** A draft's turns: picks, bots' turns, cascades and undos. */
@Injectable()
export class TurnsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly lock: DraftLock,
  ) {}

  /** The draft's picks, in the order they were made. */
  async picks(draftId: string): Promise<LoggedPick[]> {
    return this.prisma.pick.findMany({ where: { draftId }, ...PICK_LOG });
  }

  /**
   * The user picks the pool card `poolCardId` on their turn, and the
   * cascade after it is picked; the last pick moves the draft to Complete.
   * Throws PickRefusedError if they can't, and NotAPlayerError if the user
   * isn't in the draft.
   */
  async pick(
    draftId: string,
    userId: string,
    poolCardId: string,
  ): Promise<DraftEvent[]> {
    // Locked so picks happen one at a time: each sees every pick before it.
    return this.lock.whileIn(
      draftId,
      ['Drafting'],
      () =>
        new PickRefusedError({
          error: 'not-drafting',
          message: 'This draft isn’t taking picks.',
        }),
      async (draft) =>
        this.takeTurn(
          draft,
          await readTurn(draft.tx, draftId),
          userId,
          poolCardId,
        ),
    );
  }

  /**
   * The bot makes its turn's pick: a card chosen at random from those not
   * yet picked, then the cascade after it is picked. Returns no events, and
   * picks nothing, if the draft is no longer Drafting or has moved on from
   * that turn; the draft's version then stays as it is, as nothing changed.
   */
  async botPick({ draftId, userId, pick }: BotTurn): Promise<DraftEvent[]> {
    return this.lock.runSeenIf(
      draftId,
      async (draft) => {
        // Stryker disable next-line OptionalChaining: dead code that DraftLock.runSeenIf's callback type (`LockedDraft | undefined`) forces: no real path schedules a bot turn for a draft with no row.
        if (draft?.state !== 'Drafting') return [];
        const { tx } = draft;
        const turnRead = await readTurn(tx, draftId);
        if (turnRead.picked.length !== pick - 1) return [];
        // Read again, rather than taken from the turn read's pool, to keep the
        // database's name order (its collation), which the random pick and
        // its specs rely on. The pool is a fixed size, so the read is too.
        const available = await tx.poolCard.findMany({
          where: { draftId, pick: null },
          orderBy: { name: 'asc' },
          select: { id: true },
        });
        const card = available[Math.floor(Math.random() * available.length)];
        return this.takeTurn(draft, turnRead, userId, card.id);
      },
      (events) => events.length > 0,
    );
  }

  /** Every Drafting draft whose turn is a bot's. */
  async botTurns(): Promise<BotTurn[]> {
    const drafts = await this.prisma.draft.findMany({
      // Stryker disable next-line ObjectLiteral: the read also returns drafts in the lobby, frozen, closed or complete. A complete draft has no current turn. Any other one on a bot's turn yields a bot turn, but `botPick` sees the draft isn't Drafting and picks, persists and announces nothing. Starting, unfreezing or reopening the draft schedules the bot afresh, and the latest schedule wins.
      where: { state: 'Drafting' },
      select: {
        id: true,
        ...DRAFT_SIZE_FIELDS,
        players: {
          orderBy: SEAT_ORDER,
          select: {
            // Stryker disable next-line ObjectLiteral: an empty relation select returns every scalar field, `id` and `isBot` included, and `botTurns` reads only `id` and `isBot`.
            user: {
              select: { id: true, isBot: true },
            },
          },
        },
        _count: { select: { picks: true } },
      },
    });
    return drafts.flatMap((draft) => {
      const turn = currentTurn(
        draftSize(draft, draft.players.length),
        draft._count.picks,
      );
      // Stryker disable next-line ConditionalExpression,ArrayDeclaration: dead code that currentTurn's return type (`Turn | null`) forces: a Drafting draft always has a current turn, because the pick that takes its last turn moves it to Complete in the same transaction.
      if (!turn) return [];
      const { user } = draft.players[turn.seat];
      return user.isBot
        ? [{ draftId: draft.id, userId: user.id, pick: turn.pick }]
        : // Stryker disable next-line ArrayDeclaration: a bogus bot turn for a draft on a human's turn has no draftId, so botPick finds no draft and picks, persists and announces nothing.
          [];
    });
  }

  /**
   * Sets the user's queue in the draft queue picking, with the draft row and
   * their player row locked. On their own turn while the draft is Drafting,
   * the queue picks straight away: the cascade from that turn, whose events
   * are returned. Its picks before another player picks must be `poolCardIds`,
   * the cards the player confirmed, in order; if they aren't, it throws
   * QueueRefusedError and the queue stays queue paused. Otherwise nothing
   * is picked, whatever `poolCardIds` says, no events are returned, and the
   * draft's version stays as it is, as the state is private to the player.
   * Pausing a queue, which never picks, is `QueuesService.pauseQueue`.
   * Throws QueueRefusedError in the lobby and once the draft is closed or
   * complete, NotAPlayerError if the user isn't in the draft, and
   * DraftGoneError if there is no draft.
   */
  async setQueuePicking(
    draftId: string,
    userId: string,
    poolCardIds: readonly string[],
  ): Promise<DraftEvent[]> {
    return this.lock.runSeenIf(
      draftId,
      async (draft) => {
        if (!draft) throw new DraftGoneError();
        const { playerId } = await lockQueue(draft.tx, draftId, userId);
        checkStarted(draft.state, 'queue-paused');
        await draft.tx.player.update({
          where: { id: playerId },
          data: { queuePaused: false },
        });
        if (draft.state !== 'Drafting') return [];
        const turnRead = await readTurn(draft.tx, draftId);
        const seat = turnRead.players.findIndex(
          (player) => player.userId === userId,
        );
        const size = draftSize(draft, turnRead.players.length);
        // Another seat's turn picks nothing, whatever `poolCardIds` says:
        // the turn the player confirmed has passed.
        // Stryker disable next-line OptionalChaining: a Drafting draft always has a current turn, because the pick that takes its last turn moves it to Complete.
        if (currentTurn(size, turnRead.picked.length)?.seat !== seat) return [];
        const { state, pool } = engineView(turnRead);
        const picks = queuePicksBeforeAnotherPlayerPicks(
          { ...size, picked: state.picked },
          seat,
          state.queues[seat].queue,
          pool,
        );
        if (
          picks.length !== poolCardIds.length ||
          picks.some((card, at) => card !== poolCardIds[at])
        ) {
          // Thrown under the lock, so the transaction leaves the queue paused.
          throw new QueueRefusedError({
            error: 'queue-picks-changed',
            message:
              'Your queue would now pick different cards. Check them and try again.',
          });
        }
        return this.cascadeFrom(draft, turnRead);
      },
      (events) => events.length > 0,
    );
  }

  /**
   * Picks each card the cascade from the draft's current turn makes, and
   * persists what the engine says each does to queues and plans. The caller
   * holds the draft row lock, and has moved the draft to Drafting; a draft
   * its last pick has just completed makes no picks. A cascade stops at a
   * bot's turn, as the bot picks on its own timer, and at a player whose
   * queue is queue paused.
   */
  async cascade(draft: LockedDraft): Promise<DraftEvent[]> {
    return this.cascadeFrom(draft, await readTurn(draft.tx, draft.id));
  }

  /**
   * The cascade from the draft's current turn, as `cascade`, made from
   * `turnRead`, the draft as the turn has read and changed it.
   */
  private async cascadeFrom(
    draft: LockedDraft,
    turnRead: TurnRead,
  ): Promise<DraftEvent[]> {
    const { players } = turnRead;
    const { state, pool } = engineView(turnRead);
    const isBot = (seat: number) => players[seat].user.isBot;
    const picks = cascade(
      { ...draftSize(draft, players.length), picked: state.picked },
      state.queues.map((queue, seat) => ({
        ...queue,
        // A bot picks on its own timer, so the cascade sees its queue as empty.
        ...(isBot(seat) && { queue: [] }),
      })),
      pool,
    );
    const events: DraftEvent[] = [];
    for (const effects of picks) {
      const { pick } = effects;
      // The cascade gives each pick's effects, not its next turn state, so
      // the next state is built here: the effects' queues, each bot's queue
      // kept as the turn holds it (never the empty one the cascade saw), and
      // the picks so far plus this card.
      const applied: AppliedPick<QueuedCardAt> = {
        effects,
        next: {
          queues: effects.queues.map((queue, seat) =>
            isBot(seat) ? state.queues[seat] : queue,
          ),
          picked: [...turnRead.picked, pick.card],
        },
      };
      events.push(
        ...(await this.pickCard(
          draft,
          turnRead,
          players[pick.seat].userId,
          pick.card,
          {
            queued: true,
            applied,
          },
        )),
      );
    }
    return events;
  }

  /**
   * The user picks the pool card `poolCardId` on their turn, in a draft
   * that is Drafting, and then the cascade after it is picked, all from
   * `turnRead`, read once for the turn. Throws PickRefusedError if they can't.
   */
  private async takeTurn(
    draft: LockedDraft,
    turnRead: TurnRead,
    userId: string,
    poolCardId: string,
  ): Promise<DraftEvent[]> {
    return [
      // Stryker disable next-line ObjectLiteral: a pick's events go only to the webhook notifier, and draft-messages.ts reads queued only as truthy, so undefined reads as false.
      ...(await this.pickCard(draft, turnRead, userId, poolCardId, {
        queued: false,
      })),
      ...(await this.cascadeFrom(draft, turnRead)),
    ];
  }

  /**
   * The user picks the pool card `poolCardId` on their turn, in a draft
   * that is Drafting; `queued` if it was picked from their queue. It is
   * checked against `turnRead`, the draft as the turn holds it, which it then
   * sets from the next turn state. The engine's step is applied here to
   * `turnRead`, unless a cascade pick passes its effects and the next turn
   * state `cascadeFrom` built from them (`applied`); either way the effects
   * are persisted the same way, through `persistPickEffects`.
   * Throws PickRefusedError if they can't, and NotAPlayerError, before the
   * engine's pick check, if the user has no seat.
   */
  private async pickCard(
    draft: LockedDraft,
    turnRead: TurnRead,
    userId: string,
    poolCardId: string,
    {
      queued,
      applied,
    }: {
      queued: boolean;
      applied?: AppliedPick<QueuedCardAt>;
    },
  ): Promise<DraftEvent[]> {
    const { tx, id: draftId } = draft;
    const { players } = turnRead;
    const name = turnRead.names.get(poolCardId);
    if (name === undefined) {
      throw new PickRefusedError({
        error: 'not-in-pool',
        message: 'That card isn’t in this pool.',
      });
    }
    const seat = players.findIndex((player) => player.userId === userId);
    if (seat === -1) throw new NotAPlayerError('picks');
    const size = draftSize(draft, players.length);
    const problem = pickProblem(
      { ...size, picked: turnRead.picked },
      seat,
      poolCardId,
    );
    if (problem) throw new PickRefusedError(problem);
    const made = await tx.pick.create({
      data: {
        draftId,
        number: turnRead.picked.length + 1,
        playerId: players[seat].id,
        poolCardId,
      },
      select: MADE_PICK,
    });
    // Applied once, by the cascade or here, and persisted the same way.
    const { effects, next: nextState } =
      applied ?? applyPickTo(turnRead, seat, poolCardId);
    await persistPickEffects(
      tx,
      made,
      players.map((player) => player.id),
      effects,
    );
    setTurnReadFrom(turnRead, nextState);
    const picked = turnRead.picked;
    const next = currentTurn(size, picked.length);
    const events: DraftEvent[] = [
      {
        type: 'picked',
        number: picked.length,
        player: toEventPlayer(players[seat]),
        card: name,
        queued,
        next: next ? toEventPlayer(players[next.seat]) : null,
      },
    ];
    if (draftComplete(size, picked.length)) {
      await draft.moveTo('Complete');
      events.push({ type: 'completed' });
    }
    return events;
  }

  /**
   * Undoes pick `number`, the draft's latest: its card returns to the pool
   * and leaves its player's plan, the cards it took out of queues are
   * restored, a queue it paused is set picking again, and the turn returns
   * to its player.
   * No queued picks are made. Throws UndoRefusedError if it can't be undone.
   */
  async undo(draftId: string, number: number): Promise<DraftEvent[]> {
    return this.lock.whileIn(
      draftId,
      TURN_STATES,
      () =>
        new UndoRefusedError({
          error: 'not-drafting',
          message:
            'Picks can only be undone while the draft is drafting or frozen.',
        }),
      async ({ tx }) => {
        const latest = await tx.pick.findFirst({
          where: { draftId },
          orderBy: { number: 'desc' },
          select: {
            id: true,
            number: true,
            // Stryker disable next-line ObjectLiteral: an empty relation select returns every scalar field, `name` included, and the undo event reads only `name`.
            poolCard: {
              select: { name: true },
            },
            player: { select: EVENT_PLAYER },
          },
        });
        if (latest?.number !== number) {
          throw new UndoRefusedError({
            error: 'not-latest',
            message:
              'Only the latest pick can be undone, and the picks have changed.',
          });
        }
        await undoPickEffects(tx, latest.id);
        // Deleting the pick takes it out of its player's plan too.
        await tx.pick.delete({ where: { id: latest.id } });
        return [
          {
            type: 'undone',
            number: latest.number,
            player: toEventPlayer(latest.player),
            card: latest.poolCard.name,
          },
        ];
      },
    );
  }
}

/**
 * The engine's step for `seat`'s pick of `poolCardId`, applied to
 * `turnRead`, the draft as the turn holds it before the pick.
 */
function applyPickTo(
  turnRead: TurnRead,
  seat: number,
  poolCardId: string,
): AppliedPick<QueuedCardAt> {
  const { state, pool } = engineView(turnRead);
  return applyPick(state, { seat, card: poolCardId }, pool);
}
