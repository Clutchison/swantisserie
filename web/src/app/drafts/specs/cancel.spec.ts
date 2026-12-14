import { answer, question, text, watchArrival, watchChanges } from '../../specs-harness';
import type { DraftChangeRefusal, PoolSnapshotView } from 'contract';
import {
  useDraftsApp,
  serverError,
  alertIn,
  alice,
  draft,
  http,
  router,
  updates,
  bob,
  alicePlayer,
  openDraft,
  flushQueueAndPlan,
  flushPicks,
  completeSnapshot,
  button,
  ORGANIZE_ONLY,
  powersAnswer,
  ALL_POWERS,
  openUrl,
} from './harness';
import { chooseFromMore, moreButton, offeredInMore } from './draft-header-harness';
import {
  LIST_NOTICE,
  landOnDraftList,
  listedDrafts,
  listNoticeRegion,
  openList,
  settle,
} from './draft-list-harness';
import { pushToOwnRoom } from './updates-harness';

useDraftsApp();

describe('cancel', () => {
  beforeEach(() => powersAnswer(ORGANIZE_ONLY));

  const running: PoolSnapshotView = { state: 'Running', cards: 0, total: null };
  const failed: PoolSnapshotView = { state: 'Failed', cards: 0, total: null, error: 'Nope' };

  /** Waits for the draft list the page sent the viewer to, and returns its notice. */
  async function flushList(page: HTMLElement) {
    await landOnDraftList();
    return text(listNoticeRegion(page));
  }

  it.each([running, failed, completeSnapshot])(
    'lets the organizer cancel with a $state pool snapshot, once they go ahead',
    async (snapshot) => {
      const { page } = await openDraft(snapshot);

      chooseFromMore(page, 'Cancel draft');

      const dialog = await question('Cancel Red dragons?');
      expect(dialog.textContent).toContain(
        "This removes the draft for everyone and can't be undone.",
      );
      await answer(dialog, 'Cancel draft');
      const req = await vi.waitFor(() =>
        http.expectOne({ url: '/api/drafts/draft-1', method: 'DELETE' }),
      );
      // A running snapshot is polled meanwhile, while the question is asked.
      for (const poll of http.match({ url: '/api/drafts/draft-1', method: 'GET' })) {
        poll.flush(draft({ snapshot }));
      }
      req.flush(null, { status: 204, statusText: 'No Content' });
      expect(await flushList(page)).toBe('Red dragons was cancelled.');
      expect(router.url).toBe('/');
    },
  );

  it('leaves the header’s and lobby’s controls ignoring presses once the draft is cancelled, while the page leaves', async () => {
    const { fixture, page } = await openDraft(completeSnapshot);
    // The draft list never arrives, so the page stays as it leaves.
    const leave = vi.spyOn(router, 'navigateByUrl').mockReturnValue(new Promise(() => {}));

    chooseFromMore(page, 'Cancel draft');
    await answer(await question('Cancel Red dragons?'), 'Cancel draft');
    (
      await vi.waitFor(() => http.expectOne({ url: '/api/drafts/draft-1', method: 'DELETE' }))
    ).flush(null, { status: 204, statusText: 'No Content' });
    await vi.waitFor(() => expect(leave).toHaveBeenCalled());
    await fixture.whenStable();

    expect(button(page, 'Start draft')!.getAttribute('aria-disabled')).toBe('true');
    expect(button(page, 'Randomize seats')!.getAttribute('aria-disabled')).toBe('true');
  });

  it('keeps a draft the organizer thinks better of cancelling', async () => {
    const { fixture, page } = await openDraft(completeSnapshot);
    chooseFromMore(page, 'Cancel draft');

    await answer(await question('Cancel Red dragons?'), 'Keep draft');
    await fixture.whenStable();

    expect(document.activeElement).toBe(moreButton(page));

    http.expectNone('/api/drafts/draft-1');
    expect(router.url).toBe('/drafts/draft-1');
  });

  it('does not offer it to a viewer who may not organize', async () => {
    const { page } = await openDraft(
      completeSnapshot,
      {},
      { powers: { ...ALL_POWERS, organize: false } },
    );
    expect(moreButton(page)).toBeUndefined();
  });

  it('does not offer it once the draft has left the lobby', async () => {
    const { page } = await openDraft(completeSnapshot, {
      state: 'Drafting',
      players: [alicePlayer, bob],
      turn: { pick: 1, round: 1, playerId: alice.id },
    });
    expect(offeredInMore(page)).not.toContain('Cancel draft');
  });

  it('says why when the draft has started meanwhile', async () => {
    const { fixture, page } = await openDraft(completeSnapshot);

    chooseFromMore(page, 'Cancel draft');
    await answer(await question('Cancel Red dragons?'), 'Cancel draft');
    (await vi.waitFor(() => http.expectOne('/api/drafts/draft-1'))).flush(
      { error: 'draft-started', message: 'This draft has started.' } satisfies DraftChangeRefusal,
      { status: 409, statusText: 'Conflict' },
    );
    (await vi.waitFor(() => http.expectOne('/api/drafts/draft-1'))).flush(
      draft({
        state: 'Drafting',
        players: [alicePlayer, bob],
        turn: { pick: 1, round: 1, playerId: alice.id },
      }),
    );
    await flushPicks([]);
    await flushQueueAndPlan();
    await fixture.whenStable();

    expect(page.querySelector('[role="alert"]')?.textContent).toContain('This draft has started.');
    expect(router.url).toBe('/drafts/draft-1');
  });

  it('forgets an earlier failure once the organizer goes ahead, and says the cancel failed when it fails without a refusal', async () => {
    const { fixture, page } = await openDraft(completeSnapshot);
    button(page, 'Randomize seats')!.click();
    (await vi.waitFor(() => http.expectOne('/api/drafts/draft-1/seats/randomize'))).flush(
      null,
      serverError,
    );
    await fixture.whenStable();
    await vi.waitFor(() =>
      expect(alertIn(page)?.textContent).toContain("Couldn't update the players."),
    );

    chooseFromMore(page, 'Cancel draft');
    await answer(await question('Cancel Red dragons?'), 'Cancel draft');
    const req = await vi.waitFor(() =>
      http.expectOne({ url: '/api/drafts/draft-1', method: 'DELETE' }),
    );
    await fixture.whenStable();
    expect(alertIn(page)).toBeNull();

    req.flush({ message: 'Internal server error' }, serverError);
    await fixture.whenStable();
    await vi.waitFor(() =>
      expect(alertIn(page)?.textContent).toContain("Couldn't cancel the draft."),
    );
    // A failure that isn't a refusal says nothing of the draft, so it isn't read again.
    expect(http.match({ url: '/api/drafts/draft-1', method: 'GET' })).toEqual([]);
    expect(button(page, 'Start draft')!.getAttribute('aria-disabled')).toBeNull();
    expect(router.url).toBe('/drafts/draft-1');
  });

  it('keeps an earlier failure showing when the organizer thinks better of cancelling', async () => {
    const { fixture, page } = await openDraft(completeSnapshot);
    button(page, 'Randomize seats')!.click();
    (await vi.waitFor(() => http.expectOne('/api/drafts/draft-1/seats/randomize'))).flush(
      null,
      serverError,
    );
    await fixture.whenStable();
    await vi.waitFor(() =>
      expect(alertIn(page)?.textContent).toContain("Couldn't update the players."),
    );

    chooseFromMore(page, 'Cancel draft');
    const asking = await question('Cancel Red dragons?');
    // Still showing while the question is asked: nothing has been sent yet.
    expect(alertIn(page)?.textContent).toContain("Couldn't update the players.");
    await answer(asking, 'Keep draft');
    await fixture.whenStable();

    expect(alertIn(page)?.textContent).toContain("Couldn't update the players.");
    http.expectNone({ url: '/api/drafts/draft-1', method: 'DELETE' });
  });

  it('sends everyone viewing to the draft list, with a notice, when it is cancelled', async () => {
    const { page } = await openDraft(completeSnapshot, {}, { user: { ...alice, id: 'bob' } });

    updates.events.next({ type: 'cancelled' });

    expect(await flushList(page)).toBe('Red dragons was cancelled.');
    expect(router.url).toBe('/');
  });

  it('is announced on landing on the draft list: the status is there, empty, before its text', async () => {
    const { page } = await openDraft(completeSnapshot, {}, { user: { ...alice, id: 'bob' } });
    // A live region announces changes to it, not the text it is inserted with.
    const arrival = watchArrival(LIST_NOTICE);

    updates.events.next({ type: 'cancelled' });
    const notice = await flushList(page);

    expect(arrival()).toBe('');
    expect(notice).toBe('Red dragons was cancelled.');
  });

  it('says the draft list’s notice once, leaving it be as the list changes', async () => {
    const { page } = await openDraft(completeSnapshot, {}, { user: { ...alice, id: 'bob' } });
    updates.events.next({ type: 'cancelled' });
    await flushList(page);
    const changes = watchChanges(listNoticeRegion(page)!);

    pushToOwnRoom(updates, {
      type: 'changed',
      draft: draft({ id: 'draft-2', name: 'Blue dragons' }),
    });
    await settle();

    expect(listedDrafts(page, 'Active drafts')).toEqual(['Blue dragons']);
    expect(changes()).toEqual([]);
  });

  it('names no draft in the notice when it is cancelled before it has loaded', async () => {
    const { page } = await openUrl('/drafts/draft-1');

    updates.events.next({ type: 'cancelled' });
    // Its read, sent as the page opened, answers too late to name it.
    http.expectOne('/api/drafts/draft-1').flush(draft({}));

    expect(await flushList(page)).toBe('The draft was cancelled.');
  });

  it('leaves the draft list’s notice empty otherwise', async () => {
    const page = await openList([]);

    expect(text(listNoticeRegion(page))).toBe('');
  });
});
