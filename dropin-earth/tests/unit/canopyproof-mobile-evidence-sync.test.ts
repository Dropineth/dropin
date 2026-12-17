import assert from "node:assert/strict";
import test from "node:test";
import { hashJson } from "@dropin/crypto";
import { Hono } from "hono";
import { reviewCanopyProofMobileOrder } from
  "../../services/api/src/domain/canopyproof/mobile-evidence-order-review.js";
import { canopyProofMobileFixtureOrder, reviewCanopyProofMobileOrderContinuity } from
  "../../services/api/src/domain/canopyproof/mobile-evidence-order-continuity.js";
import type {
  CanopyProofMobileEvidenceBindingRequest,
  CanopyProofMobileEvidenceServerBinding,
} from "@dropin/schemas/canopyproof-mobile-evidence";
import {
  CanopyProofMobileEvidenceSyncCoordinator,
  CanopyProofMobileEvidenceSyncTransportError,
  buildMobileEvidenceBatchRequest,
  buildMobileEvidenceBindingRequest,
  type CanopyProofMobileEvidenceSyncTransport,
} from "../../apps/web/src/lib/canopyproof-mobile-evidence-sync.js";
import {
  CanopyProofMobileEvidenceVault,
  CanopyProofMobileEvidenceVaultError,
  type CanopyProofMobileEvidenceVaultEnvelope,
  type CanopyProofMobileEvidenceVaultKeyRecord,
  type CanopyProofMobileEvidenceVaultStorage,
} from "../../apps/web/src/lib/canopyproof-mobile-evidence-vault.js";
import {
  CanopyProofEvidenceCustodyAuthorityService,
  canopyProofEvidenceCustodyActorAuthorityRoot,
  type CanopyProofEvidenceConsentProjection,
  type CanopyProofEvidenceCustodyActorSnapshot,
} from "../../services/api/src/domain/canopyproof/evidence-custody-authority.js";
import {
  CanopyProofEvidenceOfflineSyncAuthorityService,
  type CanopyProofOfflineSyncAuthoritySnapshot,
  type CanopyProofOfflineSyncBatchFact,
  type CanopyProofOfflineSyncItemFact,
} from "../../services/api/src/domain/canopyproof/evidence-offline-community-authority.js";
import {
  CanopyProofMobileEvidenceSyncAuthorityError,
  CanopyProofMobileEvidenceSyncAuthorityService,
  assertCanopyProofMobileEvidenceBindingAuthority,
  mobileEvidenceSyncPayloadHash as serverSyncPayloadHash,
  type CanopyProofMobileEvidenceBindingAuthorityRequirements,
  type CanopyProofMobileEvidenceSyncActor,
  type CanopyProofMobileEvidenceSyncAuthoritySource,
  type CanopyProofMobileEvidenceSyncRepository,
} from "../../services/api/src/domain/canopyproof/mobile-evidence-sync-authority.js";
import type {
  CanopyProofMobileEvidenceSyncAdmissionAuthority,
} from "../../services/api/src/domain/canopyproof/mobile-evidence-sync-admission.js";
import { CanopyProofEvidenceRegistryService } from
  "../../services/api/src/domain/canopyproof/evidence-registry.js";
import type { CanopyProofProjectProfile } from
  "../../services/api/src/domain/canopyproof/project-registry.js";
import {
  canopyProofMobileEvidenceSyncGateStatus,
  createCanopyProofMobileEvidenceSyncRoutes,
} from "../../services/api/src/routes/canopyproof/mobile-evidence-sync.js";
import type { CanopyProofAuthorizationBinding } from
  "../../services/api/src/domain/canopyproof/authorization-binding.js";
import type { CanopyProofAuthenticatedPrincipal } from
  "../../services/api/src/domain/canopyproof/identity-authentication.js";

const organizationId = "cp_mobile_sync_org";
const projectId = "cp_mobile_sync_project";
const actorId = "cp_mobile_sync_actor";
const hashA = "a".repeat(64);
const hashB = "b".repeat(64);
const hashC = "c".repeat(64);
const fixedNow = new Date("2026-07-17T03:00:00.000Z");
const actor: CanopyProofMobileEvidenceSyncActor = {
  id: actorId,
  role: "community",
  organizationId,
};
const capture = {
  evidenceType: "tree_planting" as const,
  projectId,
  observedAt: "2026-07-17T01:00:00.000Z",
  latitude: 1.2345,
  longitude: 36.789,
  gpsAccuracyMeters: 4.5,
  mediaHash: hashA,
  deviceFingerprintHash: hashB,
  exifHash: hashC,
  notes: "Sensitive household landmark near the restoration plot.",
};

test("mobile order review binds two drafts to one delivery without turning replay into consent", async () => {
  const fixture = createAuthorityFixture();
  const { source, repository, service } = fixture;
  const { consent, device, custody } = source;
  const at = fixedNow.toISOString();
  const orderRoot = consent.evidenceHash;
  const deliveryRoot = hashJson({ kind: "offline-delivery" });
  const consentReceiptRoot = consent.receiptRoot;
  const link = hashJson(["lifepp/ds/portal/delivery/v1", orderRoot, consentReceiptRoot, deliveryRoot]);
  const requests: CanopyProofMobileEvidenceBindingRequest[] = [];
  const transport = authorityTransport(service, {
    onBindingRequest: (request) => { requests.push(structuredClone(request)); },
  });
  const itemRoots: string[] = [];
  for (const mediaHash of [hashA, hashB]) {
    const { vault } = createVault();
    const draft = await vault.queueCapture({ ...capture, mediaHash, notes: "offline:order:" + link });
    const client = new CanopyProofMobileEvidenceSyncCoordinator({
      vault, transport, enabled: true, crypto: globalThis.crypto, now: () => fixedNow,
    });
    const result = await client.syncOne(draft.id, fixture.prerequisites());
    assert.ok(result.acknowledgement);
    itemRoots.push(result.acknowledgement.itemRoot);
  }

  const pins = { orderRoot, deliveryRoot, consentReceiptRoot, itemRoots };
  const authority = () => ({
    actor: source.actorAuthority,
    project: projectProfile(),
    consent,
    consentProjection: custody.projectConsentReceipt(consent.id, at),
    device,
    deviceProjection: custody.projectDeviceAttestation(device.id, at),
  });
  const snapshot = structuredClone(repository.snapshot);
  const review = (inputs: unknown[], expected = pins) =>
    reviewCanopyProofMobileOrder(expected, inputs, actor, authority(), repository.snapshot);
  const [first, second] = requests;
  assert.ok(first && second);
  const result = review(requests);
  assert.deepEqual(result, {
    deliveryLink: link,
    evidenceCount: 2,
    reviewRoot: hashJson(["lifepp/ds/portal/mobile-review/v1", link, [...itemRoots].sort()]),
    humanReviewRequired: true,
    finalVerification: false,
    executionAuthorized: false,
  });
  assert.deepEqual(review([second, first, second], { ...pins, itemRoots: [...itemRoots].reverse() }), result);
  assert.throws(() => review([first], { ...pins, itemRoots: itemRoots.slice(0, 1) }));
  assert.throws(() => review([first, first]));
  assert.throws(() => review([...requests, { ...first, queuedAt: "2026-07-17T03:00:01.000Z" }]));
  assert.throws(() => review(Array(129).fill(first)));
  assert.throws(() => review(requests, { ...pins, itemRoots: [...itemRoots, ...itemRoots] }));
  assert.throws(() => review(requests, { ...pins, itemRoots: [hashA, hashB] }));
  for (const field of ["orderRoot", "deliveryRoot", "consentReceiptRoot"]) {
    assert.throws(() => review(requests, { ...pins, [field]: hashC }));
  }
  const unrelated = { ...first.capture, notesHash: hashC };
  const changedMedia = { ...first.capture, mediaHash: hashC };
  for (const altered of [unrelated, changedMedia]) {
    const replacement = { ...first, capture: altered, syncPayloadHash: serverSyncPayloadHash(altered) };
    assert.throws(() => review([first, second, replacement]));
    assert.throws(() => review([replacement, second]));
  }
  assert.throws(() => reviewCanopyProofMobileOrder(pins, requests, { ...actor, id: "other" }, authority(), snapshot));
  assert.throws(() => reviewCanopyProofMobileOrder(pins, requests, actor, authority(), {
    ...snapshot, items: snapshot.items.slice(1),
  }));
  custody.revokeConsentReceipt(consent.id, { reason: "Review complete", revokedAt: at }, source.actorAuthority);
  assert.throws(() => review(requests), (error) =>
    assertAuthorityError(error, "CANOPYPROOF_MOBILE_SYNC_CONSENT_INACTIVE", 403));
  assert.deepEqual(repository.snapshot, snapshot);
  assert.equal(source.atomicRegistrationAttempts, 2);
});

