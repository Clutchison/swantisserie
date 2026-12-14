import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { MAX_PLAYERS } from 'engine';
import type {
  DraftView,
  PickImportPreview,
  PickImportPreviewRequest,
  PickImportRefusal,
  PickImportRequest,
  SeatOrderRequest,
} from 'contract';
import { NgTemplateOutlet } from '@angular/common';
import { firstValueFrom, type Observable } from 'rxjs';
import { LucideArrowDown, LucideArrowLeft, LucideArrowRight, LucideArrowUp } from '@lucide/angular';
import { changeFailure, draftChange, hasTurn, PLAYERS_CHANGE_FAILED } from './drafts';
import { isDoubleTurnRound, turnWords } from './turns';
import { DraftStore } from './draft-store';
import {
  ChangeFailure,
  Changes,
  ChangeStatus,
  failurePlace,
  failurePlaces,
  SendsChange,
  type FailurePlace,
} from '../changes';
import { PlayerAvatar } from './player-avatar';

/**
 * Where a failed change shows: just after the seating tools, or in a seat
 * (`seatPlace`), while the panel is open; after the panel while it is
 * closed; and a file's problems, with the pick import's preview. Its
 * `Changes` is the draft page's, shared with the header, whose place is
 * `header`.
 */
const PLACES = failurePlaces('tools', 'afterPanel', 'problems');

/** The place in the seat of the player `playerId`, where a failure from that seat's buttons shows. */
const seatPlace = (playerId: string) => failurePlace(`seat ${playerId}`);

/** Whether `place` is one of the panel's own places, not the header's. */
const isPanelPlace = (place: FailurePlace) =>
  Object.values(PLACES).includes(place) || place.startsWith('seat ');

/** What the pick import problems list says before the file's problems. */
const FILE_REFUSED = "This file can't be imported:";

/**
 * The Players panel: the players in seat order, at every state, and the
 * seating tools of a draft in Lobby: seats, bots and pick import. Joining,
 * starting and cancelling are in the draft header.
 */
@Component({
  selector: 'app-players-panel',
  imports: [
    ChangeFailure,
    ChangeStatus,
    LucideArrowDown,
    LucideArrowLeft,
    LucideArrowRight,
    LucideArrowUp,
    NgTemplateOutlet,
    PlayerAvatar,
    SendsChange,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.always-open]': 'alwaysOpen()' },
  templateUrl: './players-panel.html',
  styleUrls: ['../page.scss', './drafts.scss', './draft-panels.scss', './players-panel.scss'],
})
export class PlayersPanel {
  private readonly http = inject(HttpClient);
  private readonly changes = inject(Changes);
  private readonly store = inject(DraftStore);

  private readonly draft = this.store.shown;
  /** The player whose turn it is, marked in the seat order; null unless Drafting or Frozen. */
  protected readonly turnPlayerId = computed(() => {
    const draft = this.draft();
    return hasTurn(draft) ? draft.turn.playerId : null;
  });
  protected readonly canOrganize = this.store.canOrganize;
  /** A change to the players or seats, or a pick import, is being sent: the page forgets its own earlier failures. */
  readonly changeStarted = output<void>();

  protected readonly canAddBots = this.store.canAddBots;
  /** A full draft takes no more players: no one joins, and no bot is added. */
  protected readonly draftFull = computed(() => this.draft().players.length >= MAX_PLAYERS);
  /** Joining and leaving are only possible in Lobby. */
  protected readonly inLobby = computed(() => this.draft().state === 'Lobby');
  /** Only the organizer imports picks, and only in Lobby. */
  protected readonly canImportPicks = computed(() => this.inLobby() && this.canOrganize());
  /**
   * Whether the panel always stays open, its seats stacked, under a plain
   * heading with no disclosure: where it has a place of its own, beside the
   * tabs or in the Seat strip's popover or the Players sheet; the draft page
   * says. Elsewhere, above the tabs, it is a disclosure, open in the lobby
   * and collapsed once the draft is closed or complete, out of their way;
   * while drafting or frozen the Seat strip takes its place.
   */
  readonly alwaysOpen = input(false);
  /** Whether the panel shows its seats: always where `alwaysOpen` says, and in the lobby elsewhere. */
  protected readonly open = computed(() => this.alwaysOpen() || this.inLobby());
  protected readonly playerCount = computed(() => this.draft().players.length);
  /** The start needs the pool's size, so waits for the snapshot. */
  protected readonly poolReady = computed(() => this.draft().snapshot.state === 'Complete');
  protected readonly places = PLACES;
  protected readonly seatPlace = seatPlace;
  /**
   * Where a failure from `place` shows now: while the panel is open, by
   * its place, or just after the seating tools once its seat is no longer
   * listed; while it is closed, after the panel, as for a change that
   * settles once the draft has left the Lobby. Everything after the
   * disclosure's summary is hidden while it is closed, so it shows there to
   * still be announced.
   */
  private readonly shownAt = (place: FailurePlace): FailurePlace => {
    if (!this.open()) return PLACES.afterPanel;
    const listed =
      place === PLACES.tools ||
      this.draft().players.some((player) => seatPlace(player.id) === place);
    return listed ? place : PLACES.tools;
  };
  /** What the pick import problems list says, while it shows: only after a file was refused. */
  protected readonly fileRefused = computed(() => this.changes.failureAt(PLACES.problems));

