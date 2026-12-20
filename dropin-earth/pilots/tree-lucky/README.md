# Tree Lucky • 100 entries of 1 USDT

This isolated pilot models a single winning entry per full round. No payment credentials, live transfers or payout authority are included. A confirmed entry is a unit of participation. The count of distinct people is a separate adoption measure.

| Confirmed eligible entries | Round status | Prize | Planting reserve | Operating revenue |
| ---: | --- | ---: | ---: | ---: |
| 0–99 | Entire amount pending | 0 | 0 | 0 |
| 100 | Seal and trigger one draw | 70 USDT to one winning entry | 20 USDT | 10 USDT |
| 101 | First entry in the following round | Prior result fixed | Prior reserve fixed | Prior allocation fixed |

Every eligible seat has a 1% chance of winning 70 USDT gross and a 99% chance of no prize. The expected participant net is −0.30 USDT before fees. The winner's gross award includes all returned funds. The operations allocation is before operating costs. Participant funds are excluded from the separate external-income calculation. Funds reserved for planting do not prove a tree was planted, survived, or generated carbon credits.

The [original Lucky Draw](https://github.com/Dropineth/dropinton/blob/ecc715ea8a74bedb5beae0a049d71418e4523453/README.md#L56-L61) supplies the single-winner precedent. The current brief sets the 100 confirmed 1 USDT entries and the dedicated planting fund. [DropIn Earth](../../docs/api.md#tree-lotto-agent-notes) documents the public 70/20/10 split. Earlier TON, NFT, USDC, top-5% and independent per-entry prize models are out of scope.

## Verification

Run in this isolated directory on Node 24. Install the two pinned dependencies once. The test suite then runs offline, without real users or wallets.

```sh
npm ci --ignore-scripts
node --test tests/*.test.*
```

- **Settlement** checks a complete, upstream-authenticated history of exactly 1 USDT entries on one authorized route. A real adapter must verify the network, asset, recipient, transaction, order, amount and finality independently. Receipt conflicts across rounds are held.
- **Batches** projects candidate allocations for full, unposted rounds only. Submit authoritative round assignments, receipt history, batch caps, bindings and previously sealed round IDs. Partial amounts remain unsettled. Apply planting caps only to the planting allocation. Never add snapshots together.
- **Coverage** checks the round's custody balance before other disbursements. Before closing, require 100 eligible entries and matching 100 USDT in custody. After sealing, reconcile one original winning order and one 70 USDT prize liability against any finalized payout. A settled payout leaves 30 for the other two allocations. A dispute or balance inconsistency freezes the round and preserves the original result.
- **Preview** uses synthetic receipts only. Run the commands for each action inside a single SQLite transaction or D1 batch. The 100th confirmation closes the round and fixes its ordered membership and future Quicknet round in the same transaction. The winner stays null until a verified beacon is available. The optional private fixture button fills up to 99 sample seats and leaves the last one for manual testing. Each fixture is synthetic and excluded from all business metrics. Earlier card records are archived. A pre-close cancellation releases its seat and retains the receipt tombstone. A post-close dispute freezes the original outcome. No redraw is possible.

## Quicknet verification · v4

At seal, save the 100 synthetic order IDs in seat order, the round number, the service clock in milliseconds, and the first Quicknet round strictly after the clock plus six seconds. The next entry can proceed even while a sealed round is waiting. Do not substitute local randomness, another beacon or a different target. In a dispute freeze the original round, including a round awaiting its proof.

The [drand chain configuration](https://api.drand.sh/v2/beacons/quicknet/info) is pinned in `lib/lucky/quicknet.mjs`. The relay supplies a signature verified by the pinned BLS library against the exact round and key. The signature digest supplies the verified randomness. The seat is derived from a separate domain, the roster commitment, that randomness and a counter. Accept the first byte below 200 and return its remainder modulo 100 plus one. Every seat has two accepted byte values. Finalization checks the original rows, target, timestamp, frozen state and absence of a prior outcome in one conditional write. Historical v3 winners retain their provenance without a fabricated proof.

Save the digest from the sealed list before the target. Independently check a downloaded proof by running the following with the real file and saved digest.

```sh
node verify.mjs proof.json "$SAVED_DIGEST"
```

The signed fixtures in `tests/fixtures` are public historical [beacons](https://docs.drand.love/developer/http-api/). They exercise verification and replay only. The preview host starts one best-effort verification after the close, with status requests retrying the same target if needed. It has no durable queue guarantee. A valid signature establishes beacon origin. It cannot establish that the operator committed the roster on time or admitted every eligible payment. Use independent timestamping, durable processing and audit before any live decision. Never expose real participant identifiers in public proof files.

## Release boundary

This simulation has no live eligibility, escrow, payment chain, payout or independent roster witness. The accounting projections do not themselves post journal entries. A paid release requires explicit approval, eligible operator and regions, participant safeguards, published terms, refund and expiry rules, independent custody reconciliation and independently verifiable randomness bound to an immutable membership list. The result, outstanding prize and three allocations must be recorded just once. Keep the synthetic fixture route out of production. No changes to the existing checkout are included.

Close the draft or revert the pilot commit to roll back the code. The preview migrations are additive and specific to the private rehearsal database. Preserve sealed rounds and archived receipts. Never load a production database or run settlement against test rows.

## Solana rehearsal · v5

[The isolated SPL vault lab](vault-lab/README.md) adds local wallet signatures, real SPL program execution on a simulated mint, three atomic transfer instructions, refund and restart checks, and a separate read-only mainnet evidence verifier. It never broadcasts transactions. It has a nested lockfile and a separate test command. No hosted app or production payment route imports the lab.
