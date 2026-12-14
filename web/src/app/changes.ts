import { HttpErrorResponse } from '@angular/common/http';
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  Directive,
  effect,
  ElementRef,
  inject,
  Injectable,
  Injector,
  input,
  Renderer2,
  signal,
  TemplateRef,
  ViewContainerRef,
} from '@angular/core';
import type { DraftRefusal } from 'contract';

/** A control focus can be put back on, by its key. */
interface FocusTarget {
  readonly element: HTMLElement;
  readonly key: () => string;
}

/** Where focus was when a change was sent: the keys of the controls to put it back on, in order of preference. */
type Press = string[];

declare const failurePlaceBrand: unique symbol;

/**
 * Where a failed change's message shows: an `appChangeFailure` slot, or a
 * place its component reads with `failureAt`. Made only by `failurePlaces`
 * or `failurePlace`, so a place a component never declared doesn't compile.
 */
export type FailurePlace = string & { readonly [failurePlaceBrand]: true };

/** A component's failure places, by name: `failurePlaces('header', 'queue').header`. */
export function failurePlaces<const K extends string>(
  ...names: K[]
): Readonly<Record<K, FailurePlace>> {
  return Object.fromEntries(names.map((name) => [name, name])) as unknown as Record<
    K,
    FailurePlace
  >;
}

/** A failure place made at run time, such as one for a list row by its key. */
export function failurePlace(key: string): FailurePlace {
  return key as FailurePlace;
}

/**
 * A change for `Changes.make` to send, and what to do should it fail. A
 * change to the draft is made with `draftChange`, and one to the player's
 * queue with `queueChange`, both in `web/src/app/drafts/draft-changes.ts`:
 * each sends it through the store. `queueChange` names the draft as its
 * `reread`; `draftChange` names none, as `DraftStore.changeDraft` catches
 * up on its own refusals.
 */
export interface SentChange extends SendOptions {
  /**
   * Asks the viewer whatever they must answer before the change is sent,
   * such as a question dialog's, and answers whether they go ahead. Until
   * they do, nothing is sent and no failure is cleared; should they think
   * better of it, the change isn't made. Without it, the change is sent at
   * once, as pressed.
   */
  ask?: () => boolean | Promise<boolean>;
  /** Sends the change: settles once it is made, or throws why it failed. */
  request: () => Promise<unknown>;
  /** Where its failure shows. */
  place: FailurePlace;
  /**
   * The places whose failures sending it clears: every place, unless given,
   * as one change's failure replaces another's. A component whose places
   * each keep their own failure, as the Card detail's notes do, names the
   * change's own place.
   */
  clears?: readonly FailurePlace[];
  /**
   * Where the failure shows now, given `place`, which may have gone from
   * the page since: `place` itself while it shows, else a place that does.
   * Read reactively, as the page changes. Without it, the failure stays at
   * `place`. On the plan tab, for one, a failure from a row that has left
   * its plan board moves to the tab's tools.
   */
  fallback?: (place: FailurePlace) => FailurePlace;
  /**
   * What the failure says, should the api not refuse it with a reason,
   * whose message wins: the copy, or a function that words the failure
   * itself, for a change whose failures carry their own problem.
   */
  failure: string | ((err: unknown) => string);
  /**
   * Whether the failure says `failure` on a refusal too, in place of the
   * api's reason, as for a change whose refusals' reasons were never shown.
   */
  saysFailureOnRefusal?: boolean;
  /**
   * What to read again once the api refuses the change, given the refusal,
   * as what it changed has moved on: for a queue change, the draft
   * (`DraftStore.catchUp`). A request that catches up on its own refusals,
   * as `DraftStore.changeDraft` does, names nothing. Should it answer a
   * promise, `make` awaits it, so the change stays in flight, its failure
   * showing, until that settles, as for a dialog whose refused change is
   * asked again once read.
   */
  reread?: (refusal: unknown) => unknown;
  /** Whether the caller deals with this failure itself: if so, it is neither said nor re-read for. */
  handles?: (err: unknown) => boolean;
}

