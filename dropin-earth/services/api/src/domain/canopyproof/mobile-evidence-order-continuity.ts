import { hashJson } from "@dropin/crypto";
import { canopyProofMobileEvidenceBindingRequestSchema } from "@dropin/schemas/canopyproof-mobile-evidence";
import { z } from "zod";
import {
  CanopyProofEvidenceCustodyAuthorityService,
  type CanopyProofEvidenceCustodyAuthoritySnapshot,
} from "./evidence-custody-authority.js";
import { CanopyProofEvidenceRegistryService } from "./evidence-registry.js";
import {
  CanopyProofEvidenceOfflineSyncAuthorityService,
  type CanopyProofOfflineSyncAuthoritySnapshot,
} from "./evidence-offline-community-authority.js";
import { reviewCanopyProofMobileOrder } from "./mobile-evidence-order-review.js";
import {
  mobileEvidenceRegistrationInput,
  type CanopyProofMobileEvidenceBindingAuthoritySnapshot,
  type CanopyProofMobileEvidenceSyncActor,
} from "./mobile-evidence-sync-authority.js";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const root = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const inputId = z.string().regex(/^u:[a-f0-9]{64}$/);
const fixtureId = z.string().regex(/^fixture:[a-z0-9:._-]{1,128}$/);
const slot = z.object({ input: inputId, effectId: fixtureId, units: z.literal("1") }).strict();
const fixtureOrder = z.object({
  parentRoot: root,
  registryRoot: root,
  input: inputId,
  registry: z.object({
    version: z.literal("lifepp.cai.fixture.uao-registry.v2"),
    action: z.literal("observe"),
    audience: z.literal("ahin:private"),
    holder: z.literal("shared:holder"),
    authority: fixtureId,
    resourceId: fixtureId,
    epoch: z.number().int().positive().safe(),
    ancestors: z.tuple([inputId]),
    capacity: z.literal("2"),
    unit: z.literal("read"),
    slots: z.tuple([slot, slot]),
  }).strict(),
}).strict();

function mismatch(): never {
  throw new Error("CANOPYPROOF_MOBILE_ORDER_CONTINUITY_MISMATCH");
}

// Only the two-unit observation fixture. The caller authenticates the CAI
// history and pins the parent, registry and selected input independently.
export function canopyProofMobileFixtureOrder(value: unknown) {
  const { parentRoot, registry, registryRoot, input } = fixtureOrder.parse(value);
  const { authority, resourceId, capacity, slots, ancestors } = registry;
  const [first, second] = slots;
  if (
    "sha256:" + hashJson({ domain: "lifepp.cai.fixture.uao-registry.v2", value: registry }) !== registryRoot ||
    first.input === second.input || first.effectId === second.effectId ||
    slots.some((entry) => entry.input === ancestors[0])
  ) mismatch();
  const resourceRoot = "sha256:" + hashJson(["pool/resource/v1", authority, resourceId]);
  const entries = slots.map(({ input, units, effectId }) => [
    input, units, effectId, "sha256:" + hashJson({
      domain: "lifepp.cai.fixture.effect.v1", value: { authority, resourceId, effectId },
    }),
  ] as const);
  const selected = entries.find(([id]) => id === input);
  if (!selected) mismatch();
  const effectRoot = selected[3];
  const stoppedOrderRoot = hashJson([
    "lifepp/fixture/stopped-order/v1", parentRoot, registryRoot, resourceId, resourceRoot, capacity, entries,
  ]);
  // A legacy whole-order receipt cannot substitute for consent to this effect.
  const orderRoot = hashJson(["lifepp/ds/portal/effect-order/v1", stoppedOrderRoot, input, effectRoot]);
  const deliveryRoot = hashJson(["lifepp/ds/portal/effect-delivery/v1", orderRoot, resourceRoot, effectRoot]);
  return { stoppedOrderRoot, orderRoot, deliveryRoot, resourceRoot, effectRoot };
}

