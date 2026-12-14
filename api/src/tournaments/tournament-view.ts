import {
  type BracketRoundView,
  type MatchOutcomeView,
  type MatchView,
  type TournamentFormat,
  type TournamentRefusal,
  type TournamentRoundView,
  type TournamentView,
} from 'contract';
import {
  agreedAdvancingPlayer,
  bracketRounds,
  placeIn,
  tournamentResults,
  type PlayedBracketMatch,
  type RoundAndBracketPlace,
} from 'engine';
import { Prisma } from '../generated/prisma/client.js';
import { reinstateRefusalOf } from './reinstate-steps.js';
import { type RoundStateRow, correctionRefusal } from './final-results.js';
import {
  clearing,
  confirmRefusal,
  type MatchPlayer,
  reportRefusal,
} from './match-rules.js';
import { droppable } from './tournament-matches.js';
import { offersReopenRound, reopenRoundOf } from './reopen-round.js';
import {
  byUserId,
  inReadOrder,
  nextRoundPlayers,
  roundsOf,
  toOutcome,
  TOURNAMENT_SO_FAR,
  tournamentSoFar,
} from './tournament-so-far.js';

/**
 * What a read selects of a tournament for `decklistsRefusal`: how many of
 * its entries have no decklist kept, as before Start, and today otherwise
 * only in a tournament completed before every deck was kept (ADR 0017).
 */
export const UNKEPT_DECKLISTS = {
  _count: {
    select: { entries: { where: { decklist: { equals: Prisma.DbNull } } } },
  },
} as const satisfies Prisma.TournamentSelect;

/** What the tournament read selects of a tournament. */
export const TOURNAMENT_VIEW = {
  ...UNKEPT_DECKLISTS,
  format: true,
  swissRoundOption: true,
  publicDecklists: true,
  state: true,
  completedAt: true,
  lastCompletedRound: true,
  reopenedRound: true,
  entries: {
    orderBy: TOURNAMENT_SO_FAR.entries.orderBy,
    select: {
      id: true,
      dropped: true,
      ready: true,
      droppedAfterRound: true,
      seed: true,
      player: { select: { userId: true, user: { select: { isBot: true } } } },
    },
  },
  matches: {
    orderBy: TOURNAMENT_SO_FAR.matches.orderBy,
    select: {
      id: true,
      round: true,
      bracketPlace: true,
      firstEntryId: true,
      secondEntryId: true,
      outcome: true,
      firstGames: true,
      secondGames: true,
      drawnGames: true,
      forfeitedBy: true,
      grantedTo: true,
      reportedById: true,
      confirmed: true,
    },
  },
} satisfies Prisma.TournamentSelect;

/**
 * What a format does that the web reads rather than decides by the
 * format: what Complete round grants, and whether the standings wait for
 * completed tournament rounds.
 */
export const FORMAT_RULES: Record<
  TournamentFormat,
  Pick<TournamentView, 'completeRoundGrants' | 'standingsAwaitCompletedRounds'>
> = {
  RoundRobin: {
    completeRoundGrants: null,
    standingsAwaitCompletedRounds: false,
  },
  Swiss: {
    completeRoundGrants: 'GrantedDraws',
    standingsAwaitCompletedRounds: true,
  },
  // Single elimination never has a draw.
  SingleElimination: {
    completeRoundGrants: 'GrantedWins',
    standingsAwaitCompletedRounds: true,
  },
};

/** A tournament as its read selects it. */
export type TournamentRow = Prisma.TournamentGetPayload<{
  select: typeof TOURNAMENT_VIEW;
}>;
type MatchRow = TournamentRow['matches'][number];

/**
 * The tournament as everyone who sees its draft reads it: its entries in
 * join order, its tournament rounds in order, each one's matches and byes in
 * bracket place order in single elimination, and otherwise in the order of
 * their first players' joining, and its standings, round count and trophy
 * holders as the engine's tournamentResults works them out from the
 * tournament so far, by user id. Round robin, which has no tournament
 * rounds, reads as one round of every match, with no byes.
 */
