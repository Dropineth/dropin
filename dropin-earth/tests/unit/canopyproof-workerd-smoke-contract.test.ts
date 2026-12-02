import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  validateWorkerdResponse,
  WORKERD_ROUTE_CHECKS,
} from "../../scripts/canopyproof-local-workerd-smoke.mjs";

test("local workerd smoke owns all public routes and the removed SVG boundary", () => {
  assert.equal(WORKERD_ROUTE_CHECKS.length, 22);
  assert.deepEqual(WORKERD_ROUTE_CHECKS.at(-1), ["/icon.svg", 404]);
  assert.equal(
    WORKERD_ROUTE_CHECKS.some(
      ([path, status]) => path === "/dashboard/global" && status === 200,
    ),
    true,
  );
  assert.equal(
    WORKERD_ROUTE_CHECKS.some(
      ([path, status]) => path === "/apple-touch-icon.jpg" && status === 200,
    ),
    true,
  );
});

test("Earth workerd smoke requires the localized grid, not a generic success page", async () => {
  await assert.rejects(validateWorkerdResponse("/zh/earth", new Response('<html lang="en"><section id="grid"></section></html>')), /expected marker/);
  await assert.rejects(validateWorkerdResponse("/zh/earth", new Response('<html lang="zh-CN"><main>OK</main></html>')), /expected marker/);
  await validateWorkerdResponse("/zh/earth", new Response('<html lang="zh-CN"><section id="grid"></section></html>'));
});

test("stewardship smoke rejects a generic success page or missing synthetic disclosure", async () => {
  await assert.rejects(validateWorkerdResponse("/stewardship", new Response("<main>OK</main>")), /synthetic scope/);
  await assert.rejects(validateWorkerdResponse("/stewardship", new Response("学习演示 · 使用虚构示例")), /noindex/);
  await validateWorkerdResponse("/stewardship", new Response('<meta name="robots" content="noindex, nofollow"><main>学习演示 · 使用虚构示例</main>'));
});

test("local workerd response validator rejects missing branding and raw coordinates", async () => {
  await assert.rejects(
    () =>
      validateWorkerdResponse(
        "/",
        new Response("<main>generic page</main>", {
          headers: { "content-type": "text/html" },
          status: 200,
        }),
      ),
    /does not contain CanopyProof HTML/u,
  );
  await assert.rejects(
    () =>
      validateWorkerdResponse(
        "/",
        new Response("<main>CanopyProof 14.7167</main>", {
          headers: { "content-type": "text/html" },
          status: 200,
        }),
      ),
    /disclosed a raw coordinate/u,
  );
});

test("Trust Gate runs workerd only after OpenNext artifact verification", () => {
  const workflow = readFileSync(
    join(process.cwd(), "..", ".github", "workflows", "canopyproof-ci.yml"),
    "utf8",
  );
  const artifactIndex = workflow.indexOf(
    "- name: Verify OpenNext artifact shape",
  );
  const workerdIndex = workflow.indexOf(
    "- name: Run local OpenNext workerd route smoke",
  );

  assert.ok(artifactIndex >= 0);
  assert.ok(workerdIndex > artifactIndex);
  assert.match(workflow, /npm run test:workerd/u);
  assert.match(
    workflow,
    /path: dropin-earth\/\$\{\{ env\.LIFEPP_VALIDATION_OUTPUT_DIR \}\}\/artifacts\//u,
  );
});

test("preview metadata fails closed while production sitemap assertions remain enforced", async () => {
  await validateWorkerdResponse("/sitemap.xml", new Response('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"/>', {headers:{"x-robots-tag":"noindex, nofollow"}}), {preview:true});
  await validateWorkerdResponse("/robots.txt", new Response('User-agent: *\nDisallow: /\n', {headers:{"x-robots-tag":"noindex, nofollow"}}), {preview:true});
  await assert.rejects(validateWorkerdResponse("/sitemap.xml", new Response('<urlset/>')));
  await assert.rejects(validateWorkerdResponse("/sitemap.xml", new Response('<urlset/>'), {preview:true}));
  await assert.rejects(validateWorkerdResponse("/sitemap.xml", new Response('<urlset><loc>https://example.invalid/</loc></urlset>', {headers:{"x-robots-tag":"noindex"}}), {preview:true}));
});
