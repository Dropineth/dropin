import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium, firefox, webkit, type Browser, type Page } from "playwright";
import { boundedDiagnostic, diagnosticError, diagnosticTimeoutMs, diagnosticUrl, sampleDiagnosticPage, trackDiagnosticRequests } from "../helpers/lifepp-browser-diagnostics";
import { assertSpatialOperations, prepareSpatialChecks } from "../../scripts/lifepp-spatial-browser-check.mjs";

// Run against a built Next or local workerd server. Never starts a deploy or API.
const base = new URL(process.env.LIFEPP_BROWSER_BASE_URL ?? "http://127.0.0.1:3101");
assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(base.hostname), "Browser suite is loopback-only.");
const engines = { chromium, firefox, webkit };
const requestedEngine = process.env.LIFEPP_BROWSER_ENGINE ?? "chromium";
assert.ok(Object.hasOwn(engines, requestedEngine), `Unsupported LIFEPP_BROWSER_ENGINE: ${requestedEngine}`);
const engine = requestedEngine as keyof typeof engines;
const output = process.env.LIFEPP_BROWSER_OUTPUT_DIR
  ? resolve(process.env.LIFEPP_BROWSER_OUTPUT_DIR)
  : join(process.cwd(), "reports/lifepp-validation/browser", process.env.LIFEPP_BROWSER_SERVER_MODE === "workerd" ? "workerd" : "next", engine);
const manifest = JSON.parse(readFileSync(join(process.cwd(), "apps/web/src/data/life/site-manifest.json"), "utf8")) as { newRoutes: string[] };
const paths = manifest.newRoutes.flatMap((path) => [path, `/en${path}`]);
assert.equal(paths.length, 22, "R3 must exercise all 22 localized manifest routes");
assert.equal(new Set(paths).size, paths.length, "Manifest routes must be unique");
const sceneIds = ["33", "29", "31"] as const;
for (const id of sceneIds) for (const prefix of ["", "/en"]) assert.ok(paths.includes(`${prefix}/life/spaces/${id}`), `Scene ${id} must remain in the route matrix`);
const profiles = [
  { name: "desktop", width: 1440, height: 1000 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "mobile", width: 375, height: 812 },
  { name: "mobile-wide", width: 390, height: 844 },
  { name: "desktop-wide", width: 1920, height: 1080 },
] as const;
const screenshotRoutes = new Set(paths);
const results: { name: string; status: "PASS" | "FAIL"; details?: unknown; error?: string; errorDetails?: unknown }[] = [];
const measurements: unknown[] = [];
const screenshots: string[] = [];
const failureStates = new WeakMap<Error, { phase: string; state: unknown }[]>();
const diagnosticRequests = new WeakMap<Page, ReturnType<typeof trackDiagnosticRequests>>();
let browser: Browser;

async function assertReducedMotion(page: Page) {
  const motion = await page.evaluate(() => ({
    requested: matchMedia("(prefers-reduced-motion: reduce)").matches,
    active: document.getAnimations().filter((animation) => animation.playState === "running" || animation.pending).map((animation) => ({ duration: animation.effect?.getComputedTiming().duration, name: animation.id })),
    scrollBehavior: getComputedStyle(document.querySelector("main")!).scrollBehavior,
  }));
  assert.equal(motion.requested, true, "Reduced-motion preference is active");
  assert.deepEqual(motion.active, [], "Reduced-motion pages must not leave animations running");
  assert.equal(motion.scrollBehavior, "auto", "Reduced motion disables smooth scrolling");
  return motion;
}

async function assertBlockedScene(page: Page, id: string) {
  const viewer = page.locator(`[data-scene-id="${id}"]`);
  assert.equal(await viewer.getAttribute("data-viewer-state"), "blocked");
  assert.equal(await viewer.isVisible(), true, "Unavailable source has a visible fallback");
  assert.equal(await page.locator("iframe").count(), 0, "Blocked sources never create a frame");
  assert.equal(await viewer.getByRole("button", { name: /按需加载场景|Load scene on demand|重试加载|Retry loading/ }).count(), 0, "No launch control for an unapproved source");
  const link = viewer.locator(`a[href="http://kjlying.com:8456/scenes/${id}"]`);
  assert.equal(await link.count(), 1);
  assert.equal(await link.getAttribute("target"), "_blank");
  assert.match(await link.getAttribute("rel") ?? "", /noopener/);
  assert.match(await link.getAttribute("rel") ?? "", /noreferrer/);
  assert.equal(await link.getAttribute("referrerpolicy"), "no-referrer");
  assert.match(await viewer.innerText(), /空间示意图 · 非实景照片|Spatial illustration · not a site photo/);
  return viewer;
}

async function assertKeyboardEntry(page: Page) {
  await page.keyboard.press("Tab");
  const skip = page.locator('a[href="#life-main"]');
  assert.equal(await skip.evaluate((element) => element === document.activeElement), true, "First Tab reaches skip navigation");
  const indicator = await skip.evaluate((element) => {
    const style = getComputedStyle(element);
    const bounds = element.getBoundingClientRect();
    return { outline: style.outlineStyle, width: parseFloat(style.outlineWidth), top: bounds.top, bottom: bounds.bottom };
  });
  assert.notEqual(indicator.outline, "none", "Keyboard focus has a visible outline");
  assert.ok(indicator.width >= 2 && indicator.top >= 0 && indicator.bottom <= page.viewportSize()!.height, "Skip link and focus ring are visible");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.activeElement?.id === "life-main");
  return indicator;
}

function describeError(error: unknown, seen = new WeakSet<Error>(), depth = 0): unknown {
  try {
    if (!(error instanceof Error)) return { message: String(error) };
    if (seen.has(error) || depth >= 8) return { name: error.name, message: error.message, truncated: true };
    seen.add(error);
    const cause = error.cause;
    return {
      name: error.name,
      message: error.message,
      stack: error.stack,
      cause: cause === undefined ? undefined : describeError(cause, seen, depth + 1),
      errors: error instanceof AggregateError ? Array.from(error.errors, child => describeError(child, seen, depth + 1)) : undefined,
      browserStates: failureStates.get(error),
    };
  } catch {
    // Malformed error metadata must never replace the original test failure.
    return { message: "Error diagnostics unavailable", truncated: true };
  }
}

async function captureFailureState(page: Page, error: unknown, phase: string) {
  const failure = error instanceof Error ? error : new Error(String(error), { cause: error });
  let state: unknown;
  // Snapshot in-flight requests before the additional diagnostic work can finish
  // them. All diagnostic promises are bounded; none retries a passing assertion.
  let network: unknown;
  try {
    network = diagnosticRequests.get(page)?.snapshot();
    state = { network, page: await sampleDiagnosticPage(page, base.origin) };
  } catch (sampleError) {
    state = { network, sampleError: diagnosticError(sampleError) };
  }
  failureStates.set(failure, [...(failureStates.get(failure) ?? []), { phase, state }]);
  return failure;
}

async function captureDiagnosticScreenshot(page: Page, failure: Error, name: string) {
  const startedAt = Date.now();
  let state: unknown;
  try {
    if (diagnosticUrl(page.url(), base.origin) === "[non-local]") {
      state = { status: "skipped", reason: "non-local-document" };
    } else {
      await boundedDiagnostic(() => page.screenshot({ path: join(output, name), fullPage: true, timeout: diagnosticTimeoutMs }));
      screenshots.push(name);
      state = { status: "captured", file: name };
    }
  } catch (error) { state = { status: "failed", error: diagnosticError(error) }; }
  failureStates.set(failure, [...(failureStates.get(failure) ?? []), { phase: "diagnostic-screenshot", state: { ...(state as object), elapsedMs: Date.now() - startedAt } }]);
}

