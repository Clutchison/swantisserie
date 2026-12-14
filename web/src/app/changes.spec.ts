import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ChangeFailure, Changes, failurePlaces } from './changes';

// What no real control reaches yet: the Players panel, the only sender that
// goes while its change is in flight, asks nothing and places no failure
// elsewhere, and no `ask` sends a request.

const PLACES = failurePlaces('panel', 'header');
const isPanel = (place: string) => place === PLACES.panel;
const FAILED = "Couldn't update the players.";

@Component({
  imports: [ChangeFailure],
  providers: [Changes],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section aria-label="Header"><p *appChangeFailure="places.header"></p></section>
    <section aria-label="Panel"><p *appChangeFailure="places.panel"></p></section>
  `,
})
class Host {
  readonly changes = inject(Changes);
  protected readonly places = PLACES;
}

function render() {
  const fixture = TestBed.createComponent(Host);
  TestBed.tick();
  const page = fixture.nativeElement as HTMLElement;
  return {
    changes: fixture.componentInstance.changes,
    /** The alert showing in the section named `label`, else null. */
    alertIn: (label: string) => {
      TestBed.tick();
      return page.querySelector(`[aria-label="${label}"] [role="alert"]`)?.textContent ?? null;
    },
  };
}

/** A request held until `answer` settles it, as the api's answer would. */
function held() {
  let answer!: (err?: unknown) => void;
  const settled = new Promise<void>((resolve, reject) => {
    answer = (err) => (err === undefined ? resolve() : reject(err));
  });
  return { request: () => settled, answer };
}

const refusal = new HttpErrorResponse({
  status: 409,
  error: { error: 'players-changed', message: 'The players have changed.' },
});

describe('Changes', () => {
  describe('once the sender of the change in flight has gone', () => {
    it('still shows a failure placed elsewhere', async () => {
      const { changes, alertIn } = render();
      const { request, answer } = held();
      const made = changes.make({ request, place: PLACES.panel, failure: FAILED });

      changes.clearFailuresFrom(isPanel);
      changes.showFailure(PLACES.header, "Couldn't set your queue picking.");

      expect(alertIn('Header')).toBe("Couldn't set your queue picking.");
      answer();
      await made;
    });

    it('shows no failure placed where the sender was', async () => {
      const { changes, alertIn } = render();
      const { request, answer } = held();
      const made = changes.make({ request, place: PLACES.panel, failure: FAILED });

      changes.clearFailuresFrom(isPanel);
      changes.showFailure(PLACES.panel, "That file isn't a sheet of picks.");

      expect(alertIn('Panel')).toBeNull();
      answer();
      await made;
    });

    it('doesn’t send a change its viewer went ahead with only after the sender went', async () => {
      const { changes } = render();
      let goAhead!: (yes: boolean) => void;
      const request = vi.fn(() => Promise.resolve());
      const made = changes.make({
        ask: () => new Promise<boolean>((resolve) => (goAhead = resolve)),
        request,
        place: PLACES.panel,
        failure: FAILED,
      });

      changes.clearFailuresFrom(isPanel);
      goAhead(true);

      expect(await made).toBe(false);
      expect(request).not.toHaveBeenCalled();
    });
  });

  describe('when asking throws', () => {
    it('says the change’s own failure, never the api’s reason, and reads nothing again', async () => {
      const { changes, alertIn } = render();
      const reread = vi.fn();
      const request = vi.fn(() => Promise.resolve());

      const made = await changes.make({
        ask: () => {
          throw refusal;
        },
        request,
        place: PLACES.panel,
        failure: FAILED,
        reread,
      });

      expect(made).toBe(false);
      expect(request).not.toHaveBeenCalled();
      expect(reread).not.toHaveBeenCalled();
      expect(alertIn('Panel')).toBe(FAILED);
    });
  });
});