const pinsSchema = z.object({
  order: fixtureOrder,
  orderRoot: digest,
  consentReceiptRoot: digest,
  deliveryRoot: digest,
  actorRoot: digest,
  projectRoot: digest,
  evaluatedAt: z.string().datetime(),
  devices: z.array(z.object({
    attestationRoot: digest,
    itemRoots: z.array(digest).min(1).max(64),
  }).strict()).min(1).max(64),
}).strict();

type DeviceView = Readonly<{
  requests: readonly unknown[];
  authority: CanopyProofMobileEvidenceBindingAuthoritySnapshot;
  snapshot: CanopyProofOfflineSyncAuthoritySnapshot;
}>;

function unique(ids: string[]) {
  if (new Set(ids).size !== ids.length) mismatch();
}

// Only called after per-device review has checked every request, including
// repeated inputs. Rebuild the E4 stream with the same projection as bindDraft.
// The temporary evidence registry is shared across devices, never persisted.
function replayDevice(
  view: DeviceView,
  actor: CanopyProofMobileEvidenceSyncActor,
  custody: CanopyProofEvidenceCustodyAuthorityService,
  registry: CanopyProofEvidenceRegistryService,
  evaluatedAt: string,
) {
  const { authority, snapshot } = view;
  const { consent, device } = authority;
  const journal = new CanopyProofEvidenceOfflineSyncAuthorityService();
  const requests = new Map(view.requests.map((raw) => {
    const request = canopyProofMobileEvidenceBindingRequestSchema.parse(raw);
    return [request.clientBatchId, request];
  }));
  const validFrom = Math.max(Date.parse(consent.grantedAt), Date.parse(device.issuedAt));
  for (const batch of [...snapshot.batches].sort((a, b) => a.deviceSequence - b.deviceSequence)) {
    const request = requests.get(batch.clientBatchId);
    if (
      !request || Date.parse(request.capture.observedAt) < validFrom ||
      Date.parse(batch.receivedAt) > Date.parse(evaluatedAt)
    ) mismatch();
    const { evidence } = registry.registerEvidence(
      mobileEvidenceRegistrationInput(request), authority.project, actor.id, actor.role,
    );
    const replay = journal.recordOfflineBundle({
      clientBatchId: request.clientBatchId,
      deviceSequence: batch.deviceSequence,
      previousBatchRoot: batch.previousBatchRoot,
      deviceClockStartedAt: request.capture.observedAt,
      deviceClockEndedAt: request.queuedAt,
      receivedAt: batch.receivedAt,
      connectivity: batch.connectivity,
      items: [{
        clientRecordId: request.clientRecordId,
        evidenceId: evidence.id,
        evidenceRoot: evidence.evidenceRoot,
        clientPayloadHash: request.syncPayloadHash,
      }],
    }, {
      actor: authority.actor, project: authority.project, consent, device,
      consentProjection: custody.projectConsentReceipt(consent.id, batch.receivedAt),
      deviceProjection: custody.projectDeviceAttestation(device.id, batch.receivedAt),
      registrations: [evidence],
    });
    if (
      hashJson(replay.batch) !== hashJson(batch) ||
      hashJson(replay.items) !== hashJson(snapshot.items.filter((item) => item.batchId === batch.id))
    ) mismatch();
  }
  if (hashJson(journal.getAuthoritySnapshot().streamEvents) !== hashJson(snapshot.streamEvents)) mismatch();
}

/**
 * Review complete, independently retained mobile journals against one custody
 * snapshot. Only direct custody projections and one dedicated stream per device
 * are supported. Missing histories, stale pins and actual delivery cannot be
 * ruled out by local replay. This review never grants permission to retry.
 */