async function check(name: string, task: () => Promise<unknown>) {
  try { const details = await task(); results.push({ name, status: "PASS", details }); }
  catch (error) { results.push({ name, status: "FAIL", error: error instanceof Error ? error.message : String(error), errorDetails: describeError(error) }); }
}

async function setupMetrics(page: Page) {
  await page.addInitScript(() => {
    const metrics = { lcpMs: null as number | null, cls: 0, maxObservedInteractionDurationMs: null as number | null };
    Object.assign(window, { __LIFEPP_LAB_METRICS__: metrics });
    try { new PerformanceObserver((list) => { for (const entry of list.getEntries()) metrics.lcpMs = entry.startTime; }).observe({ type: "largest-contentful-paint", buffered: true }); } catch { /* unsupported browser metric stays null */ }
    try { new PerformanceObserver((list) => { for (const entry of list.getEntries()) { const shift = entry as PerformanceEntry & { hadRecentInput: boolean; value: number }; if (!shift.hadRecentInput) metrics.cls += shift.value; } }).observe({ type: "layout-shift", buffered: true }); } catch { /* unsupported browser metric stays null */ }
    try { new PerformanceObserver((list) => { for (const entry of list.getEntries()) { const event = entry as PerformanceEntry & { interactionId?: number }; if (event.interactionId) metrics.maxObservedInteractionDurationMs = Math.max(metrics.maxObservedInteractionDurationMs ?? 0, event.duration); } }).observe({ type: "event", buffered: true, durationThreshold: 16 } as PerformanceObserverInit); } catch { /* no field INP claim */ }
  });
}

async function prepareFullPageImages(page: Page) {
  const loaded: { src: string; naturalWidth: number; naturalHeight: number; loading: string }[] = [];
  const images = page.locator("img");
  const count = await images.count();
  let hidden = 0;
  let preparationError: Error | undefined;
  try {
    for (let index = 0; index < count; index++) {
      const image = images.nth(index);
      // Hidden tabs stay hidden. The full-page image represents the current UI,
      // not a composite of every tab or a mutation of native lazy loading.
      if (!await image.isVisible()) { hidden++; continue; }
      const before = await image.evaluate((element) => ({ src: (element as HTMLImageElement).currentSrc || (element as HTMLImageElement).src, loading: element.getAttribute("loading") }));
      assert.equal(new URL(before.src, base).origin, base.origin, "Screenshot preparation only loads same-origin images");
      await image.scrollIntoViewIfNeeded({ timeout: 10_000 });
      // Native lazy loading starts asynchronously after scrolling. Decode only
      // after actual load completion; broken or missing images still fail.
      await page.waitForFunction(element => {
        const image = element as HTMLImageElement;
        return image.complete && image.naturalWidth > 0 && image.naturalHeight > 0;
      }, await image.elementHandle(), { timeout: 10_000 });
      const decoded = await image.evaluate(async (element) => {
        const image = element as HTMLImageElement;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            image.decode(),
            new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`Image decode timed out: ${image.currentSrc || image.src}`)), 10_000); }),
          ]);
          if (!image.complete || image.naturalWidth === 0 || image.naturalHeight === 0) throw new Error(`Image did not load: ${image.currentSrc || image.src}`);
          return { src: image.currentSrc || image.src, naturalWidth: image.naturalWidth, naturalHeight: image.naturalHeight, loading: image.loading };
        } finally { if (timer !== undefined) clearTimeout(timer); }
      });
      assert.equal(new URL(decoded.src).origin, base.origin, "Decoded image stays on the approved local origin");
      assert.equal(await image.getAttribute("loading"), before.loading, "Screenshot preparation preserves the loading attribute");
      loaded.push(decoded);
    }
  } catch (error) {
    preparationError = await captureFailureState(page, error, "image-preparation");
  }
  let restorationError: Error | undefined;
  try {
    await page.evaluate(() => window.scrollTo({ top: 0, left: 0, behavior: "instant" }));
    await page.waitForFunction(() => Math.abs(scrollY) < 1 && Math.abs(scrollX) < 1, undefined, { timeout: 2_000 });
  } catch (error) {
    restorationError = await captureFailureState(page, error, "scroll-restoration");
  }
  if (preparationError && restorationError) throw new AggregateError([preparationError, restorationError], "Screenshot image preparation and scroll restoration both failed", { cause: preparationError });
  if (preparationError) throw preparationError;
  if (restorationError) throw restorationError;
  return { loaded, hidden, scrollRestoredToTop: true };
}

async function informationalContrast(page: Page) {
  return page.evaluate(String.raw`(() => {
    const selected = '[class*="caption"], [class*="footerBottom"], [class*="sceneDescription"], [class*="mobileNav"] a, [class*="heroNote"], [class*="areaPanel"] small, [class*="placeholderLabel"], [class*="ctaBand"] p';
    const rgb = (value) => { const parts = value.match(/[\d.]+/g)?.map(Number); return parts && parts.length >= 3 ? parts : null; };
    const luminance = (values) => values.slice(0, 3).map((part) => { const v = part / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((sum, value, index) => sum + value * ([0.2126, 0.7152, 0.0722][index] ?? 0), 0);
    return Array.from(document.querySelectorAll(selected)).filter((element) => element.getBoundingClientRect().width > 0).flatMap((element) => {
      const foreground = rgb(getComputedStyle(element).color);
      let ancestor = element;
      let background = null;
      while (ancestor) { const candidate = rgb(getComputedStyle(ancestor).backgroundColor); if (candidate && (candidate[3] ?? 1) === 1) { background = candidate; break; } ancestor = ancestor.parentElement; }
      if (!foreground || !background || (foreground[3] ?? 1) !== 1) return [];
      const values = [luminance(foreground), luminance(background)].sort((a, b) => a - b);
      return [{ text: element.innerText.slice(0, 80), foreground, background, ratio: Number((((values[1] ?? 0) + 0.05) / ((values[0] ?? 0) + 0.05)).toFixed(3)) }];
    });
  })()` ) as Promise<{ text: string; foreground: number[]; background: number[]; ratio: number }[]>;
}

