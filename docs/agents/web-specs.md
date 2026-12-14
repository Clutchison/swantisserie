# Writing web specs

A web spec asserts what a viewer sees or can do, so it fails when behaviour changes and passes through a restyle.

## Query like a viewer

Find elements the way a viewer or a screen reader does:

- **By role and accessible name**: `[role="dialog"]`, `[role="alert"]`, `[role="tab"]`, a button by its text or `aria-label`. The helpers in `web/src/app/drafts/specs/harness.ts` (a button by label, the tabs, the open tab panel) are the models; add to them rather than writing selectors inline. Toggle buttons, read by `aria-pressed`, have theirs in `web/src/app/drafts/specs/toggle-harness.ts`, re-exported from `harness.ts`: `toggleButton` to find one toggle by its accessible name (click toggles through it), `pressed` for whether it is pressed, `toggleButtons` to list a group's with which are pressed. A status region is found with `statusIn` in `web/src/app/specs-harness.ts`, by name or by text, beside `alertIn` for an alert. A status message's spec checks its region is there, empty, before its text arrives (`emptyStatusIn`), and that the same text re-rendered changes nothing in it (`watchChanges`). `filledStatusIn` gives a named region only while it holds text (null while empty), for a feature harness's notice wrapper. For text already there on landing, `watchArrival`, started before the page lands, gives the text the region held when it appeared, which must be empty.
- **By visible text**, for content a viewer reads.

When the element has no role or name to find it by, give it one in the template: an `aria-label` on a list or region (each plan board's list, the pick log, each player's picks), or an accessible attribute for a state (`aria-disabled`, `aria-pressed`, `aria-current`, or text such as "Queued second") in place of a class the spec would otherwise check. A state a viewer sees but no accessible attribute fits, such as the Seat strip's pulse, goes in a `data-` attribute named for the state, never read from a styling class. The markup change and the spec change land together.

## Assert behaviour

Assert what a viewer sees or can do: text shown, a control present, enabled or gone, a dialog open, a request sent. Leave layout and presentation (classes such as `stacks-mode` or `capped`, icon class names, the order or tag names of children, which wrapper an element sits in, a fade's transition classes) to the styles, unasserted. There are three exceptions. One is the order of the buttons in an action row, found by accessible name with `buttonOrder` in the drafts spec harness: the button-order standard in `docs/agents/web-ui.md` makes that order behaviour. Another is an action row coming before a list that grows, so a full list doesn't push it out of view, checked with `comesBefore` in `web/src/app/specs-harness.ts`. The third is a failure's message showing by the control that made the change ("Show a failure by the control that made it" in `docs/agents/web-ui.md`), also checked with `comesBefore`: after that control and before the content that follows it, or, for a page-level failure such as the Webhooks Add form's, before the form it belongs to. A failure from a list row shows inside that row's list item, the one containment assertion allowed. `expectAlertBetween` and `expectAlertInItem`, beside `comesBefore`, check both; a feature harness wraps them for its own places. Reading order is what a keyboard or screen-reader user reaches. Those are the only reading-order assertions; other order stays unasserted.

## Breakpoints a spec can see

When a breakpoint changes what a template shows, not just how it looks (a section open or closed, a control present or gone), give it a media-query constant beside the draft page's others and a screen in `viewOn` and `resizeTo` in `web/src/app/drafts/specs/screen-harness.ts`, so specs can put the page on each side of it. A breakpoint that only restyles stays in the SCSS breakpoint partial.

A breakpoint on an element's own width, a container query, goes by that width measured, not the screen's: the Deck tab's wide stacks layout (`WIDE_STACKS_WIDTH`) and the Pool grid's columns. The component measures it with `onResize` (`web/src/app/drafts/resizes.ts`), and specs set it with `measuredAs` in `web/src/app/drafts/specs/measure-harness.ts`, which stands in for `ResizeObserver`: `measuredAs(width)` before opening the page, then the resize it returns to cross the breakpoint. Deck tab specs use `WIDE_STACKS_AREA` and `NARROW_STACKS_AREA` from `plan-tab-harness.ts`. A screen from `viewOn` sets no measured width, so a Deck tab spec on `'desktop'` still needs `measuredAs(WIDE_STACKS_AREA)` for the wide stacks layout.

## Flush requests by URL

Answer each pending request by its URL with `http.expectOne(url)` or a URL-matching `http.match`, so a spec sends the shape each endpoint really returns and fails when an unexpected request appears.

## Fix in passing

Older specs break these rules. Bring a spec in line when you next edit that file for its own sake, as part of that change; the rules are not a sweep of their own.
