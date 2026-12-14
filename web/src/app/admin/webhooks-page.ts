import { HttpClient, httpResource } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, Injector } from '@angular/core';
import { FormBuilder, ReactiveFormsModule } from '@angular/forms';
import {
  MAX_WEBHOOK_NAME_LENGTH,
  type WebhookWithUrlView,
  type NewWebhookRequest,
  type WebhookRenameRequest,
  type WebhookUrlReplaceRequest,
} from 'contract';
import { tap, type Observable } from 'rxjs';
import {
  ChangeFailure,
  Changes,
  ChangeStatus,
  failurePlace,
  failurePlaces,
  hasApiMessage,
  type FailurePlace,
  type SentChange,
  SendsChange,
} from '../changes';
import { Loaded, LoadBlock } from '../loading/load-block';
import { Questions } from '../question-dialog';
import { rereadOnceSaved } from '../reread';

const API = '/api/admin/webhooks';

/** The page's fixed failure place: the Add form's, before it. */
const PLACES = failurePlaces('add');

/** Where a change from `webhook`'s row shows its failure: in that row. */
const rowPlace = (webhook: WebhookWithUrlView['id']) => failurePlace(`webhook ${webhook}`);

/**
 * Where app admins add, rename, replace the URLs of and remove the webhooks
 * drafts announce to, and see which are gone. One change saves at a time,
 * and focus stays near the control it was sent from.
 */
@Component({
  selector: 'app-webhooks-page',
  imports: [ChangeFailure, ChangeStatus, LoadBlock, Loaded, ReactiveFormsModule, SendsChange],
  providers: [Changes],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './webhooks-page.html',
  styleUrls: ['../page.scss', './webhooks-page.scss'],
})
export class WebhooksPage {
  private readonly http = inject(HttpClient);
  private readonly changes = inject(Changes);
  private readonly questions = inject(Questions);
  private readonly injector = inject(Injector);

  protected readonly webhooks = httpResource<WebhookWithUrlView[]>(() => API);
  // Validated by the API, whose messages say exactly what to fix.
  protected readonly form = inject(FormBuilder).nonNullable.group({ name: '', url: '' });
  protected readonly maxNameLength = MAX_WEBHOOK_NAME_LENGTH;
  protected readonly places = PLACES;
  protected readonly rowPlace = rowPlace;

  protected async add() {
    const webhook = this.form.getRawValue() satisfies NewWebhookRequest;
    if (await this.save(PLACES.add, () => this.http.post(API, webhook))) this.form.reset();
  }

  /**
   * Renames `webhook` to what its row's `field` holds. A rename that fails,
   * refused or not sent through a lost connection, puts the stored name
   * back, so the row shows what is stored.
   */
  protected async rename(webhook: WebhookWithUrlView, field: HTMLInputElement) {
    const name = field.value;
    await this.save(
      rowPlace(webhook.id),
      () => this.http.patch(`${API}/${webhook.id}`, { name } satisfies WebhookRenameRequest),
      { failed: () => (field.value = webhook.name) },
    );
  }

  /**
   * Replaces `webhook`'s URL with what its row's New URL `field` holds,
   * emptying the field once it saves. A refused URL stays, to be corrected.
   */
  protected async replaceUrl(webhook: WebhookWithUrlView, field: HTMLInputElement) {
    const url = field.value;
    const replaced = await this.save(rowPlace(webhook.id), () =>
      this.http.put(`${API}/${webhook.id}/url`, { url } satisfies WebhookUrlReplaceRequest),
    );
    if (replaced) field.value = '';
  }

  /**
   * Removes `webhook`, once the app admin goes ahead. The question is part of
   * the change, so focus goes back on Remove if they think better of it.
   */
  protected async remove(webhook: WebhookWithUrlView) {
    await this.save(rowPlace(webhook.id), () => this.http.delete(`${API}/${webhook.id}`), {
      ask: () =>
        this.questions.ask(
          {
            question: `Remove ${webhook.name}?`,
            detail: 'Drafts that announce there will announce nowhere.',
            action: 'Remove',
          },
          this.injector,
        ),
    });
  }

  /**
   * Sends the change `request` makes from `place`, once the app admin goes
   * ahead with what it `ask`s, then shows the list as it now is; answers
   * whether it was made. A failure shows at `place`, saying the api's
   * message, and `failed` runs once the change fails: refused, or not sent
   * through a lost connection. It is a callback, not a test of the answer,
   * because the answer is also false when the app admin thinks better of
   * it or a click is held while another change saves, and a rename must
   * not then reset the name typed.
   */
  private save(
    place: FailurePlace,
    request: () => Observable<unknown>,
    { ask, failed }: Pick<SentChange, 'ask'> & { failed?: () => void } = {},
  ): Promise<boolean> {
    return this.changes.make({
      ask,
      request: rereadOnceSaved(
        () => request().pipe(tap({ error: () => failed?.() })),
        this.webhooks,
        this.injector,
      ),
      place,
      failure: (err) =>
        hasApiMessage(err)
          ? err.error.message
          : 'Saving failed. Check your connection and try again.',
    });
  }
}
