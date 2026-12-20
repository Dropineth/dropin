# Tree Lucky • 1 USDT funding and instant prize model

This isolated pilot models the proposed USDT prize product. It cannot accept money, create a payable prize, sign a transaction or release planting funds. The existing USD checkout and the old USDC lottery seed stay separate. The public split is documented in [DropIn Earth](../../README.md#premium-climate-impact-ui). The prize tiers below are a proposal for review.

## Accounting and odds

Every eligible 1 USDT is accounted for in atomic units. 0.70 goes to the prize pool, 0.20 to the planting fund and 0.10 to operations. No referral deduction. Only the 0.20 may be attributed to a planting batch. The operations share is a budget, and participant funding does not prove external revenue or ecological delivery.

| Gross USDT prize | Independent probability | Net before fees |
| ---: | ---: | ---: |
| 0 | 70% | −1 |
| 2 | 25% | +1 |
| 4 | 5% | +3 |

Independent draws give a 0.70 expected gross prize and a 0.30 expected participant cost before fees. Each 100 orders allocate 70 to the pool. Actual awards may differ. For a minimum gross win of 2 and at least 5% receiving 4 or more, any hit rate q costs at least 2q + 2 × 0.05. This schedule reaches the 30% upper bound under those assumptions. This does not establish an adoption optimum.

The simulation maps uniform bytes below 200 to 100 buckets with two preimages apiece. A card is independently sampled. Old records retain their card only. No retry, reversal or client field may award a second result. SQL fixtures are for simulation only. Keep these tables out of the live payment ledger.

## Controls before any paid launch

- Confirm the operator, permitted locations, online and token permissions, age and eligibility, published rules, loss limits, independent audit and self-exclusion. No public promotion, live orders or payouts are enabled.
- Reserve 4 USDT from available, independently reconciled prize funds **before** accepting a new order. Deduct outstanding unpaid prizes and unresolved slots. Keep the refundable balance and fees independently covered. A 70 USDT available balance can cover 17 simultaneous unresolved orders, never 100. Do not borrow from the planting or operations account, or rely on later sales. Stop intake if coverage is insufficient.
- In a live system a serializable transaction must lock capacity and bind a globally unique receipt to an authenticated, final, exact transfer. The trusted upstream adapter must verify the asset, route, recipient, expiry and canonical transaction identity. The projection in settlement.ts cannot authenticate a provider. Reconcile late reversals against the original payable and any money already paid. Never erase an existing liability by replaying a snapshot.
- Before learning the outcome, commit a numbered entry, rule version and unique randomness request. Require an independently verifiable randomness proof tied to the request. Use a published unbiased mapping and one outcome per request. Persist the result and obligation together. A timeout must follow a precommitted resolution policy, never a selective redraw. Payment confirmation, prize determination, prize due and payout confirmation are distinct. The private simulation uses server randomness only.
- Disclose actual gross prizes, fees, odds and net costs before participation. Publish the reconciliation and anonymized proof of the planting batch. No reward for inviting, no changes to odds based on payment history. Only share verified milestones with consent.

## Offline validation and rollback

Use Node 24 in this directory. No network, dependencies or wallet are required.

```sh
node --test tests/*.test.*
```

- settlement.ts projects complete trusted histories for one approved route. Snapshots replace each other. Never add them together.
- batches.ts conserves the three funds and separately reconciles approved, held and unassigned planting money. A whole batch is held when unapproved or over cap.
- reserves.ts checks one additional worst-case slot with independent refund coverage, using hypothetical inputs only. It does not acquire a lock or authorize a transaction.
- preview.mjs and drizzle/ support synthetic receipts including migration of v1 records.

To undo this isolated candidate, close the draft or revert the pilot change. Keep the additive nullable simulation column if restoring the prior preview. No production site or ledger migration is included.