/** How a change keeps focus and says what it did, for `Changes.make` and `Changes.send`. */
interface SendOptions {
  /**
   * Keys of controls to put focus on, should the control the change was
   * pressed on be gone or disabled once it settles, before the nearest.
   */
  keep?: string[];
  /** What a change made says, for screen readers. */
  status?: string;
  /** Leaves the controls ignoring presses once the change is made, as for one the page leaves on. */
  busyOnceMade?: boolean;
}

/**
 * A change `make` has in flight: the place it was sent from, and, once its
 * sender has gone, which places went with it.
 */
interface Making {
  readonly place: FailurePlace;
  goneWith: ((place: FailurePlace) => boolean) | null;
}

/** A change's failure: what it says, and where it shows. */
interface Failure {
  readonly message: string;
  readonly place: FailurePlace;
  readonly fallback?: (place: FailurePlace) => FailurePlace;
}

/**
 * The changes one component sends, one at a time. While one is in flight
 * the controls that send one ignore presses, and are marked so. Once it
 * settles, keyboard focus is back on the control it was pressed on, found
 * by its key wherever the re-render has put it, or on the nearest control
 * still there should it be gone or disabled; and a change made can say
 * what it did, for screen readers.
 *
 * Provide one per component, mark its controls with `appSendsChange` (or
 * `appFocusKey`, for one that sends nothing), and show `app-change-status`.
 */
@Injectable()
export class Changes {
  private readonly host: HTMLElement = inject(ElementRef).nativeElement;
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  private readonly targets = new Set<FocusTarget>();
  private readonly inFlight = signal(false);
  private readonly said = signal('');
  /** The failures showing, at most one for each place a change was sent from. */
  private readonly failures = signal<readonly Failure[]>([]);
  /**
   * The keys to put focus back on for the change in flight, which `sendMaking`
   * sets: null if focus wasn't here when it was sent.
   */
  private press: Press | null = null;
  /**
   * The change `make` has in flight, by the place it was sent from, and,
   * should its sender have gone since (`clearFailuresFrom`), which places
   * went with it, so its failure has nowhere to show.
   */
  private making: Making | null = null;

  /** A change is in flight: until it settles, the controls that send one ignore presses. */
  readonly changing = this.inFlight.asReadonly();
  /** What the latest change made did, for screen readers. */
  readonly status = this.said.asReadonly();

  /** Adds a control focus can be put back on, until the returned function removes it. */
  register(target: FocusTarget) {
    this.targets.add(target);
    return () => this.targets.delete(target);
  }

  /**
   * Makes `change`, unless another is in flight, and answers whether it was
   * made: whether its request settled. It is sent only once the viewer goes
   * ahead with what it `ask`s, if anything, and only if its sender is still
   * here then. Sending it clears the failures it `clears`. Should it fail,
   * the failure shows at its place, saying the api's refusal message, or
   * else its `failure`; a refusal also reads again what `reread` names.
   * Should asking throw, nothing was sent, so nothing was refused: the
   * failure says its `failure`, and nothing is read again. Focus is kept on
   * the control it was pressed on, or else the first of `keep` here, or
   * else the controls nearest it, those after it first. A change made says
   * `status`; `busyOnceMade` leaves the controls ignoring presses.
   */
  make({
    ask,
    request,
    place,
    clears,
    fallback,
    failure,
    saysFailureOnRefusal,
    reread,
    handles,
    ...options
  }: SentChange) {
    return this.sendMaking(async () => {
      const making: Making = { place, goneWith: null };
      this.making = making;
      const fail = (message: string) => {
        if (making.goneWith) return;
        this.failures.update((failures) => [
          ...failures.filter((shown) => shown.place !== place),
          { message, place, fallback },
        ]);
      };
      try {
        try {
          // Not awaited when it asks nothing, so the change is sent at once, as pressed.
          if (ask && !(await ask())) return false;
        } catch (err) {
          fail(typeof failure === 'string' ? failure : failure(err));
          return false;
        }
        if (making.goneWith) return false;
        this.failures.update((failures) =>
          clears ? failures.filter((shown) => !clears.includes(shown.place)) : [],
        );
        await request();
        return true;
      } catch (err) {
        if (handles?.(err)) return false;
        fail(changeFailure(err, failure, saysFailureOnRefusal));
        if (isRefusal(err)) await this.rereadAfter(reread, err);
        return false;
      } finally {
        this.making = null;
      }
    }, options);
  }