export function toTournamentView(row: TournamentRow): TournamentView {
  const entryById = new Map(row.entries.map((entry) => [entry.id, entry]));
  const entryOf = (entryId: string) => entryById.get(entryId)!;
  const user = (entryId: string) => entryOf(entryId).player.userId;
  const toMatch = (match: MatchRow) => toMatchView(match, entryOf, row);

  const rounds = roundsOf(row).map(
    ({ round, matches, byes }): TournamentRoundView => ({
      round,
      correctable: correctionRefusal(row, round) === null,
      matches: matches.map(toMatch),
      byes: byes.map((bye) => user(bye.firstEntryId)),
    }),
  );

  const entries = row.entries.map((entry) => ({
    playerId: entry.player.userId,
    dropped: entry.dropped,
    droppable: droppable(entry),
    ready: entry.ready,
    seed: entry.seed,
    reinstateRefusal: reinstateRefusalOf(row, entry.id),
  }));
  const humans = row.entries.filter((entry) => !entry.player.user.isBot);
  const soFar = tournamentSoFar(row, byUserId);
  const results = tournamentResults(row, soFar);
  const dropped = soFar.dropped;
  const count = results.roundCount;
  const bracket =
    row.format === 'SingleElimination' && row.state !== 'Registration'
      ? toBracket(
          row,
          count,
          inReadOrder(row),
          user,
          toMatch,
          dropped,
          (round) => nextRoundPlayers(soFar, round),
        )
      : null;
  return {
    format: row.format,
    swissRoundOption: row.swissRoundOption,
    publicDecklists: row.publicDecklists,
    showsDecklists: showsDecklists(row),
    state: row.state,
    completedAt: completedAtOf(row),
    roundCount: count,
    lastCompletedRound: row.lastCompletedRound,
    entries,
    // Bots are never ready, so they are left out of both numbers.
    readyCount: {
      ready: humans.filter((entry) => entry.ready).length,
      of: humans.length,
    },
    rounds,
    bracket,
    ...FORMAT_RULES[row.format],
    reopenRound: offersReopenRound(row) ? reopenRoundOf(row) : null,
    standings: results.standings.map((standing) => ({
      ...standing,
      ...placeIn(results.standings, standing),
    })),
    trophyHolders: results.trophyHolders,
  };
}

/** What `decklistsRefusal` reads of a tournament. */
type DecklistsRow = Pick<TournamentRow, 'publicDecklists' | 'state'> &
  Prisma.TournamentGetPayload<{ select: typeof UNKEPT_DECKLISTS }>;

/**
 * Why the tournament's decklists can't be read now, or null when they can:
 * under public decklists once it has started, and for every tournament
 * once it is complete (ADR 0017). Refused during registration
 * (`in-registration`), while playing without public decklists
 * (`decklists-private`), and in any later state for a tournament with an
 * entry whose decklist wasn't kept (`decklists-not-kept`). Today that is
 * only a tournament completed before every deck was kept, which kept none
 * without public decklists (ADR 0017).
 */
export function decklistsRefusal(row: DecklistsRow): TournamentRefusal | null {
  if (row.state === 'Registration') {
    return {
      error: 'in-registration',
      message: row.publicDecklists
        ? 'Decklists are shown once the tournament starts.'
        : 'Decklists are shown once the tournament is complete.',
    };
  }
  if (row.state === 'Playing' && !row.publicDecklists) {
    return {
      error: 'decklists-private',
      message: 'This tournament’s decks are private until it is complete.',
    };
  }
  if (row._count.entries > 0) {
    return {
      error: 'decklists-not-kept',
      message:
        'Not every deck in this tournament was kept, so it has no decklists.',
    };
  }
  return null;
}

/** Whether the tournament's decklists may be read now: when decklistsRefusal gives none. */
export function showsDecklists(row: DecklistsRow): boolean {
  return decklistsRefusal(row) === null;
}

/**
 * The bracket of the single elimination tournament `row`, of `roundCount`
 * tournament rounds, drawn by the engine from its paired `matches`, each
 * read by `toMatch`, sending on the player who advances from it as the engine's
 * agreedAdvancingPlayer decides, `dropped` holding the dropped players and
 * `nextRoundPlayers` those paired in the tournament round after a
 * tournament round,
 * and each bracket place carrying the id of its match, a bye's none.
 */
