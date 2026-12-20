import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { register } from "node:module";
import { resolve } from "node:path";
import test, { type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { tsImport } from "tsx/esm/api";
import {
  checkout, forget, readReceipt, save, savedReceipts, status, type Intent,
} from "../../apps/web/src/components/trees/receipts.js";

const gift: Intent = { receiptKey: randomUUID(), mode: "gift", channel: "telegram" };
const receipt = { unitId: randomUUID(), mode: "gift", stage: "paid", updatedAt: "2026-12-17T12:00:00.000Z" };

function provide(t: TestContext, key: string, value: unknown) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, key);
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, key, previous);
    else Reflect.deleteProperty(globalThis, key);
  });
  Object.defineProperty(globalThis, key, { configurable: true, value });
}

function browser(t: TestContext) {
  for (const name of ["NEXT_PUBLIC_TREE_API_ORIGIN", "NEXT_PUBLIC_DROPIN_API_URL", "NEXT_PUBLIC_TREE_TELEGRAM_BOT"]) {
    const previous = process.env[name];
    delete process.env[name];
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
  }
  const requests: Request[] = [];
  const destinations: string[] = [];
  let response: Response;
  provide(t, "window", { location: { origin: "https://web.example", assign: (url: string) => destinations.push(url) } });
  provide(t, "fetch", async (url: string, init: RequestInit) => {
    requests.push(new Request(url, init));
    return response;
  });
  return { requests, destinations, reply(data: unknown, code = 200) { response = Response.json(data, { status: code }); } };
}

test("gift receipts use a private POST and send no code in the URL, cookies or referrer", async t => {
  const { reply, requests } = browser(t);
  reply(receipt);
  assert.deepEqual(await readReceipt(gift.receiptKey), receipt);
  assert.equal(requests.length, 1);
  const request = requests[0]!;
  assert.equal(request.url, "https://web.example/canopyproof/tree/v1/receipt");
  assert.equal(request.method, "POST");
  assert.equal(request.cache, "no-store");
  assert.equal(request.credentials, "omit");
  assert.equal(request.redirect, "error");
  assert.equal(request.referrerPolicy, "no-referrer");
  assert.deepEqual(await request.json(), { receiptKey: gift.receiptKey });
});

test("invalid keys stay local and invalid responses cannot establish a gift or planting", async t => {
  const { reply, requests } = browser(t);
  for (const invalid of ["", "not-a-code", "00000000-0000-0000-0000-000000000000", gift.receiptKey + "/"]) {
    await assert.rejects(readReceipt(invalid), /Invalid receipt code/);
  }
  assert.equal(requests.length, 0);
  for (const bad of [{ mode: "token" }, { stage: "issued" }, { unitId: 1 }, { unitId: "" }, { updatedAt: "unknown" }]) {
    reply({ ...receipt, ...bad });
    await assert.rejects(readReceipt(gift.receiptKey), /Invalid receipt/);
  }
  reply(receipt, 404);
  await assert.rejects(readReceipt(gift.receiptKey), /Tree service unavailable/);
});

test("availability honors the proxy path and rejects malformed inventory or insecure API origins", async t => {
  const { reply, requests } = browser(t);
  process.env.NEXT_PUBLIC_DROPIN_API_URL = "https://web.example/api/";
  const empty = { checkoutEnabled: true, availableUnits: 0 };
  reply(empty);
  assert.deepEqual(await status(), empty);
  assert.equal(requests[0]?.url, "https://web.example/api/canopyproof/tree/v1/status");
  process.env.NEXT_PUBLIC_TREE_API_ORIGIN = "http://localhost:8787";
  for (const invalid of [{ checkoutEnabled: "true" }, { availableUnits: "1" }, { availableUnits: -1 }, { availableUnits: 0.1 }]) {
    reply({ ...empty, ...invalid });
    await assert.rejects(status(), /Invalid availability/);
  }
  assert.equal(requests[1]?.url, "http://localhost:8787/canopyproof/tree/v1/status");
  const before = requests.length;
  for (const origin of ["http://web.example", "https://name@web.example", "https://web.example/other",
    "https://web.example/api?debug", "https://web.example/#forest"]) {
    process.env.NEXT_PUBLIC_TREE_API_ORIGIN = origin;
    await assert.rejects(readReceipt(gift.receiptKey), /Invalid Tree API origin/);
  }
  assert.equal(requests.length, before);
});