  /**
   * Reads again what `reread` names after `refusal`, waiting for what it
   * answers. Should that fail, the change's own failure, placed already,
   * still says what went wrong, so it is left to say it.
   */
  private async rereadAfter(reread: SentChange['reread'], refusal: unknown) {
    try {
      await reread?.(refusal);
    } catch {
      // The change's failure shows already.
    }
  }

  /**
   * The message of the failure showing at `place` now, else null. Read it
   * into a failure's own markup when the failure shows inside other markup
   * or wording, such as a Card detail note or the failed snapshot's alert,
   * or needs more than a line, such as a pick import's problems; every
   * other failure shows with the alert slot, `appChangeFailure`.
   */
  failureAt(place: FailurePlace): string | null {
    return this.failures().find((failure) => shownAt(failure) === place)?.message ?? null;
  }

  /**
   * Shows `message` at `place`, as the failure of a change sent elsewhere,
   * such as from a dialog, in place of every failure showing; or, from a
   * change's `request`, as a failure it places itself, which its `handles`
   * then claims: unless that change's sender has gone meanwhile, taking
   * `place` with it.
   */
  showFailure(place: FailurePlace, message: string) {
    if (this.making?.goneWith?.(place)) return;
    this.failures.set([{ message, place }]);
  }

  /** Clears the failures showing: all, or only the one showing at `place`. */
  clearFailure(place?: FailurePlace) {
    this.failures.update((failures) =>
      place === undefined ? [] : failures.filter((failure) => shownAt(failure) !== place),
    );
  }

  /**
   * Clears the failures of changes sent from the places `sentFrom` picks,
   * wherever they show now, and of one in flight from them should it fail:
   * those of a component sharing this `Changes` that is going, as its
   * places go with it. A refusal of that change still reads again what its
   * `reread` names.
   */
  clearFailuresFrom(sentFrom: (place: FailurePlace) => boolean) {
    this.failures.update((failures) => failures.filter((failure) => !sentFrom(failure.place)));
    if (this.making && sentFrom(this.making.place)) this.making.goneWith = sentFrom;
  }

  /**
   * Sends the change `work` makes, unless another is in flight, and answers
   * whether it was made: whether `work` settled. Only for a change that
   * can't fail, so has no failure to place, such as Log out, which signs
   * the viewer out whatever the api answers: a change that can fail is
   * made with `make`. Focus and `status` are kept as `make` keeps them.
   */
  send(work: () => Promise<unknown>, options: SendOptions = {}): Promise<boolean> {
    return this.sendMaking(async () => {
      await work();
      return true;
    }, options);
  }

  /**
   * Sends the change `work` makes, unless another is in flight, and answers
   * whether it was made: `work` answers true if so. Focus is kept on the
   * control it was pressed on, or else the first of `keep` here, or else
   * the controls nearest it, those after it first. A change made says
   * `status`. Once made, a change with `busyOnceMade` leaves the controls
   * ignoring presses, as one the page leaves on.
   */
  private async sendMaking(
    work: () => Promise<boolean>,
    {
      // Stryker disable next-line ArrayDeclaration: no control has the key it adds, so putting focus back skips it.
      keep = [],
      status = '',
      busyOnceMade = false,
    }: SendOptions = {},
  ): Promise<boolean> {
    if (this.inFlight()) return false;
    const press = this.pressed(keep);
    this.press = press;
    this.inFlight.set(true);
    this.said.set('');
    // Stryker disable next-line BooleanLiteral: differs only if `work` throws under `busyOnceMade`, and `make`'s work catches every failure; `send` has no caller with `busyOnceMade`.
    let made = false;
    try {
      made = await work();
      if (made) this.said.set(status);
      return made;
    } finally {
      if (!(made && busyOnceMade)) this.inFlight.set(false);
      this.restore(press);
    }
  }

