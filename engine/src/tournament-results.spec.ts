import { describe, expect, it } from 'vitest';
import {
  formatRules,
  MIN_TOURNAMENT_PLAYERS,
  tournamentResults,
  tournamentRoundCount,
  type TournamentSoFar,
} from './tournament-results.js';
import {
  forfeited,
  grantedDraw,
  inRound,
  played,
  placings,
  seeds,
  unreported,
  won,
} from './tournament.fixtures.js';
import type { Standing, TournamentMatch } from './tournament.js';

/** A tournament playing, before any tournament round is completed, of `players` in join and seed order, with nothing played. */
function playing(
  players: string[],
  soFar: Partial<TournamentSoFar> = {},
): TournamentSoFar {
  return {
    state: 'Playing',
    players,
    seedOrder: players,
    matches: [],
    byes: [],
    dropped: [],
    lastCompletedRound: 0,
    ...soFar,
  };
}

/** `soFar` complete, so its standings count every tournament round. */
function complete(soFar: TournamentSoFar): TournamentSoFar {
  return { ...soFar, state: 'Complete' };
}

const swiss = { format: 'Swiss', swissRoundOption: 'UntilWinner' } as const;
const singleElimination = {
  format: 'SingleElimination',
  swissRoundOption: null,
} as const;
const roundRobin = { format: 'RoundRobin', swissRoundOption: null } as const;

const points = (standings: Standing[]) =>
  Object.fromEntries(standings.map((s) => [s.playerId, s.matchPoints]));

describe('MIN_TOURNAMENT_PLAYERS', () => {
  it('is 2', () => {
    expect(MIN_TOURNAMENT_PLAYERS).toBe(2);
  });
});

describe('tournamentRoundCount', () => {
  const joined = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

  it('plays a Swiss tournament until there’s a winner: ⌈log₂ joined players⌉ tournament rounds', () => {
    const counts = joined.map((count) => tournamentRoundCount(swiss, count));
    expect(counts).toEqual([1, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4]);
  });

  it('caps a Swiss tournament’s rounds at 3 under that Swiss round option', () => {
    const counts = joined.map((count) =>
      tournamentRoundCount(
        { format: 'Swiss', swissRoundOption: 'CappedAt3' },
        count,
      ),
    );
    expect(counts).toEqual([1, 2, 2, 3, 3, 3, 3, 3, 3, 3, 3]);
  });

  it('plays ⌈log₂ joined players⌉ tournament rounds in single elimination', () => {
    const counts = joined.map((count) =>
      tournamentRoundCount(singleElimination, count),
    );
    expect(counts).toEqual([1, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4]);
  });

  it('has no tournament rounds in round robin', () => {
    const counts = joined.map((count) =>
      tournamentRoundCount(roundRobin, count),
    );
    expect(counts).toEqual(joined.map(() => 0));
  });

  it.each([
    ['Swiss', swiss],
    ['single elimination', singleElimination],
  ] as const)(
    'has none in %s with fewer than MIN_TOURNAMENT_PLAYERS joined',
    (_, setup) => {
      expect(tournamentRoundCount(setup, 0)).toBe(0);
      expect(tournamentRoundCount(setup, 1)).toBe(0);
    },
  );
});

describe('formatRules', () => {
  it('grants draws on Complete round in Swiss, and waits for completed tournament rounds', () => {
    expect(formatRules('Swiss')).toEqual({
      completeRoundGrants: 'GrantedDraws',
      standingsAwaitCompletedRounds: true,
    });
  });

  it('grants wins on Complete round in single elimination, which never has a draw, and waits for completed tournament rounds', () => {
    expect(formatRules('SingleElimination')).toEqual({
      completeRoundGrants: 'GrantedWins',
      standingsAwaitCompletedRounds: true,
    });
  });

  it('has no Complete round in round robin, whose standings count every result', () => {
    expect(formatRules('RoundRobin')).toEqual({
      completeRoundGrants: null,
      standingsAwaitCompletedRounds: false,
    });
  });
});

