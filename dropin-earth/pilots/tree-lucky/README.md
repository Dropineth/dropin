# Tree Lucky • 100 entries of 1 USDT

This isolated pilot models a single winning entry per full round. No payment credentials, live transfers or payout authority are included. A confirmed entry is a unit of participation. The count of distinct people is a separate adoption measure.

| Confirmed eligible entries | Round status | Prize | Planting reserve | Operating revenue |
| ---: | --- | ---: | ---: | ---: |
| 0–99 | Entire amount pending | 0 | 0 | 0 |
| 100 | Close and draw once | 70 USDT to one winning entry | 20 USDT | 10 USDT |
| 101 | First entry in the following round | Prior result fixed | Prior reserve fixed | Prior allocation fixed |

Every eligible seat has a 1% chance of winning 70 USDT gross and a 99% chance of no prize. The expected participant net is −0.30 USDT before fees. The winner's gross award includes all returned funds. The operations allocation is before operating costs. Participant funds are excluded from the separate external-income calculation. Funds reserved for planting do not prove a tree was planted, survived, or generated carbon credits.

The [original Lucky Draw](https://github.com/Dropineth/dropinton/blob/ecc715ea8a74bedb5beae0a049d71418e4523453/README.md#L56-L61) supplies the single-winner precedent. The current brief sets the 100 confirmed 1 USDT entries and the dedicated planting fund. [DropIn Earth](../../docs/api.md#tree-lotto-agent-notes) documents the public 70/20/10 split. Earlier TON, NFT, USDC, top-5% and independent per-entry prize models are out of scope.

## Verification

Run on Node 24 from this directory. No network, external dependencies, real users or wallet are required.

```sh
node --test tests/*.test.*
```

- **Settlement** checks a complete, upstream-authenticated history of exactly 1 USDT entries on one authorized route. A real adapter must verify the network, asset, recipient, transaction, order, amount and finality independently. Receipt conflicts across rounds are held.
- **Batches** projects candidate allocations for full, unposted rounds only. Submit authoritative round assignments, receipt history, batch caps, bindings and previously sealed round IDs. Partial amounts remain unsettled. Apply planting caps only to the planting allocation. Never add snapshots together.
- **Coverage** checks the round's custody balance before other disbursements. Before closing, require 100 eligible entries and matching 100 USDT in custody. After sealing, reconcile one original winning order and one 70 USDT prize liability against any finalized payout. A settled payout leaves 30 for the other two allocations. A dispute or balance inconsistency freezes the round and preserves the original result.
- **Preview** uses synthetic receipts only. Run the commands for each action inside a single SQLite transaction or D1 batch. The 100th confirmation records the winning number and closes the round in the same transaction. Only a uniform server sample on a full round can persist a result. The optional private fixture button fills up to 99 sample seats and leaves the last one for manual testing. Each fixture is synthetic and excluded from all business metrics. Earlier card records are archived. A pre-close cancellation releases its seat and retains the receipt tombstone. A post-close dispute freezes the original outcome. No redraw is possible.

## Release boundary

This simulation has no live eligibility, escrow, chain, payout or proof service. The accounting projections do not themselves post journal entries. A paid release requires explicit approval, eligible operator and regions, participant safeguards, published terms, refund and expiry rules, independent custody reconciliation and independently verifiable randomness bound to an immutable membership list. The result, outstanding prize and three allocations must be recorded just once. Keep the synthetic fixture route out of production. No changes to the existing checkout are included.

Close the draft or revert the pilot commit to roll back the code. The preview migrations are additive and specific to the private rehearsal database. Preserve sealed rounds and archived receipts. Never load a production database or run settlement against test rows.
