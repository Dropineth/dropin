# Tree Lucky • 1 USDT planting contribution rehearsal

A single order represents **one USDT**, not one US dollar, one tree, or cash income. The unit tests use a synthetic route, not a specific network or contract. This directory is an isolated pilot and is not imported by the active checkout. It adds no payment route, real wallet, ticket sale, valuable prize or external publication.

Run in this directory on Node 24 with no network or npm dependencies:

```sh
node --test tests/settlement.test.ts tests/batches.test.ts tests/preview.test.mjs
```

## What each boundary means

- **Settlement** in `lib/lucky/settlement.ts` reads the complete canonical history of one route and its authorized orders. An upstream authority must verify finality, recipient, exact transferred token amount excluding fees, token identifier, transaction ID, network and binding to a specific unexpired order. A client cannot supply verification flags. One transaction funds one order. This projection counts a repeated receipt once, quarantines competing claims and preserves reversals. It does not verify a chain or move money.
- **Planting budget** in `lib/lucky/batches.ts` plans gross confirmed participation funds against a separate, approved batch registry. Unassigned amounts stay separate. A batch without approval or above its cap goes on hold as a whole. Several contributions may support one batch. The breakdown is in original token atoms. It cannot authorize disbursements, establish net proceeds after fees, or open a field work order. Review disputed or unmatched transactions outside the eligible subtotal.
- **Private rehearsal** in `lib/lucky/preview.mjs` uses a simulation-only SQLite table. Its write and read are batched in the private preview. The first successful conditional update persists one of four uniformly sampled non-redeemable illustrations. Replays cannot overwrite it. A reversal tombstone conceals the result and blocks retries. The SQL fixture in `drizzle/` is NOT a migration for the live Tree Engine. No cash value, real seedling, title, verified survival, offset or carbon credit follows from drawing a card.

## Before any real event

Select and validate the operator, permitted jurisdictions and terms, prize policy, authorized route, settlement evidence, refund process, independently approved nursery/land batches, costs and allocation. Production needs an atomic, globally unique receipt store over all relevant orders plus separate custody, reconciliation, independent audit and field review. Do not reuse the rehearsal endpoint for real payments. Keep the USD Tree Engine checkout and its ledger isolated. Confirm the actual front-end origin and release authority before changing traffic. Closing this draft leaves the running site untouched.
