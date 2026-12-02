import type { Metadata } from "next";
import { isProductionSite } from "./life/navigation";

export type PlanetaryLocale = "en" | "zh";
export const planetaryViews = ["home", "earth", "evidence", "participation", "trust"] as const;
export type PlanetaryView = typeof planetaryViews[number];
export const planetaryTitles = {
  en: { home: "Home", earth: "Explore Earth", evidence: "Evidence", participation: "Get involved", trust: "Trust & transparency" },
  zh: { home: "首页", earth: "探索地球", evidence: "环境记录", participation: "如何参与", trust: "透明说明" },
} as const;
const planetaryDescriptions: Record<PlanetaryLocale, Record<PlanetaryView, string>> = {
  en: {
    home: "Explore environmental evidence, try nature-learning activities with children and discuss a pilot for your organisation or school. Sample records are clearly labelled.",
    earth: "Explore CanopyProof’s Earth reference map, inspect spatial cells and check which environmental observations are available.",
    evidence: "Trace environmental records from their sources through review, and check the coverage and limits of each ecological layer.",
    participation: "Find current options for environmental learning, institutional collaboration and pilot enquiries.",
    trust: "Understand how CanopyProof separates environmental observations, estimates, independent verification and asset eligibility.",
  },
  zh: {
    home: "了解环境记录，和孩子体验自然观察学习，并为机构或学校咨询试点合作。示例与真实成果明确区分。",
    earth: "浏览 CanopyProof 地球参考地图，查看空间网格并核对可用的环境观测资料。",
    evidence: "追溯环境记录的数据来源与审核过程，了解各生态图层的覆盖范围和使用限制。",
    participation: "了解当前开放的环境学习、机构合作和试点咨询途径。",
    trust: "了解 CanopyProof 如何区分环境观测、估算、独立核验与资产资格。",
  },
};

export function planetaryHref(locale: PlanetaryLocale, view: PlanetaryView = "home") {
  const prefix = locale === "zh" ? "/zh" : "";
  return `${prefix}${view === "home" ? "" : `/${view}`}` || "/";
}

export function planetaryLanguages(view: PlanetaryView) {
  const english = `https://canopyproof.org${planetaryHref("en", view)}`;
  return { en: english, "zh-CN": `https://canopyproof.org${planetaryHref("zh", view)}`, "x-default": english };
}

export function planetaryMetadata(locale: PlanetaryLocale, view: PlanetaryView): Metadata {
  const path = planetaryHref(locale, view);
  const title = view === "home"
    ? (locale === "zh" ? "CanopyProof｜环境记录与自然学习" : "CanopyProof | Environmental Evidence & Learning")
    : `${planetaryTitles[locale][view]} · CanopyProof`;
  const description = planetaryDescriptions[locale][view];
  return {
    title, description,
    alternates: { canonical: `https://canopyproof.org${path}`, languages: planetaryLanguages(view) },
    openGraph: {
      title, description, url: `https://canopyproof.org${path}`, siteName: "CanopyProof",
      locale: locale === "zh" ? "zh_CN" : "en_US", type: "website",
      images: [{ url: "/icon.jpg", width: 400, height: 400, alt: "CanopyProof by Dropin logo" }],
    },
    twitter: { card: "summary_large_image", title, description, images: ["/icon.jpg"] },
    robots: { index: isProductionSite, follow: isProductionSite },
  };
}
