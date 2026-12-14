import {
  pickImportEffects,
  type QueuedCardAt,
  type QueueLoss,
  type QueuesAfterPick,
  queueAfterUndo,
} from 'engine';
import type { MadePick, Transaction } from './draft-shapes.js';
import { engineView, readTurn, toQueuedCardAt } from './turn-read.js';

/**
 * Persists what `pick`, a new pick already made, does: its effects as the
 * engine's step works them out (`queues`, `landsOn` and `ownCopy`);
 * `playerIds` are the players by seat, as `queues` is indexed. The pick
 * joins its player's plan on the plan board it lands on; a plan holds only
 * picks and basic lands (ADR 0020), so no other plan changes. The queued copy that left the picker's queue, and the card each
 * other queue lost, are taken out and kept against the pick, with their
 * plan boards and positions, so that undoing it can put them back; a lost
 * card also records what its loss did to its queue, for the Queue notice
 * and the undo, and a loss that paused a queue pauses it. A swapped copy
 * stays swapped, on the same plan board: it is as good as the one picked.
 * A queue the effects leave alone, such as a bot's, which the cascade
 * passes to the engine as empty, is left as it is.
 */
export async function persistPickEffects(
  tx: Transaction,
  pick: MadePick,
  playerIds: readonly string[],
  { queues, landsOn, ownCopy }: QueuesAfterPick<QueuedCardAt>,
): Promise<void> {
  await tx.plannedCard.create({
    data: {
      playerId: pick.playerId,
      poolCardId: pick.poolCardId,
      pickId: pick.id,
      board: landsOn,
    },
  });
  /** Takes the queued card out of the player's queue, keeping it against the pick. */
  async function takeOut(
    playerId: string,
    {
      card,
      position,
      board,
    }: Pick<QueuedCardAt, 'card' | 'position' | 'board'>,
    kept: { restKept: boolean; noticeHidden?: boolean; queueLoss?: QueueLoss },
  ): Promise<void> {
    await tx.takenOutQueuedCard.create({
      data: {
        playerId,
        pickId: pick.id,
        poolCardId: card,
        position,
        board,
        ...kept,
      },
    });
    await tx.queuedCard.delete({
      where: { playerId_poolCardId: { playerId, poolCardId: card } },
    });
  }
  if (ownCopy !== undefined) {
    // The picked card, or the queued copy of it that left instead, is kept
    // against the pick, so that undoing it puts the card back in its place,
    // but never on the notice: it was picked, not lost.
    await takeOut(pick.playerId, ownCopy, {
      restKept: true,
      noticeHidden: true,
    });
  }
  for (const [seat, { queue, swapped, lost }] of queues.entries()) {
    const playerId = playerIds[seat];
    if (lost !== undefined) {
      const { queueLoss } = lost;
      await takeOut(playerId, lost, { restKept: queue.length > 0, queueLoss });
      if (queueLoss === 'QueuePaused') {
        await tx.player.update({
          where: { id: playerId },
          data: { queuePaused: true },
        });
      }
    } else if (swapped !== undefined) {
      await tx.queuedCard.update({
        where: {
          playerId_poolCardId: { playerId, poolCardId: swapped.out },
        },
        data: { poolCardId: swapped.in },
      });
    }
  }
}

/**
 * Persists what each of `picks`, just made by a pick import in the draft
 * `draftId` and all its picks, does, in pick order. The draft is read once,
 * and the engine's `pickImportEffects` applies each pick to its queues in
 * turn. Only where each lands is persisted: on the plan board of the queued
 * copy it accounts for in its picker's queue, as the picks before it left
 * the queues, or on the mainboard. Nothing is taken out of queues one by
 * one: every queue in the draft is emptied instead, so no imported pick has
 * queued cards to put back.
 */
export async function persistPickImportEffects(
  tx: Transaction,
  draftId: string,
  picks: readonly MadePick[],
): Promise<void> {
  const turnRead = await readTurn(tx, draftId);
  const playerIds = turnRead.players.map((player) => player.id);
  // Stryker disable next-line ArrowFunction,ArithmeticOperator: a behaviour change the specs can't reach, not an equivalent mutant: picks are inserted in number order, imports included, and never updated while this read returns them, so the specs' database returns them in that order without the sort, but a real Postgres's vacuum can reorder rows. The pick import's `findMany` has no `orderBy` of its own.
  const inOrder = picks.toSorted((a, b) => a.number - b.number);
  const { state, pool } = engineView(turnRead);
  const effects = pickImportEffects(
    inOrder.map((pick) => ({
      number: pick.number,
      seat: playerIds.indexOf(pick.playerId),
      poolCardId: pick.poolCardId,
    })),
    state.queues,
    pool,
  );
  await tx.plannedCard.createMany({
    data: effects.map(({ landsOn }, at) => ({
      playerId: inOrder[at].playerId,
      poolCardId: inOrder[at].poolCardId,
      pickId: inOrder[at].id,
      board: landsOn,
    })),
  });
  await tx.queuedCard.deleteMany({ where: { player: { draftId } } });
}

/**
 * Undoes what the pick `pickId` did to queues, before it is deleted: puts
 * back what it took out of them, in the order the engine's `queueAfterUndo`
 * gives and each on the plan board it was on, and sets queue picking again
 * each queue the pick paused, leaving every other queue's state alone. That
 * includes the cards a pick made before pause queue replaced clear queue
 * cleared. Deleting the pick then forgets them, and takes it out of its
 * player's plan (`onDelete: Cascade`).
 */
export async function undoPickEffects(
  tx: Transaction,
  pickId: string,
): Promise<void> {
  const takenOut = await tx.takenOutQueuedCard.findMany({
    where: { pickId },
    orderBy: { position: 'asc' },
    select: {
      playerId: true,
      poolCardId: true,
      position: true,
      board: true,
      restKept: true,
      queueLoss: true,
    },
  });
  for (const playerId of new Set(takenOut.map((card) => card.playerId))) {
    const restored = takenOut.filter((card) => card.playerId === playerId);
    if (restored.some((card) => card.queueLoss === 'QueuePaused')) {
      await tx.player.update({
        where: { id: playerId },
        data: { queuePaused: false },
      });
    }
    const since = await tx.queuedCard.findMany({
      where: { playerId },
      orderBy: { position: 'asc' },
      select: { poolCardId: true, position: true, board: true },
    });
    const order = queueAfterUndo(
      since.map(toQueuedCardAt),
      restored.map(toQueuedCardAt),
      {
        restKept: restored[0].restKept,
      },
    );
    await tx.queuedCard.deleteMany({ where: { playerId } });
    await tx.queuedCard.createMany({
      data: order.map(({ card, board }, position) => ({
        playerId,
        poolCardId: card,
        position,
        board,
      })),
    });
  }
}
