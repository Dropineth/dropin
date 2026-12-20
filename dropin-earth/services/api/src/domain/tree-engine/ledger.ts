import { randomUUID } from "node:crypto";
import { hashJson } from "@dropin/crypto";
import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { checkEvidence, checkHorizon, checkPlantingWindow, checkProject, type Query } from "./authority.js";
import { evaluateCycle, type CycleRow } from "./cycle.js";
import {
  actionSchema, checkoutInput, claims, economics, genesis, requireGate, transition,
  type Action, type Actor, type Scope, type Unit,
} from "./engine.js";
import { requestSchema, verifyReviews, type Request, type Reviewers } from "./review.js";
import type { StripeNotice } from "./stripe.js";

export type Atomic = <T>(operation: (query: Query) => Promise<T>) => Promise<T>;
export function prismaAtomic(client: PrismaClient): Atomic {
  return operation => client.$transaction(async tx => {
    // Only static SQL from this module and authority.ts. All input is bound separately.
    const query: Query = (sql, params) => tx.$queryRawUnsafe(sql, ...params);
    return operation(query);
  }, { isolationLevel: "Serializable", timeout: 15_000 });
}
type Payload = { actor: Actor; at: string; action: Action;
  review?: Pick<Request, "validUntil" | "signatures"> & { keys: Reviewers } };
type Entry = { unit_id: string; revision: number; previous_root: string; request_id: string; event_root: string; payload: Payload };
type Stream = { unit?: Unit; head: string; revision: number; events: Entry[] };
type Policy = { project: typeof checkProject; window?: typeof checkPlantingWindow; horizon?: typeof checkHorizon; evidence: typeof checkEvidence };
const authorities = { project: checkProject, window: checkPlantingWindow, horizon: checkHorizon, evidence: checkEvidence };
const checkout = { id: "tree-checkout", role: "checkout" } as const;
const stripe = { id: "stripe-webhook", role: "stripe" } as const;

function eventRoot(scope: Scope, e: Omit<Entry, "event_root">) {
  return hashJson({ domain: "DROPIN/REU/event/v1", ...scope, ...e });
}

export function replay(scope: Scope, unitId: string, events: Entry[]): Stream {
  let head = genesis;
  let unit: Unit | undefined;
  let revision = 0;
  for (const event of events) {
    const { event_root, ...record } = event;
    requireGate(record.unit_id === unitId && record.revision === ++revision && record.previous_root === head
      && eventRoot(scope, record) === event_root, "broken_audit_chain");
    const { actor, at, action, review } = record.payload;
    if (actor.role !== "stripe" && actor.role !== "checkout") {
      requireGate(review, "missing_authority");
      const request = requestSchema.parse({ unitId, previousRoot: head, requestId: record.request_id, action,
        validUntil: review.validUntil, signatures: review.signatures });
      verifyReviews(review.keys, scope, actor, request, at, unit?.registration.guardianId
        ?? (action.type === "register" ? action.guardianId : undefined));
    }
    unit = transition(unitId, unit, actionSchema.parse(action), actor, at);
    head = event_root;
  }
  return { ...(unit ? { unit } : {}), head, revision, events };
}

// One explicitly bounded pilot project per service instance. Shared claims span all projects.
export class TreeLedger {
  constructor(private atomic: Atomic, private scope: Scope, private keys: Reviewers,
    private limit: number, private policy: Policy = authorities) {
    requireGate(Number.isInteger(limit) && limit > 0 && limit <= 100, "invalid_pilot_limit");
  }

  private run<T>(actor: string, work: (q: Query, at: string) => Promise<T>) {
    return this.atomic(async q => {
      const rows = await q<{ now_ms: string }>(`SELECT set_config('app.organization_id', $1, true),
          set_config('tree.project_id', $2, true), set_config('app.actor_id', $3, true),
          floor(extract(epoch FROM transaction_timestamp()) * 1000)::text AS now_ms`,
      [this.scope.organizationId, this.scope.projectId, actor]);
      return work(q, new Date(Number(rows[0]?.now_ms)).toISOString());
    });
  }

  private project(q: Query, planting = false) {
    const check = planting ? this.policy.window ?? this.policy.project : this.policy.project;
    return check(q, this.scope.organizationId, this.scope.projectId);
  }

  private async horizon(q: Query, unit: Unit, registering = false) {
    return this.policy.horizon
      ? this.policy.horizon(q, this.scope.organizationId, this.scope.projectId, unit.registration.monitorUntil, registering, unit.registration.guardianId)
      : this.project(q);
  }

