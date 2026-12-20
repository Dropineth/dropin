// Offline preparation only. Never accepts private keys, submits orders or talks to Stripe.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { commandSchema, genesis, identifier, scopeSchema } from "../services/api/src/domain/tree-engine/engine.js";
import { requiredReviews, requestSchema, reviewMessage } from "../services/api/src/domain/tree-engine/review.js";

const input = z.strictObject({
  scope: scopeSchema,
  actor: z.strictObject({ id: identifier, role: z.enum(["owner", "admin", "community", "verifier", "researcher"]) }),
  action: commandSchema,
  unitId: z.uuidv4().lowercase().optional(),
  previousRoot: z.string().regex(/^[a-f0-9]{64}$/).optional(),
});

try {
  const { scope, actor, action, unitId, previousRoot } = input.parse(JSON.parse(readFileSync(0, "utf8")));
  if (action.type === "register" ? previousRoot && previousRoot !== genesis : !unitId || !previousRoot) {
    throw new Error("unit or head missing");
  }
  const command = requestSchema.parse({
    unitId: unitId ?? randomUUID(), requestId: randomUUID(), action, previousRoot: previousRoot ?? genesis,
    validUntil: new Date(Date.now() + 3600_000).toISOString(), signatures: [],
  });
  const reviews = requiredReviews(action).map(purpose => ({
    purpose, messageBase64: reviewMessage(scope, actor, command, purpose).toString("base64"),
  }));
  process.stdout.write(JSON.stringify({ command, reviews }) + "\n");
} catch (error) {
  const paths = error instanceof z.ZodError ? error.issues.map(issue => issue.path.join(".")).join(", ") : "input";
  console.error("Invalid command preparation fields", paths);
  process.exitCode = 1;
}
