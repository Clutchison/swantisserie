import { HttpClient, httpResource } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import {
  DEFAULT_PICKS_PER_PLAYER,
  MAX_CUBE_LINK_LENGTH,
  MAX_DRAFT_NAME_LENGTH,
  MAX_PICKS_PER_PLAYER,
  MAX_POOL_QUERY_LENGTH,
  MIN_PICKS_PER_PLAYER,
  type DraftCreationProblem,
  type DraftView,
  type NewDraftRequest,
  type NewPoolSourceRequest,
  type Platform,
  type PoolSourceKind,
  type SetListEntryView,
  type WebhookView,
} from 'contract';
import { doublePicksProblem, doublePicksRule, MIN_DOUBLE_PICKS, startingDoublePicks } from 'engine';
import { firstValueFrom } from 'rxjs';
import { Changes, ChangeStatus, failurePlaces, hasApiMessage, SendsChange } from '../changes';
import type { DraftProblem } from './drafts';
import { SetListPicker } from './set-list-picker';
import { ViewerDrafts } from './viewer-drafts';
import { ToggleButton } from '../toggle-button';

/**
 * The double picks a draft starts with when the organizer turns them on, unless
 * picks per player are fewer (the engine's `startingDoublePicks`).
 */
const DEFAULT_DOUBLE_PICKS = 20;

/** What was typed for each pool source, whichever is chosen. */
interface PoolSourceFields {
  'pool-query': { poolQuery: string };
  cube: { cubeLink: string };
  'set-list': { setList: SetListEntryView[] };
}