  private async current(q: Query, unit: Unit) {
    if (unit.stage !== "verified" && unit.stage !== "closed") return this.project(q);
    return this.policy.evidence(q, this.scope.organizationId, this.scope.projectId, unit.evidenceRoot!, {
      contributorId: unit.registration.guardianId, gpsHash: unit.registration.gpsHash, orderedAt: unit.orderedAt!,
    });
  }

  private async stream(q: Query, unitId: string) {
    return replay(this.scope, unitId, await q<Entry>(`SELECT unit_id::text, revision, previous_root,
      request_id, event_root, payload FROM tree.events WHERE organization_id=$1 AND project_id=$2
      AND unit_id=$3::uuid ORDER BY revision`, [this.scope.organizationId, this.scope.projectId, unitId]));
  }

  private async units(q: Query) {
    const ids = await q<{ id: string }>(`SELECT unit_id::text AS id FROM tree.events
      WHERE organization_id=$1 AND project_id=$2 AND revision=1 ORDER BY unit_id`,
    [this.scope.organizationId, this.scope.projectId]);
    const units: Stream[] = [];
    for (const { id } of ids) units.push(await this.stream(q, id));
    return units;
  }

  private async append(q: Query, stream: Stream, unitId: string, requestId: string, payload: Payload) {
    const { actor, action, at } = payload;
    const unit = transition(unitId, stream.unit, actionSchema.parse(action), actor, at);
    const record = { unit_id: unitId, revision: stream.revision + 1, previous_root: stream.head,
      request_id: requestId, payload };
    const head = eventRoot(this.scope, record);
    const params = [this.scope.organizationId, this.scope.projectId];
    await q(`INSERT INTO tree.events (organization_id,project_id,unit_id,revision,previous_root,request_id,event_root,payload)
      VALUES ($1,$2,$3::uuid,$4::integer,$5,$6,$7,$8::jsonb) RETURNING event_root`,
    [...params, unitId, record.revision, stream.head, requestId, head, JSON.stringify(payload)]);
    for (const key of claims(action)) {
      await q(`INSERT INTO tree.claims(organization_id,project_id,event_root,commitment)
        VALUES ($1,$2,$3,$4) RETURNING 1 AS inserted`, [...params, head, hashJson({ key })]);
    }
    return { head, stage: unit.stage, unitId };
  }

  execute(actor: Actor, input: unknown) {
    const request = requestSchema.parse(input);
    const { unitId, action, requestId, previousRoot, validUntil, signatures } = request;
    return this.run(actor.id, async (q, at) => {
      const stream = await this.stream(q, unitId);
      const existing = stream.events.find(e => e.request_id === requestId);
      if (existing) {
        requireGate(existing.previous_root === previousRoot && hashJson(existing.payload.actor) === hashJson(actor)
          && hashJson(existing.payload.action) === hashJson(action) && existing.payload.review?.validUntil === validUntil
          && hashJson(existing.payload.review.signatures) === hashJson(signatures), "conflicting_retry");
        return { head: existing.event_root, unitId, replayed: true };
      }
      requireGate(stream.head === previousRoot, "stale_head");
      verifyReviews(this.keys, this.scope, actor, request, at, stream.unit?.registration.guardianId
        ?? (action.type === "register" ? action.guardianId : undefined));
      const next = transition(unitId, stream.unit, action, actor, at);
      if (action.type === "order") requireGate(await this.project(q, true), "planting_window_closed");
      else if (action.type !== "freeze" && action.type !== "releaseUnbound") {
        requireGate(await this.current(q, next), "authority_unavailable");
      }
      if (action.type === "register" || action.type === "fund" || action.type === "order") {
        requireGate(await this.horizon(q, next, action.type === "register"), "authority_horizon");
      }
      if (action.type === "fund" && action.source === "regeneration") {
        // One source may back one successor. Require an independently cleared
        // escrow deposit and preserve the full original capital, even after close.
        const source = await this.stream(q, action.sourceUnitId);
        requireGate(source.unit?.stage === "closed" && source.head === action.sourceHead
          && await this.current(q, source.unit), "regeneration_source_unavailable");
        const { investedCents, netCents } = economics(source.unit);
        requireGate(netCents - investedCents >= action.clearedUsdCents, "insufficient_surplus");
      }
      if (action.type === "register") {
        const [capacity] = await q<{ total: number; target: number }>(`SELECT
          (SELECT count(*)::int FROM tree.events WHERE organization_id=$1 AND project_id=$2 AND revision=1) AS total,
          LEAST(target_tree_count,100)::int AS target FROM projects.projects WHERE organization_id=$1 AND id=$2`,
        [this.scope.organizationId, this.scope.projectId]);
        requireGate(capacity && capacity.total < Math.min(this.limit, capacity.target), "capacity_reached");
      }
      return this.append(q, stream, unitId, requestId, { actor, action, at, review: { validUntil, signatures, keys: this.keys } });
    });
  }

