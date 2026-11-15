import {
  alice,
  aliceCookie,
  bob,
  carol,
  completeDraft,
  completeTournament,
  dropPlayer,
  inRegistration,
  matchOf,
  playingTournament,
  removeEntry,
  reportWin,
  addBasic,
  setUpTournament,
  signIn,
  startTournament,
  tournamentView,
  reinstate,
  readReinstateRefusal,
  useDraftsApp,
} from './tournament-harness.js';

useDraftsApp();

/** A viewer of the draft who isn't one of its players. */
const dave = { id: '80351110224678915', name: 'Dave' };

/** What the api answers someone who isn't one of the draft's players. */
const notAPlayer = {
  error: 'not-a-player',
  message: 'Only the draft’s players can take part in its tournament.',
};

let bobCookie: string;
let carolCookie: string;

beforeEach(async () => {
  bobCookie = await signIn(bob);
  carolCookie = await signIn(carol);
});

describe('dropping from a tournament', () => {
  it('lets a player drop themselves, their unplayed matches becoming forfeits and their played ones standing', async () => {
    const id = await playingTournament([aliceCookie, bobCookie, carolCookie]);
    await reportWin(id, [bob.id, carol.id], [2, 1], carolCookie);

    await dropPlayer(id, carol.id, carolCookie).expect(200);

    const view = await tournamentView(id);
    expect(view.entries).toEqual([
      {
        playerId: alice.id,
        dropped: false,
        droppable: true,
        ready: false,
        seed: null,
        reinstateRefusal: null,
      },
      {
        playerId: bob.id,
        dropped: false,
        droppable: true,
        ready: false,
        seed: null,
        reinstateRefusal: null,
      },
      {
        playerId: carol.id,
        dropped: true,
        droppable: true,
        ready: false,
        seed: null,
        reinstateRefusal: null,
      },
    ]);
    expect((await matchOf(id, alice.id, carol.id)).outcome).toEqual({
      kind: 'Forfeit',
      forfeitedBy: carol.id,
    });
    expect((await matchOf(id, bob.id, carol.id)).outcome.kind).toBe(
      'GameScore',
    );
    expect((await matchOf(id, alice.id, bob.id)).outcome).toEqual({
      kind: 'Unreported',
    });
  });

  it('lets an organizer drop a player, and counts the forfeits as wins for their opponents', async () => {
    const id = await playingTournament([aliceCookie, bobCookie, carolCookie]);
    await reportWin(id, [carol.id, bob.id], [2, 0], bobCookie);

    await dropPlayer(id, bob.id, aliceCookie).expect(200);

    const view = await tournamentView(id);
    expect(view.entries.find((e) => e.playerId === bob.id)?.dropped).toBe(true);
    // Carol 3 for her win, Alice 3 for Bob's forfeit, which has no games, Bob none.
    expect(
      view.standings.map(({ playerId, matchPoints, matches }) => [
        playerId,
        matchPoints,
        matches,
      ]),
    ).toEqual([
      [carol.id, 3, { won: 1, lost: 0, drawn: 0 }],
      [alice.id, 3, { won: 1, lost: 0, drawn: 0 }],
      [bob.id, 0, { won: 0, lost: 2, drawn: 0 }],
    ]);
  });

  it('refuses a player dropping someone else, and a viewer who isn’t a player', async () => {
    const id = await playingTournament([aliceCookie, bobCookie, carolCookie]);
    const daveCookie = await signIn(dave);

    await dropPlayer(id, carol.id, bobCookie).expect(403);
    expect(
      (await dropPlayer(id, dave.id, daveCookie).expect(403)).body,
    ).toEqual(notAPlayer);

    expect((await tournamentView(id)).entries.some((e) => e.dropped)).toBe(
      false,
    );
  });

  it('refuses dropping twice, and outside play', async () => {
    const id = await playingTournament([aliceCookie, bobCookie]);
    await dropPlayer(id, bob.id, bobCookie).expect(200);

    expect((await dropPlayer(id, bob.id, bobCookie).expect(409)).body).toEqual({
      error: 'already-dropped',
      message: 'You’ve already dropped.',
    });
    expect(
      (await dropPlayer(id, bob.id, aliceCookie).expect(409)).body,
    ).toEqual({
      error: 'already-dropped',
      message: 'That player has already dropped.',
    });
    await completeTournament(id).expect(200);
    expect(
      (await dropPlayer(id, alice.id, aliceCookie).expect(409)).body.error,
    ).toBe('not-playing');
  });

  it('tells a player who isn’t in the tournament that they haven’t joined, dropping themselves', async () => {
    const id = await inRegistration([aliceCookie, bobCookie, carolCookie]);
    await removeEntry(id, carol.id, carolCookie).expect(200);
    await startTournament(id).expect(200);

    expect(
      (await dropPlayer(id, carol.id, carolCookie).expect(409)).body,
    ).toEqual({
      error: 'not-joined',
      message: 'You haven’t joined this tournament.',
    });
  });

  it('refuses dropping during registration', async () => {
    const id = await completeDraft([aliceCookie, bobCookie]);
    await setUpTournament(id).expect(201);

    expect(
      (await dropPlayer(id, bob.id, bobCookie).expect(409)).body.error,
    ).toBe('not-playing');
  });

  it('keeps the dropped player’s deck locked until the tournament is complete', async () => {
    const id = await playingTournament([aliceCookie, bobCookie]);

    await dropPlayer(id, bob.id, bobCookie).expect(200);

    expect(
      (await addBasic(id, 'Island', bobCookie).expect(409)).body.error,
    ).toBe('deck-locked');
    await completeTournament(id).expect(200);
    await addBasic(id, 'Island', bobCookie).expect(200);
  });
});