test("mobile continuity checks one consent across two device histories and the selected order slot", async () => {
  const input = "u:6342d9f3ed478b7fd6c0965d627443f8c9cf0be16eded80fd605a7e13edbea55";
  const other = "u:1df1bb3322080dd9af434a296591677009663be89caf183a2908fac77353ef04";
  const order = {
    parentRoot: "sha256:a140c27bb0cf4389fcdcfee5df399110746eb84c016757af590bd0da1a2495c2",
    registryRoot: "sha256:b19c9658633e738986283ef717af4586575c8f882f4eecd56775bb880972a50d",
    input,
    registry: {
      version: "lifepp.cai.fixture.uao-registry.v2", authority: "fixture:anchor", resourceId: "fixture:object",
      holder: "shared:holder", action: "observe", audience: "ahin:private", unit: "read", capacity: "2", epoch: 1,
      ancestors: ["u:4a9ce1d8411ec310b8078490ae68b0ae8d74f93b9fa06505f93e08b923e2a361"],
      slots: [
        { input, effectId: "fixture:object:slot:1", units: "1" },
        { input: other, effectId: "fixture:object:slot:2", units: "1" },
      ],
    },
  };
  const { orderRoot, deliveryRoot, effectRoot } = canopyProofMobileFixtureOrder(order);
  assert.equal(orderRoot, "f91c5b764484f15ca70832e606bdb29bc948f46d6dbe30acb06e10c90f722572");
  assert.equal(deliveryRoot, "a60582a7c0295a843830bc440fd491eb5167669e9d98a161db89a7c97e4a8792");
  assert.equal(effectRoot, "sha256:a2e985f1b84fde651c72878fe83e8950685e37c61a70e21e62d7a8e095491f43");
  const source = new FakeAuthoritySource(orderRoot);
  const { actorAuthority, custody, consent } = source;
  const consentReceiptRoot = consent.receiptRoot;
  const link = hashJson(["lifepp/ds/portal/delivery/v1", orderRoot, consentReceiptRoot, deliveryRoot]);
  const evaluatedAt = fixedNow.toISOString();
  async function sync(device: typeof source.device, mediaHash = hashJson(["field-photo", device.id]),
    backend = source, repository = new FakeOfflineRepository()) {
    const service = new CanopyProofMobileEvidenceSyncAuthorityService(backend, repository, () => fixedNow);
    const requests: CanopyProofMobileEvidenceBindingRequest[] = [];
    const transport = authorityTransport(service, {
      onBindingRequest: (request) => { requests.push(structuredClone(request)); },
    });
    const { vault } = createVault();
    const draft = await vault.queueCapture({
      ...capture, deviceFingerprintHash: device.deviceFingerprintHash,
      mediaHash, exifHash: hashJson(["exif", device.id]),
      notes: "offline:order:" + link,
    });
    const client = new CanopyProofMobileEvidenceSyncCoordinator({
      vault, transport, enabled: true, crypto: globalThis.crypto, now: () => fixedNow,
    });
    const result = await client.syncOne(draft.id, {
      consentReceiptId: consent.id, deviceAttestationId: device.id, connectivity: "offline",
    });
    assert.ok(result.acknowledgement);
    const pin = { attestationRoot: device.attestationRoot, itemRoots: [result.acknowledgement.itemRoot] };
    const authority = {
      actor: actorAuthority, project: projectProfile(), consent, device,
      consentProjection: custody.projectConsentReceipt(consent.id, evaluatedAt),
      deviceProjection: custody.projectDeviceAttestation(device.id, evaluatedAt),
    };
    return { repository, pin, view: { requests, authority, snapshot: repository.snapshot } };
  }
  const a = await sync(source.device), b = await sync(source.attest(hashJson("second-field-kit")));
  const pins = {
    order, orderRoot, deliveryRoot, consentReceiptRoot, evaluatedAt,
    actorRoot: actorAuthority.authorityRoot, projectRoot: projectProfile().projectRoot, devices: [a.pin, b.pin],
  };
  const views = [a.view, b.view], before = structuredClone(views);
  const review = (expected = pins, inputs = views) =>
    reviewCanopyProofMobileOrderContinuity(expected, actor, custody.getAuthoritySnapshot(), inputs);
  const result = review();
  assert.equal(result.deviceCount, 2);
  assert.equal(result.evidenceCount, 2);
  assert.equal(result.effectRoot, effectRoot);
  const pairs = pins.devices.map(({ attestationRoot, itemRoots }) =>
    [attestationRoot, hashJson(["lifepp/ds/portal/mobile-review/v1", link, itemRoots])]).sort();
  assert.equal(result.reviewRoot, hashJson([
    "lifepp/ds/portal/continuity/v1", orderRoot, consentReceiptRoot, deliveryRoot, pins.actorRoot, pins.projectRoot,
    evaluatedAt, pairs,
  ]));
  assert.deepEqual([result.humanReviewRequired, result.finalVerification, result.executionAuthorized,
    result.retryAuthorized, result.productionAuthorized], [true, false, false, false, false]);
  const replay = { ...a.view, requests: [...a.view.requests, ...a.view.requests] };
  assert.deepEqual(review({ ...pins, devices: [b.pin, a.pin] }), result);
  assert.deepEqual(review(pins, [b.view, replay]), result);
  assert.throws(() => review(pins, [a.view]));
  assert.throws(() => review(pins, [...views, b.view]));
  assert.throws(() => review({ ...pins, devices: [a.pin] }, [a.view]));
  assert.throws(() => review(pins, [a.view, { ...b.view, requests: a.view.requests }]));
  assert.throws(() => review(pins, [a.view, { ...b.view, snapshot: a.view.snapshot }]));
  const request = a.view.requests[0]!;
  const altered = { ...request, queuedAt: "2026-07-17T02:01:00.000Z" };
  assert.throws(() => review(pins, [{ ...a.view, requests: [altered] }, b.view]));
  const project = { ...projectProfile(), regionId: "cp_mobile_sync_other_region" };
  assert.throws(() => review(pins, views.map((view) =>
    ({ ...view, authority: { ...view.authority, project } }))));
  assert.throws(() => review({ ...pins, devices: [
    { ...a.pin, itemRoots: b.pin.itemRoots }, { ...b.pin, itemRoots: a.pin.itemRoots },
  ] }));
  assert.throws(() => review({ ...pins, evaluatedAt: "2026-07-17T03:01:00.000Z" }));
  for (const key of ["orderRoot", "deliveryRoot", "consentReceiptRoot", "actorRoot", "projectRoot"]) {
    assert.throws(() => review({ ...pins, [key]: hashC }));
  }
  const moved = { ...order, input: other };
  const second = canopyProofMobileFixtureOrder(moved);
  assert.throws(() => review({ ...pins, order: moved, orderRoot: second.orderRoot, deliveryRoot: second.deliveryRoot }));

  // Two individually valid registry histories can carry the same photo.
  const isolated = new FakeAuthoritySource(orderRoot);
  const duplicate = await sync(isolated.attest(b.view.authority.device.deviceFingerprintHash),
    request.capture.mediaHash, isolated);
  assert.deepEqual(isolated.custody.getAuthoritySnapshot(), custody.getAuthoritySnapshot());
  assert.throws(() => review({ ...pins, devices: [a.pin, duplicate.pin] }, [a.view, duplicate.view]),
    /media hash is already registered/);

  const next = await sync(source.device, hashA, source, a.repository);
  const extended = { ...next.view, requests: [...a.view.requests, ...next.view.requests] };
  const device = { ...a.pin, itemRoots: [...a.pin.itemRoots, ...next.pin.itemRoots] };
  const expanded = { ...pins, devices: [device, b.pin] };
  const complete = review(expanded, [extended, b.view]);
  assert.equal(complete.deviceCount, 2);
  assert.equal(complete.evidenceCount, 3);
  const { batches, items, streamEvents } = extended.snapshot;
  const reordered = { streamEvents, batches: [...batches].reverse(), items: [...items].reverse() };
  assert.deepEqual(review(expanded, [{ ...extended, snapshot: reordered }, b.view]), complete);

  custody.revokeConsentReceipt(consent.id, { reason: "Review complete", revokedAt: evaluatedAt }, actorAuthority);
  assert.ok(views.every((v) => v.authority.consentProjection.state === "active"));
  assert.throws(() => review());
  assert.deepEqual(views, before);
  assert.equal(source.atomicRegistrationAttempts, 3);
});

