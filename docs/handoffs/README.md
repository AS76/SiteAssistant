# Handoff Pixel → Codex

This folder holds the design handoffs produced by Pixel and reviewed by Cleo.

**Rules**
- One file per increment: `YYYY-MM-DD-<slug>.md`, copied from [`TEMPLATE.md`](TEMPLATE.md).
- No code in the handoff: only behaviour, components, tokens, states, validations and acceptance criteria.
- Codex implements from the file; when something is not specified, it reports it instead of inventing it.
- Pixel does not modify product code. Cleo coordinates and checks completeness.
- Tokens come from `docs/design-system.md` and `docs/design-system.tokens.json`. No new value without approval.

**Cycle**
1. Pixel writes the handoff.
2. Cleo checks that it is complete and consistent with the design system.
3. Codex implements and cites the handoff in the commit or PR.
4. Pixel checks the visual result; differences go back into the handoff as a revision.