@Component({
  selector: 'app-create-draft-page',
  imports: [
    ChangeStatus,
    ReactiveFormsModule,
    RouterLink,
    SendsChange,
    SetListPicker,
    ToggleButton,
  ],
  providers: [Changes],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './create-draft-page.html',
  styleUrls: ['../page.scss', './drafts.scss', './create-draft-page.scss'],
})
export class CreateDraftPage {
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);
  private readonly viewerDrafts = inject(ViewerDrafts);
  private readonly fb = inject(FormBuilder).nonNullable;
  private readonly changes = inject(Changes);

  // Validated by the API, whose messages say exactly what to fix.
  protected readonly form = this.fb.group({
    name: '',
    poolSource: 'pool-query' as PoolSourceKind,
    // One group per pool source, so each keeps what was typed while another is chosen.
    poolSources: this.fb.group({
      'pool-query': this.fb.group({ poolQuery: '' }),
      cube: this.fb.group({ cubeLink: '' }),
      'set-list': this.fb.group({ setList: this.fb.control<SetListEntryView[]>([]) }),
    } satisfies Record<PoolSourceKind, unknown>),
    picksPerPlayer: DEFAULT_PICKS_PER_PLAYER,
    // Null for a number field left blank. Sent only while Double picks is pressed.
    doublePicks: this.fb.control<number | null>(DEFAULT_DOUBLE_PICKS),
    platform: 'Arena' as Platform,
    webhookId: null as string | null,
  });
  protected readonly platforms: Platform[] = ['Arena', 'MTGO'];
  protected readonly maxNameLength = MAX_DRAFT_NAME_LENGTH;
  protected readonly maxPoolQueryLength = MAX_POOL_QUERY_LENGTH;
  protected readonly maxCubeLinkLength = MAX_CUBE_LINK_LENGTH;
  protected readonly minPicksPerPlayer = MIN_PICKS_PER_PLAYER;
  /** Also the step between allowed numbers: one double turn's picks. */
  protected readonly minDoublePicks = MIN_DOUBLE_PICKS;
  protected readonly maxPicksPerPlayer = MAX_PICKS_PER_PLAYER;
  protected readonly poolSource = toSignal(this.form.controls.poolSource.valueChanges, {
    initialValue: this.form.controls.poolSource.value,
  });
  protected readonly picksPerPlayer = toSignal(this.form.controls.picksPerPlayer.valueChanges, {
    initialValue: this.form.controls.picksPerPlayer.value,
  });
  private readonly doublePicks = toSignal(this.form.controls.doublePicks.valueChanges, {
    initialValue: this.form.controls.doublePicks.value,
  });
  /** Whether Double picks is pressed, showing the number of them. */
  protected readonly doublePicksOn = signal(false);
  /**
   * Why the number of double picks would be refused, by the engine's rule the
   * api enforces too (ADR 0004); null while Double picks is unpressed or the
   * number is allowed.
   */
  protected readonly doublePicksProblem = computed(() => {
    if (!this.doublePicksOn()) return null;
    const doublePicks = this.doublePicks();
    // A field left blank: the rule says what to give.
    if (doublePicks === null) return doublePicksRule(this.picksPerPlayer());
    return doublePicksProblem(doublePicks, this.picksPerPlayer());
  });
  protected readonly platform = toSignal(this.form.controls.platform.valueChanges, {
    initialValue: this.form.controls.platform.value,
  });
  private readonly webhookResource = httpResource<WebhookView[]>(() => '/api/webhooks');
  // If they fail to load, the draft can still be created to post nowhere.
  protected readonly webhooks = computed(() =>
    this.webhookResource.hasValue() ? this.webhookResource.value() : [],
  );
  protected readonly webhooksLoading = this.webhookResource.isLoading;
  protected readonly webhooksFailed = computed(() => !!this.webhookResource.error());
  /** Create draft is sending, while the api checks the pool. */
  protected readonly saving = this.changes.changing;
  /** Why the latest Create draft failed, with the cards or warnings the api named. */
  private readonly lastProblem = signal<DraftProblem | null>(null);
  /**
   * Why creating the draft failed, while its failure shows: the module's
   * message, with the card lists or warnings the api named.
   */
  protected readonly problem = computed((): DraftProblem | null => {
    const message = this.changes.failureAt(PLACES.problem);
    const problem = this.lastProblem();
    return message === null || problem === null ? null : { ...problem, message };
  });

  constructor() {
    // Most drafts post to the usual channel, so start on the first that isn't gone.
    effect(() => {
      const first = this.webhooks().find((webhook) => !webhook.gone);
      if (first) this.form.controls.webhookId.setValue(first.id);
    });
  }

  /**
   * Presses or unpresses Double picks. Pressing starts the number afresh at
   * the default, or at the largest even number the picks per player allow.
   */
  protected toggleDoublePicks() {
    const on = !this.doublePicksOn();
    if (on) {
      this.form.controls.doublePicks.setValue(
        startingDoublePicks(this.picksPerPlayer(), DEFAULT_DOUBLE_PICKS),
      );
    }
    this.doublePicksOn.set(on);
  }

  /** The form's fields as the API takes them, with only the pool source chosen. */
  private requestBody() {
    // Each field named, as `satisfies` doesn't catch an extra field that arrives by spread.
    const { name, poolSource, poolSources, picksPerPlayer, doublePicks, platform, webhookId } =
      this.form.getRawValue();
    return {
      name,
      poolSource: poolSourceRequest(poolSource, poolSources),
      picksPerPlayer,
      // Checked by `doublePicksProblem` before sending, so a number while pressed.
      doublePicks: this.doublePicksOn() ? (doublePicks ?? 0) : 0,
      platform,
      webhookId,
    } satisfies NewDraftRequest;
  }

  /**
   * Creates the draft and goes to its page. A press while it checks the pool
   * sends nothing, and a failure keeps focus on Create draft.
   */
  protected create() {
    // Refused inline already, where the field says why.
    if (this.doublePicksProblem()) return;
    return this.changes.make({
      request: async () => {
        // The API checks the pool with Scryfall, and a cube with CubeCobra too,
        // which can take a moment.
        const draft = await firstValueFrom(
          this.http.post<DraftView>('/api/drafts', this.requestBody()),
        );
        // Not pushed to the organizer, who isn't a player yet: the draft list lists it from this.
        this.viewerDrafts.created(draft);
        await this.router.navigate(['/drafts', draft.id]);
      },
      place: PLACES.problem,
      // Kept whole, for the card lists or warnings the page shows with its message.
      failure: (err) => {
        const problem = problemFrom(err);
        this.lastProblem.set(problem);
        return problem.message;
      },
    });
  }
}

/** Create draft's one failure place, which its own markup shows, before the actions. */
const PLACES = failurePlaces('problem');

/** The chosen pool source as the API takes it, leaving out what was typed for the others. */
function poolSourceRequest(kind: PoolSourceKind, fields: PoolSourceFields): NewPoolSourceRequest {
  switch (kind) {
    case 'pool-query':
      return { kind, poolQuery: fields[kind].poolQuery };
    case 'cube':
      return { kind, cubeLink: fields[kind].cubeLink };
    case 'set-list':
      return { kind, setList: fields[kind].setList };
  }
}

function problemFrom(err: unknown): DraftProblem {
  if (hasApiMessage(err)) {
    return err.error as DraftCreationProblem;
  }
  // Stryker disable next-line StringLiteral: the template branches only on `not-on-platform`, `unidentified-cards` and `query-rejected`, and shows the message alone otherwise.
  const error = 'request-failed';
  return {
    error,
    message: 'Creating the draft failed. Check your connection and try again.',
  };
}
