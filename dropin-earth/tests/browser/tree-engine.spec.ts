import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { chromium } from "playwright";

// Start the built web workspace locally. All ledger and hosted checkout requests
// are intercepted in Chromium, and no payment or ecological claim is submitted.
test("bilingual Tree entry, payment gate, retries, ledger receipts and private gifts", async () => {
  const origin = new URL(process.env.TREE_WEB_URL ?? "http://127.0.0.1:3001");
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname));
  const browser = await chromium.launch(existsSync(chromium.executablePath()) ? {} : { executablePath: "/usr/bin/chromium" });
  try {
    const page = await browser.newPage({ viewport: { width: 375, height: 900 } });
    page.setDefaultTimeout(8000);
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    const requests: string[] = [];
    const checkouts: { mode: string; channel: string; receiptKey: string }[] = [];
    let availability: unknown = { checkoutEnabled: false, availableUnits: 0 };
    let paid = false;
    let validUrl = false;
    await page.route("**/*", async route => {
      const request = route.request();
      const url = new URL(request.url());
      requests.push(url.href);
      if (url.origin === "https://checkout.stripe.com") return route.fulfill({ body: "Intercepted" });
      if (url.origin !== origin.origin) return route.abort();
      if (!url.pathname.startsWith("/canopyproof/tree/v1/")) return route.continue();
      assert.equal(request.headers().referer, undefined);
      if (url.pathname.endsWith("/status")) return route.fulfill({ json: availability });
      assert.equal(request.method(), "POST");
      const body = request.postDataJSON();
      if (url.pathname.endsWith("/checkout")) {
        checkouts.push(body);
        return route.fulfill({ json: {
          unitId: "browser-unit", checkoutUrl: validUrl ? "https://checkout.stripe.com/c/pay/browser" : "https://checkout.stripe.com.invalid/",
        } });
      }
      assert.deepEqual(Object.keys(body), ["receiptKey"]);
      if (body.receiptKey !== checkouts[0]?.receiptKey) return route.fulfill({ status: 404 });
      return route.fulfill({ json: {
        unitId: "browser-unit", mode: "gift", stage: paid ? "paid" : "reserved", updatedAt: "2026-01-01T00:00:00.000Z",
      } });
    });
    await page.goto(new URL("/zh/participation", origin).href);
    await page.getByRole("link", { name: /进入数字森林/ }).click();
    await page.getByText("付款服务尚未开放。").waitFor();
    assert.equal(await page.locator("html").getAttribute("lang"), "zh-CN");
    assert.equal(await page.locator("body").evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.ok(await page.getByRole("button", { name: "暂未开放付款" }).isDisabled());
    assert.equal(await page.locator("iframe").count(), 0);
    await page.getByText("商户与 Telegram 入口").click();
    await page.getByText(/channel=merchant&amp;mode=brand/).waitFor();
    await page.getByText(/zh\/trees\?channel=telegram/).waitFor();
    await page.setViewportSize({ width: 1300, height: 860 });
    availability = { checkoutEnabled: true, availableUnits: "1" };
    await page.goto(new URL("/trees?channel=merchant&mode=brand&checkout=return", origin).href);
    await page.getByText("Availability could not be confirmed.").waitFor();
    assert.ok(await page.getByRole("radio", { name: "For a brand" }).isChecked());
    assert.equal(await page.getByText("Payment received").count(), 0);
    assert.equal(checkouts.length, 0);
    availability = { checkoutEnabled: true, availableUnits: 1 };
    await page.goto(new URL("/trees?tgWebAppStartParam=trees", origin).href);
    await page.getByRole("radio", { name: "As a gift" }).check();
    await page.getByRole("button", { name: /Continue to Stripe/ }).click();
    await page.getByRole("alert").filter({ hasText: "Checkout could not open." }).waitFor();
    assert.equal(checkouts.length, 1);
    const intent = checkouts[0]!;
    assert.equal(intent.mode, "gift");
    assert.equal(intent.channel, "telegram");
    assert.match(intent.receiptKey, /^[0-9a-f-]{36}$/);
    assert.equal(new URL(page.url()).origin, origin.origin);
    availability = { checkoutEnabled: true, availableUnits: 0 };
    await page.goto(new URL("/trees?checkout=cancel", origin).href);
    await page.getByText("No units are available for new reservations.").waitFor();
    assert.ok(await page.getByRole("button", { name: "Checkout unavailable" }).isDisabled());
    validUrl = true;
    await page.getByRole("button", { name: /Resume checkout/ }).click();
    await page.waitForURL("https://checkout.stripe.com/c/pay/browser");
    assert.deepEqual(checkouts, [intent, intent]);
    paid = true;
    await page.goto(new URL("/trees?checkout=return", origin).href);
    await page.getByText("Payment received").waitFor();
    await page.getByText("Show gift code").click();
    await page.getByText(intent.receiptKey).waitFor();
    page.once("dialog", dialog => void dialog.accept());
    await page.getByRole("button", { name: "Remove from device" }).click();
    await page.getByText("Payment received").waitFor({ state: "hidden" });
    await page.locator("#receipt").fill(intent.receiptKey);
    await page.getByRole("button", { name: /Add to forest/ }).click();
    await page.getByText("Payment received").waitFor();
    assert.equal(await page.getByRole("button", { name: /Resume checkout/ }).count(), 0);
    assert.equal(requests.some(url => url.includes(intent.receiptKey)), false);
    await page.addInitScript(() => Object.defineProperty(window, "localStorage", {
      get() { throw new Error("Browser storage denied"); },
    }));
    availability = { checkoutEnabled: true, availableUnits: 1 };
    await page.goto(new URL("/trees", origin).href);
    await page.getByText(/Browser storage is unavailable/).waitFor();
    assert.ok(await page.getByRole("button", { name: "Checkout unavailable" }).isDisabled());
    assert.equal(checkouts.length, 2);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
