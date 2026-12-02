import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { planetaryHref, planetaryViews } from "../../apps/web/src/data/planetary";
import { publicExplorerRecordMetadata } from "../../apps/web/src/data/public-explorer-metadata";
import { publicPageLanguages } from "../../apps/web/src/data/public-page-metadata";
import { renderedMetadata } from "../helpers/lifepp-metadata";

test("planetary reference routes keep paired languages separate from existing Life routes", () => {
  for (const view of planetaryViews) {
    assert.equal(planetaryHref("en", view), view === "home" ? "/" : `/${view}`);
    assert.equal(planetaryHref("zh", view), view === "home" ? "/zh" : `/zh/${view}`);
  }
});

test("the sitemap advertises both languages for the Earth, evidence and public record entry points", () => {
  const { sitemap } = renderedMetadata(true);
  for (const path of ["/about", "/ecology", "/explorer", "/faq", "/feedback"]) {
    const languages = publicPageLanguages(path);
    for (const url of [languages.en, languages["zh-CN"]]) {
      const entries = sitemap.filter((entry) => entry.url === url);
      assert.equal(entries.length, 1);
      assert.deepEqual(entries[0].alternates, { languages });
    }
  }
  assert.deepEqual(sitemap.find((entry) => entry.url === "https://canopyproof.org/earth")?.alternates, {
    languages: { en: "https://canopyproof.org/earth", "zh-CN": "https://canopyproof.org/zh/earth", "x-default": "https://canopyproof.org/earth" },
  });
  assert.deepEqual(renderedMetadata(false).sitemap, []);
});

test("direct project lookup metadata cannot advertise arbitrary IDs as indexed public records", () => {
  const id = "cp_public_project_000000000000000000000000";
  const direct = publicExplorerRecordMetadata(id, "zh-CN");
  assert.equal(direct.alternates?.canonical, `https://canopyproof.org/explorer/project/${id}?lang=zh`);
  assert.equal(typeof direct.robots === "object" && direct.robots?.index, false);
  assert.equal(publicExplorerRecordMetadata("../earth?lang=en", "zh").alternates?.canonical, "https://canopyproof.org/explorer?lang=zh");
});

for (const production of [false, true]) test(`planetary metadata keeps bilingual canonical and indexing boundaries (${production})`, () => {
  const code = 'import {planetaryMetadata,planetaryViews} from "./apps/web/src/data/planetary.ts"; console.log(JSON.stringify(planetaryViews.flatMap(view => ["en","zh"].map(locale => ({locale,view,metadata:planetaryMetadata(locale,view)})))));';
  const items = JSON.parse(execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code], {
    encoding: "utf8", env: { ...process.env, NEXT_PUBLIC_CANOPYPROOF_MODE: production ? "production" : "staging", NEXT_PUBLIC_DROPIN_SITE_URL: production ? "https://canopyproof.org" : "https://preview.example.invalid" },
  }));
  assert.equal(items.length, 10);
  for (const { locale, view, metadata } of items) {
    assert.deepEqual(metadata.robots, { index: production, follow: production });
    assert.equal(metadata.alternates.canonical, `https://canopyproof.org${planetaryHref(locale, view)}`);
    assert.deepEqual(metadata.alternates.languages, {
      en: `https://canopyproof.org${planetaryHref("en", view)}`,
      "zh-CN": `https://canopyproof.org${planetaryHref("zh", view)}`,
      "x-default": `https://canopyproof.org${planetaryHref("en", view)}`,
    });
    assert.equal(metadata.openGraph.locale, locale === "zh" ? "zh_CN" : "en_US");
    assert.equal(metadata.openGraph.siteName, "CanopyProof");
    assert.equal(metadata.openGraph.images[0].url, "/icon.jpg");
    assert.equal(metadata.twitter.title, metadata.title);
    assert.equal(metadata.twitter.description, metadata.description);
    assert.deepEqual(metadata.twitter.images, ["/icon.jpg"]);
  }
});