test("mobile sync deterministically binds, reconciles, and acknowledges without transmitting raw notes", async () => {
  const fixture = createAuthorityFixture();
  const { vault } = createVault();
  const queued = await vault.queueCapture(capture);
  let capturedBindingRequest: CanopyProofMobileEvidenceBindingRequest | undefined;
  const transport = authorityTransport(fixture.service, {
    onBindingRequest: (request) => { capturedBindingRequest = request; },
  });
  const coordinator = new CanopyProofMobileEvidenceSyncCoordinator({
    vault,
    transport,
    enabled: true,
    crypto: globalThis.crypto,
    now: () => fixedNow,
  });
  const prerequisites = fixture.prerequisites();

  const acknowledged = await coordinator.syncOne(queued.id, prerequisites);
  assert.equal(acknowledged.state, "acknowledged");
  assert.equal(acknowledged.serverBinding?.clientRecordId, queued.id);
  assert.equal(acknowledged.acknowledgement?.evidenceId, acknowledged.serverBinding?.evidenceId);
  assert.equal(fixture.repository.snapshot.batches.length, 1);
  assert.equal(fixture.repository.snapshot.items.length, 1);
  assert.equal(fixture.repository.snapshot.batches[0]?.batchState, "needs_review");
  assert.equal(fixture.repository.snapshot.batches[0]?.safety.rawPayloadExcluded, true);
  assert.equal(fixture.repository.snapshot.batches[0]?.safety.communityAttestationNonFinal, true);

  assert.ok(capturedBindingRequest);
  assert.equal("notes" in capturedBindingRequest.capture, false);
  assert.equal("clientPayloadHash" in capturedBindingRequest, false);
  assert.equal(typeof capturedBindingRequest.capture.notesHash, "string");
  assert.doesNotMatch(JSON.stringify(capturedBindingRequest), /Sensitive household landmark/);
  assert.equal(capturedBindingRequest.syncPayloadHash, serverSyncPayloadHash(capturedBindingRequest.capture));

  const callsBefore = transport.callCount();
  assert.equal((await coordinator.syncOne(queued.id, prerequisites)).state, "acknowledged");
  assert.equal(transport.callCount(), callsBefore);
});

test("mobile sync identities and requests remain deterministic across retries and recovery", async () => {
  const fixture = createAuthorityFixture();
  const { vault } = createVault();
  const queued = await vault.queueCapture(capture);
  const prerequisites = fixture.prerequisites();
  const firstBindingRequest = await buildMobileEvidenceBindingRequest(globalThis.crypto, queued, prerequisites);
  const secondBindingRequest = await buildMobileEvidenceBindingRequest(globalThis.crypto, queued, prerequisites);
  assert.deepEqual(firstBindingRequest, secondBindingRequest);

  const bindingResult = await fixture.service.bindDraft(firstBindingRequest, actor, queued.idempotencyKey);
  const laterBindingResult = await new CanopyProofMobileEvidenceSyncAuthorityService(
    fixture.source,
    fixture.repository,
    () => new Date("2026-07-17T04:00:00.000Z"),
  ).bindDraft(firstBindingRequest, actor, queued.idempotencyKey);
  assert.deepEqual(laterBindingResult, bindingResult);
  const bound = await vault.bindServerAuthority(queued.id, bindingResult.binding);
  const firstBatchRequest = await buildMobileEvidenceBatchRequest(globalThis.crypto, bound, prerequisites);
  const secondBatchRequest = await buildMobileEvidenceBatchRequest(globalThis.crypto, bound, prerequisites);
  assert.deepEqual(firstBatchRequest, secondBatchRequest);

  const idempotencyKey = `cp_mobile_evidence_batch_command_${firstBatchRequest.clientBatchId.slice(-32)}`;
  const committed = await fixture.service.commitBatch(firstBatchRequest, actor, idempotencyKey);
  const replayed = await fixture.service.commitBatch(firstBatchRequest, actor, idempotencyKey);
  const recovered = await fixture.service.recoverBatch({
    schemaVersion: "canopyproof.mobile-evidence-recovery-request/v1",
    clientBatchId: firstBatchRequest.clientBatchId,
    projectId,
    deviceAttestationId: fixture.device.id,
  }, actor);
  assert.equal(committed.recovered, false);
  assert.equal(replayed.recovered, true);
  assert.equal(recovered.recovered, true);
  assert.deepEqual(replayed.acknowledgements, committed.acknowledgements);
  assert.deepEqual(recovered.acknowledgements, committed.acknowledgements);
  assert.equal(fixture.repository.snapshot.batches.length, 1);

  await assert.rejects(
    fixture.service.commitBatch(
      { ...firstBatchRequest, connectivity: "satellite" },
      actor,
      idempotencyKey,
    ),
    (error) => assertAuthorityError(error, "CANOPYPROOF_MOBILE_SYNC_BATCH_CONFLICT", 409),
  );
});

test("mobile sync fails closed for revoked consent, authority substitution, and binding tampering", async (context) => {
  await context.test("revoked consent", async () => {
    const fixture = createAuthorityFixture();
    fixture.source.beforeAtomicRegistration = () => {
      fixture.source.consentState = "revoked";
    };
    const { vault } = createVault();
    const queued = await vault.queueCapture(capture);
    const request = await buildMobileEvidenceBindingRequest(globalThis.crypto, queued, fixture.prerequisites());
    await assert.rejects(
      fixture.service.bindDraft(request, actor, queued.idempotencyKey),
      (error) => assertAuthorityError(error, "CANOPYPROOF_MOBILE_SYNC_CONSENT_INACTIVE", 403),
    );
    assert.equal(fixture.source.atomicRegistrationAttempts, 1);
    assert.equal(fixture.source.evidence.listEvidence().length, 0);
  });

  await context.test("actor substitution", async () => {
    const fixture = createAuthorityFixture();
    const { vault } = createVault();
    const queued = await vault.queueCapture(capture);
    const request = await buildMobileEvidenceBindingRequest(globalThis.crypto, queued, fixture.prerequisites());
    await assert.rejects(
      fixture.service.bindDraft(request, { ...actor, id: "cp_mobile_sync_intruder" }, queued.idempotencyKey),
      (error) => assertAuthorityError(error, "CANOPYPROOF_MOBILE_SYNC_AUTHORITY_MISMATCH", 403),
    );
  });

  await context.test("recovery actor substitution", async () => {
    const fixture = createAuthorityFixture();
    const { vault } = createVault();
    const queued = await vault.queueCapture(capture);
    const request = await buildMobileEvidenceBindingRequest(globalThis.crypto, queued, fixture.prerequisites());
    const binding = await fixture.service.bindDraft(request, actor, queued.idempotencyKey);
    const bound = await vault.bindServerAuthority(queued.id, binding.binding);
    const batch = await buildMobileEvidenceBatchRequest(globalThis.crypto, bound, fixture.prerequisites());
    await fixture.service.commitBatch(
      batch,
      actor,
      `cp_mobile_evidence_batch_command_${batch.clientBatchId.slice(-32)}`,
    );

    await assert.rejects(
      fixture.service.recoverBatch({
        schemaVersion: "canopyproof.mobile-evidence-recovery-request/v1",
        clientBatchId: batch.clientBatchId,
        projectId,
        deviceAttestationId: fixture.device.id,
      }, { ...actor, id: "cp_mobile_sync_intruder" }),
      (error) => assertAuthorityError(error, "CANOPYPROOF_MOBILE_SYNC_AUTHORITY_MISMATCH", 403),
    );
  });

  await context.test("binding substitution", async () => {
    const fixture = createAuthorityFixture();
    const { vault } = createVault();
    const queued = await vault.queueCapture(capture);
    const request = await buildMobileEvidenceBindingRequest(globalThis.crypto, queued, fixture.prerequisites());
    const result = await fixture.service.bindDraft(request, actor, queued.idempotencyKey);
    const tampered = {
      ...result.binding,
      evidenceRoot: "f".repeat(64),
    } satisfies CanopyProofMobileEvidenceServerBinding;
    const batch = {
      ...(await buildMobileEvidenceBatchRequest(
        globalThis.crypto,
        await vault.bindServerAuthority(queued.id, result.binding),
        fixture.prerequisites(),
      )),
      bindings: [tampered],
    };
    await assert.rejects(
      fixture.service.commitBatch(batch, actor, "cp_mobile_sync_tamper_idempotency_001"),
      (error) => assertAuthorityError(error, "CANOPYPROOF_MOBILE_SYNC_BINDING_MISMATCH", 422),
    );
    assert.equal(fixture.repository.snapshot.batches.length, 0);
  });
});