  /**
   * Puts focus back now, as a change shows what it does before it settles,
   * and again once it has. Only for the `work` of a change being sent.
   */
  refocus() {
    this.restore(this.press);
  }

  /** The controls focus can be put back on, in page order. */
  private ordered() {
    return [...this.targets].sort((a, b) =>
      a.element.compareDocumentPosition(b.element) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
    );
  }

  /**
   * The keys to put focus back on, from the control focused here: its own,
   * then `keep`, then the other controls' after it, then before it, nearest
   * first. A control with no key, such as one the change takes away, still
   * places focus among them, though focus can't go back to it. Null, if
   * focus is outside this component or on nothing.
   */
  private pressed(keep: string[]): Press | null {
    const focused = this.host.ownerDocument.activeElement;
    if (!(focused instanceof HTMLElement) || !this.host.contains(focused)) return null;
    const targets = this.ordered();
    const keys = targets.map((target) => target.key());
    const at = targets.findIndex((target) => target.element === focused);
    if (at === -1) return keep;
    // Stryker disable next-line MethodExpression: all the keys, not just those before, only lists again after the others the keys already listed, so the first control still here is never one of them.
    const before = keys.slice(0, at);
    return [keys[at], ...keep, ...keys.slice(at + 1), ...before.reverse()].filter(
      (key) => key !== '',
    );
  }

  /**
   * After the next render, puts focus on the first control of `press`'s
   * keys that is still here and enabled, unless the viewer has moved focus
   * elsewhere meanwhile. With no press, it leaves focus alone. Once the
   * component is gone, as when the Queue sheet closes before a change
   * settles, there is no focus here to put back.
   */
  private restore(press: Press | null) {
    if (this.destroyRef.destroyed) return;
    afterNextRender(
      () => {
        const focused = this.host.ownerDocument.activeElement;
        const lost = !focused || focused === this.host.ownerDocument.body;
        if (!lost && !this.host.contains(focused)) return;
        const byKey = new Map<string, HTMLElement>();
        for (const { element, key } of this.ordered()) {
          if (!(element as HTMLButtonElement).disabled && !byKey.has(key())) {
            byKey.set(key(), element);
          }
        }
        // Stryker disable next-line OptionalChaining: with no press, this throws only inside `afterNextRender`, which Angular reports to the ErrorHandler, changing nothing on the page.
        const target = press?.map((key) => byKey.get(key)).find((element) => element);
        // Focusing the element that has focus does nothing.
        // Stryker disable next-line OptionalChaining: with no control left, this throws only inside `afterNextRender`, which Angular reports to the ErrorHandler, changing nothing on the page.
        target?.focus();
      },
      { injector: this.injector },
    );
  }
}

/**
 * A control focus can be put back on once a change settles, by its key,
 * which no other control in the component shares; one with no key isn't.
 */
@Directive({ selector: '[appFocusKey]' })
export class FocusKey {
  // Stryker disable next-line StringLiteral: the input is always bound; `appSendsChange` with no value passes ''.
  readonly key = input('', { alias: 'appFocusKey' });

  constructor() {
    const element: HTMLElement = inject(ElementRef).nativeElement;
    const unregister = inject(Changes).register({ element, key: this.key });
    inject(DestroyRef).onDestroy(unregister);
  }
}

