import { DialogRef } from '@angular/cdk/dialog';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  Injector,
  input,
  linkedSignal,
  untracked,
} from '@angular/core';
import {
  ChangeFailure,
  Changes,
  ChangeStatus,
  failurePlaces,
  FocusKey,
  SendsChange,
} from '../changes';
import { settled } from '../reread';
import { DraftStore } from './draft-store';
import { cardsNoun, QUEUE_CHANGE_FAILED, queueStateChangeName } from './drafts';
import { QueueApi } from './queue-api';

/**
 * Where a confirm's failure shows: above the cards, for cards refused as the
 * queue would now pick others; any other failure the Queue pane says, as the
 * dialog closes.
 */
const PLACES = failurePlaces('confirm');

/** The Set queue picking dialog's heading's id, which names the dialog. */
export const QUEUE_PICKING_HEADING = 'queue-picking-heading';

/**
 * How the Set queue picking dialog ended, once it did more than cancel: the
 * queue set queue picking, a failure to say, or, after a refusal, nothing
 * left to confirm, as the queue read again picks no cards.
 */
export type QueuePickingResult =
  { outcome: 'made' } | { outcome: 'failed'; message: string } | { outcome: 'none-to-pick' };

/**
 * The Set queue picking dialog, opened on the dialog shell when a player
 * sets their queue to queue picking on their own turn: it names the cards
 * the queue picks before another player picks, and sets it queue picking,
 * picking them, once the player confirms. Should the api refuse them, as the
 * queue would now pick others, it says so, catches up, and names the cards
 * as they now are to confirm; if there are none, it closes, as there is
 * nothing to ask. Should its cards drop to none otherwise, as when the turn
 * passes while it is open, it closes as Cancel does. It opens on Cancel,
 * which leaves the queue paused, and closes once the change is made, or
 * fails for any other reason.
 */
@Component({
  selector: 'app-queue-picking-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ChangeFailure, ChangeStatus, FocusKey, SendsChange],
  providers: [Changes],
  templateUrl: './queue-picking-dialog.html',
  styleUrls: ['../dialog.scss', './queue-picking-dialog.scss'],
})
export class QueuePickingDialog {
  private readonly queueApi = inject(QueueApi);
  private readonly store = inject(DraftStore);
  private readonly dialogRef = inject<DialogRef<QueuePickingResult>>(DialogRef);
  private readonly changes = inject(Changes);
  private readonly injector = inject(Injector);

  protected readonly headingId = QUEUE_PICKING_HEADING;
  /** The confirm button's text, the name the play/pause button gives the same change. */
  protected readonly confirmName = queueStateChangeName(true);
  /** The cards the queue picks before another player picks, as they are now. */
  protected readonly picks = this.store.queuePicks;
  /** How many cards it picks, as it says it. */
  protected readonly picksText = computed(
    () => `${this.picks().length} ${cardsNoun(this.picks().length)}`,
  );
  /**
   * Whether it opened on a refusal of queue picking with none, as the queue
   * would pick cards after all: the player asked for queue picking already.
   */
  readonly afterRefusal = input(false);
  /**
   * Whether a change is in flight under the dialog's `Changes`: setting it
   * queue picking, or reading its cards again, which is sent as one. While it
   * is, the confirm is marked busy and ignores presses.
   */
  private readonly confirming = this.changes.changing;
  protected readonly places = PLACES;
  /** Whether the cards may change before they can be confirmed: they are being read again. */
  protected readonly rereading = this.store.rereadingQueuePicks;
  /**
   * Whether the player asked for queue picking, by a refusal it opened on or
   * by confirming cards since refused, and the re-read since has yet to
   * settle on cards to confirm. Once it has, the cards are what is asked,
   * and none of them is confirmed yet.
   */
  private readonly askedBeforeReread = linkedSignal(() => this.afterRefusal());

  constructor() {
    // While the cards are read again they may change, so the confirm is
    // busy until they settle, keeping focus.
    effect(() => {
      if (!this.rereading()) return;
      // Sent as a change, so the confirm is marked busy and keeps focus while the cards are re-read,
      // leaving why the cards were refused showing.
      untracked(
        () =>
          void this.changes.make({
            request: () => this.cardsSettled(),
            place: PLACES.confirm,
            clears: [],
            failure: QUEUE_CHANGE_FAILED,
          }),
      );
    });
    // Once the cards settle on none, with the confirm no longer busy, there is
    // nothing to confirm. Should a refusal's re-read settle on none, the
    // player asked for queue picking already, so it is set queue picking with
    // none. Otherwise, as when the turn passes while it is open, the dialog
    // closes as Cancel does: the player confirmed nothing.
    effect(() => {
      if (this.confirming() || this.rereading()) return;
      if (this.picks().length > 0) {
        untracked(() => this.askedBeforeReread.set(false));
        return;
      }
      const asked = this.askedBeforeReread();
      untracked(() => this.dialogRef.close(asked ? { outcome: 'none-to-pick' } : undefined));
    });
  }

  protected close() {
    this.dialogRef.close();
  }

  /**
   * Sets the queue queue picking with the cards named, and closes, unless
   * they were refused as the queue would now pick others: then it says why,
   * and the confirm stays busy, keeping focus, until the cards are read
   * again. Any other failure closes it, for the Queue pane to say; a refusal
   * catches up the draft.
   */
  protected async confirm() {
    // `make` would ignore the press too, but answer as if it failed, which would close the dialog.
    if (this.confirming()) return;
    let picksChanged = false;
    const made = await this.changes.make({
      request: async () => {
        await this.store.changeQueue(
          this.queueApi.setQueuePicking(
            this.store.id(),
            this.picks().map((card) => card.poolCardId),
          ),
        );
        this.dialogRef.close({ outcome: 'made' });
      },
      place: PLACES.confirm,
      failure: QUEUE_CHANGE_FAILED,
      reread: async (refusal) => {
        picksChanged = this.store.caughtUpOnQueuePicks(refusal);
        if (!picksChanged) return this.store.catchUp();
        this.askedBeforeReread.set(true);
        await this.cardsSettled();
      },
    });
    if (made || picksChanged) return;
    this.dialogRef.close({ outcome: 'failed', message: this.changes.failureAt(PLACES.confirm)! });
  }

  /**
   * Answers once the cards are no longer being read again, or the dialog has
   * closed. Should they have settled on cards, those are what is asked, none
   * of them confirmed yet; this says so at once, before anything else can
   * change them, such as an undo.
   */
  private async cardsSettled() {
    await settled(this.rereading, this.injector);
    if (this.picks().length > 0) this.askedBeforeReread.set(false);
  }
}
