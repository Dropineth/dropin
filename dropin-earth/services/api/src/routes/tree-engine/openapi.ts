import { z } from "zod";
import { checkoutInput, genesis, receiptInput } from "../../domain/tree-engine/engine.js";
import { requestSchema } from "../../domain/tree-engine/review.js";

const content = (schema: z.ZodType) => ({ "application/json": { schema: z.toJSONSchema(schema) } });
const actor = [{ access: [] }];
const errors = { default: { description: "Request rejected or authority unavailable. Retry only the same intent." } };
const receipt = z.strictObject({
  unitId: z.uuidv4(), mode: checkoutInput.shape.mode,
  stage: z.enum(["reserved", "expired", "paid", "ordered", "planted", "verified", "held", "closed"]),
  updatedAt: z.iso.datetime(),
});

export function openTreeApi() {
  return {
    openapi: "3.1.0", info: { title: "DROPIN Open Tree API", version: "1.0.0" },
    servers: [{ url: "." }],
    components: { securitySchemes: {
      access: { type: "apiKey", in: "header", name: "cf-access-jwt-assertion" },
      webhook: { type: "apiKey", in: "header", name: "stripe-signature" },
    } },
    paths: {
      "/status": { get: { summary: "Check checkout and remaining backed inventory", responses: { ...errors,
        200: { description: "Pilot availability", content: content(z.strictObject({
          checkoutEnabled: z.boolean(), availableUnits: z.int().nonnegative(),
        })) } } } },
      "/checkout": { post: { summary: "Reserve one unit for US$1. Reuse the private receipt key on retries.",
        requestBody: { required: true, content: content(checkoutInput) },
        responses: { ...errors, 200: { description: "Hosted payment page", content: content(z.strictObject({
          checkoutUrl: z.url(), unitId: z.uuidv4(),
        })) } } } },
      "/receipt": { post: { summary: "Look up a private read-only receipt",
        requestBody: { required: true, content: content(receiptInput) },
        responses: { ...errors, 200: { description: "Current effective stage", content: content(receipt) } } } },
      "/stripe": { post: { summary: "Receive original provider event bytes", security: [{ webhook: [] }],
        responses: { ...errors, 200: { description: "Recorded or out of scope" } } } },
      "/commands": { post: { summary: "Apply an independently reviewed command", security: actor,
        description: "Registration previousRoot is " + genesis,
        requestBody: { required: true, content: content(requestSchema) },
        responses: { ...errors, 200: { description: "Committed head or exact replay" } } } },
      "/units/{id}/audit": { get: { summary: "Read a scoped event chain and current economics", security: actor,
        parameters: [{ in: "path", name: "id", required: true, schema: { type: "string", format: "uuid" } }],
        responses: { ...errors, 200: { description: "Restricted audit export" } } } },
      "/agent": { get: { summary: "Read project-level operational recommendations", security: actor,
        responses: { ...errors, 200: { description: "Read-only aggregate snapshot" } } } },
    },
  };
}