/**
 * A control that sends a change, marked `aria-disabled` while one is in
 * flight; it stays focusable, so focus isn't lost. Its value is its focus
 * key, as `appFocusKey`'s. `appSendsChangeBusy` marks it so as well while
 * a change it waits for is in flight elsewhere, such as another
 * component's of the same kind. That only marks it: `Changes` knows
 * nothing of that change, so the press handler must ignore a press while
 * it is busy.
 */
@Directive({
  selector: '[appSendsChange]',
  hostDirectives: [{ directive: FocusKey, inputs: ['appFocusKey: appSendsChange'] }],
  host: { '[attr.aria-disabled]': 'changes.changing() || busy() || null' },
})
export class SendsChange {
  protected readonly changes = inject(Changes);
  readonly busy = input(false, { alias: 'appSendsChangeBusy' });
}

/**
 * A 409 from the API: a refusal, whose body, if any, says why. From the
 * drafts API its `error` is any DraftRefusal code but `not-in-pool`, which
 * comes as a 404.
 */
export type RefusalResponse = HttpErrorResponse & { error: DraftRefusal | null };

/**
 * Whether the API refused a request because what it changes has moved on,
 * such as the draft: whether it answered 409, whatever the code. Any other
 * failure, the drafts API's `not-in-pool` 404 included, is not a refusal
 * and shows as a generic failure.
 */
export function isRefusal(err: unknown): err is RefusalResponse {
  return err instanceof HttpErrorResponse && err.status === 409;
}

/**
 * Whether `err` is the API's answer with a message fit to show, such as
 * a validation failure's or a refusal's.
 */
export function hasApiMessage(err: unknown): err is HttpErrorResponse & {
  error: { message: string };
} {
  return err instanceof HttpErrorResponse && typeof err.error?.message === 'string';
}

/**
 * What a change's failure `err` says: the API's reason when it refused the
 * change because what it changes has moved on, e.g. a card was lost,
 * unless the change says its `failure` on a refusal too; else what its
 * `failure` says.
 */
function changeFailure(
  err: unknown,
  failure: SentChange['failure'],
  saysFailureOnRefusal = false,
): string {
  // Stryker disable next-line OptionalChaining: the api's 409 always carries a refusal body.
  const reason = !saysFailureOnRefusal && isRefusal(err) && err.error?.message;
  return reason || (typeof failure === 'string' ? failure : failure(err));
}

/** Where `failure` shows now: its place, or where its fallback puts it. */
function shownAt({ place, fallback }: Failure): FailurePlace {
  return fallback ? fallback(place) : place;
}

/**
 * The alert slot: where the component's failure shows, if one shows at
 * this place, keyed by the place. Put it on the element the alert is, with
 * no content, as `<p *appChangeFailure="places.header"></p>`: it is on the page
 * only while the failure shows here, as `class="error" role="alert"`,
 * saying the failure's message.
 */
@Directive({ selector: '[appChangeFailure]' })
export class ChangeFailure {
  readonly place = input.required<FailurePlace>({ alias: 'appChangeFailure' });

  constructor() {
    const changes = inject(Changes);
    const template = inject(TemplateRef);
    const container = inject(ViewContainerRef);
    const renderer = inject(Renderer2);
    let alert: HTMLElement | null = null;
    effect(() => {
      const message = changes.failureAt(this.place());
      if (message === null) {
        container.clear();
        alert = null;
        return;
      }
      if (!alert) {
        const view = template.createEmbeddedView(null);
        alert = view.rootNodes[0] as HTMLElement;
        // Marked before it is on the page, so a screen reader announces it as it arrives.
        renderer.addClass(alert, 'error');
        renderer.setAttribute(alert, 'role', 'alert');
        container.insert(view);
      }
      renderer.setProperty(alert, 'textContent', message);
    });
  }
}

/** Says what the component's latest change made did, for screen readers only. */
@Component({
  selector: 'app-change-status',
  template: '{{ changes.status() }}',
  host: { class: 'visually-hidden', role: 'status' },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ChangeStatus {
  protected readonly changes = inject(Changes);
}
