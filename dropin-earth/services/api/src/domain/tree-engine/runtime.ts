import { canopyProofAuthenticationStatus } from "../canopyproof/identity-authentication.js";
import { getPrisma } from "../../lib/prisma.js";
import { identifier, scopeSchema } from "./engine.js";
import { prismaAtomic, TreeLedger } from "./ledger.js";
import { trustedReviewers } from "./review.js";
import { readStripeConfig, readStripeWebhook } from "./stripe.js";

export function treeRuntime(env: NodeJS.ProcessEnv = process.env) {
  if (env.TREE_ENGINE !== "pilot" || env.DROPIN_CANOPYPROOF_MODE !== "production"
    || env.DROPIN_REPOSITORY !== "prisma" || !env.DATABASE_URL?.startsWith("postgres")
    || !canopyProofAuthenticationStatus(env).configured) return;
  const scope = scopeSchema.parse({ organizationId: env.TREE_ORGANIZATION_ID, projectId: env.TREE_PROJECT_ID });
  const keys = trustedReviewers.parse(JSON.parse(env.TREE_REVIEWERS_JSON ?? "{}"));
  const ledger = new TreeLedger(prismaAtomic(getPrisma()), scope, keys, Number(env.TREE_PILOT_CAP));
  const stripe = readStripeConfig(env);
  // Stopping sales must preserve receipt access and incoming dispute reconciliation.
  const checkoutEnabled = Boolean(stripe && env.TREE_CHECKOUT === "approved" &&
    Date.parse(env.TREE_CHECKOUT_UNTIL ?? "") > Date.now() + 3_600_000);
  const agentIds = (env.TREE_AGENT_IDS ?? "").split(",").filter(Boolean).map(id => identifier.parse(id));
  // Incoming signed notices require no outbound payment capability or redirect origin.
  return { ledger, scope, stripe, webhook: readStripeWebhook(env), checkoutEnabled, agentIds };
}