function toBracket(
  row: Pick<TournamentRow, 'state' | 'lastCompletedRound'>,
  roundCount: number,
  matches: readonly MatchRow[],
  user: (entryId: string) => string,
  toMatch: (match: MatchRow) => MatchView,
  dropped: readonly string[],
  nextRoundPlayers: (round: number) => readonly string[],
): BracketRoundView[] {
  const played = matches.map((match): PlayedBracketMatch => {
    const place: RoundAndBracketPlace = {
      round: match.round,
      bracketPlace: match.bracketPlace!,
    };
    const roundCompleted =
      row.state === 'Complete' || match.round <= row.lastCompletedRound;
    if (match.secondEntryId === null) {
      const players = [user(match.firstEntryId), null] as const;
      const advancing = agreedAdvancingPlayer(
        {
          players,
          outcome: null,
          reportedBy: null,
          confirmed: false,
          nextRoundPlayers: nextRoundPlayers(match.round),
        },
        dropped,
        roundCompleted,
      );
      return { ...place, players, advancing };
    }
    const { players, outcome, reportedBy, confirmed } = toMatch(match);
    const advancing = agreedAdvancingPlayer(
      {
        players,
        outcome: outcome.kind === 'Unreported' ? null : outcome,
        reportedBy,
        confirmed,
        nextRoundPlayers: nextRoundPlayers(match.round),
      },
      dropped,
      roundCompleted,
    );
    return { ...place, players, advancing };
  });
  const matchAt = (round: number, bracketPlace: number) =>
    matches.find(
      (match) =>
        match.round === round &&
        match.bracketPlace === bracketPlace &&
        match.secondEntryId !== null,
    );
  return bracketRounds(roundCount, played, dropped).map(
    ({ round, places }) => ({
      round,
      places: places.map(({ bracketPlace, sides, advancing }) => ({
        bracketPlace,
        matchId: matchAt(round, bracketPlace)?.id ?? null,
        sides,
        advancing,
      })),
    }),
  );
}

/**
 * `match` as the read shows it, `entryOf` giving the tournament entry of
 * an entry id, in the tournament `row`: with who may report and confirm
 * it, as reporting and confirming decide, and what clearing it would
 * leave, as clearing does.
 */
function toMatchView(
  match: MatchRow,
  entryOf: (entryId: string) => TournamentRow['entries'][number],
  row: RoundStateRow,
): MatchView {
  const matchPlayers = [match.firstEntryId, match.secondEntryId!]
    .map(entryOf)
    .map((entry): MatchPlayer => ({
      userId: entry.player.userId,
      bot: entry.player.user.isBot,
      dropped: entry.dropped,
    }));
  const players = matchPlayers.map((player) => player.userId) as [
    string,
    string,
  ];
  const ofRules = { ...match, players: matchPlayers };
  const outcome = toOutcome(match, players);
  const cleared = toOutcome(clearing(matchPlayers), players);
  return {
    id: match.id,
    players,
    bracketPlace: match.bracketPlace,
    outcome,
    reportedBy: match.reportedById,
    confirmed: match.confirmed,
    reportableBy: players.filter(
      (player) => reportRefusal(row.state, ofRules, player) === null,
    ),
    confirmableBy: match.confirmed
      ? []
      : players.filter(
          (player) => confirmRefusal(row, ofRules, player) === null,
        ),
    clearLeaves: sameOutcome(cleared, outcome) ? null : cleared,
  };
}

/**
 * Whether `cleared`, what clearing a match leaves, is its `outcome`
 * already: both unreported, or both the same player's forfeit.
 */
function sameOutcome(
  cleared: MatchOutcomeView,
  outcome: MatchOutcomeView,
): boolean {
  if (cleared.kind === 'Forfeit') {
    return (
      outcome.kind === 'Forfeit' && outcome.forfeitedBy === cleared.forfeitedBy
    );
  }
  return cleared.kind === outcome.kind;
}

/**
 * When the tournament `row` completed, as an ISO date-time; null if it
 * isn't complete, or completed before completion times were kept.
 */
export function completedAtOf(row: {
  completedAt: Date | null;
}): string | null {
  return row.completedAt?.toISOString() ?? null;
}
