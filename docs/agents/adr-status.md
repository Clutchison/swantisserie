# ADR status lines

Swantisserie's ADRs keep a status line and keep superseded ADRs, where the starter's `docs/agents/adrs.md` and the `domain-modeling` skill replace and delete. Where they differ, follow this file; everything else (shape, numbering) is in `adrs.md`.

## Status

Every ADR has one status line under its title:

- `Accepted`
- `Accepted, not yet built (#N)`: decided, with the work still open in #N. An ADR merges with the work that builds it, so this status only reaches `main` for an ADR built across several separate PRs: it lands with the first of them, and the last sets `Accepted`.
- `Proposed`: written for a decision the user hasn't settled
- `Amended by NNNN`: still in force, with part changed by NNNN
- `Superseded by NNNN`: no longer in force; NNNN replaces it

Links go both ways. An ADR that amends or supersedes another opens its context with `Amends NNNN` or `Supersedes NNNN`, and the older ADR's status names the newer.

## When the ADRs change

In the same PR as the change that calls for it:

1. **Your work contradicts an ADR.** Stop and ask the user. If they agree, write a new ADR that amends or supersedes it, and set the old one's status. The old text stays as the record of the earlier decision; don't delete it.
2. **Your change makes something an ADR states untrue**: a page, which side owns a rule, a name it quotes. Fix that ADR in place; git holds the history.
3. **Your change builds an ADR whose status is `Accepted, not yet built`.** Set it to `Accepted`.