async function routeMatrix(profile: typeof profiles[number]) {
  const context = await browser.newContext({ viewport: { width: profile.width, height: profile.height }, hasTouch: profile.width <= 390, reducedMotion: "reduce", serviceWorkers: "block" });
  // Tests neither submit leads nor follow third-party scene URLs. Block unexpected external requests and record them.
  const external: string[] = [];
  const mutations: string[] = [];
  await context.route("**/*", async (route) => {
    const request = route.request();
    if (!['GET', 'HEAD'].includes(request.method())) { mutations.push(`${request.method()} ${request.url()}`); await route.abort(); return; }
    if (new URL(request.url()).origin !== base.origin) { external.push(request.url()); await route.abort(); }
    else await route.continue();
  });
  try {
    for (const path of paths) {
      // A fresh document/page isolates cancelled prefetch events from the prior
      // route, while retaining this profile's shared browser context/cache.
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      diagnosticRequests.set(page, trackDiagnosticRequests(page, base.origin));
      await setupMetrics(page);
      if (path.endsWith("/life/center")) await prepareSpatialChecks(page);
      await check(`${profile.name} ${path}`, async () => {
        const externalStart = external.length;
        const errors: string[] = [];
        const onError = (error: Error) => errors.push(error.message);
        const onConsole = (message: { type(): string; text(): string }) => { if (message.type() === "error" && /Content Security Policy|Refused to execute|hydration|Hydration/.test(message.text())) errors.push(message.text()); };
        page.on("pageerror", onError); page.on("console", onConsole);
        try {
          const response = await page.goto(new URL(path, base).href, { waitUntil: "networkidle" });
          assert.equal(response?.status(), 200, `${path} status`);
          const raw = await response!.text();
          const locale = path.startsWith("/en/") ? "en" : "zh-CN";
          assert.match(raw, new RegExp(`<html[^>]*lang=["']${locale}["']`), `${path} server-rendered document language`);
          assert.equal(await page.locator("html").getAttribute("lang"), locale);
          assert.equal(await page.locator("h1").count(), 1, "Exactly one page heading");
          assert.equal(await page.locator('meta[name="twitter:title"]').getAttribute("content"), await page.locator('meta[property="og:title"]').getAttribute("content"), "Localized social titles agree");
          assert.equal(await page.locator('meta[name="twitter:description"]').getAttribute("content"), await page.locator('meta[name="description"]').getAttribute("content"), "Localized social descriptions agree");
          assert.equal(await page.locator('link[rel="canonical"]').getAttribute("href"), `https://canopyproof.org${path}`);
          const unlocalized = path.startsWith("/en/") ? path.slice(3) : path;
          for (const [lang, href] of [["zh-CN", unlocalized], ["en", `/en${unlocalized}`], ["x-default", unlocalized]]) {
            assert.equal(await page.locator(`link[rel="alternate"][hreflang="${lang}"]`).getAttribute("href"), `https://canopyproof.org${href}`);
          }
          assert.match(await page.locator('meta[name="robots"]').getAttribute("content") ?? "", /noindex/, "Loopback preview is not indexable");
          assert.match(response!.headers()["x-robots-tag"] ?? "", /noindex/, "Preview response header");
          assert.equal(await page.locator("iframe").count(), 0, "No enabled third-party scene iframe");
          const overflow = await page.evaluate(() => ({ viewport: innerWidth, width: document.documentElement.scrollWidth }));
          assert.ok(overflow.width <= overflow.viewport + 1, `Horizontal overflow: ${JSON.stringify(overflow)}`);
          const contrast = await informationalContrast(page);
          assert.deepEqual(contrast.filter((entry) => entry.ratio < 4.5), [], "Selected informational normal text meets 4.5:1 contrast");
          assert.equal(await page.getByRole("link", { name: /生态与地球观测|Ecology.*Earth|Ecology.*observation/i }).count() > 0, true, "Return to ecology link");
          if (sceneIds.some((id) => path.endsWith(`/spaces/${id}`))) {
            await assertBlockedScene(page, path.split("/").pop()!);
            assert.ok((await page.locator("dd").allTextContents()).filter((value) => /待确认|To be confirmed/.test(value)).length >= 7);
            const placeholder = await page.locator('[class*="placeholder"] p').evaluate(element => {
              const viewer = element.closest('[class*="viewer"]')!;
              const bounds = viewer.getBoundingClientRect();
              const range = document.createRange(); range.selectNodeContents(element);
              return { viewerLeft: bounds.left, viewerRight: bounds.right, fontSize: Number.parseFloat(getComputedStyle(element).fontSize),
                lines: Array.from(range.getClientRects(), rect => ({ left: rect.left, right: rect.right })) };
            });
            assert.ok(placeholder.fontSize >= 14, "Scene source caption is readable metadata");
            assert.ok(placeholder.lines.length > 0 && placeholder.lines.every(line => line.left >= placeholder.viewerLeft && line.right <= placeholder.viewerRight), "Viewer source caption is not clipped inside a non-overflowing page");
          }
          const reducedMotion = await assertReducedMotion(page);
          if (locale === "en") assert.doesNotMatch(await page.locator("main").innerText(), /待确认|拟议方案|申请空间合作|合作询问草稿|尚未发送|导入期空间/, "English content is localized");
          // Freeze the initial-viewport measurements before the screenshot walk
          // intentionally brings below-the-fold lazy images into view.
          const metrics = await page.evaluate(() => {
            const entries = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
            return { ...((window as unknown as { __LIFEPP_LAB_METRICS__: object }).__LIFEPP_LAB_METRICS__), capturedAtMs: performance.now(), scripts: entries.filter((entry) => entry.initiatorType === "script").map((entry) => ({ url: entry.name, transferSize: entry.transferSize, encodedBodySize: entry.encodedBodySize, decodedBodySize: entry.decodedBodySize })), resources: entries.length };
          });
          measurements.push({ profile: profile.name, path, measurementPhase: "initial-viewport-before-screenshot-scroll", informationalContrast: contrast, ...metrics });
          let screenshotImages: Awaited<ReturnType<typeof prepareFullPageImages>> | undefined;
          if (screenshotRoutes.has(path)) {
            screenshotImages = await prepareFullPageImages(page);
            const name = `after-${profile.name}-${path.slice(1).replaceAll("/", "-") || "ecology"}.png`;
            await page.screenshot({ path: join(output, name), fullPage: true }); screenshots.push(name);
          }
          // Both Next and workerd execute this same route matrix. Spatial
          // subchecks belong to the ten existing localized Center results;
          // the original 150 checks and five-width matrix remain unchanged.
          const spatialAcceptance = path.endsWith("/life/center")
            ? await assertSpatialOperations(page, { locale: locale === "en" ? "en" : "zh", base })
            : undefined;
          assert.deepEqual(external.slice(externalStart), [], "Life++ must not auto-load third-party resources");
          assert.deepEqual(errors, [], "No runtime or CSP hydration errors");
          return { status: response!.status(), htmlLang: locale, overflow, externalRequests: 0, reducedMotion, screenshotImages, spatialAcceptance };
        } catch (error) {
          const failure = await captureFailureState(page, error, "route-failure");
          const name = `failure-${profile.name}-${path.slice(1).replaceAll("/", "-")}.png`;
          await captureDiagnosticScreenshot(page, failure, name);
          throw failure;
        } finally { page.off("pageerror", onError); page.off("console", onConsole); diagnosticRequests.get(page)?.dispose(); await page.close(); }
      });
    }
    await check(`${profile.name} no form mutations`, async () => assert.deepEqual(mutations, []));
  } finally { await context.close(); }
}

