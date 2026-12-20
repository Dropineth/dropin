# Tree Lucky · Solana custody rehearsal and read-only evidence

This is an isolated draft. It has no network broadcast path, public payment pages, external signing service or issuer authority. Do not point the private demo API at this database. All amounts in the executable rehearsal are synthetic six-decimal SPL units. Real revenue, people and verified planting remain unknown.

## Reproduce on Node 24

Start in dropin-earth/pilots/tree-lucky, outside the application workspace. Install from each lock file. LiteSVM uses its platform's native binary. The optional commands fetch only public data.

```sh
npm ci --ignore-scripts
node --test tests/*.test.*
cd vault-lab
npm ci --ignore-scripts
npm test
node run.mjs
# Optional read-only public metadata and future beacon
node mint-check.mjs
node run.mjs --future
```

The first run replays a historical signature with a synthetic clock. The future run locks 100 locally funded orders, records a memo, starts a separate vault for entry 101, reopens the journal and waits for the exact future Quicknet round. Both run without a web page. On a network outage the bounded runner exits without awarding a substitute result. Discard its disposable runtime. The terminal log contains public fixture identifiers only.

## What moves and when

1. A wallet-shaped adapter signs one checked transfer and a memo binding round and order. Before sponsoring fees, compare all transaction bytes and verify signatures. The sponsor signs only after a serialized last-seat check. A competing 101st request needs a fresh quote for the new vault. No silent redirect.
2. A new SPL account per round has a 2-of-3 multisig owner. Match actual sender and vault deltas to the signature. Hold all funds through seat 99. Entry 100 persists a time and an ordered list. Tie the v4 commitment to the exact local mint, vault, treasury addresses, funding signatures and recipient accounts in a separate digest. If a delayed acknowledgement misses the original witness window, hold the round. Never roll forward to another target.
3. The rehearsal worker calls tick without a browser. Verify the pinned beacon and store one winning seat before payout. Record the exact signature and expected balance deltas before dispatch. A checked transfer of 70 to the winning token account, 20 to the planting reserve and 10 to gross operations share one transaction. Two signatures from three ephemeral authority keys are required alongside the fee payer. Token changes succeed or revert together. Network fees are separate, including on failed attempts.
4. Recover a lost reply against the recorded signature before another attempt. A confirmed failure permits a fresh blockhash for the original draw. An unknown submission or unexpected balance blocks reissue. A dispute holds future work. A confirmed transfer cannot be reversed by editing a journal. Deadline refunds of incomplete rounds go back to the originally debited token accounts. The demo deadline is a test parameter only.

## Mainnet evidence stays separate

The [issuer registry](https://tether.to/en/supported-protocols/) identifies the Solana USD₮ mint. mint-check.mjs queries only the public genesis hash and finalized mint metadata. mainnet-read.mjs verifies matching responses from two operator-supplied independent providers via an injected read-only adapter. Its strict legacy format accepts exactly one SPL TransferChecked followed by a memo, with a wallet or sponsor fee payer. No additional instructions or arbitrary wallet wire formats are accepted. The operator must authenticate both sources, transport, order and route. Distinct names and hostnames alone cannot prove independence. payout-read.mjs accepts two finalized snapshots and checks multisig ownership, the approved winner account, and all three transfers and balance changes. Bind the externally verified result and route before use. observations.mjs stores identifiers as digests, plus checkpoint or leg metadata. It never grants entries, moves funds or counts business activity.

## Open production decisions

The domain binding for dropin.site and the approved issuer, eligible regions, age and identity checks, licence terms, custody service and spend controls have not been evidenced. Do not attach this harness to the public CTA. A real service must independently witness the finalized roster before the selected beacon, handle chain finality delays, protect multi-party signing, enforce idempotent settlement at the custodian, reconcile all three finalized movements and support incident holds and overdue refunds. No production time window is inferred from the six-second rehearsal. An on-chain receipt is not planting evidence or carbon credit.

The test signers, full state and local memo all share a single machine. Reopening SQLite after a lost acknowledgement keeps LiteSVM alive. It cannot demonstrate disaster recovery, externally enforced custody or immutable public timestamping. SQLite is a local journal, not a distributed signing coordinator. Roll back by closing the draft or removing the isolated lab. Preserve independent evidence and resolve all in-flight references before any future migration.