describe('reinstating a dropped player', () => {
  it('lets an organizer reinstate a dropped player, their forfeits becoming unreported matches', async () => {
    const id = await playingTournament([aliceCookie, bobCookie, carolCookie]);
    await reportWin(id, [bob.id, carol.id], [2, 1], carolCookie);
    await dropPlayer(id, carol.id, carolCookie).expect(200);

    await reinstate(id, carol.id).expect(200);

    const view = await tournamentView(id);
    expect(view.entries.some((e) => e.dropped)).toBe(false);
    expect(await matchOf(id, alice.id, carol.id)).toEqual(
      expect.objectContaining({
        outcome: { kind: 'Unreported' },
        reportedBy: null,
        confirmed: false,
      }),
    );
    expect((await matchOf(id, bob.id, carol.id)).outcome.kind).toBe(
      'GameScore',
    );
    await reportWin(id, [carol.id, alice.id], [2, 0], aliceCookie);
  });

  it('gives no refusal for a round robin drop, however many matches are reported since', async () => {
    const id = await playingTournament([aliceCookie, bobCookie, carolCookie]);
    await dropPlayer(id, carol.id, carolCookie).expect(200);
    await reportWin(id, [alice.id, bob.id], [2, 0], bobCookie);

    expect(readReinstateRefusal(await tournamentView(id), carol.id)).toBeNull();
    await reinstate(id, carol.id).expect(200);
  });

  it('leaves a match against another dropped player forfeited by them', async () => {
    const id = await playingTournament([aliceCookie, bobCookie, carolCookie]);
    await dropPlayer(id, bob.id, bobCookie).expect(200);
    await dropPlayer(id, carol.id, carolCookie).expect(200);

    await reinstate(id, bob.id).expect(200);

    expect((await matchOf(id, bob.id, carol.id)).outcome).toEqual({
      kind: 'Forfeit',
      forfeitedBy: carol.id,
    });
    expect((await matchOf(id, alice.id, bob.id)).outcome).toEqual({
      kind: 'Unreported',
    });
  });

  it('is refused once the tournament is complete, as the read says', async () => {
    const id = await playingTournament([aliceCookie, bobCookie]);
    await dropPlayer(id, bob.id, bobCookie).expect(200);
    await completeTournament(id).expect(200);
    const refusal = readReinstateRefusal(await tournamentView(id), bob.id);

    const answer = await reinstate(id, bob.id).expect(409);

    expect(answer.body).toEqual({
      error: 'not-playing',
      message: 'This tournament isn’t being played.',
    });
    expect(refusal).toEqual(answer.body);
  });

  it('refuses players, the player themselves included', async () => {
    const id = await playingTournament([aliceCookie, bobCookie]);
    await dropPlayer(id, bob.id, bobCookie).expect(200);

    await reinstate(id, bob.id, bobCookie).expect(403);

    expect((await matchOf(id, alice.id, bob.id)).outcome.kind).toBe('Forfeit');
  });

  it('refuses a player who hasn’t dropped', async () => {
    const id = await playingTournament([aliceCookie, bobCookie]);

    expect((await reinstate(id, bob.id).expect(409)).body).toEqual({
      error: 'not-dropped',
      message: 'That player hasn’t dropped.',
    });
  });

  it('tells an organizer who is a player that they haven’t dropped, reinstating their own entry', async () => {
    const id = await playingTournament([aliceCookie, bobCookie]);

    expect((await reinstate(id, alice.id).expect(409)).body).toEqual({
      error: 'not-dropped',
      message: 'You haven’t dropped.',
    });
  });

  it('refuses someone who isn’t one of the draft’s players as not a player, reinstating themselves as an organizer', async () => {
    const id = await playingTournament([aliceCookie, bobCookie]);

    expect(
      (await reinstate(id, carol.id, carolCookie).expect(403)).body,
    ).toEqual(notAPlayer);
  });
});