test("client coordinator is default closed and handles outage or substituted acknowledgement fail-closed", async (context) => {
  await context.test("default closed", async () => {
    const { vault } = createVault();
    const queued = await vault.queueCapture(capture);
    let calls = 0;
    const transport = inertTransport(() => { calls += 1; });
    const coordinator = new CanopyProofMobileEvidenceSyncCoordinator({ vault, transport });
    await assert.rejects(
      coordinator.syncOne(queued.id, {
        consentReceiptId: "consent",
        deviceAttestationId: "device",
        connectivity: "offline",
      }),
      /CANOPYPROOF_MOBILE_SYNC_DISABLED/,
    );
    assert.equal(calls, 0);
    assert.equal((await vault.getDraft(queued.id)).state, "draft_queued");
  });

  await context.test("retryable outage", async () => {
    const fixture = createAuthorityFixture();
    const { vault } = createVault();
    const queued = await vault.queueCapture(capture);
    const base = authorityTransport(fixture.service);
    const transport: CanopyProofMobileEvidenceSyncTransport = {
      bindDraft: base.bindDraft,
      recoverBatch: base.recoverBatch,
      commitBatch: async () => {
        throw new CanopyProofMobileEvidenceSyncTransportError(
          "CANOPYPROOF_MOBILE_SYNC_TRANSPORT_UNAVAILABLE",
          true,
        );
      },
    };
    const coordinator = new CanopyProofMobileEvidenceSyncCoordinator({
      vault,
      transport,
      enabled: true,
      now: () => fixedNow,
    });
    const retry = await coordinator.syncOne(queued.id, fixture.prerequisites());
    assert.equal(retry.state, "ready_to_sync");
    assert.equal(retry.lastErrorCode, "CANOPYPROOF_MOBILE_SYNC_TRANSPORT_UNAVAILABLE");
    assert.equal(retry.nextAttemptAt, "2026-07-17T03:00:30.000Z");
    assert.equal(fixture.repository.snapshot.batches.length, 0);
  });

  await context.test("substituted acknowledgement", async () => {
    const fixture = createAuthorityFixture();
    const { vault } = createVault();
    const queued = await vault.queueCapture(capture);
    const base = authorityTransport(fixture.service);
    const transport: CanopyProofMobileEvidenceSyncTransport = {
      bindDraft: base.bindDraft,
      recoverBatch: base.recoverBatch,
      commitBatch: async (request, key) => {
        const result = await base.commitBatch(request, key);
        return {
          ...result,
          acknowledgements: result.acknowledgements.map((item) => ({
            ...item,
            evidenceId: "cp_evidence_substituted",
          })),
        };
      },
    };
    const coordinator = new CanopyProofMobileEvidenceSyncCoordinator({
      vault,
      transport,
      enabled: true,
      now: () => fixedNow,
    });
    const rejected = await coordinator.syncOne(queued.id, fixture.prerequisites());
    assert.equal(rejected.state, "rejected");
    assert.equal(rejected.lastErrorCode, "CANOPYPROOF_MOBILE_SYNC_ACKNOWLEDGEMENT_MISMATCH");
  });
});

test("mobile sync activation requires durable repository, Access, feature flag, and governance unlock", () => {
  assert.deepEqual(canopyProofMobileEvidenceSyncGateStatus({}), {
    enabled: false,
    repositoryConfigured: false,
    accessAuthenticationConfigured: false,
    featureFlagEnabled: false,
    governanceUnlockEnabled: false,
    admissionFeatureFlagEnabled: false,
  });
  assert.equal(canopyProofMobileEvidenceSyncGateStatus({
    DROPIN_REPOSITORY: "prisma",
    DATABASE_URL: "postgresql://configured",
    DROPIN_CANOPYPROOF_AUTH_MODE: "cloudflare_access_jwt",
    CANOPYPROOF_MOBILE_EVIDENCE_SYNC_ENABLED: "true",
    CANOPY_PRODUCTION_UNLOCK: "false",
  }).enabled, false);
  assert.equal(canopyProofMobileEvidenceSyncGateStatus({
    DROPIN_REPOSITORY: "prisma",
    DATABASE_URL: "postgresql://configured",
    DROPIN_CANOPYPROOF_AUTH_MODE: "cloudflare_access_jwt",
    CANOPYPROOF_MOBILE_EVIDENCE_SYNC_ENABLED: "true",
    CANOPY_PRODUCTION_UNLOCK: "true",
    CANOPYPROOF_MOBILE_SYNC_ADMISSION_ENABLED: "true",
  }).enabled, true);
});

test("mobile sync HTTP commands remain closed before governance activation", async () => {
  type RouteEnvironment = {
    Variables: {
      canopyProofPrincipal: CanopyProofAuthenticatedPrincipal | undefined;
      canopyProofAuthorizationBinding: CanopyProofAuthorizationBinding | undefined;
    };
  };
  const fixture = createAuthorityFixture();
  let serviceResolutions = 0;
  const app = new Hono<RouteEnvironment>();
  const principal: CanopyProofAuthenticatedPrincipal = {
    actorId,
    role: "community",
    organizationId,
    issuer: "https://canopyproof.cloudflareaccess.com",
    audience: ["canopyproof-api"],
    authenticatedAt: fixedNow.toISOString(),
    authenticationMethod: "cloudflare_access_jwt",
  };
  const binding: CanopyProofAuthorizationBinding = {
    actorId,
    participantType: "human",
    role: "community",
    participantVerificationStatus: "verified",
    organizationId,
    organizationVerificationStatus: "verified",
    organizationAccreditationStatus: "approved",
    membershipId: "cp_mobile_sync_membership",
    evaluatedAt: fixedNow.toISOString(),
    decisionHash: hashJson({ kind: "mobile-sync-route-binding" }),
    source: "postgres",
  };
  app.use("*", async (context, next) => {
    context.set("canopyProofPrincipal", principal);
    context.set("canopyProofAuthorizationBinding", binding);
    await next();
  });
  app.route("/canopyproof/evidence/mobile-sync", createCanopyProofMobileEvidenceSyncRoutes({
    environment: {
      DROPIN_REPOSITORY: "prisma",
      DATABASE_URL: "postgresql://configured",
      DROPIN_CANOPYPROOF_AUTH_MODE: "cloudflare_access_jwt",
      CANOPYPROOF_MOBILE_EVIDENCE_SYNC_ENABLED: "false",
      CANOPY_PRODUCTION_UNLOCK: "false",
    },
    resolveService: () => {
      serviceResolutions += 1;
      return fixture.service;
    },
    resolveAdmissionAuthority: () => undefined,
  }));

  const status = await app.request("/canopyproof/evidence/mobile-sync/status");
  assert.equal(status.status, 200);
  const statusBody = await status.json() as { data: { routeWritePathBlocked: boolean } };
  assert.equal(statusBody.data.routeWritePathBlocked, true);

  const blocked = await app.request("/canopyproof/evidence/mobile-sync/bindings", {
    method: "POST",
    headers: { "idempotency-key": "cp_mobile_sync_route_idempotency_001" },
  });
  assert.equal(blocked.status, 503);
  assert.deepEqual(await blocked.json(), { ok: false, error: "CANOPYPROOF_MOBILE_SYNC_DISABLED" });
  assert.equal(serviceResolutions, 0);
});

test("mobile sync HTTP commands reject development identities before durable service resolution", async () => {
  type RouteEnvironment = {
    Variables: {
      canopyProofPrincipal: CanopyProofAuthenticatedPrincipal | undefined;
      canopyProofAuthorizationBinding: CanopyProofAuthorizationBinding | undefined;
    };
  };
  let serviceResolutions = 0;
  const app = new Hono<RouteEnvironment>();
  app.use("*", async (context, next) => {
    context.set("canopyProofPrincipal", {
      actorId,
      role: "community",
      organizationId,
      issuer: "canopyproof-development",
      audience: ["canopyproof-api"],
      authenticatedAt: fixedNow.toISOString(),
      authenticationMethod: "development_headers",
    });
    context.set("canopyProofAuthorizationBinding", {
      actorId,
      participantType: "human",
      role: "community",
      participantVerificationStatus: "verified",
      organizationId,
      organizationVerificationStatus: "verified",
      organizationAccreditationStatus: "approved",
      membershipId: "cp_mobile_sync_membership",
      evaluatedAt: fixedNow.toISOString(),
      decisionHash: hashJson({ kind: "mobile-sync-route-development-binding" }),
      source: "memory",
    });
    await next();
  });
  app.route("/canopyproof/evidence/mobile-sync", createCanopyProofMobileEvidenceSyncRoutes({
    environment: {
      DROPIN_REPOSITORY: "prisma",
      DATABASE_URL: "postgresql://configured",
      DROPIN_CANOPYPROOF_AUTH_MODE: "cloudflare_access_jwt",
      CANOPYPROOF_MOBILE_EVIDENCE_SYNC_ENABLED: "true",
      CANOPY_PRODUCTION_UNLOCK: "true",
      CANOPYPROOF_MOBILE_SYNC_ADMISSION_ENABLED: "true",
    },
    resolveService: () => {
      serviceResolutions += 1;
      return createAuthorityFixture().service;
    },
    resolveAdmissionAuthority: () => allowAdmissionAuthority(),
  }));

  const response = await app.request("/canopyproof/evidence/mobile-sync/bindings", {
    method: "POST",
    headers: { "idempotency-key": "cp_mobile_sync_route_idempotency_002" },
  });
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { ok: false, error: "CANOPYPROOF_MOBILE_SYNC_RBAC_DENIED" });
  assert.equal(serviceResolutions, 0);
});

