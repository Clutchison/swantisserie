import {
  byesSendingOn,
  singleEliminationRoundCount,
  singleEliminationStandings,
  type ByesWithNextRoundPlayers,
  type SingleEliminationMatch,
} from './single-elimination.js';
import {
  swissRoundCount,
  swissStandings,
  type SwissRoundOption,
} from './swiss.js';
import {
  roundByes,
  standings as roundRobinStandings,
  trophyHolders,
  type RoundMatch,
  type Standing,
} from './tournament.js';

/** How a tournament pairs its players. The contract's TournamentFormat is the same union. */
export type TournamentFormat = 'RoundRobin' | 'Swiss' | 'SingleElimination';

/** Where a tournament has got to. The contract's TournamentState is the same union. */
export type TournamentState = 'Registration' | 'Playing' | 'Complete';

/** The fewest joined players, bots included, a tournament needs to start, and to have any tournament rounds. */
export const MIN_TOURNAMENT_PLAYERS = 2;

/** What tournament setup chose: the format, and in Swiss its Swiss round option (null in the other formats). */
export interface TournamentSetup {
  format: TournamentFormat;
  swissRoundOption: SwissRoundOption | null;
}

/**
 * A tournament as played so far, its players named by whatever ids the
 * caller uses.
 */
export interface TournamentSoFar {
  state: TournamentState;
  /** Every joined player, dropped or not, in join order. */
  players: readonly string[];
  /** In single elimination, the same players in seed order, seed 1 first. */
  seedOrder: readonly string[];
  /** Every match paired so far, with its tournament round (round robin's all in one) and the players paired in the round after it. */
  matches: readonly RoundMatch<SingleEliminationMatch>[];
  /** The byes of each tournament round, with the players paired in the round after it. */
  byes: readonly ByesWithNextRoundPlayers[];
  /** The players who have dropped. */
  dropped: readonly string[];
  /** The last completed tournament round, 0 before round 1 is completed. */
  lastCompletedRound: number;
}

/**
 * What a format does that a reader reads rather than decides by the
 * format: what Complete round grants each unreported match of the round
 * (null in round robin, which completes the tournament instead), and
 * whether the standings wait for completed tournament rounds, as
 * `tournamentResults` counts them.
 */
export interface FormatRules {
  completeRoundGrants: 'GrantedDraws' | 'GrantedWins' | null;
  standingsAwaitCompletedRounds: boolean;
}

const FORMAT_RULES: Record<TournamentFormat, FormatRules> = {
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

/** The rules of `format` that a reader reads rather than decides. */
export function formatRules(format: TournamentFormat): FormatRules {
  return FORMAT_RULES[format];
}

/** What a tournament's results are: its standings, best first, its tournament rounds and its trophy holders. */
export interface TournamentResults {
  standings: Standing[];
  roundCount: number;
  trophyHolders: string[];
}

/**
 * The results of the tournament `soFar`, set up with `setup`. In
 * registration it has no standings. In a format whose standings await
 * completed tournament rounds (`formatRules`), as Swiss and single
 * elimination's do, they count only those, byes included; round robin's
 * count every result. Only a complete tournament has trophy holders: every
 * player who shares first in its standings.
 */
export function tournamentResults(
  setup: TournamentSetup,
  soFar: TournamentSoFar,
): TournamentResults {
  const standings =
    soFar.state === 'Registration' ? [] : standingsOf(setup, soFar);
  return {
    standings,
    roundCount: tournamentRoundCount(setup, soFar.players.length),
    trophyHolders: soFar.state === 'Complete' ? trophyHolders(standings) : [],
  };
}

/**
 * How many tournament rounds a tournament set up with `setup` has, or will
 * have, with `joined` players: none for fewer than MIN_TOURNAMENT_PLAYERS,
 * and none in round robin.
 */
export function tournamentRoundCount(
  { format, swissRoundOption }: TournamentSetup,
  joined: number,
): number {
  if (joined < MIN_TOURNAMENT_PLAYERS || format === 'RoundRobin') return 0;
  if (format === 'Swiss') return swissRoundCount(joined, swissRoundOption!);
  return singleEliminationRoundCount(joined);
}

/** The standings of the started tournament `soFar`, by its format. */
function standingsOf(
  { format }: TournamentSetup,
  soFar: TournamentSoFar,
): Standing[] {
  const completed = {
    lastCompletedRound: soFar.lastCompletedRound,
    complete: soFar.state === 'Complete',
  };
  switch (format) {
    case 'Swiss':
      return swissStandings(
        soFar.players,
        soFar.matches,
        soFar.byes.flatMap(({ round, byes }) => roundByes(round, byes)),
        completed,
      );
    case 'SingleElimination':
      return singleEliminationStandings(
        soFar.seedOrder,
        soFar.matches,
        byesSendingOn(soFar.byes, soFar.dropped),
        completed,
        soFar.dropped,
      );
    case 'RoundRobin':
      return roundRobinStandings(soFar.players, soFar.matches);
  }
}