async function interactions() {
  // Firefox/WebKit do not accept Chromium's clipboard permission names. Their real
  // success or manual-copy fallback must still preserve the unsent draft below.
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce", serviceWorkers: "block", ...(engine === "chromium" ? { permissions: ["clipboard-read", "clipboard-write"] } : {}) });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const writes: string[] = [];
  const external: string[] = [];
  page.on("request", (request) => { if (!['GET', 'HEAD'].includes(request.method())) writes.push(request.url()); });
  await context.route("**/*", async (route) => {
    const request = route.request();
    if (new URL(request.url()).origin !== base.origin) { external.push(request.url()); await route.abort(); }
    else if (!['GET', 'HEAD'].includes(request.method())) await route.abort();
    else await route.continue();
  });
  try {
    await check("Request language, prefetch, nonce and cache isolation", async () => {
      const nonces = new Set<string>();
      const observations: unknown[] = [];
      for (const path of ["/life", "/en/life", "/company", "/en/company", "/explorer", "/zh", "/zh/evidence", "/earth", "/ecology"]) {
        const locale = /^\/(life|company|zh)/.test(path) ? "zh-CN" : "en";
        for (const prefetch of [{}, { purpose: "prefetch" }] as Record<string, string>[]) {
          const response = await page.request.get(new URL(path, base).href, { headers: {
            ...prefetch, "x-life-locale": locale === "en" ? "zh" : "en",
            "x-nonce": "untrusted-client-nonce", "content-security-policy": "script-src 'unsafe-inline'",
            "accept-language": locale === "en" ? "zh-CN" : "en",
          } });
          assert.equal(response.status(), 200, path);
          const raw = await response.text();
          assert.match(raw, new RegExp(`<html[^>]*lang=["']${locale}["']`), "Path owns language, including prefetch requests");
          const headers = response.headers();
          const nonce = headers["content-security-policy"]?.match(/'nonce-([^']+)'/)?.[1];
          assert.ok(nonce && nonce !== "untrusted-client-nonce", "Server-generated CSP nonce required");
          assert.equal(nonces.has(nonce), false, "Nonce must not be reused across requests or locales");
          nonces.add(nonce);
          assert.match(headers["cache-control"] ?? "", /private/);
          assert.match(headers["cache-control"] ?? "", /no-store/);
          assert.match(headers["content-security-policy"] ?? "", /frame-src 'none'/);
          assert.match(headers["x-robots-tag"] ?? "", /noindex/);
          const executableTags = [...raw.matchAll(/<script\b[^>]*>/g)].map((match) => match[0]).filter((tag) => !tag.includes('type="application/ld+json"'));
          assert.ok(executableTags.length > 0);
          assert.ok(executableTags.every((tag) => tag.includes(`nonce="${nonce}"`)), "HTML bootstrap must use this response nonce");
          observations.push({ path, prefetch, locale, cacheControl: headers["cache-control"], nonceBound: true });
        }
        for (const rscHeaders of [{}, { rsc: "2" }, { rsc: "11" }, { rsc: "1, 1" }] as Record<string, string>[]) {
          const malformed = await page.request.get(new URL(path, base).href, { headers: {
            ...rscHeaders, "next-router-prefetch": "1", "x-life-locale": "attacker", "x-nonce": "untrusted-client-nonce",
          } });
          assert.equal(malformed.status(), 400, "Non-RSC internal prefetch must be rejected before framework rendering");
          assert.deepEqual(await malformed.json(), { error: "invalid_prefetch_request" });
          assert.match(malformed.headers()["cache-control"] ?? "", /private.*no-store/);
          assert.match(malformed.headers()["content-security-policy"] ?? "", /frame-src 'none'/);
          assert.doesNotMatch(malformed.headers()["content-security-policy"] ?? "", /untrusted-client-nonce/);
          assert.match(malformed.headers()["x-robots-tag"] ?? "", /noindex/);
          observations.push({ path, malformedPrefetch: true, rscHeaders, status: malformed.status(), rejectedBeforeRender: true });
        }
        const rsc = await page.request.get(new URL(`${path}?_rsc=bounded-isolation-test`, base).href, { headers: { rsc: "1", "next-router-prefetch": "1", "x-life-locale": "attacker" } });
        assert.equal(rsc.status(), 200);
        assert.match(rsc.headers()["content-type"] ?? "", /text\/x-component/);
        assert.match(rsc.headers()["cache-control"] ?? "", /no-store/);
        assert.match(rsc.headers()["content-security-policy"] ?? "", /nonce-/);
      }
      const home = await page.request.get(base.href, { headers: { "x-life-locale": "zh", purpose: "prefetch" } });
      assert.equal(home.status(), 200);
      assert.match(await home.text(), /<html[^>]*lang="en"/, "Prerendered ecology language cannot be spoofed");
      const icon = await page.request.get(new URL("/icon.jpg", base).href);
      assert.equal(icon.status(), 200); assert.match(icon.headers()["content-type"] ?? "", /image\/jpeg/);
      return observations;
    });
    for (const locale of ["en", "zh"] as const) {
      for (const view of ["home", "earth", "evidence", "participation", "trust"] as const) {
        for (const width of [375, 1440]) await check(`Planetary ${locale} ${view} ${width}px`, async () => {
          const path = `${locale === "zh" ? "/zh" : ""}${view === "home" ? "" : `/${view}`}` || "/";
          const errors: string[] = [];
          const recordError = (error: Error) => errors.push(error.message);
          page.on("pageerror", recordError);
          try {
            await page.setViewportSize({ width, height: 1000 });
            const response = await page.goto(new URL(path, base).href, { waitUntil: "networkidle" });
            assert.equal(response?.status(), 200);
            assert.equal(await page.locator("html").getAttribute("lang"), locale === "zh" ? "zh-CN" : "en");
            assert.equal(await page.locator("h1").count(), 1);
            assert.equal(await page.locator("h1").isVisible(), true);
            assert.equal(new URL(await page.locator('link[rel="canonical"]').getAttribute("href") ?? "").pathname, path);
            assert.equal(await page.locator('meta[property="og:image"]').getAttribute("content"), "https://canopyproof.org/icon.jpg");
            assert.equal(await page.locator('meta[name="twitter:title"]').getAttribute("content"), await page.locator('meta[property="og:title"]').getAttribute("content"));
            const language = page.locator(`header a[hreflang="${locale === "zh" ? "en" : "zh-CN"}"]`);
            assert.equal(await language.count(), 1);
            assert.equal(await page.locator("iframe").count(), 0);
            const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
            assert.equal(overflow, false, "Planetary page stays within the viewport");
            if (view === "home" || view === "earth") {
              await page.locator('[data-reference-globe][data-renderer="canvas2d-reference"]').waitFor();
              const canvas = page.locator("[data-reference-globe] canvas").first();
              const before = await canvas.evaluate((element) => (element as HTMLCanvasElement).toDataURL());
              await page.locator("[data-reference-globe]").first().getByRole("button", { name: /Rotate globe right|向右旋转/ }).click();
              await page.waitForFunction(({ previous }) => document.querySelector<HTMLCanvasElement>("[data-reference-globe] canvas")!.toDataURL() !== previous, { previous: before });
              assert.match(await page.locator("[data-reference-globe]").first().innerText(), /REFERENCE|参考/i);
            }
            if (view === "earth") {
              await page.getByRole("button", { name: /Life\+\+HERE community plan|Life\+\+HERE 社区规划/ }).click();
              const currentRooms = page.getByLabel(/Three proposed spaces|三处拟议空间/, { exact: true });
              assert.equal(await currentRooms.locator("article").count(), 3);
              for (const id of ["L112", "L203", "L202"]) assert.match(await currentRooms.innerText(), new RegExp(id));
              assert.doesNotMatch(await currentRooms.innerText(), /L201/);
              const alias = await page.request.get(new URL(`${path}/grid`, base).href, { maxRedirects: 0 });
              assert.equal(alias.status(), 308);
              assert.equal(new URL(alias.headers().location ?? "", base).href, new URL(`${path}#grid`, base).href);
              const grid = page.locator("#grid");
              const latitude = grid.locator('input[name="latitude"]');
              const longitude = grid.locator('input[name="longitude"]');
              const earthCanvas = page.locator("[data-reference-globe] canvas");
              const globeRect = await earthCanvas.boundingBox();
              assert.ok(globeRect);
              await earthCanvas.click({ position: { x: globeRect.width * .5, y: globeRect.height * .49 } });
              assert.ok(Math.abs(Number(await latitude.inputValue()) - 12) < .5, "Globe selection fills the grid coordinate");
              await latitude.fill("91");
              await longitude.fill("0");
              await latitude.press("Enter");
              await grid.getByRole("alert").waitFor();
              assert.equal(await grid.locator("[data-h3-resolution]").count(), 0);
              await latitude.fill("37.77593873");
              await longitude.fill("-122.41795063");
              await grid.locator("select").selectOption("9");
              await latitude.press("Enter");
              const cell = grid.locator('[data-h3-resolution="9"]');
              await cell.waitFor();
              assert.match(await cell.innerText(), /8928308280fffff/);
              assert.match(await grid.innerText(), /Environmental data unknown|环境数据未知/);
              assert.match(await grid.innerText(), /ease6933-hex3km-v1:/);
              await cell.getByRole("button", { name: /Parent cell|上一级网格/ }).click();
              const parent = grid.locator('[data-h3-resolution="8"]');
              await parent.waitFor();
              await parent.locator("summary").focus();
              await page.keyboard.press("Enter");
              const children = parent.locator("details button");
              assert.equal(await children.count(), 7);
              await children.filter({ hasText: "8928308280fffff" }).click();
              await cell.waitFor();
              assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, "Grid results stay within the viewport");
            }
            if (view === "evidence") {
              assert.equal(await page.locator('[data-evidence-state][data-status="not-established"]').count(), 5);
              const tab = page.getByRole("tab", { name: locale === "zh" ? "记录" : "Record", exact: true });
              await tab.focus(); await page.keyboard.press("ArrowRight");
              assert.equal(await page.getByRole("tab", { name: locale === "zh" ? "来源" : "Sources", exact: true }).getAttribute("aria-selected"), "true");
              assert.match(await page.getByRole("tabpanel").innerText(), /Not supplied|尚未提供/);
              await page.keyboard.press("End");
              assert.equal(await page.getByRole("tab", { name: locale === "zh" ? "适用范围" : "Use & limits", exact: true }).getAttribute("aria-selected"), "true");
              const catalog = page.locator("#planetary-sources");
              assert.match(await catalog.getAttribute("data-catalog-version") ?? "", /^canopyproof\.planetary-layers\.v\d+$/);
              const forest = catalog.locator('[data-layer="forest"]');
              assert.equal(await forest.getAttribute("data-coverage"), "unknown");
              const summary = forest.locator("summary");
              assert.match(await summary.innerText(), locale === "zh" ? /森林与土地覆盖.*未知/s : /Forest and land cover.*Unknown/s);
              assert.equal(await forest.locator("dl").isVisible(), false);
              await summary.focus();
              await page.keyboard.press("Enter");
              assert.equal(await forest.locator("dl").isVisible(), true);
              assert.equal(await forest.getByRole("link", { name: "ESA WorldCover" }).getAttribute("href"), "https://esa-worldcover.org/en/data-access");
              const unknown = locale === "zh" ? "未知" : "Unknown";
              const values = await forest.locator("dd").allTextContents();
              assert.deepEqual(values, [...Array<string>(6).fill(unknown), locale === "zh" ? "暂无核验记录" : "No verification record"]);
              const geography = catalog.locator('[data-layer="geographic-context"]');
              assert.equal(await geography.getAttribute("data-coverage"), "reference");
              await geography.locator("summary").click();
              assert.match(await geography.locator("dl").innerText(), locale === "zh" ? /公有领域.*暂无核验记录/s : /Public domain.*No verification record/s);
              assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, "Layer disclosure stays within the viewport");
            }
            if (view === "participation") {
              assert.equal(await page.locator('input, [data-wallet], form').count(), 0, "Status page has no payment or entry form");
            }
            await prepareFullPageImages(page);
            if (view === "home" || view === "earth") {
              const painted = await page.locator("[data-reference-globe] canvas").first().evaluate(element => {
                // A paused/offscreen resize must not clear the captured frame.
                window.dispatchEvent(new Event("resize"));
                const canvas = element as HTMLCanvasElement;
                return canvas.getContext("2d")!.getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height * .49), 1, 1).data[3];
              });
              assert.ok(painted > 0, "Paused globe remains painted after resize and full-page preparation");
            }
            const screenshot = `planetary-${locale}-${view}-${width}.png`;
            await page.screenshot({ path: join(output, screenshot), fullPage: true }); screenshots.push(screenshot);
            assert.deepEqual(errors, [], "Planetary page has no runtime errors");
          } finally { page.off("pageerror", recordError); }
        });
      }
    }
    for (const fallback of ["texture-error", "no-canvas"] as const) await check(`Planetary ${fallback} remains a bounded reference`, async () => {
      const isolated = await browser.newContext({ viewport: { width: 375, height: 900 }, reducedMotion: "reduce" });
      try {
        if (fallback === "texture-error") await isolated.route("**/planetary/earth-texture.png", route => route.fulfill({ status: 200, contentType: "image/png", body: "invalid image fixture" }));
        else await isolated.addInitScript(() => {
          const original = HTMLCanvasElement.prototype.getContext;
          HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...args: Parameters<typeof original>) {
            if (args[0] === "2d" && this.closest("[data-reference-globe]")) return null;
            return Reflect.apply(original, this, args);
          } as typeof original;
        });
        const fallbackPage = await isolated.newPage();
        await fallbackPage.goto(new URL("/zh", base).href, { waitUntil: "networkidle" });
        const globe = fallbackPage.locator("[data-reference-globe]");
        if (fallback === "no-canvas") {
          await globe.locator('[role="status"]').filter({ hasText: "地区参考图" }).waitFor();
          assert.equal(await globe.getAttribute("data-renderer"), "static-reference");
          assert.equal(await globe.locator("button:disabled").count(), 3);
          assert.match(await globe.innerText(), /380\.48/);
          assert.doesNotMatch(await globe.innerText(), /671\.26/);
        } else {
          await fallbackPage.locator('[data-reference-globe][data-renderer="canvas2d-reference"]').waitFor();
          const canvas = globe.locator("canvas");
          const before = await canvas.evaluate(node => (node as HTMLCanvasElement).toDataURL());
          assert.equal(await globe.getAttribute("data-rotation"), "paused");
          await globe.getByRole("button", { name: "向右旋转地球" }).click();
          await fallbackPage.waitForFunction(previous => document.querySelector<HTMLCanvasElement>("[data-reference-globe] canvas")!.toDataURL() !== previous, before);
        }
      } finally { await isolated.close(); }
    });
    await check("Homepage preserves original anchors and reaches the public Explorer", async () => {
      const response = await page.goto(base.href, { waitUntil: "networkidle" }); assert.equal(response?.status(), 200);
      for (const id of ["top", "protocol", "how-it-works", "explorer", "methodology", "telemetry", "stack", "contact"]) assert.equal(await page.locator(`#${id}`).count(), 1, `Preserved #${id}`);
      for (const id of ["methodology", "telemetry", "stack"]) assert.equal(await page.locator(`#${id} a[href="/ecology#${id}"]`).count(), 1, `Ecology #${id} remains reachable`);
      assert.ok(await page.locator('a[href="/explorer"]').count() > 0, "Public record lookup remains directly reachable from the homepage");
      await page.locator('a[href="/evidence"]').first().click(); await page.waitForURL(new URL("/evidence", base).href);
      await page.locator('a[href="/explorer"]').first().click(); await page.waitForURL(new URL("/explorer", base).href);
      await page.locator("#public-project-id").waitFor({ state: "visible" });
    });
    await check("Ecology guide preserves source links, safeguards and responsive content", async () => {
      const response = await page.goto(new URL("/ecology", base).href, { waitUntil: "networkidle" }); assert.equal(response?.status(), 200);
      for (const id of ["top", "protocol", "how-it-works", "explorer", "methodology", "telemetry", "stack", "contact"]) assert.equal(await page.locator(`#${id}`).count(), 1, `Preserved #${id}`);
      const body = await page.locator("body").innerText();
      for (const copy of [/Public records/i, /Earth observation/i, /Review approach/i, /For project teams/i, /Public guide and sample interface\./, /A record is not a certified carbon credit\./, /never substitutes demo records/]) assert.match(body, copy);
      assert.ok(await page.locator('a[href="#explorer"]').count() > 0);
      for (const selector of ['#explorer a[href="/explorer"]', '#telemetry a[href="/terra"]', '#stack a[href="https://github.com/Dropineth/dropin"]']) assert.equal(await page.locator(selector).count(), 1, `Source entry point ${selector} remains present`);
      for (const selector of [".cp-hero h1", ".cp-section-heading", ".cp-section h2"]) assert.ok(await page.locator(selector).count() > 0, `Ecology guide ${selector} remains present`);
      for (const profile of profiles) {
        await page.setViewportSize({ width: profile.width, height: profile.height });
        const bounds = await page.locator(".cp-hero h1, .cp-section-heading, .cp-section h2").evaluateAll((elements) => elements.map((element) => {
          const rect = element.getBoundingClientRect();
          return { text: element.textContent?.slice(0, 80), left: rect.left, right: rect.right, viewport: innerWidth };
        }));
        assert.ok(bounds.length > 0, "Ecology guide content is present");
        assert.deepEqual(bounds.filter((rect) => rect.left < -1 || rect.right > rect.viewport + 1), [], `${profile.name} ecology content is not clipped at the viewport`);
        await prepareFullPageImages(page);
        const name = `after-${profile.name}-ecology.png`;
        await page.screenshot({ path: join(output, name), fullPage: true }); screenshots.push(name);
      }
    });
    await check("Primary scenes 33 and 29 reachable within two homepage clicks", async () => {
      for (const id of ["33", "29"]) {
        await page.goto(base.href, { waitUntil: "networkidle" });
        await page.locator('a[href="/en/life"]').first().click(); await page.waitForURL(new URL("/en/life", base).href);
        await page.locator(`a[href="/en/life/spaces/${id}"]`).first().click(); await page.waitForURL(new URL(`/en/life/spaces/${id}`, base).href);
        await assertBlockedScene(page, id);
      }
    });
    await check("Legacy scene 31 retains its own source and locale routes", async () => {
      for (const prefix of ["", "/en"]) {
        const path = `${prefix}/life/spaces/31`;
        const response = await page.goto(new URL(path, base).href, { waitUntil: "networkidle" });
        assert.equal(response?.status(), 200);
        assert.equal(new URL(page.url()).pathname, path, "Legacy scene must not redirect to scene 33");
        await assertBlockedScene(page, "31");
      }
    });
    await check("Language switch and ecology return update document language", async () => {
      await page.goto(new URL("/life/spaces/31", base).href, { waitUntil: "networkidle" });
      await page.locator('a[hreflang="en"]').click(); await page.waitForURL("**/en/life/spaces/31");
      assert.equal(await page.locator("html").getAttribute("lang"), "en");
      assert.equal(await page.locator('footer a[href="/explorer"]').count(), 1, "English public records link targets the real Explorer");
      await page.locator('a[hreflang="zh-CN"]').click(); await page.waitForURL("**/life/spaces/31");
      assert.equal(await page.locator("html").getAttribute("lang"), "zh-CN");
      assert.equal(await page.locator('footer a[href="/explorer?lang=zh"]').count(), 1, "Chinese public records link targets the localized Explorer");
      await page.locator('a[href="/zh"]').first().click(); await page.waitForURL(new URL("/zh", base).href);
      assert.equal(await page.locator("html").getAttribute("lang"), "zh-CN");
    });
    for (const prefix of ["", "/en"]) await check(`${prefix || "zh"} synthetic collaboration is readable and keyboard-operable`, async () => {
      const response = await page.goto(new URL(`${prefix}/life/agents`, base).href, { waitUntil: "networkidle" });
      assert.equal(response?.status(), 200);
      const demo = page.locator("#collaboration-demo");
      assert.match(await demo.innerText(), /只读合成示例|Read-only synthetic example/i);
      assert.equal(await demo.locator("details").count(), 10);
      assert.equal(await demo.locator("form, iframe, button, input").count(), 0);
      const universe = demo.locator('[data-collaboration-scale="universe"]');
      assert.equal(await universe.locator("article").isVisible(), false);
      await universe.locator("summary").focus();
      await page.keyboard.press("Enter");
      const article = universe.locator("article");
      assert.equal(await article.isVisible(), true);
      assert.match(await article.innerText(), /概念层级|Conceptual level/);
      assert.equal(await article.locator("[data-collaboration-issue]").count(), 2);
      assert.match(await article.locator('[data-collaboration-issue="issue:sample-dispute"]').innerText(), /观测助手|Observation agent/);
      assert.equal(await demo.locator(`a[href="${prefix}/life/trust"]`).count(), 1);
    });
    for (const locale of ["zh", "en"]) await check(`${locale} keyboard draft and no false receipt`, async () => {
      await page.goto(new URL(locale === "en" ? "/en/life/partners" : "/life/partners", base).href, { waitUntil: "networkidle" });
      const form = page.locator("form");
      const submit = form.locator('button[type="submit"]');
      await submit.focus(); await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.activeElement?.id === "inquiry-name");
      assert.equal(await page.locator("#inquiry-name").getAttribute("aria-invalid"), "true");
      await page.locator("#inquiry-name").fill("Browser test fixture");
      await page.keyboard.press("Tab"); assert.equal(await page.locator("#inquiry-organization").evaluate((element) => element === document.activeElement), true);
      await page.locator("#inquiry-organization").fill("Synthetic browser test");
      await page.locator("#inquiry-contact").fill("browser-test@example.invalid");
      await page.locator("#inquiry-message").fill("Synthetic local inquiry draft for browser verification. No request is sent.");
      await form.locator('input[type="checkbox"]').focus(); await page.keyboard.press("Space");
      await submit.focus(); await page.keyboard.press("Enter");
      await page.locator("#inquiry-draft").waitFor({ state: "visible" });
      assert.match(await form.locator('[role="status"]').innerText(), /尚未发送|not sent/i);
      assert.doesNotMatch(await form.innerText(), /已提交|已收到|successfully submitted|successfully received/i);
      assert.match(await page.locator("#inquiry-draft").inputValue(), /browser-test@example.invalid/);
      await form.getByRole("button", { name: /复制草稿|Copy draft/ }).click();
      assert.match(await form.locator('[role="status"]').innerText(), /尚未发送|not sent/i);
      assert.equal(await page.evaluate(() => localStorage.length), 0);
      assert.equal(await page.evaluate(() => sessionStorage.length), 0);
      await form.getByRole("button", { name: /清空本页|Clear this page/ }).click();
      assert.equal(await page.locator("#inquiry-draft").count(), 0);
      assert.equal(await page.locator("#inquiry-name").inputValue(), "");
      assert.deepEqual(writes, [], "Draft and copy must not send HTTP writes");
    });
    await check("Unknown scene and page routes are 404", async () => {
      for (const path of ["/life/spaces/unknown", "/life/spaces/30", "/en/life/spaces/unknown", "/life/unknown", "/en/life/unknown", "/zh/unknown", "/zh/home", "/zh/earth/extra"]) {
        const response = await page.goto(new URL(path, base).href, { waitUntil: "domcontentloaded" });
        assert.equal(response?.status(), 404, path);
      }
    });
    await check("Unconfigured consultation endpoints remain draft-only", async () => {
      const endpoint = new URL("/life/inquiries", base).href;
      const status = await page.request.get(endpoint);
      assert.equal(status.status(), 200); assert.deepEqual(await status.json(), { mode: "draft" });
      assert.match(status.headers()["cache-control"] ?? "", /no-store/);
      for (const method of ["POST", "DELETE"]) {
        const response = await page.request.fetch(endpoint, { method, data: {} });
        assert.equal(response.status(), 503); assert.doesNotMatch(await response.text(), /"status":"stored"/);
      }
      const maintenance = await page.request.post(new URL("/life/inquiries/maintenance", base).href);
      assert.equal(maintenance.status(), 503);
      return { receiveConfigured: false, realReceipt: false, writesAccepted: false };
    });
    await check("Preview robots disallow and sitemap does not advertise pages", async () => {
      const robots = await page.request.get(new URL("/robots.txt", base).href); assert.equal(robots.status(), 200); assert.match(await robots.text(), /Disallow:\s*\//);
      const sitemap = await page.request.get(new URL("/sitemap.xml", base).href); assert.equal(sitemap.status(), 200); assert.doesNotMatch(await sitemap.text(), /<loc>/);
    });
    await check("Interactive navigation and draft controls do not contact third parties", async () => assert.deepEqual(external, []));
  } finally { await context.close(); }
}