describe('tournamentResults', () => {
  describe('in registration', () => {
    const registration: TournamentSoFar = {
      ...playing(['a', 'b', 'c', 'd']),
      state: 'Registration',
    };

    it.each([
      ['Swiss', swiss, 2],
      ['single elimination', singleElimination, 2],
      ['round robin', roundRobin, 0],
    ] as const)(
      'has no standings and no trophy holders in %s, and the tournament rounds it will have',
      (_, setup, roundCount) => {
        expect(tournamentResults(setup, registration)).toEqual({
          standings: [],
          roundCount,
          trophyHolders: [],
        });
      },
    );
  });

  it('counts the tournament rounds of the players joined', () => {
    const results = tournamentResults(
      { format: 'Swiss', swissRoundOption: 'CappedAt3' },
      playing(seeds(12)),
    );
    expect(results.roundCount).toBe(3);
  });

  it('has no tournament rounds with fewer than MIN_TOURNAMENT_PLAYERS joined', () => {
    expect(tournamentResults(swiss, playing(['a'])).roundCount).toBe(0);
  });

  describe('in Swiss', () => {
    // Round 1: a beat b, c had a bye. Round 2: c beat a, b had a bye.
    const soFar = playing(['a', 'b', 'c'], {
      matches: [
        ...inRound(1, [won('a', 'b')], ['a', 'b', 'c']),
        ...inRound(2, [won('c', 'a')]),
      ],
      byes: [
        { round: 1, byes: ['c'], nextRoundPlayers: ['a', 'b', 'c'] },
        { round: 2, byes: ['b'], nextRoundPlayers: [] },
      ],
    });

    it('counts only the completed tournament rounds, byes included', () => {
      const { standings, trophyHolders } = tournamentResults(swiss, {
        ...soFar,
        lastCompletedRound: 1,
      });
      expect(points(standings)).toEqual({ a: 3, b: 0, c: 3 });
      expect(trophyHolders).toEqual([]);
    });

    it('counts every tournament round once the tournament is complete, and gives the trophy to the player ranked first', () => {
      const { standings, trophyHolders } = tournamentResults(
        swiss,
        complete({ ...soFar, lastCompletedRound: 1 }),
      );
      expect(points(standings)).toEqual({ a: 3, b: 3, c: 6 });
      expect(trophyHolders).toEqual(['c']);
    });

    it('lists every player level, in join order, until tournament round 1 is completed', () => {
      const { standings } = tournamentResults(swiss, soFar);
      expect(placings(standings)).toEqual([
        ['a', 1],
        ['b', 1],
        ['c', 1],
      ]);
      expect(points(standings)).toEqual({ a: 0, b: 0, c: 0 });
    });

    it('leaves out a bye in a tournament round not yet completed', () => {
      const [b] = tournamentResults(
        swiss,
        playing(['b'], {
          byes: [{ round: 2, byes: ['b'], nextRoundPlayers: [] }],
          lastCompletedRound: 1,
        }),
      ).standings;
      expect(b).toMatchObject({ matchPoints: 0, games: { won: 0 } });
    });

    it('counts the bye of a player who dropped before the next tournament round was paired', () => {
      const { standings } = tournamentResults(swiss, {
        ...soFar,
        byes: [{ round: 1, byes: ['c'], nextRoundPlayers: ['a', 'b'] }],
        dropped: ['c'],
        lastCompletedRound: 1,
      });
      expect(points(standings)).toEqual({ a: 3, b: 0, c: 3 });
    });
  });

  describe('in single elimination', () => {
    // Round 1: s1 beat s4, s2 beat s3. Round 2, the final: s1 beat s2.
    const soFar = playing(seeds(4), {
      matches: [
        ...inRound(1, [won('s1', 's4'), won('s2', 's3')], ['s1', 's2']),
        ...inRound(2, [won('s1', 's2')]),
      ],
    });

    it('counts only the completed tournament rounds', () => {
      const { standings, trophyHolders } = tournamentResults(
        singleElimination,
        { ...soFar, lastCompletedRound: 1 },
      );
      expect(placings(standings)).toEqual([
        ['s1', 1],
        ['s2', 1],
        ['s3', 3],
        ['s4', 3],
      ]);
      expect(trophyHolders).toEqual([]);
    });

    it('counts every tournament round once the tournament is complete, and gives the trophy to the winner of the final', () => {
      const { standings, trophyHolders } = tournamentResults(
        singleElimination,
        complete({ ...soFar, lastCompletedRound: 1 }),
      );
      expect(placings(standings)).toEqual([
        ['s1', 1],
        ['s2', 2],
        ['s3', 3],
        ['s4', 3],
      ]);
      expect(trophyHolders).toEqual(['s1']);
    });

    it('lists every player level, in seed order, until tournament round 1 is completed', () => {
      const { standings } = tournamentResults(singleElimination, {
        ...soFar,
        players: ['s3', 's1', 's4', 's2'],
      });
      expect(placings(standings)).toEqual([
        ['s1', 1],
        ['s2', 1],
        ['s3', 1],
        ['s4', 1],
      ]);
    });

    describe('with a bye', () => {
      // s1 had a bye in round 1; s2 and s3 haven't reported their match.
      const withBye = playing(seeds(3), {
        matches: inRound(1, [unreported('s2', 's3')]),
        byes: [{ round: 1, byes: ['s1'], nextRoundPlayers: [] }],
      });

      it('leaves out a bye in a tournament round not yet completed', () => {
        const [before] = tournamentResults(
          singleElimination,
          withBye,
        ).standings;
        const [after] = tournamentResults(singleElimination, {
          ...withBye,
          lastCompletedRound: 1,
        }).standings;
        expect(before).toMatchObject({ playerId: 's1', matches: { won: 0 } });
        expect(after).toMatchObject({ playerId: 's1', matches: { won: 1 } });
      });

      // Round 1: s1 had a bye, s2 beat s3, and s1 dropped.
      const dropped = playing(seeds(3), {
        matches: inRound(1, [won('s2', 's3')], ['s2']),
        byes: [{ round: 1, byes: ['s1'], nextRoundPlayers: ['s2'] }],
        dropped: ['s1'],
        lastCompletedRound: 1,
      });

      it('leaves out the bye of a player who dropped before the next tournament round was paired with them', () => {
        const { standings } = tournamentResults(singleElimination, dropped);
        expect(placings(standings)).toEqual([
          ['s2', 1],
          ['s1', 2],
          ['s3', 2],
        ]);
      });

      it('counts the bye of a player paired in the next tournament round, though they dropped since', () => {
        const { standings } = tournamentResults(singleElimination, {
          ...dropped,
          matches: inRound(1, [won('s2', 's3')], ['s1', 's2']),
          byes: [{ round: 1, byes: ['s1'], nextRoundPlayers: ['s1', 's2'] }],
        });
        expect(placings(standings)).toEqual([
          ['s1', 1],
          ['s2', 1],
          ['s3', 3],
        ]);
      });
    });

    describe('the trophy', () => {
      const semifinals = inRound(
        1,
        [won('s1', 's4'), won('s2', 's3')],
        ['s1', 's2'],
      );
      const finished = (final: TournamentMatch, dropped: string[] = []) =>
        tournamentResults(
          singleElimination,
          complete(
            playing(seeds(4), {
              matches: [...semifinals, ...inRound(2, [final])],
              dropped,
              lastCompletedRound: 1,
            }),
          ),
        ).trophyHolders;

      it('is the winner of the final', () => {
        expect(finished(won('s2', 's1'))).toEqual(['s2']);
      });

      it('is the other finalist alone when one finalist dropped', () => {
        expect(finished(forfeited('s1', 's2', 's1'), ['s1'])).toEqual(['s2']);
      });

      it('is nobody when both finalists dropped', () => {
        expect(finished(forfeited('s1', 's2', 's1'), ['s1', 's2'])).toEqual([]);
      });

      it('is the one player left when the tournament completes before its final', () => {
        // 4 players, completed after round 1: s1 won, s2 v s3 both dropped.
        const { trophyHolders } = tournamentResults(
          singleElimination,
          complete(
            playing(seeds(4), {
              matches: inRound(1, [
                won('s1', 's4'),
                forfeited('s2', 's3', 's2'),
              ]),
              dropped: ['s2', 's3'],
              lastCompletedRound: 1,
            }),
          ),
        );
        expect(trophyHolders).toEqual(['s1']);
      });
    });
  });

  describe('in round robin', () => {
    const matches = inRound(1, [
      grantedDraw('a', 'b'),
      played('a', 'c', [2, 0]),
      played('b', 'c', [2, 0]),
    ]);

    it('counts every result while playing, with no trophy holders yet', () => {
      const { standings, trophyHolders } = tournamentResults(
        roundRobin,
        playing(['a', 'b', 'c'], { matches }),
      );
      expect(points(standings)).toEqual({ a: 4, b: 4, c: 0 });
      expect(trophyHolders).toEqual([]);
    });

    it('gives the trophy to the player ranked first once complete', () => {
      const { trophyHolders } = tournamentResults(
        roundRobin,
        complete(
          playing(['a', 'b'], {
            matches: inRound(1, [played('b', 'a', [2, 0])]),
          }),
        ),
      );
      expect(trophyHolders).toEqual(['b']);
    });

    it('gives it to everyone who shares first', () => {
      const { trophyHolders } = tournamentResults(
        roundRobin,
        complete(playing(['a', 'b', 'c'], { matches })),
      );
      expect(trophyHolders).toEqual(['a', 'b']);
    });
  });
});
