import { DialogRef } from '@angular/cdk/dialog';
import { PlatformLocation } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { MAX_FEEDBACK_LENGTH, type FeedbackRequest } from 'contract';
import { firstValueFrom } from 'rxjs';
import { ChangeFailure, Changes, ChangeStatus, failurePlaces, SendsChange } from '../changes';

/** The id of the feedback dialog's heading, which names it. */
export const FEEDBACK_HEADING = 'feedback-heading';

/**
 * The dialog a signed-in guild member sends feedback to the app admins from,
 * opened on the dialog shell. It opens on its field.
 */
@Component({
  selector: 'app-feedback-dialog',
  imports: [ChangeFailure, ChangeStatus, SendsChange],
  providers: [Changes],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './feedback-dialog.html',
  styleUrls: ['../dialog.scss', './feedback-dialog.scss'],
})
export class FeedbackDialog {
  private readonly http = inject(HttpClient);
  private readonly location = inject(PlatformLocation);
  private readonly closeButton = viewChild<ElementRef<HTMLButtonElement>>('closeButton');
  private readonly destroyRef = inject(DestroyRef);
  private readonly dialogRef = inject(DialogRef);
  private readonly changes = inject(Changes);

  protected readonly headingId = FEEDBACK_HEADING;
  /** The thanks' id, which Close, focused on success, is described by. */
  protected readonly thanksId = 'feedback-thanks';
  protected readonly maxFeedbackLength = MAX_FEEDBACK_LENGTH;
  /** Its form's id, which Submit, outside the form in the action row, submits it by. */
  protected readonly formId = 'feedback-form';
  protected readonly message = signal('');
  protected readonly places = PLACES;
  /** Whether the feedback was sent, so the dialog thanks the sender. */
  protected readonly sent = signal(false);
  /** Submit is disabled only while there's nothing to send; while sending, it is busy, keeping focus. */
  protected readonly canSubmit = computed(() => !!this.message().trim());

  constructor() {
    // Success removes the focused field, which would drop focus to the page.
    effect(() => this.closeButton()?.nativeElement.focus());
  }

  /** The current page's path, query and hash: never its scheme or host. */
  private pagePath() {
    const { pathname, search, hash } = this.location;
    return `${pathname}${search}${hash}`;
  }

  protected close() {
    this.dialogRef.close();
  }

  /** Sends the feedback: on failure focus is back on Submit, and on success Close takes it. */
  protected submit() {
    return this.changes.make({
      request: async () => {
        await firstValueFrom(
          // Closing the dialog discards the feedback, even mid-send.
          this.http
            .post('/api/feedback', {
              message: this.message(),
              pagePath: this.pagePath(),
            } satisfies FeedbackRequest)
            .pipe(takeUntilDestroyed(this.destroyRef)),
        );
        this.sent.set(true);
      },
      place: PLACES.form,
      failure: "Couldn't send your feedback. Try again.",
    });
  }
}

/** The dialog's one failure place, in its form after the field. */
const PLACES = failurePlaces('form');