  private eligible(stream: Stream, at: string) {
    return stream.unit && ["ready", "expired"].includes(stream.unit.stage)
      && Date.parse(stream.unit.registration.monitorUntil) > Date.parse(at) + 3_600_000;
  }

  availability() {
    return this.run(checkout.id, async (q, at) => {
      if (!await this.project(q, true)) return { checkoutEnabled: false, availableUnits: 0 };
      let availableUnits = 0;
      for (const s of await this.units(q)) {
        if (s.unit && this.eligible(s, at) && await this.horizon(q, s.unit)) availableUnits++;
      }
      return { checkoutEnabled: true, availableUnits };
    });
  }

  private async lookup(q: Query, receiptHash: string) {
    const [row] = await q<{ unit_id: string; payload: Payload }>(`SELECT unit_id::text, payload FROM tree.events
      WHERE organization_id=$1 AND project_id=$2 AND payload #>> '{action,receiptHash}' = $3`,
    [this.scope.organizationId, this.scope.projectId, receiptHash]);
    if (!row) return undefined;
    const stream = await this.stream(q, row.unit_id);
    const reservation = row.payload.action;
    requireGate(stream.unit && reservation.type === "reserve", "receipt_missing");
    return { stream, unit: stream.unit, reservation };
  }

  reserve(input: z.infer<typeof checkoutInput>) {
    const { receiptKey, mode, channel } = checkoutInput.parse(input);
    const receiptHash = hashJson({ receiptKey });
    return this.run(checkout.id, async (q, at) => {
      requireGate(await this.project(q, true), "project_unavailable");
      const prior = await this.lookup(q, receiptHash);
      if (prior) {
        const { unit, reservation } = prior;
        requireGate(unit.stage === "reserved" && reservation.reservationId === unit.reservation?.reservationId
          && reservation.mode === mode && reservation.channel === channel && reservation.expiresAt * 1000 > Date.parse(at),
        "reservation_unavailable");
        requireGate(await this.horizon(q, unit), "authority_horizon");
        return { unitId: unit.unitId, reservationId: reservation.reservationId, expiresAt: reservation.expiresAt };
      }
      let stream: Stream | undefined;
      for (const candidate of await this.units(q)) {
        if (candidate.unit && this.eligible(candidate, at) && await this.horizon(q, candidate.unit)) {
          stream = candidate;
          break;
        }
      }
      requireGate(stream?.unit, "no_available_unit");
      const reservationId = randomUUID();
      const expiresAt = Math.floor(Date.parse(at) / 1000) + 3600;
      const unitId = stream.unit.unitId;
      await this.append(q, stream, unitId, "reserve/" + reservationId, { actor: checkout, at,
        action: { type: "reserve", reservationId, receiptHash, mode, channel, expiresAt } });
      return { unitId, reservationId, expiresAt };
    });
  }

  bindSession(unitId: string, reservationId: string, sessionId: string) {
    return this.run(checkout.id, async (q, at) => {
      const s = await this.stream(q, unitId);
      requireGate(s.unit?.stage === "reserved" && s.unit.reservation?.reservationId === reservationId
        && s.unit.reservation.expiresAt * 1000 > Date.parse(at) && await this.project(q, true), "reservation_unavailable");
      requireGate(await this.horizon(q, s.unit), "authority_horizon");
      if (s.unit.sessionId === sessionId) return;
      await this.append(q, s, unitId, "bind/" + reservationId, { actor: checkout, at,
        action: { type: "session", reservationId, sessionId } });
    });
  }