  /**
   * What the latest file chosen for a pick import would do, with its text to
   * send again on confirming: nothing is saved between the two.
   */
  protected readonly pickImportPreview = signal<(PickImportPreview & { csv: string }) | null>(null);
  /**
   * The preview's next turn, worded as the header words a turn: its player,
   * pick and round, and on a double turn the picks still to make before it
   * passes, which may be 1 when the file stops partway through it.
   */
  protected readonly previewNextTurn = computed(() => {
    const next = this.pickImportPreview()?.next;
    if (!next) return '';
    const doubleTurn = isDoubleTurnRound(this.store.draftSize(), next.round);
    return `${next.player}, ${turnWords(next, doubleTurn)}`;
  });
  /** All that's wrong with the latest file refused for a pick import, as the api listed them. */
  private readonly fileProblems = signal<string[]>([]);
  /**
   * The problems list: the refused file's problems while its failure shows,
   * and none once that is cleared, as another change clears it.
   */
  protected readonly pickImportProblems = computed(() =>
    this.fileRefused() === null ? [] : this.fileProblems(),
  );

  constructor() {
    // Its failures go with it, as its places do: the header's, sharing its `Changes`, stay.
    inject(DestroyRef).onDestroy(() => this.changes.clearFailuresFrom(isPanelPlace));
    // The file's pairings may no longer hold once the draft changes.
    let shownVersion = untracked(this.draft).version;
    effect(() => {
      const version = this.draft().version;
      untracked(() => {
        if (version !== shownVersion) this.clearPickImport();
        shownVersion = version;
      });
    });
  }

  protected randomizeSeats() {
    return this.changePlayers(
      this.http.post<DraftView>(`/api/drafts/${this.draft().id}/seats/randomize`, null),
      PLACES.tools,
    );
  }

  /** Adds a bot; should that fill the draft, focus goes to the control after Add bot. */
  protected addBot() {
    return this.changePlayers(
      this.http.post<DraftView>(`/api/drafts/${this.draft().id}/bots`, null),
      PLACES.tools,
    );
  }

  /** Removes a bot; focus goes to the next bot's Remove, or else the one before. */
  protected removeBot(userId: string) {
    const bots = this.draft().players.filter((player) => player.isBot);
    const at = bots.findIndex((bot) => bot.id === userId);
    const neighbours = [bots[at + 1], bots[at - 1]].filter((bot) => bot !== undefined);
    return this.changePlayers(
      this.http.delete<DraftView>(
        `/api/drafts/${this.draft().id}/bots/${encodeURIComponent(userId)}`,
      ),
      seatPlace(userId),
      { keep: neighbours.map((bot) => `remove ${bot.id}`) },
    );
  }

  /**
   * Swaps the player in seat `index` with the one `by` seats along. Focus
   * stays on the button pressed, or on the player's other move button if
   * they have reached the end, and a status message names their new seat.
   */
  protected moveSeat(index: number, by: -1 | 1) {
    const players = this.draft().players;
    const playerIds = players.map((player) => player.id);
    [playerIds[index], playerIds[index + by]] = [playerIds[index + by], playerIds[index]];
    const { id, name } = players[index];
    return this.changePlayers(
      this.http.put<DraftView>(`/api/drafts/${this.draft().id}/seats`, {
        playerIds,
      } satisfies SeatOrderRequest),
      seatPlace(id),
      {
        // A player moved to the last seat keeps focus on their Move earlier. One moved
        // to the first seat needs no key: the control after their Move earlier, which
        // focus falls to, is their Move later.
        keep: [`earlier ${id}`],
        status: `${name} moved to seat ${index + by + 1}`,
      },
    );
  }

