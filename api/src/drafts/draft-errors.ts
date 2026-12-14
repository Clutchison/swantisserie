import type {
  CloseRefusal,
  CubeLinkProblem,
  FreezeRefusal,
  PickRefusal,
  PoolQueryProblem,
  StartRefusal,
  UndoRefusal,
} from 'contract';
import { MAX_PLAYERS } from 'engine';
import { Prisma } from '../generated/prisma/client.js';

export class PoolQueryError extends Error {
  constructor(readonly problem: PoolQueryProblem) {
    super(problem.message);
  }
}

export class CubeLinkError extends Error {
  constructor(readonly problem: CubeLinkProblem) {
    super(problem.message);
  }
}

/**
 * Says how many of a pool source's cards (`where`, e.g. "in this cube")
 * aren't on the platform.
 */
export function notOnPlatformMessage(
  count: number,
  where: string,
  platform: string,
): string {
  return count === 1
    ? `1 card ${where} is not on ${platform}.`
    : `${count} cards ${where} are not on ${platform}.`;
}

/**
 * Says how many of a cube's cards CubeCobra links to no Scryfall card. It
 * doesn't call them custom cards: CubeCobra's answer doesn't say so.
 */
export function unidentifiedCardsMessage(count: number): string {
  return count === 1
    ? 'CubeCobra doesn’t link 1 card in this cube to a Scryfall card, so it can’t be in a pool.'
    : `CubeCobra doesn’t link ${count} cards in this cube to a Scryfall card, so they can’t be in a pool.`;
}

/** Thrown when a draft is given a webhook that doesn't exist, e.g. one just removed. */
export class UnknownWebhookError extends Error {
  constructor() {
    super('That webhook has been removed. Choose another.');
  }
}

/** Thrown when a draft is given a webhook that is gone. */
export class GoneWebhookChosenError extends Error {
  constructor() {
    super('That webhook is gone. Choose another.');
  }
}

/**
 * Throws UnknownWebhookError if the webhook doesn't exist, and
 * GoneWebhookChosenError if it is gone: either can't be chosen for a draft.
 * Choosing none (null) is always allowed.
 */
export async function refuseUnchoosableWebhook(
  db: Pick<Prisma.TransactionClient, 'webhook'>,
  webhookId: string | null,
): Promise<void> {
  if (webhookId === null) return;
  const webhook = await db.webhook.findUnique({
    where: { id: webhookId },
    select: { goneAt: true },
  });
  if (!webhook) throw new UnknownWebhookError();
  if (webhook.goneAt) throw new GoneWebhookChosenError();
}

/** Rethrows a failed save of a draft, as UnknownWebhookError if its webhook doesn't exist. */
export function rethrowMissingWebhook(err: unknown): never {
  if (
    err instanceof Prisma.PrismaClientKnownRequestError &&
    err.code === 'P2003'
  ) {
    throw new UnknownWebhookError();
  }
  throw err;
}

/** Thrown when a change only allowed in Lobby is tried after the draft started. */
export class DraftStartedError extends Error {
  constructor() {
    super('This draft has started.');
  }
}

/**
 * Thrown when a change only allowed in Lobby finds the draft was just
 * cancelled. Its message is for logs only: DraftErrorsFilter answers the
 * client with a bare 404.
 */
export class DraftGoneError extends Error {
  constructor() {
    super('This draft was cancelled.');
  }
}

/**
 * Thrown when a viewer asks for a draft they may not see: for now, one that
 * doesn't exist. Its message is for logs only: DraftErrorsFilter answers the
 * client with a bare 404.
 */
export class CannotSeeDraftError extends Error {
  constructor() {
    super('There is no such draft.');
  }
}

/**
 * Thrown when a viewer asks to do something their draft powers don't allow.
 * Its message is for logs only: DraftErrorsFilter answers the client with a
 * bare 403.
 */
export class NoDraftPowerError extends Error {
  constructor() {
    super('You can’t do that in this draft.');
  }
}

/**
 * Thrown when someone who isn't playing in a draft asks to pick, for a queue
 * or plan, or to join, leave, drop from, be reinstated in or change their
 * ready in its tournament.
 */
export class NotAPlayerError extends Error {
  constructor(what: 'queues' | 'plans' | 'picks' | 'tournaments') {
    super(
      what === 'picks'
        ? 'Only the draft’s players can pick.'
        : what === 'tournaments'
          ? 'Only the draft’s players can take part in its tournament.'
          : // A plan is the player's deck (ADR 0018), and players read this.
            `Only the draft’s players have ${what === 'plans' ? 'decks' : what}.`,
    );
  }
}

/** Thrown when a seat order doesn't list exactly the draft's players. */
export class PlayersChangedError extends Error {
  constructor() {
    super('The players have changed. Reload and try again.');
  }
}

/** Thrown when a player is added to a draft that has as many as it can. */
export class DraftFullError extends Error {
  constructor() {
    super(`A draft can have at most ${MAX_PLAYERS} players.`);
  }
}

/** Thrown when removing a bot the draft doesn't have. */
export class UnknownBotError extends Error {
  constructor() {
    super('That bot isn’t in this draft.');
  }
}

export class StartRefusedError extends Error {
  constructor(readonly refusal: StartRefusal) {
    super(refusal.message);
  }
}

/** Thrown when a pick import's file can't be imported, with all that's wrong with it. */
export class PickImportRefusedError extends Error {
  constructor(readonly problems: string[]) {
    super('This file can’t be imported.');
  }
}

export class PickRefusedError extends Error {
  constructor(readonly refusal: PickRefusal) {
    super(refusal.message);
  }
}

export class UndoRefusedError extends Error {
  constructor(readonly refusal: UndoRefusal) {
    super(refusal.message);
  }
}

export class FreezeRefusedError extends Error {
  constructor(readonly refusal: FreezeRefusal) {
    super(refusal.message);
  }
}

export class CloseRefusedError extends Error {
  constructor(readonly refusal: CloseRefusal) {
    super(refusal.message);
  }
}