  notice(input: StripeNotice) {
    const action = actionSchema.parse(input);
    requireGate(action.type === "paid" || action.type === "expired" || action.type === "hold", "invalid_notice");
    return this.run(stripe.id, async (q, at) => {
      let unitId: string;
      if (action.type === "hold") {
        const params = [this.scope.organizationId, this.scope.projectId, action.eventId, action.paymentId];
        await q(`INSERT INTO tree.holds(organization_id,project_id,event_id,payment_id)
          VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING event_id`, params);
        const matches = await q(`SELECT event_id FROM tree.holds WHERE organization_id=$1 AND project_id=$2
          AND event_id=$3 AND payment_id=$4`, params);
        requireGate(matches.length === 1, "conflicting_notice");
        const [paid] = await q<{ id: string }>(`SELECT unit_id::text AS id FROM tree.events
          WHERE organization_id=$1 AND project_id=$2 AND payload #>> '{action,type}'='paid'
          AND payload #>> '{action,paymentId}'=$3`, [this.scope.organizationId, this.scope.projectId, action.paymentId]);
        if (!paid) return;
        unitId = paid.id;
      } else unitId = action.unitId;
      let s = await this.stream(q, unitId);
      const id = "stripe/" + action.eventId;
      const existing = s.events.find(e => e.request_id === id);
      if (existing) {
        requireGate(hashJson(existing.payload.action) === hashJson(action), "conflicting_notice");
        return;
      }
      // If the checkout response was lost, a verified provider event can
      // recover the exact outstanding reservation even after the browser timed out.
      if (action.type !== "hold" && s.unit && !s.unit.sessionId
        && s.unit.reservation?.reservationId === action.reservationId) {
        await this.append(q, s, unitId, "bind/" + action.reservationId, { actor: stripe, at,
          action: { type: "session", reservationId: action.reservationId, sessionId: action.sessionId } });
        s = await this.stream(q, unitId);
      }
      // Financial notices are recorded even if field authority has since expired.
      await this.append(q, s, unitId, id, { actor: stripe, at, action });
      if (action.type === "paid") {
        const pending = await q<{ event_id: string }>(`SELECT event_id FROM tree.holds
          WHERE organization_id=$1 AND project_id=$2 AND payment_id=$3 ORDER BY event_id`,
        [this.scope.organizationId, this.scope.projectId, action.paymentId]);
        for (const { event_id } of pending) {
          await this.append(q, await this.stream(q, unitId), unitId, "stripe/" + event_id, {
            actor: stripe, at, action: { type: "hold", eventId: event_id, paymentId: action.paymentId },
          });
        }
      }
    });
  }

  receipt(receiptKey: string) {
    return this.run(checkout.id, async (q) => {
      const match = await this.lookup(q, hashJson({ receiptKey }));
      requireGate(match, "receipt_missing");
      const { unit, reservation, stream } = match;
      const expired = stream.events.find(e => (e.payload.action.type === "expired" || e.payload.action.type === "releaseUnbound")
        && e.payload.action.reservationId === reservation.reservationId);
      // Never expose the later buyer of an expired reservation.
      if (expired) return { unitId: unit.unitId, mode: reservation.mode, stage: "expired", updatedAt: expired.payload.at };
      const stage = await this.current(q, unit) ? unit.stage : "held";
      return { unitId: unit.unitId, mode: reservation.mode, stage, updatedAt: unit.updatedAt };
    });
  }

  audit(actorId: string, unitId: string) {
    return this.run(actorId, async q => {
      const s = await this.stream(q, unitId);
      requireGate(s.unit, "unit_missing");
      const unit = await this.current(q, s.unit) ? s.unit : { ...s.unit, stage: "held" as const };
      return { ...this.scope, head: s.head, events: s.events, effectiveStage: unit.stage, economics: economics(unit) };
    });
  }

  cycle(persist = false) {
    return this.run("tree-review", async (q, at) => {
      const rows: CycleRow[] = [];
      for (const { unit, head } of await this.units(q)) {
        requireGate(unit, "unit_missing");
        const stage = await this.current(q, unit) ? unit.stage : "held";
        const { investedCents, realizedCents, netCents } = economics({ ...unit, stage });
        rows.push({ unitId: unit.unitId, stage, head, updatedAt: unit.updatedAt, investedCents, realizedCents, netCents,
          mode: unit.reservation?.mode, channel: unit.reservation?.channel });
      }
      const report = evaluateCycle(rows, at);
      if (!persist) return report;
      const { organizationId, projectId } = this.scope;
      const reportRoot = hashJson({ ...this.scope, report });
      await q(`INSERT INTO tree.cycles(organization_id,project_id,window_start,report,report_root)
        VALUES ($1,$2,$3::timestamptz,$4::jsonb,$5) ON CONFLICT DO NOTHING RETURNING report_root`,
      [organizationId, projectId, report.windowStart, JSON.stringify(report), reportRoot]);
      const [stored] = await q<{ report: typeof report; report_root: string }>(`SELECT report, report_root FROM tree.cycles
        WHERE organization_id=$1 AND project_id=$2 AND window_start=$3::timestamptz`,
      [organizationId, projectId, report.windowStart]);
      requireGate(stored && stored.report_root === hashJson({ ...this.scope, report: stored.report }), "cycle_inconsistent");
      return stored.report;
    });
  }
}