  /** Opens the file picker for a pick import, unless a change is in flight. */
  protected choosePickImport(input: HTMLInputElement) {
    if (!this.changes.changing()) input.click();
  }

  /**
   * Previews the pick import of the file chosen in `input`, which changes
   * nothing. A file the api can't import shows its problems, and one too
   * large says so, by the seating tools.
   */
  protected previewPickImport(input: HTMLInputElement) {
    // Stryker disable next-line OptionalChaining: `files` is null only on an input that isn't `type="file"`.
    const file = input.files?.[0];
    // Stryker disable next-line ConditionalExpression: the input is emptied after every preview, so `change` never fires with no file chosen.
    if (!file) return;
    return this.changes.make({
      request: async () => {
        this.changeStarted.emit();
        this.clearPickImport();
        try {
          const csv = await file.text();
          const preview = await firstValueFrom(
            this.http.post<PickImportPreview>(
              `/api/drafts/${this.draft().id}/pick-import/preview`,
              { csv } satisfies PickImportPreviewRequest,
            ),
          );
          this.pickImportPreview.set({ ...preview, csv });
        } catch (err) {
          if (fileRefusal(err)) this.showFileProblems(err);
          throw err;
        } finally {
          // So choosing the same file again, perhaps fixed, is a change.
          input.value = '';
        }
      },
      place: PLACES.tools,
      fallback: this.shownAt,
      failure: (err) =>
        fileTooLarge(err)
          ? 'That file is too large to be a sheet of picks.'
          : changeFailure(err, "Couldn't read the file. Try again in a moment."),
      reread: () => this.store.catchUp(),
      handles: fileRefusal,
    });
  }

  /** Imports the previewed file, which the API checks again; the draft starts frozen. */
  protected confirmPickImport({ csv, seats }: PickImportPreview & { csv: string }) {
    return this.changes.make({
      request: async () => {
        this.changeStarted.emit();
        try {
          this.store.apply(
            await firstValueFrom(
              this.http.post<DraftView>(`/api/drafts/${this.draft().id}/pick-import`, {
                csv,
                playerIds: seats.map((seat) => seat.playerId),
              } satisfies PickImportRequest),
            ),
          );
        } catch (err) {
          if (fileRefusal(err)) {
            this.clearPickImport();
            this.showFileProblems(err);
          }
          throw err;
        }
      },
      place: PLACES.tools,
      fallback: this.shownAt,
      failure: "Couldn't import the picks. Try again in a moment.",
      reread: () => this.store.catchUp(),
      handles: fileRefusal,
    });
  }

  /** Forgets the previewed file, and any problems with one. */
  private clearPickImport() {
    this.pickImportPreview.set(null);
    this.changes.clearFailure(PLACES.problems);
  }

  /** Lists all that's wrong with a refused file, in place of every failure showing. */
  private showFileProblems(err: HttpErrorResponse) {
    this.fileProblems.set(pickImportProblems(err));
    this.changes.showFailure(PLACES.problems, FILE_REFUSED);
  }

  /**
   * Sends a change to the players or seats, the request `request` makes, as
   * `draftChange` sends it, its failure shown at `place`. Focus is kept as
   * `Changes.send` keeps it, and a change made says `status`.
   */
  private changePlayers(
    request: Observable<DraftView>,
    place: FailurePlace,
    options: { keep?: string[]; status?: string } = {},
  ) {
    return this.changes.make(
      draftChange(this.store, {
        request: () => request,
        place,
        fallback: this.shownAt,
        failure: PLAYERS_CHANGE_FAILED,
        started: () => this.changeStarted.emit(),
        ...options,
      }),
    );
  }
}

/** Whether the api refused a pick import's file: its 422, its only one on these routes. */
function fileRefusal(err: unknown): err is HttpErrorResponse {
  return err instanceof HttpErrorResponse && err.status === 422;
}

/** Whether a pick import's file was too large: the api's own limit, or the body parser's, which doesn't say so as plainly. */
function fileTooLarge(err: unknown): boolean {
  return err instanceof HttpErrorResponse && err.status === 413;
}

/** All that's wrong with a pick import's file, from the API's 422 saying so: its only 422 on these routes. */
function pickImportProblems(err: HttpErrorResponse): string[] {
  const refusal: PickImportRefusal = err.error;
  return refusal.problems;
}
