import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import test from "node:test";
import { parse } from "yaml";

interface PackageManifest {
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

const ROOT = process.cwd();
const CHILD_IMAGE_PUBLICATION_TESTS = [
  "tests/unit/child-image-publication.test.mjs",
  "tests/unit/child-image-publication-13.test.mjs",
];
const CARE_CONTINUITY_TEST = "integrations/care-continuity-v2/tests/contract.test.mjs";
const COLLABORATION_WORLD_TEST = "integrations/collaboration-world-v1/tests/world.test.mjs";
const PACKAGE_JSON = join(ROOT, "package.json");
const ROOT_WORKFLOW = join(ROOT, "..", ".github", "workflows", "canopyproof-ci.yml");
const CHILD_DO_ROOT = "integrations/cai/cloudflare-synthetic";
const CHILD_DO_WORKFLOW = ".github/workflows/child-do-synthetic.yml";
const CHILD_DO_TESTS = [
  "account.test.ts", "authorization-node.test.mjs", "authorized-account.test.ts",
  "key-encoding.test.ts", "signature-node.test.mjs", "signature.test.ts",
].map((file) => `${CHILD_DO_ROOT}/test/${file}`);
const CHILD_DO_INPUTS = [
  `dropin-earth/${CHILD_DO_ROOT}/**`, CHILD_DO_WORKFLOW,
  "dropin-earth/tests/unit/canopyproof-test-suite-contract.test.ts",
  "dropin-earth/services/api/src/domain/child-stewardship/signature.ts",
  "dropin-earth/contracts/ahin-signer-profile/v1/fixtures.json",
];
interface ChildDoWorkflow {
  on: { pull_request: { paths: string[] }; push: { branches: string[]; paths: string[] }; workflow_dispatch: unknown };
  permissions: { contents: string };
  jobs: Record<string, {
    if?: unknown; "continue-on-error"?: unknown;
    defaults: { run: { "working-directory": string } };
    steps: Array<{ uses?: string; run?: string; if?: unknown; "continue-on-error"?: unknown; with?: Record<string, unknown> }>;
  }>;
}
function validateChildDoOwner(files: string[], manifest: PackageManifest, vitest: string, workflow: ChildDoWorkflow): void {
  assert.deepEqual(files, CHILD_DO_TESTS, "isolated test inventory drifted; declare every file and its runner");
  assert.equal(requireScript(manifest, "test"), "npm run test:node && vitest run");
  assert.equal(requireScript(manifest, "test:node"), "node --experimental-strip-types --test test/*-node.test.mjs");
  assert.match(vitest, /include:\s*\[\s*['"]test\/\*\*\/\*\.test\.ts['"]\s*\]/);
  assert.equal(files.filter((path) => path.endsWith("-node.test.mjs")).length, 2);
  assert.equal(files.filter((path) => path.endsWith(".test.ts")).length, 4);
  assert.deepEqual(Object.keys(workflow.on).sort(), ["pull_request", "push", "workflow_dispatch"]);
  assert.deepEqual(workflow.on.pull_request.paths, CHILD_DO_INPUTS);
  assert.deepEqual(workflow.on.push.branches, ["main"]);
  assert.deepEqual(workflow.on.push.paths, CHILD_DO_INPUTS);
  assert.deepEqual(workflow.permissions, { contents: "read" });
  assert.deepEqual(Object.keys(workflow.jobs), ["synthetic-do"]);
  const job = workflow.jobs["synthetic-do"];
  assert.equal(job.if, undefined, "suite owner cannot be conditionally omitted");
  assert.equal(job["continue-on-error"], undefined, "suite failure cannot be ignored");
  assert.equal(job.defaults.run["working-directory"], `dropin-earth/${CHILD_DO_ROOT}`);
  assert.deepEqual(job.steps.filter((step) => step.run).map((step) => step.run), [
    "npm ci", "npm run types", "npm run typecheck", "npm test", "npx wrangler deploy --dry-run --outdir dist",
  ]);
  for (const step of job.steps) {
    assert.equal(step.if, undefined, "required suite setup or execution cannot be skipped");
    assert.equal(step["continue-on-error"], undefined, "suite step failure cannot be ignored");
  }
  const checkout = job.steps.find((step) => step.uses?.startsWith("actions/checkout@"));
  assert.equal(checkout?.with?.ref, "${{ github.event.pull_request.head.sha || github.sha }}");
  assert.equal(checkout?.with?.["persist-credentials"], false);
}

const SKIPPED_DIRECTORIES = new Set([
  ".git",
  ".next",
  ".open-next",
  ".wrangler",
  "coverage",
  "node_modules",
  "target",
]);

function readManifest(): PackageManifest {
  return JSON.parse(readFileSync(PACKAGE_JSON, "utf8")) as PackageManifest;
}

function requireScript(manifest: PackageManifest, name: string): string {
  const script = manifest.scripts?.[name];
  assert.equal(typeof script, "string", `missing package script: ${name}`);
  assert.notEqual(script.trim(), "", `empty package script: ${name}`);
  return script;
}

function listFiles(directory: string): string[] {
  if (!statSync(directory, { throwIfNoEntry: false })) {
    return [];
  }

  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory() && SKIPPED_DIRECTORIES.has(entry.name)) {
      continue;
    }
    const absolutePath = join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...listFiles(absolutePath));
    } else if (entry.isFile()) {
      files.push(relative(ROOT, absolutePath).split(sep).join("/"));
    }
  }
  return files.sort();
}