test("mobile sync HTTP adapter returns only durable binding, batch, and recovery roots when explicitly gated", async () => {
  type RouteEnvironment = {
    Variables: {
      canopyProofPrincipal: CanopyProofAuthenticatedPrincipal | undefined;
      canopyProofAuthorizationBinding: CanopyProofAuthorizationBinding | undefined;
    };
  };
  const fixture = createAuthorityFixture();
  const { vault } = createVault();
  const queued = await vault.queueCapture(capture);
  const bindingRequest = await buildMobileEvidenceBindingRequest(
    globalThis.crypto,
    queued,
    fixture.prerequisites(),
  );
  const app = new Hono<RouteEnvironment>();
  app.use("*", async (context, next) => {
    context.set("canopyProofPrincipal", {
      actorId,
      role: "community",
      organizationId,
      issuer: "https://canopyproof.cloudflareaccess.com",
      audience: ["canopyproof-api"],
      authenticatedAt: fixedNow.toISOString(),
      authenticationMethod: "cloudflare_access_jwt",
    });
    context.set("canopyProofAuthorizationBinding", {
      actorId,
      participantType: "human",
      role: "community",
      participantVerificationStatus: "verified",
      organizationId,
      organizationVerificationStatus: "verified",
      organizationAccreditationStatus: "approved",
      membershipId: "cp_mobile_sync_membership",
      evaluatedAt: fixedNow.toISOString(),
      decisionHash: hashJson({ kind: "mobile-sync-route-enabled-binding" }),
      source: "postgres",
    });
    await next();
  });
  app.route("/canopyproof/evidence/mobile-sync", createCanopyProofMobileEvidenceSyncRoutes({
    environment: {
      DROPIN_REPOSITORY: "prisma",
      DATABASE_URL: "postgresql://configured",
      DROPIN_CANOPYPROOF_AUTH_MODE: "cloudflare_access_jwt",
      CANOPYPROOF_MOBILE_EVIDENCE_SYNC_ENABLED: "true",
      CANOPY_PRODUCTION_UNLOCK: "true",
      CANOPYPROOF_MOBILE_SYNC_ADMISSION_ENABLED: "true",
    },
    resolveService: () => fixture.service,
    resolveAdmissionAuthority: () => allowAdmissionAuthority(),
    now: () => fixedNow,
  }));

  const bindingResponse = await app.request("/canopyproof/evidence/mobile-sync/bindings", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "idempotency-key": queued.idempotencyKey,
    },
    body: JSON.stringify(bindingRequest),
  });
  assert.equal(bindingResponse.status, 201);
  const bindingBody = await bindingResponse.json() as {
    data: Awaited<ReturnType<CanopyProofMobileEvidenceSyncAuthorityService["bindDraft"]>>;
  };
  assert.equal(bindingBody.data.rawNotesRetained, false);
  assert.equal(bindingBody.data.finalVerification, false);
  assert.equal("notes" in bindingBody.data.binding, false);

  const bound = await vault.bindServerAuthority(queued.id, bindingBody.data.binding);
  const batchRequest = await buildMobileEvidenceBatchRequest(globalThis.crypto, bound, fixture.prerequisites());
  const batchResponse = await app.request("/canopyproof/evidence/mobile-sync/batches", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "idempotency-key": `cp_mobile_evidence_batch_command_${batchRequest.clientBatchId.slice(-32)}`,
    },
    body: JSON.stringify(batchRequest),
  });
  assert.equal(batchResponse.status, 202);
  const batchBody = await batchResponse.json() as { data: { acknowledgements: unknown[]; recovered: boolean } };
  assert.equal(batchBody.data.acknowledgements.length, 1);
  assert.equal(batchBody.data.recovered, false);

  const recoveryResponse = await app.request("/canopyproof/evidence/mobile-sync/recoveries", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      schemaVersion: "canopyproof.mobile-evidence-recovery-request/v1",
      clientBatchId: batchRequest.clientBatchId,
      projectId,
      deviceAttestationId: fixture.device.id,
    }),
  });
  assert.equal(recoveryResponse.status, 200);
  const recoveryBody = await recoveryResponse.json() as { data: { recovered: boolean } };
  assert.equal(recoveryBody.data.recovered, true);
});

test("mobile sync admission rejects before request parsing or evidence command execution", async () => {
  type RouteEnvironment = {
    Variables: {
      canopyProofPrincipal: CanopyProofAuthenticatedPrincipal | undefined;
      canopyProofAuthorizationBinding: CanopyProofAuthorizationBinding | undefined;
    };
  };
  const fixture = createAuthorityFixture();
  const abuseEventRoot = hashJson({ kind: "mobile-sync-admission-denial-test" });
  const app = new Hono<RouteEnvironment>();
  app.use("*", async (context, next) => {
    context.set("canopyProofPrincipal", {
      actorId,
      role: "community",
      organizationId,
      issuer: "https://canopyproof.cloudflareaccess.com",
      audience: ["canopyproof-api"],
      authenticatedAt: fixedNow.toISOString(),
      authenticationMethod: "cloudflare_access_jwt",
    });
    context.set("canopyProofAuthorizationBinding", {
      actorId,
      participantType: "human",
      role: "community",
      participantVerificationStatus: "verified",
      organizationId,
      organizationVerificationStatus: "verified",
      organizationAccreditationStatus: "approved",
      membershipId: "cp_mobile_sync_membership",
      evaluatedAt: fixedNow.toISOString(),
      decisionHash: hashJson({ kind: "mobile-sync-admission-route-binding" }),
      source: "postgres",
    });
    await next();
  });
  app.route("/canopyproof/evidence/mobile-sync", createCanopyProofMobileEvidenceSyncRoutes({
    environment: enabledMobileSyncEnvironment(),
    resolveService: () => fixture.service,
    resolveAdmissionAuthority: () => ({
      async consume(input) {
        assert.equal(input.actorId, actorId);
        assert.equal(input.organizationId, organizationId);
        assert.equal(input.command, "binding");
        return {
          allowed: false,
          policyVersion: "canopyproof.mobile-sync-admission/v1",
          command: "binding",
          limit: 30,
          remaining: 0,
          resetAt: "2026-07-17T03:01:00.000Z",
          abuseEventRoot,
        };
      },
    }),
    now: () => fixedNow,
  }));

  const response = await app.request("/canopyproof/evidence/mobile-sync/bindings", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "idempotency-key": "cp_mobile_sync_admission_denial_001",
    },
    body: "{not-valid-json",
  });
  assert.equal(response.status, 429);
  assert.deepEqual(await response.json(), { ok: false, error: "CANOPYPROOF_MOBILE_SYNC_RATE_LIMITED" });
  assert.equal(response.headers.get("ratelimit-limit"), "30");
  assert.equal(response.headers.get("ratelimit-remaining"), "0");
  assert.equal(response.headers.get("retry-after"), "60");
  assert.equal(response.headers.get("canopyproof-abuse-event-root"), abuseEventRoot);
  assert.equal(fixture.source.atomicRegistrationAttempts, 0);
});

test("mobile sync fails closed on substituted admission policy or window metadata", async () => {
  const fixture = createAuthorityFixture();
  const decisions = [
    {
      allowed: true,
      policyVersion: "canopyproof.mobile-sync-admission/v1",
      command: "binding",
      limit: 31,
      remaining: 30,
      resetAt: "2026-07-17T03:01:00.000Z",
    },
    {
      allowed: true,
      policyVersion: "canopyproof.mobile-sync-admission/v1",
      command: "binding",
      limit: 30,
      remaining: 29,
      resetAt: "2026-07-17T03:00:59.000Z",
    },
  ] as const;

  for (const [index, decision] of decisions.entries()) {
    const app = new Hono<{
      Variables: {
        canopyProofPrincipal: CanopyProofAuthenticatedPrincipal | undefined;
        canopyProofAuthorizationBinding: CanopyProofAuthorizationBinding | undefined;
      };
    }>();
    app.use("*", async (context, next) => {
      context.set("canopyProofPrincipal", {
        actorId,
        role: "community",
        organizationId,
        issuer: "https://canopyproof.cloudflareaccess.com",
        audience: ["canopyproof-api"],
        authenticatedAt: fixedNow.toISOString(),
        authenticationMethod: "cloudflare_access_jwt",
      });
      context.set("canopyProofAuthorizationBinding", {
        actorId,
        participantType: "human",
        role: "community",
        participantVerificationStatus: "verified",
        organizationId,
        organizationVerificationStatus: "verified",
        organizationAccreditationStatus: "approved",
        membershipId: "cp_mobile_sync_membership",
        evaluatedAt: fixedNow.toISOString(),
        decisionHash: hashJson({ kind: "mobile-sync-substituted-admission-binding", index }),
        source: "postgres",
      });
      await next();
    });
    app.route("/canopyproof/evidence/mobile-sync", createCanopyProofMobileEvidenceSyncRoutes({
      environment: enabledMobileSyncEnvironment(),
      resolveService: () => fixture.service,
      resolveAdmissionAuthority: () => ({ async consume() { return decision; } }),
      now: () => fixedNow,
    }));

    const response = await app.request("/canopyproof/evidence/mobile-sync/bindings", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": `cp_mobile_sync_substituted_admission_${index}`,
      },
      body: "{not-valid-json",
    });
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), {
      ok: false,
      error: "CANOPYPROOF_MOBILE_SYNC_ADMISSION_UNAVAILABLE",
    });
  }
  assert.equal(fixture.source.atomicRegistrationAttempts, 0);
});

