# Coding standards

Judgement calls the reviewer enforces. Linters, types and CI enforce the rest; anything they already fail on stays out of this file.

Each rule: the rule, _hard_ or _judgement_, why, an optional BAD/GOOD pair, and its origin.

## Where else standards live

- Web UI code: [docs/agents/web-ui.md](docs/agents/web-ui.md).
- Web specs: `docs/agents/web-specs.md`.
- Pick effects: "Adding a new effect" in `docs/agents/pick-effects.md`.
- Names: check every name a change declares against the _Avoid_ lists in `GLOSSARY.md`, and list them in the hand-back. `scripts/check` skips the glossary step (`skip_checks` in `.claude/starter.json`).
- Code keeps `plan` where players see a deck ([ADR 0018](docs/adr/0018-players-see-a-deck-and-the-code-keeps-calling-it-a-plan.md)).
- Placement and parsing: ADRs 0004, 0007 and 0012 in `docs/adr/`.

## Api

### Outside services fail, and a request must not

_Judgement._ For every call to Scryfall, CubeCobra or Discord:

- Each request path that waits on an outside service has a deadline under Heroku's 30 s router limit, and ends in its contracted failure when the deadline passes, with nothing from that request saved afterwards.
- Any failure, whether a timeout, a body that isn't JSON or the wrong shape, surfaces as the failure the client's caller is promised, such as `ScryfallUnavailableError`, never a stray `SyntaxError` or `TypeError` that becomes a 500.
- A 429 waits as long as the service's `Retry-After` says, and holds every request waiting on that service, not only the one that got it.
- A response body that is never read is cancelled.
- No outside call runs inside a database transaction or holds up boot. Shutdown finishes, announcements included, before Heroku's SIGKILL.

Why: Scryfall and Discord are slow or rate-limited at times. A request that outlasts the router is answered 503 while the dyno goes on and saves, so the viewer is told a change failed when it didn't.

Origin: #778 and #859, after #756, #757 and #758.

### A change a draft shows bumps its version and pushes it

_Judgement._ A write that changes what a draft shows, including a write to rows outside the draft (a webhook it uses, a player's name), bumps the version of every draft it touches in the same transaction, and pushes them after the commit. A write that changes nothing bumps nothing. Once the write has committed, a failure after it, such as a push or a re-read, is logged: it never turns the request into a failure, and never skips what follows, such as scheduling a bot's turn. `docs/agents/pick-effects.md` covers the pick chain's side of this.

Why: a client keeps the copy with the higher version, so a change without a bump never reaches it, and a bump without a change makes every client re-render for nothing. A request answered as failed after it committed makes the viewer press again.

Origin: #785 and #772, after #753, #755, #757 and #759.

### One bad row degrades only itself

_Judgement._ A read of many rows (the draft list, the Trophy Hall, reviewed feedback) logs and leaves out a row it can't build, rather than failing the whole read. Where the database can rule such a row out, a constraint does, and the read needs no skip.

Why: one malformed row shouldn't take a whole page down for everyone.

Origin: #782.

### Every list of drafts reads through draft access

_Judgement._ Every read that lists drafts or their tournaments for a viewer filters through `DraftAccess.seenBy`, and a draft socket lives no longer than the session that opened it. Reads the app makes for itself, such as a bot's turn, don't.

Why: which drafts a viewer may see will narrow with many guilds (#208), and only reads that go through one seam narrow with it.

Origin: #775.

### Shared enums have a parity line and a constant list

_Judgement._ An enum shared by the Prisma schema and the contract or engine has a line in `api/src/contract-parity.ts`. A request parser checks a value against the contract's or engine's constant list of that enum's values, never against literals it lists itself.

Why: a value added on one side otherwise parses as invalid, or is stored without the other side knowing it.

Origin: #749 and #755.

## Copy

### Speak to the person acting, and say only what the code knows

_Judgement._ A refusal or error speaks as "You…" to a player acting on their own entry, and names "That player" only when they act on someone else's. A message names a cause, such as Scryfall, only when the code knows that was the cause. Values are written as the glossary writes them: "2–1", never `[2, 1]`.

Why: a player told "That player hasn't joined" about themselves, or that Scryfall failed when the api did, is misled.

Origin: #777, after #751, #752, #754, #756 and #761.

## Docs

### A doc says what the code does at that commit

_Judgement._ A doc or comment a change writes says what the code does at that commit. Name an interface's options by purpose, never by count. `git grep` every renamed or moved name, docs and comments included.

Why: in spec #999, three ticket docs said more than the code did, and only review caught it.

Origin: #999.