test("only the hosted Stripe checkout URL may receive navigation and it must omit the private code", async t => {
  const { requests, destinations, reply } = browser(t);
  const checkoutUrl = "https://checkout.stripe.com/c/pay/example";
  for (const unsafe of ["http://checkout.stripe.com/", "https://checkout.stripe.com.example/",
    "https://name@checkout.stripe.com/", "blob:https://checkout.stripe.com/example", checkoutUrl + "?ref=" + gift.receiptKey]) {
    reply({ unitId: receipt.unitId, checkoutUrl: unsafe });
    await assert.rejects(checkout(gift), /Invalid payment destination/);
  }
  reply({ checkoutUrl });
  await assert.rejects(checkout(gift), /Invalid payment destination/);
  assert.equal(destinations.length, 0);
  reply({ unitId: receipt.unitId, checkoutUrl });
  await checkout(gift);
  assert.deepEqual(destinations, [checkoutUrl]);
  for (const request of requests) {
    assert.equal(request.url, "https://web.example/canopyproof/tree/v1/checkout");
    assert.deepEqual(await request.json(), gift);
  }
});

// Browser Storage enumerates saved names as own properties and methods on its prototype.
class ReceiptStorage {
  getItem(key: string) { return Object.hasOwn(this, key) ? Reflect.get(this, key) : null; }
  setItem(key: string, value: string) { Reflect.set(this, key, value); }
  removeItem(key: string) { Reflect.deleteProperty(this, key); }
}

test("independent reservations survive a gift import, malformed entries and local removal", t => {
  const storage = new ReceiptStorage();
  provide(t, "localStorage", storage);
  const brand: Intent = { receiptKey: randomUUID(), mode: "brand", channel: "merchant" };
  const imported = { receiptKey: randomUUID() };
  save(gift);
  save(brand);
  save(imported);
  save(gift);
  const prefix = "dropin.tree.receipt.v1.";
  storage.setItem("other-app", "untouched");
  storage.setItem(prefix + "invalid", JSON.stringify(gift));
  storage.setItem(prefix + randomUUID(), "{");
  storage.setItem(prefix + randomUUID(), JSON.stringify(brand));
  storage.setItem(prefix + imported.receiptKey, JSON.stringify({ ...imported, mode: "gift", channel: "unknown" }));
  assert.deepEqual(savedReceipts(), [gift, brand, imported]);
  forget(gift.receiptKey);
  assert.deepEqual(savedReceipts(), [brand, imported]);
  assert.equal(storage.getItem("other-app"), "untouched");
});

test("a dropped browser write fails before checkout can rely on a missing receipt", t => {
  provide(t, "localStorage", { setItem() {}, getItem() { return null; } });
  assert.throws(() => save(gift), /Receipt storage failed/);
});

test("both forest pages render with payment closed before hydration, private metadata and no receipt in links", async t => {
  const { requests } = browser(t);
  provide(t, "React", React);
  // Use the real web tsconfig for path aliases. Node has no CSS module loader.
  register("data:text/javascript," + encodeURIComponent(`
    export function load(url, context, next) {
      if (new URL(url).pathname.endsWith(".module.css"))
        return { format: "module", shortCircuit: true, source: "export default {}" };
      return next(url, context);
    }
  `));
  const { TreePage, treeMetadata } = await tsImport("./apps/web/src/components/trees/TreePage.tsx", {
    parentURL: pathToFileURL(resolve("package.json")).href, tsconfig: resolve("apps/web/tsconfig.json"),
  });
  for (const zh of [false, true]) {
    const meta = treeMetadata(zh);
    assert.equal(meta.referrer, "no-referrer");
    assert.deepEqual(meta.robots, { index: false, follow: false });
    assert.equal(meta.alternates.canonical, zh ? "/zh/trees" : "/trees");
    process.env.NEXT_PUBLIC_TREE_TELEGRAM_BOT = zh ? "sample_bot" : "invalid/path";
    const html = renderToStaticMarkup(React.createElement(TreePage, { zh }));
    assert.match(html, zh ? /我的数字森林/ : /My digital forest/);
    assert.match(html, /<button[^>]*disabled[^>]*>(Checkout unavailable|暂未开放付款)<\/button>/);
    assert.match(html, /<input[^>]*type="password"/);
    assert.match(html, /channel=merchant/);
    assert.equal(html.includes("https://t.me/"), zh);
    assert.doesNotMatch(html, /checkout\.stripe\.com|receiptKey=/);
  }
  assert.equal(requests.length, 0);
});