test("mobile sync body limits reject oversized chunked payloads before authority resolution", async () => {
  let serviceResolutions = 0;
  let admissionResolutions = 0;
  const app = new Hono();
  app.route("/canopyproof/evidence/mobile-sync", createCanopyProofMobileEvidenceSyncRoutes({
    environment: enabledMobileSyncEnvironment(),
    resolveService: () => {
      serviceResolutions += 1;
      return createAuthorityFixture().service;
    },
    resolveAdmissionAuthority: () => {
      admissionResolutions += 1;
      return allowAdmissionAuthority();
    },
  }));
  const oversized = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(16 * 1024));
      controller.enqueue(new Uint8Array([1]));
      controller.close();
    },
  });
  const request = new Request("http://localhost/canopyproof/evidence/mobile-sync/bindings", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "transfer-encoding": "chunked",
    },
    body: oversized,
    duplex: "half",
  } as RequestInit & { duplex: "half" });
  const response = await app.fetch(request);
  assert.equal(response.status, 413);
  assert.deepEqual(await response.json(), { ok: false, error: "CANOPYPROOF_MOBILE_SYNC_BODY_TOO_LARGE" });
  assert.equal(serviceResolutions, 0);
  assert.equal(admissionResolutions, 0);
});

class FakeAuthoritySource implements CanopyProofMobileEvidenceSyncAuthoritySource {
  readonly actorAuthority = actorSnapshot();
  readonly custody = new CanopyProofEvidenceCustodyAuthorityService();
  readonly evidence = new CanopyProofEvidenceRegistryService();
  readonly consent;
  readonly device;

  constructor(orderRoot?: string) {
    // The order covers the subject across devices. Other tests pin one device at consent.
    this.consent = this.custody.recordConsentReceipt({
      subjectId: actorId,
      ...(orderRoot ? {} : { deviceFingerprintHash: hashB }),
      purposes: ["evidence_collection", "geolocation", "media_upload"],
      lawfulBasis: "consent",
      privacyMode: "restricted",
      policyVersion: "mobile-sync-test-v1",
      evidenceHash: orderRoot ?? hashJson({ kind: "mobile-sync-consent-evidence" }),
      grantedAt: "2026-07-16T00:00:00.000Z",
      expiresAt: "2027-07-16T00:00:00.000Z",
      retentionDays: 365,
    }, this.actorAuthority);
    this.device = this.attest(hashB);
  }

  attest(deviceFingerprintHash: string) {
    return this.custody.recordDeviceAttestation({
      subjectId: actorId,
      consentReceiptId: this.consent.id,
      deviceFingerprintHash,
      attestationType: "manual_field_kit",
      provider: "manual_field_kit_registry",
      providerKeyId: "mobile-sync-test-provider-key",
      providerReceiptHash: hashJson({ kind: "mobile-sync-provider-receipt", deviceFingerprintHash }),
      providerVerificationState: "modeled_only",
      publicKeyHash: hashJson({ kind: "mobile-sync-public-key", deviceFingerprintHash }),
      attestationHash: hashJson({ kind: "mobile-sync-device-attestation", deviceFingerprintHash }),
      issuedAt: "2026-07-16T00:10:00.000Z",
      expiresAt: "2027-07-16T00:10:00.000Z",
      reputationScore: 75,
      riskFlags: [],
    }, this.actorAuthority);
  }
  consentState: CanopyProofEvidenceConsentProjection["state"] = "active";
  atomicRegistrationAttempts = 0;
  beforeAtomicRegistration: (() => void) | undefined;

  async getEvidenceCustodyActorSnapshot() { return this.actorAuthority; }
  async getProject() { return projectProfile(); }
  async registerMobileEvidenceWithAuthority(
    input: unknown,
    requirements: CanopyProofMobileEvidenceBindingAuthorityRequirements,
  ) {
    this.atomicRegistrationAttempts += 1;
    this.beforeAtomicRegistration?.();
    const consentProjection = await this.getEvidenceConsentProjection(
      requirements.consentReceiptId,
      requirements.actor.organizationId,
      requirements.evaluatedAt,
    );
    const deviceProjection = await this.getEvidenceEffectiveDeviceAttestationProjection(
      requirements.deviceAttestationId,
      requirements.actor.organizationId,
      requirements.evaluatedAt,
    );
    const device = this.custody.getDeviceAttestation(requirements.deviceAttestationId);
    assertCanopyProofMobileEvidenceBindingAuthority({
      actor: this.actorAuthority,
      project: projectProfile(),
      consent: this.consent,
      consentProjection,
      device,
      deviceProjection,
    }, requirements);
    return {
      registration: this.evidence.registerEvidence(
        input,
        projectBoundary(),
        requirements.actor.id,
        requirements.actor.role,
      ),
      consent: this.consent,
      device,
    };
  }
  async getEvidence(evidenceId: string) { return this.evidence.getEvidence(evidenceId); }
  async getEvidenceConsentReceipt() { return this.consent; }
  async getEvidenceConsentProjection(_receiptId: string, _organizationId: string, evaluatedAt: string) {
    const projection = this.custody.projectConsentReceipt(this.consent.id, evaluatedAt);
    return this.consentState === "active" ? projection : { ...projection, state: this.consentState };
  }
  async getEvidenceDeviceAttestation(id: string) { return this.custody.getDeviceAttestation(id); }
  async getEvidenceEffectiveDeviceAttestationProjection(
    id: string,
    _organizationId: string,
    evaluatedAt: string,
  ) {
    return this.custody.projectDeviceAttestation(id, evaluatedAt);
  }
}

class FakeOfflineRepository implements CanopyProofMobileEvidenceSyncRepository {
  snapshot: CanopyProofOfflineSyncAuthoritySnapshot = { streamEvents: [], batches: [], items: [] };
  private readonly receipts = new Map<string, string>();

  async loadOfflineAuthoritySnapshot() {
    return {
      streamEvents: [...this.snapshot.streamEvents],
      batches: [...this.snapshot.batches],
      items: [...this.snapshot.items],
    };
  }

  async commitOfflineBundle(
    batch: CanopyProofOfflineSyncBatchFact,
    items: readonly CanopyProofOfflineSyncItemFact[],
    idempotencyKey: string,
  ) {
    const requestHash = hashJson({ batch, items });
    const receipt = this.receipts.get(idempotencyKey);
    if (receipt && receipt !== requestHash) throw new Error("CANOPYPROOF_E4_OFFLINE_IDEMPOTENCY_CONFLICT");
    const existing = this.snapshot.batches.find((candidate) => candidate.id === batch.id);
    if (existing) {
      if (!receipt) throw new Error("CANOPYPROOF_E4_OFFLINE_FACT_CONFLICT");
      return {
        batch: existing,
        items: this.snapshot.items.filter((item) => item.batchId === existing.id),
      };
    }
    CanopyProofEvidenceOfflineSyncAuthorityService.fromAuthoritySnapshot({
      streamEvents: [...this.snapshot.streamEvents, batch.auditEvent],
      batches: [...this.snapshot.batches, batch],
      items: [...this.snapshot.items, ...items],
    });
    this.receipts.set(idempotencyKey, requestHash);
    this.snapshot = {
      streamEvents: [...this.snapshot.streamEvents, batch.auditEvent],
      batches: [...this.snapshot.batches, batch],
      items: [...this.snapshot.items, ...items],
    };
    return { batch, items };
  }
}

function createAuthorityFixture() {
  const source = new FakeAuthoritySource();
  const repository = new FakeOfflineRepository();
  return {
    source,
    repository,
    device: source.device,
    service: new CanopyProofMobileEvidenceSyncAuthorityService(source, repository, () => fixedNow),
    prerequisites: () => ({
      consentReceiptId: source.consent.id,
      deviceAttestationId: source.device.id,
      connectivity: "offline" as const,
    }),
  };
}

