import { treeRuntime } from "../services/api/src/domain/tree-engine/runtime.js";
import { getPrisma } from "../services/api/src/lib/prisma.js";

async function run() {
  const r = treeRuntime();
  if (!r) throw new Error("configuration required");
  try {
    const report = await r.ledger.cycle(true);
    process.stdout.write(JSON.stringify(report) + "\n");
  } finally {
    await getPrisma().$disconnect();
  }
}

run().catch(() => {
  console.error("Tree cycle unavailable. Check the pilot configuration, database and authority migrations.");
  process.exitCode = 1;
});