function integrationPaths(script: string): string[] {
  return script.match(/tests\/integration\/[A-Za-z0-9._/-]+\.integration\.ts/g) ?? [];
}

test("root unit and workflow-contract tests are owned by npm run test", () => {
  const manifest = readManifest();
  const unitScript = requireScript(manifest, "test");
  const unitFiles = listFiles(join(ROOT, "tests", "unit")).filter((path) =>
    path.endsWith(".test.ts"),
  );
  const workflowContracts = unitFiles.filter((path) =>
    /(workflow|deployment)/i.test(path),
  );

  assert.match(unitScript, /tests\/unit\/\*\.test\.ts/);
  for (const receiptTest of [
    ...CHILD_IMAGE_PUBLICATION_TESTS,
    CARE_CONTINUITY_TEST,
    COLLABORATION_WORLD_TEST,
  ]) {
    assert.ok(existsSync(join(ROOT, receiptTest)), `${receiptTest} must remain present`);
    for (const script of ["test", "test:coverage", "test:coverage:ratchet"]) {
      assert.equal(
        requireScript(manifest, script).split(/\s+/).filter((arg) => arg === receiptTest).length,
        1,
        `${script} must include ${receiptTest} exactly once`,
      );
    }
  }
  assert.equal(
    requireScript(manifest, "test:collaboration-world"),
    `node --test ${COLLABORATION_WORLD_TEST}`,
    "collaboration world suite must run its exact declared file",
  );
  assert.ok(unitFiles.length > 0, "unit test directory must not be empty");
  assert.ok(workflowContracts.length > 0, "workflow contract tests must remain present");
});

test("every integration test is assigned exactly once to PGlite or native PostgreSQL", () => {
  const manifest = readManifest();
  const pglite = integrationPaths(requireScript(manifest, "db:verify:canopyproof"));
  const native = integrationPaths(requireScript(manifest, "db:verify:canopyproof:native"));
  const assigned = [...pglite, ...native].sort();
  const discovered = listFiles(join(ROOT, "tests", "integration")).filter((path) =>
    path.endsWith(".integration.ts"),
  );

  assert.equal(new Set(assigned).size, assigned.length, "integration test assigned more than once");
  assert.deepEqual(assigned, discovered);
  assert.match(requireScript(manifest, "ci"), /npm run db:verify:canopyproof/);
});

test("child ledger boundary rollback checks run against native PostgreSQL", () => {
  const manifest = readManifest();
  const ledgerBoundaryTest = "tests/integration/child-stewardship-ledger-boundaries.integration.ts";
  const native = integrationPaths(requireScript(manifest, "db:verify:canopyproof:native"));
  const pglite = integrationPaths(requireScript(manifest, "db:verify:canopyproof"));

  assert.ok(native.includes(ledgerBoundaryTest), "ledger rollback checks require native PostgreSQL");
  assert.ok(!pglite.includes(ledgerBoundaryTest), "native role and database checks cannot run in PGlite");
});

test("FiftyOne and Solana workspace-local tests have explicit commands", () => {
  const manifest = readManifest();
  const fiftyOneTests = listFiles(join(ROOT, "integrations", "fiftyone", "tests")).filter(
    (path) => /\/test_[^/]+\.py$/.test(path),
  );
  const solanaTests = listFiles(join(ROOT, "contracts", "solana", "tests")).filter((path) =>
    path.endsWith(".spec.ts"),
  );

  assert.deepEqual(fiftyOneTests, [
    "integrations/fiftyone/tests/test_canopyproof_client.py",
  ]);
  assert.match(requireScript(manifest, "test:fiftyone"), /python3 -m unittest discover/);
  assert.match(requireScript(manifest, "ci"), /npm run test:fiftyone/);

  assert.deepEqual(solanaTests, ["contracts/solana/tests/dropin-anchor.spec.ts"]);
  assert.match(requireScript(manifest, "anchor:test"), /anchor test/);
});

