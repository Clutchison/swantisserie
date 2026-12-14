# Swantisserie

Rotisserie draft app for our Discord server; drafted pools are played on MTG Arena. The v1 plan is in `PLAN.md`; background research is in `docs/research/`.

## Conventions

New feature tests go in that feature's spec file. Split templates, styles and JSON fixtures before they pass 1000 lines, as lint already forces for TypeScript. Fixtures a recorder script writes from live answers, such as the pool search's (`web/scripts/record-pool-search-fixtures.mts`), are exempt: nobody edits them by hand.

Update `PLAN.md` in the PR that changes the behaviour it describes. Mark a line that isn't built yet "Not yet built (#N)", naming the ticket that builds it; that ticket removes its own markers.

Before writing or editing web UI code, read `docs/agents/web-ui.md`: control styles, button order, live regions, failures and focus by the control that sent a change.

Before writing or editing a web spec, read `docs/agents/web-specs.md`: query by role and name, assert behaviour, flush requests by URL.

Before touching picks, queues, plans, cascades, bots, pick import or undo, read `docs/agents/pick-effects.md`: it names the files in the chain, so read only those you will edit.

## Running tests

Every workspace caps its vitest workers in its own config, so run `npm test -w <workspace>` with no `--maxWorkers`; `ng test` rejects that flag. For one web spec, add `-- --include <spec path>`.

The api's suites run out of ports beside another api run (#1010), so every api test run on this machine takes one lock: run them as `flock /tmp/swantisserie-tests.lock npm test -w api`. Run `scripts/check` bare: its test step takes the lock itself, waiting at most 5 minutes for it, then fails naming the lock. So while a long run holds it, such as an api Stryker run, every check, commit and squash on the machine fails after that wait; so does a check wrapped in the lock.

Mutation testing (Stryker, engine, web and api) is in `docs/agents/mutation-testing.md`, including what it has covered and the planned runs, which a Stryker ticket takes its area from. Start it with `npm run test:mutation -w <workspace>` (for the api, `flock /tmp/swantisserie-tests.lock npm run test:mutation -w api`), keeping the runner count its config sizes at start (see the doc).

## Domain

- **Write** to `GLOSSARY.md`, via the `domain-modeling` skill, the moment a domain term is introduced, renamed or redefined. Keep it a glossary: definitions only, no implementation detail. Its _Avoid_ lists name a word for one concept, not everywhere, so `scripts/check` skips the starter's glossary step (`skip_checks` in `.claude/starter.json`): check every new name against them yourself before each commit.
- **Respect** `docs/adr/`: read the ADRs that touch the area you work in, and say so explicitly when your work contradicts one. Every ADR here carries a status line: read `docs/agents/adr-status.md` before writing an ADR, and whenever your change contradicts an ADR, makes something in one untrue, or builds one marked not yet built.

## Tickets

- **`decided`**: a label for an issue that asks a question rather than for a change, such as which side owns a rule. When triage settles it, record the decision (an ADR or `GLOSSARY.md`) on the branch the Branch rules name, comment it on the tickets that carry the work, then close the issue with `decided` in place of its other state label; `wontfix` would read as rejected. `tracking` is retired: label a new parent issue `spec`.
- **Before `/implement-spec` starts on a spec**, assign the spec to yourself (`gh issue edit <spec> --add-assignee @me`), so its tickets drop out of the next-ticket candidates.
- **Implementation order**: when choosing the next ticket, or ordering one ticket before another, read `docs/agents/implementation-order.md`.

## CI and deploys

- CI is this repo's own `.github/workflows/ci.yml` (`"ci": "own"` in `.claude/starter.json`): parallel jobs, the api tests sharded, the race specs on a real Postgres. Its last job, `check`, is the status the `main` ruleset requires; keep that name.
- Heroku deploys `main` once CI passes, so merging to `main` is the deploy.

<!-- starter:begin -->
## Agent docs

- **Issues, hand-backs and Branch rules**: `docs/agents/issue-tracker.md`. Read it before you file, read or close an issue, and before your first branch, commit or PR of a session.
- **Triage labels**: `docs/agents/triage-labels.md`.
- **Domain**: read `GLOSSARY.md` before naming a domain concept; `docs/agents/domain.md` says when to write to it and to `docs/adr/` (ADR format: `docs/agents/adrs.md`).
- **Managed files** change only upstream in claude-starter, then `starter update`, because `starter update` overwrites an edit made here. A file is managed when it exists as a plain file (not under `_seed/`) in `<source>/template/<layer>/` for a layer in `.claude/starter.json`. Text outside the `starter:begin`/`starter:end` markers is this project's own.

## Workflow

- **Every change**: issue → branch → PR → `scripts/check` green → merge when the user says. Read `docs/agents/git-workflow.md` before your first edit of a session; Branch rules are in `docs/agents/issue-tracker.md`.
- **`scripts/check` is the one definition of green**: the pre-commit hook and CI run it. Run it before every push and fix what it reports.
- **Fresh worktree: run `scripts/setup` first**; without it the check tests a stale build.
- **Coding rules**: read `CODING_STANDARDS.md`, when it exists, before writing code.
- **Running the app**: when the project section has no `## Run`, add it the first time you need to start the app: a **Start** line (the command that starts it, or "n/a") and a **Smoke test** line (one action a user takes, and what they should see, or "n/a").

## Specs (full process)

- **Building a spec**: spec → spec branch → tickets squashed in → three-axis review → PR → `/retro-for-spec`. The steps: `docs/agents/spec-workflow.md`. These override `implement-spec`, `implement`, `to-tickets`, `code-review` and `retro` wherever they disagree.
- **Writing tickets, building one, reviewing, retros**: the rules are in `docs/agents/implementing.md`. Read it before slicing a spec, starting an implementer, or writing a triage Agent Brief.
- **An implementer** follows `docs/agents/implementer-brief.md`, with its slots filled by the orchestrator.
<!-- starter:end -->