async function accessibilityAndUnavailableSources() {
  // A halved CSS viewport with DPR 2 is a reproducible reflow alternative to
  // native browser 200% zoom, which Playwright cannot portably control. It is
  // deliberately recorded as that alternative, never as OS/browser zoom proof.
  const reflowProfile = { name: "zoom-200-reflow-alternative", width: 640, height: 500 };
  for (const profile of [...profiles, reflowProfile]) {
    const zoomAlternative = profile.name === reflowProfile.name;
    // Firefox's context scale option does not change devicePixelRatio here.
    // Use its native pixel-scale preference for this dedicated reflow browser.
    const profileBrowser = engine === "firefox" && zoomAlternative
      ? await firefox.launch({ headless: true, firefoxUserPrefs: { "layout.css.devPixelsPerPx": "2.0" } }) : browser;
    const context = await profileBrowser.newContext({ viewport: { width: profile.width, height: profile.height }, hasTouch: profile.width <= 390, deviceScaleFactor: zoomAlternative ? 2 : 1, reducedMotion: "reduce", serviceWorkers: "block" });
    const external: string[] = [];
    const mutations: string[] = [];
    await context.route("**/*", async (route) => {
      const request = route.request();
      if (new URL(request.url()).origin !== base.origin) { external.push(request.url()); await route.abort(); }
      else if (!["GET", "HEAD"].includes(request.method())) { mutations.push(request.url()); await route.abort(); }
      else await route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    diagnosticRequests.set(page, trackDiagnosticRequests(page, base.origin));
    const touchEvents: { trusted: boolean; touches: number }[] = [];
    await page.exposeFunction("__recordLifeTouch", (event: { trusted: boolean; touches: number }) => touchEvents.push(event));
    const observeTouch = () => page.evaluate(() => {
      document.addEventListener("touchstart", event => {
        (window as unknown as { __recordLifeTouch: (value: { trusted: boolean; touches: number }) => void }).__recordLifeTouch({ trusted: event.isTrusted, touches: event.touches.length });
      }, { once: true, capture: true });
    });
    try {
      for (const prefix of ["", "/en"]) await check(`${profile.name} ${prefix || "zh"} keyboard navigation and reflow`, async () => {
        try {
          await page.goto(new URL(`${prefix}/life`, base).href, { waitUntil: "networkidle" });
          const focus = await assertKeyboardEntry(page);
          // Follow real keyboard links through the visible navigation, including
          // horizontally scrollable mobile navigation. No mouse is needed.
          const navigation = page.getByRole("navigation", { name: profile.width <= 960 ? /移动端导航|Mobile navigation/ : /主导航|Main navigation/ });
          assert.equal(await navigation.isVisible(), true);
          const first = navigation.getByRole("link").first();
          await first.focus();
          const total = await navigation.getByRole("link").count();
          assert.ok(total >= 3, "Key navigation entries remain available");
          for (let index = 0; index < total; index++) {
            const link = navigation.getByRole("link").nth(index);
            assert.equal(await link.evaluate((element) => element === document.activeElement), true, "Tab reaches each visible navigation link");
            const bounds = await link.boundingBox();
            assert.ok(bounds && bounds.x >= -1 && bounds.x + bounds.width <= profile.width + 1, "Focused navigation item scrolls into view");
            if (index < total - 1) await page.keyboard.press("Tab");
          }
          const scene = page.locator(`main a[href="${prefix}/life/spaces/33"]`).first();
          await scene.focus(); await page.keyboard.press("Enter");
          await page.waitForURL(`**${prefix}/life/spaces/33`);
          await assertBlockedScene(page, "33");
          const cooperation = page.locator(`header a[href="${prefix}/life/partners"]`).first();
          await cooperation.focus(); await page.keyboard.press("Enter");
          await page.waitForURL(`**${prefix}/life/partners`);
          const name = page.locator("#inquiry-name");
          await name.focus(); await page.keyboard.type("Keyboard fixture");
          assert.equal(await name.inputValue(), "Keyboard fixture");
          await page.keyboard.press("Tab");
          assert.equal(await page.locator("#inquiry-organization").evaluate((element) => element === document.activeElement), true);
          await page.keyboard.press("Shift+Tab");
          assert.equal(await name.evaluate((element) => element === document.activeElement), true, "Keyboard users can move back out of the next field");
          assert.equal(await page.locator('button[type="submit"]').isEnabled(), true, "Draft action stays available");
          const overflow = await page.evaluate(() => ({ viewport: innerWidth, width: document.documentElement.scrollWidth, dpr: devicePixelRatio }));
          assert.ok(overflow.width <= overflow.viewport + 1, "Reflow leaves the draft form within the viewport");
          if (zoomAlternative) {
            assert.equal(overflow.viewport, 640); assert.equal(overflow.dpr, 2);
            // Keyboard traversal and reverse traversal have already been asserted
            // with the real editor focused. End that interaction before full-page
            // capture: WebKit's pending caret reveal can otherwise override the
            // screenshot helper's scroll restoration. Do not relax its timeout or
            // any keyboard, reflow, image-load or decode assertion.
            await name.blur();
            assert.equal(await name.evaluate((element) => element === document.activeElement), false, "Full-page capture starts after editing ends");
            assert.equal(await name.inputValue(), "Keyboard fixture", "Ending editing preserves the entered draft");
            await prepareFullPageImages(page);
            const screenshot = `after-${profile.name}-${prefix ? "en" : "zh"}-partners.png`;
            await page.screenshot({ path: join(output, screenshot), fullPage: true }); screenshots.push(screenshot);
            assert.equal(await page.evaluate(() => Math.abs(scrollY) < 1 && Math.abs(scrollX) < 1), true, "Full-page capture preserves the restored scroll position");
          }
          if (profile.width <= 390) {
            // Firefox/WebKit can expose maxTouchPoints=0 while native emulated
            // touch works. Require actual trusted touch events and navigation.
            const beforeTouches = touchEvents.length;
            await observeTouch();
            await page.locator(`header a[href="${prefix}/life"]`).tap();
            await page.waitForURL(`**${prefix}/life`);
            await observeTouch();
            await page.locator(`main a[href="${prefix}/life/spaces/29"]`).first().tap();
            await page.waitForURL(`**${prefix}/life/spaces/29`);
            assert.deepEqual(touchEvents.slice(beforeTouches), [{ trusted: true, touches: 1 }, { trusted: true, touches: 1 }], "Both navigation actions receive actual trusted touch input");
            await assertBlockedScene(page, "29");
          }
          return { focus, overflow, emulatedTouchNavigation: profile.width <= 390, zoom: zoomAlternative ? { percent: 200, method: "1280x1000 baseline represented by 640x500 CSS pixels and DPR 2", nativeBrowserZoomMeasured: false } : null };
        } catch (error) {
          throw await captureFailureState(page, error, "keyboard-navigation-and-reflow");
        }
      });
      await check(`${profile.name} accessible flows have no external requests or writes`, async () => { assert.deepEqual(external, []); assert.deepEqual(mutations, []); });
    } finally { diagnosticRequests.get(page)?.dispose(); await context.close(); if (profileBrowser !== browser) await profileBrowser.close(); }
  }
  // This is fault injection against the real blocked-source component, not a
  // claim that any provider scene rendered or that its readiness was observed.
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce", serviceWorkers: "block" });
  const attempted: string[] = [];
  await context.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, ...args: unknown[]) {
      if (["webgl", "webgl2", "experimental-webgl"].includes(kind)) return null;
      return Reflect.apply(original, this, [kind, ...args]);
    } as typeof original;
  });
  await context.route("**/*", async (route) => {
    if (new URL(route.request().url()).origin !== base.origin) { attempted.push(route.request().url()); await route.abort("connectionfailed"); }
    else if (!["GET", "HEAD"].includes(route.request().method())) { attempted.push(route.request().url()); await route.abort(); }
    else await route.continue();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  try {
    for (const id of sceneIds) for (const prefix of ["", "/en"]) await check(`Unavailable source / no WebGL / offline ${prefix || "zh"} scene ${id}`, async () => {
      await context.setOffline(false);
      await page.goto(new URL(`${prefix}/life/spaces/${id}`, base).href, { waitUntil: "networkidle" });
      assert.equal(await page.evaluate(() => document.createElement("canvas").getContext("webgl2")), null, "No-WebGL fault injection is effective");
      const viewer = await assertBlockedScene(page, id);
      await context.setOffline(true);
      // Copy remains a user action and never opens the external source. Denial
      // is a valid accessible outcome if the source text remains selectable.
      const copy = viewer.getByRole("button", { name: /复制原始链接|Copy original link/ });
      await copy.focus(); await page.keyboard.press("Enter");
      await page.waitForFunction(() => /链接已复制|Link copied|无法自动复制|Automatic copying is unavailable/.test(document.querySelector("[data-scene-id]")?.textContent ?? ""));
      assert.equal(await viewer.locator("code").innerText(), `http://kjlying.com:8456/scenes/${id}`);
      await assertBlockedScene(page, id);
      assert.deepEqual(attempted, [], "Unavailable scenes must not trigger third-party fetches or writes, even on interaction");
      return { fixtureOnly: true, simulatedNoWebGL: true, simulatedOffline: true, state: "blocked", capabilityBranchExercised: false, realSceneRequests: 0, realRenderOrReadinessValidated: false };
    });
  } finally { await context.close(); }
}

async function main() {
  mkdirSync(output, { recursive: true });
  const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  const chromiumExecutable = process.env.CANOPYPROOF_CHROMIUM_EXECUTABLE ?? (existsSync(chrome) ? chrome : undefined);
  let browserVersion: string | null = null;
  try {
    browser = await engines[engine].launch({ ...(engine === "chromium" && chromiumExecutable ? { executablePath: chromiumExecutable } : {}), headless: true });
    browserVersion = browser.version();
    for (const profile of profiles) await routeMatrix(profile);
    await interactions();
    await accessibilityAndUnavailableSources();
  } catch (error) { results.push({ name: `${engine} browser execution`, status: "FAIL", error: error instanceof Error ? error.stack : String(error) }); }
  finally { await browser?.close(); }
  const sourceStatus = execFileSync("git", ["status", "--porcelain", "--untracked-files=normal", "--", "apps", "packages", "services", "tests", "scripts", "package.json", "package-lock.json", "../.github/workflows"], { encoding: "utf8" }).trim();
  const report = { schemaVersion: 2, generatedAt: new Date().toISOString(), status: results.some((item) => item.status === "FAIL") ? "FAIL" : "PASS", baseUrl: base.href, runtime: { node: process.version, platform: process.platform, arch: process.arch, engine, browser: browserVersion, serverMode: process.env.LIFEPP_BROWSER_SERVER_MODE ?? "unspecified" }, matrix: { profiles, paths, plannedRouteChecks: profiles.length * paths.length }, candidateSha: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(), workingTreeUnderTest: sourceStatus !== "", sourceStatus, command: `LIFEPP_BROWSER_ENGINE=${engine} node --import tsx tests/browser/lifepp.spec.ts`, results, screenshots, measurements, limitations: [`Lab observations from one local ${engine} browser; not Lighthouse, field performance or a real-device review.`, "The 200% zoom alternative tests reflow at half a baseline CSS viewport with DPR 2; native browser/OS zoom is not measured.", "Unavailable-source checks inject no WebGL and offline conditions; this is fixture evidence, not provider outage diagnosis or real-scene acceptance.", "maxObservedInteractionDurationMs is not field INP. INP was not measured; real traffic measurement remains open.", "CLS records accumulated observed layout shifts during this bounded page load, not a full-session field percentile.", "All real third-party scene embeds remain disabled. This browser suite does not validate scene assets, navigation, rights or provider readiness.", "Center spatial interactions are subchecks within the ten existing localized Center route results. They exercise the original app software schematic; WebGL acceptance stays disabled. Downloaded unsigned synthetic JSON is not a real receipt or production authority.", "The separate MapLibre remediation spec uses Chromium; this report does not imply MapLibre coverage on the selected Life++ engine."] };
  writeFileSync(join(output, "browser-report.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ status: report.status, passed: results.filter((item) => item.status === "PASS").length, failed: results.filter((item) => item.status === "FAIL"), screenshots: screenshots.length }, null, 2));
  if (report.status !== "PASS") process.exitCode = 1;
}
main().catch((error: unknown) => { console.error(error); process.exitCode = 1; });
