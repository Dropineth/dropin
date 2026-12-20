# Tree Lucky · network evidence and two-signature review

Isolated research under DropIn. No money, admission, custody service, entitlement or deployment. Unknown business metrics remain unreported. All fixtures and private test keys are disposable. No authority exists to accept entry funds. Never send funds to an identifier in these files.

### Reproduce from the tree-lucky directory

Use Node 24 on a supported LiteSVM host with an up-to-date SQLite runtime. Each folder is isolated.

```sh
npm ci --ignore-scripts && npm test
(cd vault-lab && npm ci --ignore-scripts && npm test)
cd multichain
npm ci --ignore-scripts && npm test
# Optional single-source public contract metadata reads only
node asset-check.mjs
node ../vault-lab/mint-check.mjs
```

### Network scope

- The asset inventory includes references to the issuer, TENET contracts and network documents. 13 issuer-listed USD₮ identities, 24 cross-chain USDT0 identities and 6 retired or unconfirmed records were reviewed on 2026-12-20. This is a bounded snapshot. The lookup requires the normalized network and typed identity. Absent precision remains unknown. All decisions deny payment. Solana genesis and the Tezos token ID matter. The same address can be used on multiple EVM networks.
- Solana evidence is checked separately in vault-lab. Ethereum USDT and Monad USDT0 use narrow direct-transfer profiles with independent, normalized snapshots and a pinned wallet, nonce and event. Require an authenticated network-specific execution delay on Monad. TON requires a pinned jetton master, resolved wallet, exact notification body and order, transferred balance and masterchain evidence. A missing notification calls for reconciliation. Never silently credit, refund or roll a transfer into another round.
- The SQLite observation index atomically checks order IDs, event references, payment hashes, transfer positions and block checkpoints across the Ethereum, Monad and TON profiles on one host. Use a dedicated private file on local storage. It cannot deduplicate across databases or against vault-lab. It does not attest provider independence or query a blockchain. Two independent, authenticated feeds with trusted adapter implementations are still necessary.
- Never combine different assets or networks in one round. A separate, funded custody and reconciliation policy per route would be needed. Bridge risk and liquidity are unverified. Metadata reads use one public endpoint per network. They prove neither a receipt nor finality.

### Offline review

The local projection follows field boundaries from DropIn's `contracts/ahin-signer-profile/v1/openapi.json`, `integrations/cai/lifepp-child-boundary.ts` and `docs/POCC-AHIN-RECEIPT-COMPATIBILITY.md`. It does not import an external project ledger, authenticate an AHIN registry or operate a CAI signer. Review quorum and field encoding are local design choices.

`ReviewedRound` waits in DRAWN for two out of three independent test approvals. An approved decision covers one nonce, 30 seconds at most, the registry snapshot, route, signed proof, exact recipients and atomic units. Recheck current membership, KYA continuity, challenges, revocation and the sealed result when staging. The review receipt and simulated transfer intent commit together. Client-side approval does not authorize movement. The separate native SPL fixture multisig is still necessary. The tests run all signers inside one process. A control-domain label alone proves no independence.

Use only the reviewed runner in its own disposable test database. The original unreviewed LabRound remains a separate comparison harness and cannot enforce this policy. On ambiguous dispatch, preserve the signed intent and original draw, reconcile using the existing signature and freeze on conflict. A confirmed failed dispatch after review consumption requires manual resolution. Refunds still follow the old simulated cutoff. Production would need independent signing devices, approval enforcement at custody, separate refund controls and recovery exercises. Stop the isolated process to roll back. Preserve evidence and do not rerun a locked draw.

### Pre-beacon witness rehearsal

Run `node witness-run.mjs --future` inside this directory to try one future public beacon. The only network operation is a read of the selected Quicknet round. Two local child processes own distinct ephemeral Ed25519 test keys and separate temporary SQLite journals. The first output line is the seal and the synthetic transfer bindings. The second is the verified draw. The demonstration stops at DRAWN, with all synthetic funds held. A failure to retrieve a beacon must never justify picking another round for that seal. The one-shot command disposes of its local runtime on exit.

Use `WitnessedRound` only with a new isolated journal. Fix the pool series and two ordered observer identities before the first seat. Each observer uses its own clock, accepts one binding per series and round and returns the original receipt for an identical retry. Independent observations bind the same ordered roster, custody routing, entry signatures, local memo digest, seal instant and derived Quicknet target. A transient WITNESS_UNAVAILABLE can retry only the original request before the deadline. A timeout, invalid receipt or missed window freezes the draw. The consumer journals and rechecks both signatures before beacon access. Never import evidence into an older admitted round.

The two processes share a host, clock infrastructure and orchestration. Test names do not prove operator identity. The time in the consumer journal is local. There is no external timestamp, public publication service, anti-rollback storage or hardware-backed key isolation. The example keeps the virtual ledger alive when reopening the SQLite journal. This additional gate applies only to the new runner. Neither the base demos nor the custody layer enforce it. The separate review policy still applies to any simulated split. No real payment, refund, ecological fulfillment or external income is inferred. Stop new rehearsals to roll back, retain existing logs and never downgrade a pending round.
