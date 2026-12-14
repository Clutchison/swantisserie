import type { DraftView, QueueView } from 'contract';
import type { Observable } from 'rxjs';
import type { SentChange } from '../changes';
import type { DraftStore } from './draft-store';
import { QUEUE_CHANGE_FAILED } from './drafts';

/** A change to the draft, as `draftChange` takes it. */
export type DraftChange = Omit<SentChange, 'request'> & {
  /** The request that changes the draft, answering with the draft it made. */
  request: () => Observable<DraftView>;
  /** What else to wait for before the change counts as made, once the draft has answered. */
  settled?: () => Promise<unknown>;
};

/**
 * A change to the draft for `Changes.make`, sent through `store`: the draft
 * it answers with is shown, and a refusal catches up the draft, as
 * `DraftStore.changeDraft` does, so it names no catch-up as its `reread`.
 */
export function draftChange(
  store: DraftStore,
  { request, settled, ...change }: DraftChange,
): SentChange {
  return {
    ...change,
    request: async () => {
      await store.changeDraft(request());
      await settled?.();
    },
  };
}

/** A change to the signed-in player's queue, as `queueChange` takes it. */
export type QueueChange = Omit<SentChange, 'request' | 'reread' | 'failure'> & {
  /** The request that changes the queue, answering with the queue it made. */
  request: () => Observable<QueueView>;
  /** What its failure says, as `SentChange`'s: QUEUE_CHANGE_FAILED unless given. */
  failure?: SentChange['failure'];
  /** Puts back what the page showed early of the change, should it fail. */
  putBack?: () => void;
  /** What to do once the queue has answered, before the change counts as made. */
  settled?: () => void;
};

/**
 * A change to the signed-in player's queue for `Changes.make`, sent through
 * `store`: the queue it answers with is shown, and a failure re-reads the
 * queue, as `DraftStore.changeQueue` does. A refusal means the draft has
 * moved on, e.g. a card was lost, so it catches up the draft as its
 * `reread`, so the pick that moved it shows.
 */
export function queueChange(
  store: DraftStore,
  { request, putBack, settled, failure = QUEUE_CHANGE_FAILED, ...change }: QueueChange,
): SentChange {
  return {
    ...change,
    failure,
    request: async () => {
      await store.changeQueue(request(), { putBack });
      settled?.();
    },
    reread: () => store.catchUp(),
  };
}
