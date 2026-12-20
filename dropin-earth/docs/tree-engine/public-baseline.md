# DROPIN Tree Engine public engineering baseline

Snapshot on 2026-12-20, before the Tree Engine branch. [The manifest](public-refs.json)
pins 21 public repositories and 138 branch tips to Git commit IDs. `life-` advertised
no branch. All nonempty public tip trees were inventoried and compared with their
default branches. In `dropin`, 70 of the other 80 tips were ancestors of
[`91538b2`](https://github.com/Dropineth/dropin/tree/91538b2c6eb1522eac2f40b6904a4bcaa6b6548d).
The other ten diverged from that baseline. None added a distinct REU implementation
identified in this review. Branches can move after capture.

Review depth includes Git path and blob comparison, text searches across selected
source and documentation files, and focused review of project, payment, evidence,
contract, UI and release code. No conclusion about legal title, financial balances,
live contracts or field outcomes follows from a source tree. External registries,
provider accounts and field records require separate reconciliation.

## Decisions for the first batch

Paths in this section refer to the pinned `Dropineth/dropin` tree.

| Area | Source evidence | Integration decision |
| --- | --- | --- |
| Project and evidence | `dropin-earth/services/api/src/domain/canopyproof/` contains project lifecycle, evidence verification, environmental proof and challenge authorities. `dropin-earth/docs/MRV_STANDARD.md` limits graph authority to lineage and closes the HTTP route. | Bind to source project and evidence roots with current human decisions. Reject revoked, stale or disputed evidence. A lineage edge alone cannot issue a credit. |
| Funding | `funding-accountability-authority.ts` in that directory models funding commitments, milestones, review and withdrawal. `dropin-earth/services/api/src/domain/fund/fund-engine.ts` labels internal settlement separately from external receipts. | Keep commitments, settled cash, fulfillment reserves, service costs and commercial proceeds separate. Exclude the demo allocations in `fund-repository.ts`. |
| Data | `dropin-earth/services/api/prisma/schema.prisma` models projects, milestones, evidence, certificates, treasury and payment events alongside rounds, drops and RWA fragments. | Preserve useful upstream identifiers. Do not migrate estimated carbon, asset fragments, raffle results or seed rows as inventory, rights or revenue. |
| Payment | `dropin-earth/services/api/src/domain/payment/stablecoin-router.ts` selects a mock or TON testnet adapter. `dropin-main/src/app/api/supply/route.ts` builds a Solana devnet transaction. | Require a distinct production settlement reference and reconciliation. Never convert tickets or testnet events to cash receipts. |
| Contracts | `dropin-earth/contracts/solana/programs/dropin_anchor/src/lib.rs` anchors round, drop and impact roots and supports revocation and claims. | A commitment can help reproduce provenance. Issuance, ownership, retirement and payment require separate authoritative sources. Keep paid random rewards disabled. |
| Telegram | `dropin-earth/apps/miniapp-ton/src/app/me/forest/page.tsx` queries a demo user and presents tickets, drops and fragments. | Use verified, participant-scoped receipts for a digital forest. Do not carry over the demo identity or implied future rights. |

## Public website and releases

The observed [homepage](https://dropin.site/) returned HTTP 200 with title
`Dropin | Tree Lotto`. The [referenced JS](https://dropin.site/assets/index-cT6kNViQ.js)
included “Eco Lottery”, “Convert CO₂ absorption into tradeable carbon credits.”
and “Receive carbon credits”. These are copy claims, with no proof here of
payment processing or registry issuance. Remove or qualify those claims before
directing paid participation through this site.

| Observed body | SHA-256 |
| --- | --- |
| Homepage | `0e35b00951b93ee17019a2177807590a766bac1a2fa99e81fd7e8b272223ee60` |
| JS | `2b140a9d24f26c92ce88a5078a429ba256fa3ff0976e3d44d480ee331e12d0f3` |

The JS Git blob `09b4ac7aea210106413ba89d05155f50fb129f92` had no exact
match in the reviewed public tip files. A build can change the bytes.
The root `wrangler.jsonc` has empty routes and `workers/dropin/worker.mjs`
returns a greeting. `dropin-earth/apps/web/wrangler.jsonc` points to
`canopyproof.org` and its www host. Verify the actual site's build and release
mapping before a cutover.

On the baseline commit, [CanopyProof CI](https://github.com/Dropineth/dropin/actions/runs/50056624377)
failed its workspace dependency audit and [Life++ web](https://github.com/Dropineth/dropin/actions/runs/50056624399)
timed out on mobile `/life/center`. A prior [successful Worker run](https://github.com/Dropineth/dropin/actions/runs/28936163770)
used another commit. The later [production dispatch](https://github.com/Dropineth/dropin/actions/runs/31490980598)
failed. These runs establish no deployment of the Tree Engine.

## Repository map

| Repository or group | Observed implementation and reuse boundary |
| --- | --- |
| `dropin` | Current monorepo for CanopyProof, API, web, mini app, schemas and contracts. Use the review boundaries above. |
| `Dropineth`, `ETH-Shenzhen-2024`, `Vara-Arena` | Gear/React frontend and Rust draw contract, historical Vara-Dropin submission on `patch-8`, and a game with Rust contracts, Express and a Subsquid indexer. Keep draw and game economics isolated. |
| `dropinton` | Telegram Python bot, Vue/Vant client and MySQL game tables. Reuse channel design only. |
| `dropineasya`, `dropinsui`, `dropinedu`, `dropinmantle` | Next static export, a TSX tree demo with hard-coded growth figures, education HTML, and a proposal. No evidence of signed planting or issuance in those examples. |
| `Clippy`, `clippy-monad`, `LIFE-MIDL-BTCHACK`, `midl-x-bitcoin-summit-hackathon-2025` | AI service and identity prototypes, SatoshiFlow demo, game contracts on patch branches, vault demo and submission material. Exclude projected yield and demo balances. |
| `Dot-Your-Future-Life-`, `ethshanghai--Life-CAI-ERC-8004-Security-Verification-Framework-`, `Dropineth-ethshanghai--Life-CAI-ERC-8004-Security-Verification-Framework--CAI` | AHIN indexer, agent framework and Foundry Solidity implementation. Credential and transaction lifecycle patterns are relevant. They cannot authorize ecological or legal decisions by themselves. |
| `jme`, `Solana-SG-LIfe-AINet`, `l2-security-framework`, `bitlist`, `life-` | Swarm benchmark, concept and reference documents, merchant directory concept, and empty repository. No selected production data source. |

Two exact duplicate examples can be checked with `git rev-parse <ref>:<path>`
using the pinned commits. In `Dropineth/main`, both `draft.idl` and
`lucky-draw/draft.idl` resolve to `8faa25d458d1ec5559f23aa80f450ab4b6a04658`.
The file `midl_rwa_vault_production.html` in `Clippy/lifeclippy` and
`LIFE-MIDL-BTCHACK/main` resolves to `dc0676c2d525fad273165c2b8910cf137a38271f`.
Treat duplicate demos as one source.
