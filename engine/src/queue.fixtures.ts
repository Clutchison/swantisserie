// Test-only queue builders, shared by the queue, queue picks, copies,
// cascade and pick import specs.
// Production code doesn't import this module, and the engine's public entry
// doesn't export it.
import type { PlanBoard, QueuedCardAt, QueuedCopy } from './queue.js';

/** Queued copies of `cards`, in order: those in `sideboard` on the sideboard, the rest on the mainboard. */
export function onBoards(
  cards: readonly string[],
  sideboard: readonly string[] = [],
): QueuedCopy[] {
  return cards.map((card) => ({
    card,
    board: sideboard.includes(card) ? 'Sideboard' : 'Mainboard',
  }));
}

/**
 * A queued card at `position`, on the mainboard unless `board` says
 * otherwise: a row carrying a field of the caller's, as the api's do.
 */
export function queuedAt(
  card: string,
  position: number,
  board: PlanBoard = 'Mainboard',
): QueuedCardAt {
  return { card, position, board };
}