export function reviewCanopyProofMobileOrderContinuity(
  expected: unknown,
  actor: CanopyProofMobileEvidenceSyncActor,
  history: CanopyProofEvidenceCustodyAuthoritySnapshot,
  views: readonly DeviceView[],
) {
  const pins = pinsSchema.parse(expected);
  const { orderRoot, consentReceiptRoot, deliveryRoot, actorRoot, projectRoot, evaluatedAt, devices } = pins;
  const identity = canopyProofMobileFixtureOrder(pins.order);
  const itemRoots = devices.flatMap((device) => device.itemRoots);
  if (
    identity.orderRoot !== orderRoot || identity.deliveryRoot !== deliveryRoot ||
    !Array.isArray(views) || views.length !== devices.length || itemRoots.length > 64
  ) mismatch();
  unique(itemRoots);
  const custody = CanopyProofEvidenceCustodyAuthorityService.fromAuthoritySnapshot(history);
  const receipts = custody.listConsentReceipts(actor.id).filter((entry) => entry.evidenceHash === orderRoot);
  const consent = receipts[0];
  if (
    receipts.length !== 1 || !consent || consent.receiptRoot !== consentReceiptRoot ||
    consent.subjectAuthorityRoot !== actorRoot || Date.parse(consent.grantedAt) > Date.parse(evaluatedAt)
  ) mismatch();
  const roster = custody.listDeviceAttestations(actor.id).filter((device) => device.consentReceiptId === consent.id);
  if (roster.length !== devices.length) mismatch();
  unique(roster.map((device) => device.deviceFingerprintHash));
  unique(roster.map((device) => device.publicKeyHash));
  const pending = new Map(devices.map((device) => [device.attestationRoot, device.itemRoots]));
  const projection = custody.projectConsentReceipt(consent.id, evaluatedAt);
  const registry = new CanopyProofEvidenceRegistryService();
  const pairs: [string, string][] = [];
  for (const { requests, authority, snapshot } of views) {
    const device = custody.getDeviceAttestation(authority.device.id);
    const roots = pending.get(device.attestationRoot);
    if (
      !roots || device.consentReceiptId !== consent.id || device.subjectAuthorityRoot !== actorRoot ||
      hashJson(authority.actor) !== hashJson(consent.actor) || authority.project.projectRoot !== projectRoot ||
      hashJson(authority.consent) !== hashJson(consent) || hashJson(authority.device) !== hashJson(device) ||
      hashJson(authority.consentProjection) !== hashJson(projection) ||
      hashJson(authority.deviceProjection) !== hashJson(custody.projectDeviceAttestation(device.id, evaluatedAt)) ||
      snapshot.batches.length !== roots.length || snapshot.items.length !== roots.length ||
      snapshot.streamEvents.length !== roots.length
    ) mismatch();
    const review = reviewCanopyProofMobileOrder(
      { orderRoot, consentReceiptRoot, deliveryRoot, itemRoots: roots }, requests, actor, authority, snapshot,
    );
    replayDevice({ requests, authority, snapshot }, actor, custody, registry, evaluatedAt);
    pending.delete(device.attestationRoot);
    pairs.push([device.attestationRoot, review.reviewRoot]);
  }
  const batches = views.flatMap((view) => view.snapshot.batches);
  const items = views.flatMap((view) => view.snapshot.items);
  unique(batches.map((batch) => batch.clientBatchId));
  if (new Set(batches.map((batch) => batch.projectId)).size !== 1) mismatch();
  unique(items.map((item) => item.clientRecordId));
  unique(items.map((item) => item.evidenceId));
  unique(items.map((item) => item.evidenceHash));
  pairs.sort(([left], [right]) => left < right ? -1 : 1);
  return {
    ...identity,
    reviewRoot: hashJson([
      "lifepp/ds/portal/continuity/v1", orderRoot, consentReceiptRoot, deliveryRoot, actorRoot, projectRoot,
      evaluatedAt, pairs,
    ]),
    deviceCount: pairs.length,
    evidenceCount: itemRoots.length,
    humanReviewRequired: true,
    finalVerification: false,
    executionAuthorized: false,
    retryAuthorized: false,
    productionAuthorized: false,
  } as const;
}
