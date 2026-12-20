import { createPublicKey, verify } from "node:crypto";
import { stableStringify } from "@dropin/crypto";
import { z } from "zod";
import { commandSchema, identifier, requireGate, type Actor, type Command, type Scope } from "./engine.js";

const reviewer = z.enum(["field", "finance", "legal", "registry"]);
const reviewerKey = z.strictObject({
  id: identifier,
  // DER SubjectPublicKeyInfo in base64. Verification keys only.
  publicKey: z.base64().max(256),
});
export const trustedReviewers = z.strictObject({
  finance: reviewerKey, field: reviewerKey, legal: reviewerKey,
  registry: reviewerKey.optional(),
}).superRefine((keys, ctx) => {
  const entries = Object.values(keys).filter(key => key !== undefined);
  for (const column of ["id", "publicKey"] as const) {
    if (new Set(entries.map(key => key[column])).size !== entries.length) {
      ctx.addIssue({ code: "custom", message: "independent reviewers required" });
    }
  }
  for (const { publicKey } of entries) {
    try {
      const key = createPublicKey({ format: "der", type: "spki", key: Buffer.from(publicKey, "base64") });
      if (key.asymmetricKeyType !== "ed25519" || key.export({ type: "spki", format: "der" }).toString("base64") !== publicKey) {
        ctx.addIssue({ code: "custom", message: "expected Ed25519 SPKI" });
      }
    } catch { ctx.addIssue({ code: "custom", message: "invalid reviewer key" }); }
  }
});
export type Reviewers = z.infer<typeof trustedReviewers>;
export const requestSchema = z.strictObject({
  unitId: z.uuidv4().lowercase(), requestId: z.uuidv4().lowercase(), previousRoot: z.string().regex(/^[a-f0-9]{64}$/),
  action: commandSchema, validUntil: z.iso.datetime({ precision: 3 }),
  signatures: z.array(z.strictObject({ purpose: reviewer, signature: z.base64().length(88) })).max(4),
});
export type Request = z.infer<typeof requestSchema>;

export function requiredReviews(command: Command): (keyof Reviewers)[] {
  switch (command.type) {
    case "register": return ["legal", "field", "finance"];
    case "fund": case "order": case "expense": case "releaseUnbound": return ["finance"];
    case "right": return command.kind === "carbon" ? ["legal", "registry"] : ["legal"];
    case "settle": return command.kind === "carbon" ? ["finance", "registry"] : ["finance"];
    case "close": return ["finance", "field"];
    // Planting is an unverified report. Verification already calls the CanopyProof authority.
    case "verify": case "plant": case "freeze": return [];
  }
}

export function reviewMessage(scope: Scope, actor: Actor, request: Request, purpose: keyof Reviewers) {
  const { requestId, unitId, previousRoot, action, validUntil } = request;
  return Buffer.from(stableStringify({
    domain: "DROPIN/REU/review/v1", ...scope, actor, requestId, unitId, previousRoot, action, validUntil, purpose,
  }));
}

export function verifyReviews(keys: Reviewers, scope: Scope, actor: Actor, request: Request, at: string, guardian?: string) {
  const ttl = Date.parse(request.validUntil) - Date.parse(at);
  requireGate(ttl > 0 && ttl <= 86_400_000, "review_expired");
  const required = requiredReviews(request.action);
  requireGate(request.signatures.length === required.length, "missing_reviews");
  for (const purpose of required) {
    const key = keys[purpose];
    const sig = request.signatures.find(s => s.purpose === purpose);
    requireGate(key && sig && key.id !== actor.id && key.id !== guardian && verify(null,
      reviewMessage(scope, actor, request, purpose),
      { format: "der", type: "spki", key: Buffer.from(key.publicKey, "base64") },
      Buffer.from(sig.signature, "base64")), "invalid_review");
  }
}
