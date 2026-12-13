import { hashJson } from "@dropin/crypto";
import { canopyProofMobileEvidenceBindingRequestSchema } from "@dropin/schemas/canopyproof-mobile-evidence";
import { z } from "zod";
import {
  CanopyProofEvidenceOfflineSyncAuthorityService,
  type CanopyProofOfflineSyncAuthoritySnapshot,
} from "./evidence-offline-community-authority.js";
import {
  assertCanopyProofMobileEvidenceBindingAuthority,
  mobileEvidenceSyncPayloadHash,
  type CanopyProofMobileEvidenceBindingAuthoritySnapshot,
  type CanopyProofMobileEvidenceSyncActor,
} from "./mobile-evidence-sync-authority.js";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const pinsSchema = z.object({
  orderRoot: digest,
  consentReceiptRoot: digest,
  deliveryRoot: digest,
  itemRoots: z.array(digest).min(1).max(64),
}).strict();

function mismatch(): never {
  throw new Error("CANOPYPROOF_MOBILE_ORDER_REVIEW_MISMATCH");
}

/**
 * Optional read-only review of a single device's retained mobile evidence.
 * The caller independently retains the delivery and complete item roster, supplies
 * the authenticated actor and custody projections, and verifies the order's CAI
 * and spatial commitments. Only for receipts whose evidenceHash commits to that
 * order. A historical snapshot cannot prove freshness or exclusive consumption.
 */
export function reviewCanopyProofMobileOrder(
  pins: z.infer<typeof pinsSchema>,
  requests: readonly unknown[],
  actor: CanopyProofMobileEvidenceSyncActor,
  authority: CanopyProofMobileEvidenceBindingAuthoritySnapshot,
  snapshot: CanopyProofOfflineSyncAuthoritySnapshot,
) {
  const { orderRoot, consentReceiptRoot, deliveryRoot, itemRoots } = pinsSchema.parse(pins);
  const expected = new Set(itemRoots);
  if (
    expected.size !== itemRoots.length ||
    authority.consent.receiptRoot !== consentReceiptRoot ||
    authority.consent.evidenceHash !== orderRoot ||
    !Array.isArray(requests) || !requests.length || requests.length > 128
  ) mismatch();

  CanopyProofEvidenceOfflineSyncAuthorityService.fromAuthoritySnapshot(snapshot);
  // Even an internally consistent selection cannot hide a second draft under
  // this receipt in the supplied device history.
  const retained = snapshot.batches
    .filter((batch) => batch.consentReceiptId === authority.consent.id || batch.consentReceiptRoot === consentReceiptRoot)
    .flatMap((batch) => batch.itemRoots);
  if (retained.length !== expected.size || retained.some((root) => !expected.has(root))) mismatch();
  const link = hashJson(["lifepp/ds/portal/delivery/v1", orderRoot, consentReceiptRoot, deliveryRoot]);
  const notesHash = hashJson({ domain: "canopyproof/mobile-evidence/note/v1", note: "offline:order:" + link });
  const records = new Map<string, string>();
  const matched = new Set<string>();
  const evidence = new Set<string>();
  for (const input of requests) {
    const request = canopyProofMobileEvidenceBindingRequestSchema.parse(input);
    const { capture, clientRecordId, clientBatchId, consentReceiptId, deviceAttestationId } = request;
    assertCanopyProofMobileEvidenceBindingAuthority(authority, {
      actor,
      projectId: capture.projectId,
      consentReceiptId,
      deviceAttestationId,
      deviceFingerprintHash: capture.deviceFingerprintHash,
      evaluatedAt: authority.consentProjection.evaluatedAt,
    });
    if (capture.notesHash !== notesHash || mobileEvidenceSyncPayloadHash(capture) !== request.syncPayloadHash) {
      mismatch();
    }

    const batches = snapshot.batches.filter((batch) => batch.clientBatchId === clientBatchId);
    const batch = batches[0];
    if (
      batches.length !== 1 || !batch ||
      batch.organizationId !== actor.organizationId ||
      batch.actor.authorityRoot !== authority.actor.authorityRoot ||
      batch.actor.id !== actor.id || batch.actor.role !== actor.role ||
      batch.subjectId !== actor.id ||
      batch.projectId !== capture.projectId || batch.projectRoot !== authority.project.projectRoot ||
      batch.consentReceiptId !== consentReceiptId || batch.consentReceiptRoot !== consentReceiptRoot ||
      batch.deviceAttestationId !== deviceAttestationId ||
      batch.deviceAttestationRoot !== authority.device.attestationRoot ||
      batch.itemCount !== 1
    ) mismatch();
    const items = snapshot.items.filter((entry) => entry.batchId === batch.id);
    const item = items[0];
    if (
      items.length !== 1 || !item ||
      item.clientRecordId !== clientRecordId ||
      item.clientPayloadHash !== request.syncPayloadHash ||
      !expected.has(item.itemRoot)
    ) mismatch();

    // Validate even duplicate inputs before coalescing canonical replays.
    const requestHash = hashJson(request);
    const previous = records.get(clientRecordId);
    if (previous !== undefined) {
      if (previous !== requestHash) mismatch();
      continue;
    }
    if (matched.has(item.itemRoot) || evidence.has(item.evidenceId)) mismatch();
    records.set(clientRecordId, requestHash);
    matched.add(item.itemRoot);
    evidence.add(item.evidenceId);
  }
  if (matched.size !== expected.size) mismatch();
  return {
    deliveryLink: link,
    evidenceCount: matched.size,
    reviewRoot: hashJson(["lifepp/ds/portal/mobile-review/v1", link, [...matched].sort()]),
    humanReviewRequired: true,
    finalVerification: false,
    executionAuthorized: false,
  } as const;
}