function authorityTransport(
  service: CanopyProofMobileEvidenceSyncAuthorityService,
  hooks: Readonly<{ onBindingRequest?: (request: CanopyProofMobileEvidenceBindingRequest) => void }> = {},
) {
  let calls = 0;
  const transport: CanopyProofMobileEvidenceSyncTransport & { callCount(): number } = {
    async bindDraft(request, idempotencyKey) {
      calls += 1;
      hooks.onBindingRequest?.(request);
      return service.bindDraft(request, actor, idempotencyKey);
    },
    async commitBatch(request, idempotencyKey) {
      calls += 1;
      return service.commitBatch(request, actor, idempotencyKey);
    },
    async recoverBatch(request) {
      calls += 1;
      return service.recoverBatch(request, actor);
    },
    callCount: () => calls,
  };
  return transport;
}

function inertTransport(onCall: () => void): CanopyProofMobileEvidenceSyncTransport {
  return {
    async bindDraft() { onCall(); throw new Error("unexpected"); },
    async commitBatch() { onCall(); throw new Error("unexpected"); },
    async recoverBatch() { onCall(); throw new Error("unexpected"); },
  };
}

function allowAdmissionAuthority(): CanopyProofMobileEvidenceSyncAdmissionAuthority {
  return {
    async consume(input) {
      const evaluatedAt = Date.parse(input.evaluatedAt);
      const resetAt = new Date(Math.floor(evaluatedAt / 60_000) * 60_000 + 60_000).toISOString();
      return {
        allowed: true,
        policyVersion: "canopyproof.mobile-sync-admission/v1",
        command: input.command,
        limit: input.command === "batch" ? 12 : 30,
        remaining: input.command === "batch" ? 11 : 29,
        resetAt,
      };
    },
  };
}

function enabledMobileSyncEnvironment() {
  return {
    DROPIN_REPOSITORY: "prisma",
    DATABASE_URL: "postgresql://configured",
    DROPIN_CANOPYPROOF_AUTH_MODE: "cloudflare_access_jwt",
    CANOPYPROOF_MOBILE_EVIDENCE_SYNC_ENABLED: "true",
    CANOPY_PRODUCTION_UNLOCK: "true",
    CANOPYPROOF_MOBILE_SYNC_ADMISSION_ENABLED: "true",
  } as const;
}

class MemoryVaultStorage implements CanopyProofMobileEvidenceVaultStorage {
  key: CanopyProofMobileEvidenceVaultKeyRecord | undefined;
  readonly envelopes = new Map<string, CanopyProofMobileEvidenceVaultEnvelope>();
  async getOrCreateKey(candidate: CanopyProofMobileEvidenceVaultKeyRecord) { return (this.key ??= candidate); }
  async getKey() { return this.key; }
  async listEnvelopes() { return [...this.envelopes.values()].map(cloneEnvelope); }
  async getEnvelope(id: string) { const value = this.envelopes.get(id); return value && cloneEnvelope(value); }
  async insertEnvelope(envelope: CanopyProofMobileEvidenceVaultEnvelope, maximum: number) {
    if (this.envelopes.size >= maximum || this.envelopes.has(envelope.recordId)) throw new Error("quota");
    this.envelopes.set(envelope.recordId, cloneEnvelope(envelope));
  }
  async importEnvelopes(envelopes: readonly CanopyProofMobileEvidenceVaultEnvelope[]) {
    for (const envelope of envelopes) this.envelopes.set(envelope.recordId, cloneEnvelope(envelope));
    return envelopes.map((envelope) => envelope.recordId);
  }
  async replaceEnvelope(envelope: CanopyProofMobileEvidenceVaultEnvelope, revision: number) {
    if (this.envelopes.get(envelope.recordId)?.revision !== revision) return false;
    this.envelopes.set(envelope.recordId, cloneEnvelope(envelope));
    return true;
  }
  async deleteEnvelope(id: string, revision: number) {
    if (this.envelopes.get(id)?.revision !== revision) return false;
    return this.envelopes.delete(id);
  }
  async clear() { this.key = undefined; this.envelopes.clear(); }
}

function createVault() {
  const storage = new MemoryVaultStorage();
  return {
    storage,
    vault: new CanopyProofMobileEvidenceVault({
      storage,
      crypto: globalThis.crypto,
      now: () => new Date("2026-07-17T02:00:00.000Z"),
    }),
  };
}

function cloneEnvelope(envelope: CanopyProofMobileEvidenceVaultEnvelope): CanopyProofMobileEvidenceVaultEnvelope {
  return { ...envelope, iv: new Uint8Array(envelope.iv), ciphertext: envelope.ciphertext.slice(0) };
}

function actorSnapshot(): CanopyProofEvidenceCustodyActorSnapshot {
  const seed = {
    id: actorId,
    participantType: "human" as const,
    role: "community" as const,
    verificationStatus: "verified" as const,
    organizationId,
    organizationVerificationStatus: "verified" as const,
    participantRoot: hashJson({ kind: "mobile-sync-participant", actorId }),
    organizationRoot: hashJson({ kind: "mobile-sync-organization", organizationId }),
    membershipId: "cp_mobile_sync_membership",
    membershipStatus: "active" as const,
    membershipRoot: hashJson({ kind: "mobile-sync-membership", actorId, organizationId }),
  };
  return { ...seed, authorityRoot: canopyProofEvidenceCustodyActorAuthorityRoot(seed) };
}

function projectBoundary() {
  return {
    id: projectId,
    organizationId,
    regionId: "cp_mobile_sync_region",
    status: "active" as const,
    projectRoot: hashJson({ kind: "mobile-sync-project", projectId }),
    updatedAt: "2026-07-16T00:00:00.000Z",
  };
}

function projectProfile(): CanopyProofProjectProfile {
  return projectBoundary() as unknown as CanopyProofProjectProfile;
}

function assertAuthorityError(error: unknown, code: string, status: number) {
  assert.ok(error instanceof CanopyProofMobileEvidenceSyncAuthorityError);
  assert.equal(error.code, code);
  assert.equal(error.httpStatus, status);
  return true;
}

test("mobile sync bind rejects forged hashes, client batch identities, idempotency metadata, and invalid clocks", async () => {
  const fixture = createAuthorityFixture();
  const { request, idempotencyKey } = await createBindingRequest(fixture);
  await assert.rejects(
    fixture.service.bindDraft(
      { ...request, clientBatchId: `cp_mobile_evidence_batch_${"f".repeat(32)}` },
      actor,
      idempotencyKey,
    ),
    (error) => assertAuthorityError(error, "CANOPYPROOF_MOBILE_SYNC_HASH_MISMATCH", 422),
  );
  await assert.rejects(
    fixture.service.bindDraft(
      { ...request, syncPayloadHash: "f".repeat(64) },
      actor,
      idempotencyKey,
    ),
    (error) => assertAuthorityError(error, "CANOPYPROOF_MOBILE_SYNC_HASH_MISMATCH", 422),
  );
  for (const key of ["short", " cp_mobile_sync_key_with_space "]) {
    await assert.rejects(
      fixture.service.bindDraft(request, actor, key),
      (error) => assertAuthorityError(error, "CANOPYPROOF_MOBILE_SYNC_HASH_MISMATCH", 422),
    );
  }
  const invalidClock = new CanopyProofMobileEvidenceSyncAuthorityService(
    fixture.source,
    fixture.repository,
    () => new Date("invalid"),
  );
  await assert.rejects(
    invalidClock.bindDraft(request, actor, idempotencyKey),
    (error) => assertAuthorityError(error, "CANOPYPROOF_MOBILE_SYNC_HASH_MISMATCH", 422),
  );

  const defaultClock = new CanopyProofMobileEvidenceSyncAuthorityService(
    createAuthorityFixture().source,
    new FakeOfflineRepository(),
  );
  assert.equal(
    (await defaultClock.bindDraft(request, actor, idempotencyKey)).finalVerification,
    false,
  );
});

