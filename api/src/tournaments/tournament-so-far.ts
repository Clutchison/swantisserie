import type { MatchOutcomeView, MatchView } from 'contract';
import {
  droppedPlayers,
  type TournamentMatch,
  type TournamentSoFar,
} from 'engine';
import type { Prisma } from '../generated/prisma/client.js';

/**
 * What a read selects of a tournament for `tournamentSoFar`: its setup,
 * state, entries in join order and matches.
 */
export const TOURNAMENT_SO_FAR = {
  format: true,
  swissRoundOption: true,
  state: true,
  lastCompletedRound: true,
  entries: {
    orderBy: [{ joinedAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      dropped: true,
      seed: true,
      player: { select: { userId: true } },
    },
  },
  matches: {
    orderBy: [{ round: 'asc' }, { id: 'asc' }],
    select: {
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
    },
  },
} satisfies Prisma.TournamentSelect;

/** A tournament as `TOURNAMENT_SO_FAR` selects it. */
export type TournamentSoFarRow = Prisma.TournamentGetPayload<{
  select: typeof TOURNAMENT_SO_FAR;
}>;
type EntryRow = TournamentSoFarRow['entries'][number];
type MatchRow = TournamentSoFarRow['matches'][number];

/** A tournament entry's player named by their user id, as the tournament read names them. */
export const byUserId = (entry: EntryRow): string => entry.player.userId;

/** A tournament entry's player named by its entry id, as matches are made between entries. */
export const byEntryId = (entry: EntryRow): string => entry.id;

/**
 * The tournament `row` as played so far, as the engine's tournamentResults
 * reads it, each player named by `idOf` their entry. Its matches and byes
 * are grouped into tournament rounds by `roundsOf`.
 */
export function tournamentSoFar(
  row: TournamentSoFarRow,
  idOf: (entry: EntryRow) => string,
): TournamentSoFar {
  const ids = new Map(row.entries.map((entry) => [entry.id, idOf(entry)]));
  const id = (entryId: string) => ids.get(entryId)!;
  const rounds = roundsOf(row);
  const paired = {
    matches: rounds.flatMap(({ round, matches }) =>
      matches.map((match) => {
        const players: [string, string] = [
          id(match.firstEntryId),
          id(match.secondEntryId!),
        ];
        const outcome = toOutcome(match, players);
        return { ...toTournamentMatch({ players, outcome }), round };
      }),
    ),
    byes: rounds.map(({ round, byes }) => ({
      round,
      byes: byes.map((bye) => id(bye.firstEntryId)),
    })),
  };
  return {
    state: row.state,
    players: row.entries.map(idOf),
    // Seeds are set at Start; before it, single elimination has no standings.
    seedOrder: [...row.entries]
      .sort((a, b) => (a.seed ?? 0) - (b.seed ?? 0))
      .map(idOf),
    matches: paired.matches.map((match) => ({
      ...match,
      nextRoundPlayers: nextRoundPlayers(paired, match.round),
    })),
    byes: paired.byes.map((byes) => ({
      ...byes,
      nextRoundPlayers: nextRoundPlayers(paired, byes.round),
    })),
    dropped: droppedPlayers(
      row.entries.map((entry) => ({
        playerId: idOf(entry),
        dropped: entry.dropped,
      })),
    ),
    lastCompletedRound: row.lastCompletedRound,
  };
}

/**
 * The players paired in a match or a bye of the tournament round after
 * `round`, of the tournament `soFar`: none while it isn't paired.
 */
export function nextRoundPlayers(
  soFar: {
    matches: readonly { round: number; players: readonly string[] }[];
    byes: readonly { round: number; byes: readonly string[] }[];
  },
  round: number,
): string[] {
  return [
    ...soFar.matches
      .filter((match) => match.round === round + 1)
      .flatMap((match) => match.players),
    ...soFar.byes
      .filter((byes) => byes.round === round + 1)
      .flatMap((byes) => byes.byes),
  ];
}

/** One tournament round's match rows: its matches, and its byes. */
export interface RoundRows<M> {
  round: number;
  matches: M[];
  byes: M[];
}

/**
 * `row`'s matches and byes by tournament round, in round order, each
 * round's in the order `inReadOrder` gives. Round robin has no tournament
 * rounds: every match counts as round 1's, and the byes of tournaments
 * started before that are left out.
 */
export function roundsOf<M extends MatchRow>(
  row: Parameters<typeof inReadOrder<M>>[0],
): RoundRows<M>[] {
  const roundRobin = row.format === 'RoundRobin';
  const rounds: RoundRows<M>[] = [];
  for (const match of inReadOrder(row)) {
    const number = roundRobin ? 1 : match.round;
    let round = rounds.at(-1);
    if (round?.round !== number) {
      round = { round: number, matches: [], byes: [] };
      rounds.push(round);
    }
    if (match.secondEntryId !== null) round.matches.push(match);
    else if (!roundRobin) round.byes.push(match);
  }
  return rounds;
}

/**
 * `row`'s matches and byes in the order the tournament read shows them: by
 * tournament round (round robin's all in one), then by bracket place in
 * single elimination, then in the order of their first players' joining.
 */
export function inReadOrder<M extends MatchRow>(row: {
  format: TournamentSoFarRow['format'];
  entries: readonly { id: string }[];
  matches: readonly M[];
}): M[] {
  const order = new Map(row.entries.map((entry, i) => [entry.id, i]));
  return [...row.matches].sort(
    (a, b) =>
      (row.format === 'RoundRobin' ? 0 : a.round - b.round) ||
      (a.bracketPlace ?? 0) - (b.bracketPlace ?? 0) ||
      order.get(a.firstEntryId)! - order.get(b.firstEntryId)! ||
      (order.get(a.secondEntryId ?? '') ?? -1) -
        (order.get(b.secondEntryId ?? '') ?? -1),
  );
}

/** The outcome of `match`, whose players, in its order, are `first` and `second`. */
export function toOutcome(
  match: Pick<
    MatchRow,
    | 'outcome'
    | 'firstGames'
    | 'secondGames'
    | 'drawnGames'
    | 'forfeitedBy'
    | 'grantedTo'
  >,
  [first, second]: [string, string],
): MatchOutcomeView {
  switch (match.outcome) {
    case 'Unreported':
    case 'GrantedDraw':
      return { kind: match.outcome };
    case 'GameScore':
      return {
        kind: 'GameScore',
        games: [match.firstGames, match.secondGames],
        draws: match.drawnGames,
      };
    case 'Forfeit':
      return {
        kind: 'Forfeit',
        forfeitedBy: match.forfeitedBy === 'First' ? first : second,
      };
    case 'GrantedWin':
      return {
        kind: 'GrantedWin',
        winner: match.grantedTo === 'First' ? first : second,
      };
  }
}

/** `match` as the engine reads it: an unreported match has no outcome. */
function toTournamentMatch({
  players,
  outcome,
}: Pick<MatchView, 'players' | 'outcome'>): TournamentMatch {
  return {
    players,
    outcome: outcome.kind === 'Unreported' ? null : outcome,
  };
}