test("browser tests have an explicit runner and CanopyProof CI preserves every gate owner", () => {
  const manifest = readManifest();
  const workflow = readFileSync(ROOT_WORKFLOW, "utf8");
  const browserTests = listFiles(join(ROOT, "tests", "browser")).filter(
    (path) => path.endsWith(".spec.ts"),
  );

  assert.deepEqual(browserTests, [
    "tests/browser/canopyproof-global-impact-webgl.spec.ts",
    "tests/browser/child-stewardship-collector-privacy.spec.ts",
    "tests/browser/child-stewardship-next-privacy.spec.ts",
    "tests/browser/child-stewardship.spec.ts",
    "tests/browser/lifepp-consultation.spec.ts",
    "tests/browser/lifepp-floorplan.spec.ts",
    "tests/browser/lifepp-scene-viewer.spec.ts",
    "tests/browser/lifepp.spec.ts",
    "tests/browser/maplibre-remediation.spec.ts",
    "tests/browser/tree-engine.spec.ts",
  ]);
  const treeWorkflow = readFileSync(join(ROOT, "..", ".github/workflows/tree-engine.yml"), "utf8");
  assert.equal(requireScript(manifest, "test:tree:browser"), "node --test --import tsx tests/browser/tree-engine.spec.ts");
  assert.match(treeWorkflow, /npm run test:tree:browser/);
  assert.match(treeWorkflow, /run: npm run test:tree$/m);
  assert.match(
    requireScript(manifest, "test:webgl:browser"),
    /canopyproof-global-impact-webgl\.spec\.ts/,
  );
  assert.match(requireScript(manifest, "test:child-stewardship:browser"), /child-stewardship-browser-matrix\.mjs/);
  assert.match(workflow, /npm run test:child-stewardship:browser/);
  const childBrowserRunner = readFileSync(join(ROOT, "scripts/child-stewardship-browser-matrix.mjs"), "utf8");
  assert.match(childBrowserRunner, /tests\/browser\/child-stewardship\.spec\.ts/);
  assert.match(childBrowserRunner, /tests\/browser\/child-stewardship-collector-privacy\.spec\.ts/);
  const workerdRunner = readFileSync(join(ROOT, "scripts/lifepp-validation-run.mjs"), "utf8");
  assert.match(workerdRunner, /tests\/browser\/child-stewardship-next-privacy\.spec\.ts/);
  assert.match(workerdRunner, /CHILD_NEXT_PRIVACY_REQUIRE_GUARD: '1'/);
  for (const engine of ["chromium", "firefox", "webkit"]) assert.ok(childBrowserRunner.includes(`"${engine}"`));
  assert.match(workflow, /npm run ci/);
  assert.match(workflow, /npm run db:verify:canopyproof:native/);
  assert.match(workflow, /CANOPYPROOF_NATIVE_POSTGRES_CONTAINER: \$\{\{ job\.services\.postgres\.id \}\}/);
  assert.match(workflow, /npm run test:coverage:ratchet/);
  assert.match(workflow, /npm run coverage:critical/);
  assert.match(workflow, /npm run test:webgl:browser/);
  const lifeWorkflow = readFileSync(join(ROOT, "..", ".github/workflows/lifepp-web.yml"), "utf8");
  assert.match(lifeWorkflow, /npm --workspace apps\/web run test:lifepp:browser/);
  assert.match(lifeWorkflow, /lifepp-scene-viewer\.spec\.ts/);
  assert.match(lifeWorkflow, /lifepp-consultation\.spec\.ts/);
  assert.match(lifeWorkflow, /lifepp-floorplan\.spec\.ts/);
  const lifeBrowserRunner = readFileSync(join(ROOT, "scripts/lifepp-browser-check.mjs"), "utf8");
  assert.match(lifeBrowserRunner, /tests\/browser\/lifepp\.spec\.ts/);
  assert.match(lifeBrowserRunner, /for \(const spec of \['tests\/browser\/lifepp\.spec\.ts', 'tests\/browser\/maplibre-remediation\.spec\.ts'\]\)/);
  assert.match(lifeBrowserRunner, /spawn\(process\.execPath,\['--import','tsx',spec\],\{env,stdio:'inherit'\}\)/);
  assert.match(lifeBrowserRunner, /if\(code!==0\)process\.exitCode=code/);
});