test("mobile sync bind revalidates committed audit, registration, consent, and device facts", async (context) => {
  await context.test("missing audit event", async () => {
    const fixture = createAuthorityFixture();
    const { request, idempotencyKey } = await createBindingRequest(fixture);
    const original = fixture.source.registerMobileEvidenceWithAuthority.bind(fixture.source);
    const source = sourceWith(fixture.source, {
      async registerMobileEvidenceWithAuthority(input, requirements, idempotencyKey) {
        const result = await original(input, requirements, idempotencyKey);
        return {
          ...result,
          registration: {
            ...result.registration,
            evidence: { ...result.registration.evidence, audit_history: [] },
          },
        };
      },
    });
    const service = new CanopyProofMobileEvidenceSyncAuthorityService(
      source,
      fixture.repository,
      () => fixedNow,
    );
    await assert.rejects(
      service.bindDraft(request, actor, idempotencyKey),
      (error) => assertAuthorityError(error, "CANOPYPROOF_MOBILE_SYNC_AUTHORITY_MISMATCH", 403),
    );
  });

  await context.test("substituted committed consent", async () => {
    const fixture = createAuthorityFixture();
    const { request, idempotencyKey } = await createBindingRequest(fixture);
    const original = fixture.source.registerMobileEvidenceWithAuthority.bind(fixture.source);
    const source = sourceWith(fixture.source, {
      async registerMobileEvidenceWithAuthority(input, requirements, idempotencyKey) {
        const result = await original(input, requirements, idempotencyKey);
        return { ...result, consent: { ...result.consent, subjectId: "substituted_actor" } };
      },
    });
    await assert.rejects(
      new CanopyProofMobileEvidenceSyncAuthorityService(source, fixture.repository, () => fixedNow)
        .bindDraft(request, actor, idempotencyKey),
      (error) => assertAuthorityError(error, "CANOPYPROOF_MOBILE_SYNC_AUTHORITY_MISMATCH", 403),
    );
  });

  await context.test("substituted registration", async () => {
    const fixture = createAuthorityFixture();
    const { request, idempotencyKey } = await createBindingRequest(fixture);
    const original = fixture.source.registerMobileEvidenceWithAuthority.bind(fixture.source);
    const source = sourceWith(fixture.source, {
      async registerMobileEvidenceWithAuthority(input, requirements, idempotencyKey) {
        const result = await original(input, requirements, idempotencyKey);
        return {
          ...result,
          registration: {
            ...result.registration,
            evidence: { ...result.registration.evidence, media_hash: "f".repeat(64) },
          },
        };
      },
    });
    await assert.rejects(
      new CanopyProofMobileEvidenceSyncAuthorityService(source, fixture.repository, () => fixedNow)
        .bindDraft(request, actor, idempotencyKey),
      (error) => assertAuthorityError(error, "CANOPYPROOF_MOBILE_SYNC_AUTHORITY_MISMATCH", 403),
    );
  });
});

test("mobile sync public binding authority rejects cross-tenant, purpose, fingerprint, and device-state substitution", async () => {
  const fixture = createAuthorityFixture();
  const evaluatedAt = fixedNow.toISOString();
  const consentProjection = await fixture.source.getEvidenceConsentProjection(
    fixture.source.consent.id,
    organizationId,
    evaluatedAt,
  );
  const deviceProjection = await fixture.source.getEvidenceEffectiveDeviceAttestationProjection(
    fixture.device.id,
    organizationId,
    evaluatedAt,
  );
  const snapshot = {
    actor: fixture.source.actorAuthority,
    project: projectProfile(),
    consent: fixture.source.consent,
    consentProjection,
    device: fixture.device,
    deviceProjection,
  };
  const requirements: CanopyProofMobileEvidenceBindingAuthorityRequirements = {
    actor,
    projectId,
    consentReceiptId: fixture.source.consent.id,
    deviceAttestationId: fixture.device.id,
    deviceFingerprintHash: hashB,
    evaluatedAt,
  };

  assert.throws(
    () => assertCanopyProofMobileEvidenceBindingAuthority(
      { ...snapshot, project: { ...snapshot.project, organizationId: "other_organization" } },
      requirements,
    ),
    (error) => assertAuthorityError(error, "CANOPYPROOF_MOBILE_SYNC_AUTHORITY_MISMATCH", 403),
  );
  assert.throws(
    () => assertCanopyProofMobileEvidenceBindingAuthority(
      { ...snapshot, consent: { ...snapshot.consent, purposes: ["evidence_collection"] } },
      requirements,
    ),
    (error) => assertAuthorityError(error, "CANOPYPROOF_MOBILE_SYNC_CONSENT_INACTIVE", 403),
  );
  assert.throws(
    () => assertCanopyProofMobileEvidenceBindingAuthority(snapshot, {
      ...requirements,
      deviceFingerprintHash: hashC,
    }),
    (error) => assertAuthorityError(error, "CANOPYPROOF_MOBILE_SYNC_AUTHORITY_MISMATCH", 403),
  );
  assert.throws(
    () => assertCanopyProofMobileEvidenceBindingAuthority(
      { ...snapshot, deviceProjection: { ...deviceProjection, state: "expired" } },
      requirements,
    ),
    (error) => assertAuthorityError(error, "CANOPYPROOF_MOBILE_SYNC_DEVICE_INACTIVE", 403),
  );
  assert.throws(
    () => assertCanopyProofMobileEvidenceBindingAuthority(
      { ...snapshot, actor: { ...snapshot.actor, role: "auditor" } },
      requirements,
    ),
    (error) => assertAuthorityError(error, "CANOPYPROOF_MOBILE_SYNC_AUTHORITY_MISMATCH", 403),
  );
});

test("mobile sync batch and recovery reject cross-tenant projects, missing registrations, and absent batches", async () => {
  const fixture = createAuthorityFixture();
  const { vault } = createVault();
  const queued = await vault.queueCapture(capture);
  const request = await buildMobileEvidenceBindingRequest(
    globalThis.crypto,
    queued,
    fixture.prerequisites(),
  );
  const result = await fixture.service.bindDraft(request, actor, queued.idempotencyKey);
  const bound = await vault.bindServerAuthority(queued.id, result.binding);
  const batch = await buildMobileEvidenceBatchRequest(globalThis.crypto, bound, fixture.prerequisites());

  const crossTenant = sourceWith(fixture.source, {
    async getProject() {
      return { ...projectProfile(), organizationId: "other_organization" };
    },
  });
  const crossTenantService = new CanopyProofMobileEvidenceSyncAuthorityService(
    crossTenant,
    fixture.repository,
    () => fixedNow,
  );
  await assert.rejects(
    crossTenantService.commitBatch(batch, actor, "cp_mobile_sync_cross_tenant_batch"),
    (error) => assertAuthorityError(error, "CANOPYPROOF_MOBILE_SYNC_AUTHORITY_MISMATCH", 403),
  );
  await assert.rejects(
    crossTenantService.recoverBatch({
      schemaVersion: "canopyproof.mobile-evidence-recovery-request/v1",
      clientBatchId: batch.clientBatchId,
      projectId,
      deviceAttestationId: fixture.device.id,
    }, actor),
    (error) => assertAuthorityError(error, "CANOPYPROOF_MOBILE_SYNC_AUTHORITY_MISMATCH", 403),
  );

  const missingRegistration = sourceWith(fixture.source, {
    async getEvidence() {
      return undefined as never;
    },
  });
  await assert.rejects(
    new CanopyProofMobileEvidenceSyncAuthorityService(
      missingRegistration,
      fixture.repository,
      () => fixedNow,
    ).commitBatch(batch, actor, "cp_mobile_sync_missing_registration"),
    (error) => assertAuthorityError(error, "CANOPYPROOF_MOBILE_SYNC_AUTHORITY_MISMATCH", 403),
  );
  await assert.rejects(
    fixture.service.recoverBatch({
      schemaVersion: "canopyproof.mobile-evidence-recovery-request/v1",
      clientBatchId: `cp_mobile_evidence_batch_${"f".repeat(32)}`,
      projectId,
      deviceAttestationId: fixture.device.id,
    }, actor),
    (error) => assertAuthorityError(error, "CANOPYPROOF_MOBILE_SYNC_BATCH_NOT_FOUND", 404),
  );
});

test("mobile sync evidence mapping covers water, soil, and absent EXIF without retaining raw notes", async () => {
  for (const [evidenceType, index] of [["water", 1], ["soil", 2]] as const) {
    const fixture = createAuthorityFixture();
    const { vault } = createVault();
    const queued = await vault.queueCapture({
      ...capture,
      evidenceType,
      projectId,
      exifHash: null,
      notes: `private mapping note ${index}`,
    });
    const request = await buildMobileEvidenceBindingRequest(
      globalThis.crypto,
      queued,
      fixture.prerequisites(),
    );
    const result = await fixture.service.bindDraft(
      request,
      actor,
      queued.idempotencyKey,
    );
    const evidence = fixture.source.evidence.getEvidence(result.binding.evidenceId);
    assert.equal(evidence.evidenceType, evidenceType === "water" ? "water_project" : "soil_regeneration");
    assert.equal(evidence.exif_hash, undefined);
  }
});

async function createBindingRequest(
  fixture: ReturnType<typeof createAuthorityFixture>,
): Promise<Readonly<{
  request: CanopyProofMobileEvidenceBindingRequest;
  idempotencyKey: string;
}>> {
  const { vault } = createVault();
  const queued = await vault.queueCapture(capture);
  return {
    request: await buildMobileEvidenceBindingRequest(globalThis.crypto, queued, fixture.prerequisites()),
    idempotencyKey: queued.idempotencyKey,
  };
}

function sourceWith(
  base: FakeAuthoritySource,
  overrides: Partial<CanopyProofMobileEvidenceSyncAuthoritySource>,
): CanopyProofMobileEvidenceSyncAuthoritySource {
  return Object.assign(
    Object.create(base) as CanopyProofMobileEvidenceSyncAuthoritySource,
    overrides,
  );
}

void CanopyProofMobileEvidenceVaultError;
