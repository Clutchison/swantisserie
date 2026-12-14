import {
  tournamentResults,
  type TournamentMatch,
  type TournamentResults,
} from 'engine';
import type { DraftsSeen } from '../drafts/draft-access.js';
import {
  POOL_SOURCE,
  toPoolSourceWithCubeId,
  type PoolSourceWithCubeId,
} from '../drafts/pool-source.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import {
  byUserId,
  tournamentSoFar,
  type TournamentSoFarRow,
} from './tournament-so-far.js';
import { completedAtOf, TOURNAMENT_VIEW } from './tournament-view.js';

/** A complete tournament, with its draft and its trophy holders. */
export interface CompleteTournament {
  draftId: string;
  draft: {
    name: string;
    /** Its pool source, a cube with its CubeCobra id, which the Trophy Hall groups by. */
    poolSource: PoolSourceWithCubeId;
  };
  /** When it completed, as an ISO date-time; null if it completed before completion times were kept. */
  completedAt: string | null;
  /** Its trophy holders' user ids, as the engine's tournamentResults works them out. */
  trophyHolders: string[];
  /** Its final standings, by user id, as the engine's tournamentResults works them out. */
  standings: TournamentResults['standings'];
  /** Its matches, byes left out, by user id. */
  matches: TournamentMatch[];
  /** Whether any bot played in it, as every bot of its draft does. */
  botsPlayed: boolean;
}

/**
 * The complete tournament of every draft the viewer sees (`seen`), in the
 * order they started, with its draft's name and pool source. Its trophy
 * holders are computed on each read by the engine's tournamentResults, the
 * one place the trophy is decided, so the Play tab, the Trophy Hall, My
 * stats, the draft list and the ended announcement can't disagree.
 */
export async function readCompleteTournaments(
  prisma: PrismaService,
  seen: DraftsSeen,
): Promise<CompleteTournament[]> {
  const rows = await prisma.tournament.findMany({
    where: { state: 'Complete', draft: seen },
    orderBy: [{ startedAt: 'asc' }, { id: 'asc' }],
    select: {
      draftId: true,
      draft: { select: { name: true, ...POOL_SOURCE } },
      ...TOURNAMENT_VIEW,
    },
  });
  return rows.map((row) => ({
    draftId: row.draftId,
    draft: {
      name: row.draft.name,
      poolSource: toPoolSourceWithCubeId(row.draft),
    },
    completedAt: completedAtOf(row),
    ...completeResults(row),
    botsPlayed: row.entries.some((entry) => entry.player.user.isBot),
  }));
}

/** The complete tournament `row`'s final standings, matches and trophy holders, by user id. */
function completeResults(row: TournamentSoFarRow) {
  const soFar = tournamentSoFar(row, byUserId);
  const { standings, trophyHolders } = tournamentResults(row, soFar);
  return { standings, matches: [...soFar.matches], trophyHolders };
}

/**
 * The complete tournaments of the drafts the viewer sees (`seen`) that the
 * Trophy Hall and My stats count, newest first: every one but those a bot played in, which
 * count nowhere, as bots exist for testing (ADR 0008). Cancelled
 * tournaments are gone, so are never read.
 */
export async function readTournamentsThatCount(
  prisma: PrismaService,
  seen: DraftsSeen,
): Promise<CompleteTournament[]> {
  const complete = await readCompleteTournaments(prisma, seen);
  return newestFirst(complete.filter(({ botsPlayed }) => !botsPlayed));
}

/**
 * `tournaments`, given in the order they started, newest first: by when
 * they completed, then those completed before completion times were kept,
 * the latest started first.
 */
function newestFirst(
  tournaments: readonly CompleteTournament[],
): CompleteTournament[] {
  return [...tournaments]
    .reverse()
    .sort((a, b) => (b.completedAt ?? '').localeCompare(a.completedAt ?? ''));
}