test("every first-party file dependency resolves from its declaring manifest", () => {
  const manifestPaths = [
    "package.json",
    ...["apps", "packages", "services"]
      .flatMap((directory) => listFiles(join(ROOT, directory)))
      .filter((path) => path.endsWith("/package.json")),
  ];
  const dependencyFields = [
    "dependencies",
    "devDependencies",
    "optionalDependencies",
    "peerDependencies",
  ] as const;

  for (const manifestPath of manifestPaths) {
    const absoluteManifestPath = join(ROOT, manifestPath);
    const manifest = JSON.parse(
      readFileSync(absoluteManifestPath, "utf8"),
    ) as PackageManifest;

    for (const field of dependencyFields) {
      for (const [name, specifier] of Object.entries(manifest[field] ?? {})) {
        if (!specifier.startsWith("file:")) continue;
        const target = resolve(dirname(absoluteManifestPath), specifier.slice("file:".length));
        assert.equal(
          existsSync(target),
          true,
          `${manifestPath} declares missing local dependency ${name}: ${specifier}`,
        );
      }
    }
  }
});

function childDoOwnerInputs() {
  const files = listFiles(join(ROOT, CHILD_DO_ROOT, "test")).filter((path) => /\.test\.(ts|mjs)$/.test(path));
  const manifest = JSON.parse(readFileSync(join(ROOT, CHILD_DO_ROOT, "package.json"), "utf8")) as PackageManifest;
  const vitest = readFileSync(join(ROOT, CHILD_DO_ROOT, "vitest.config.ts"), "utf8");
  const workflow = parse(readFileSync(join(ROOT, "..", CHILD_DO_WORKFLOW), "utf8")) as ChildDoWorkflow;
  return { files, manifest, vitest, workflow };
}

test("isolated Cloudflare Node/workerd suites have exact files, runners and exact-head CI ownership", () => {
  const { files, manifest, vitest, workflow } = childDoOwnerInputs();
  validateChildDoOwner(files, manifest, vitest, workflow);
});

test("isolated suite contract rejects orphaned files, omitted runners and skipped or non-exact CI", () => {
  const valid = childDoOwnerInputs();
  const reject = (mutate: (v: ReturnType<typeof childDoOwnerInputs>) => void) => {
    const value = structuredClone(valid); mutate(value);
    assert.throws(() => validateChildDoOwner(value.files, value.manifest, value.vitest, value.workflow));
  };
  reject((v) => { v.files.push(`${CHILD_DO_ROOT}/test/orphan.test.ts`); });
  reject((v) => { v.files.pop(); });
  reject((v) => { v.manifest.scripts!.test = "vitest run"; });
  reject((v) => { v.manifest.scripts!["test:node"] = "node --test test/signature-node.test.mjs"; });
  reject((v) => { v.vitest = v.vitest.replace("test/**/*.test.ts", "test/signature.test.ts"); });
  reject((v) => { v.workflow.on.pull_request.paths.pop(); });
  reject((v) => { v.workflow.on.push.branches = ["feature"]; });
  reject((v) => { v.workflow.jobs["synthetic-do"].if = "false"; });
  reject((v) => { v.workflow.jobs["synthetic-do"]["continue-on-error"] = true; });
  reject((v) => { v.workflow.jobs["synthetic-do"].steps.find((step) => step.run === "npm test")!.if = "false"; });
  reject((v) => { v.workflow.jobs["synthetic-do"].steps.find((step) => step.run === "npm test")!.run = "npm test || true"; });
  reject((v) => { v.workflow.jobs["synthetic-do"].steps[0].with!.ref = "main"; });
});

test("no first-party test file is outside a declared suite family", () => {
  const candidates = ["apps", "contracts", "integrations", "packages", "services", "tests"]
    .flatMap((directory) => listFiles(join(ROOT, directory)))
    .filter((path) =>
      /(^|\/)(test_[^/]+\.py|[^/]+\.(test|spec)\.(cjs|js|mjs|ts|tsx)|[^/]+\.integration\.ts)$/.test(
        path,
      ),
    );
  const classified = candidates.filter(
    (path) =>
      /^tests\/unit\/[^/]+\.test\.ts$/.test(path) ||
      /^tests\/integration\/[^/]+\.integration\.ts$/.test(path) ||
      /^tests\/browser\/[^/]+\.spec\.ts$/.test(path) ||
      path === "integrations/fiftyone/tests/test_canopyproof_client.py" ||
      path === "contracts/solana/tests/dropin-anchor.spec.ts" ||
      CHILD_IMAGE_PUBLICATION_TESTS.includes(path) ||
      path === CARE_CONTINUITY_TEST ||
      path === COLLABORATION_WORLD_TEST ||
      CHILD_DO_TESTS.includes(path),
  );

  assert.deepEqual(classified, candidates);
});
