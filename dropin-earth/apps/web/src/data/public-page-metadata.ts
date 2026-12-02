import type { Metadata } from "next";
import { isProductionSite } from "./life/navigation";

export type PublicPageLanguage = { lang?: string | string[] };
export const bilingualPublicPages = ["/about", "/ecology", "/explorer", "/faq", "/feedback"] as const;

export function publicPageLocale(language: string | string[] | undefined): "en" | "zh" {
  const first = Array.isArray(language) ? language[0] : language;
  return first === "zh" || first === "zh-CN" ? "zh" : "en";
}

export function publicPageLanguages(path: string) {
  const english = `https://canopyproof.org${path}`;
  return { en: english, "zh-CN": `${english}?lang=zh`, "x-default": english };
}

export function publicPageMetadata(path: string, language: string | string[] | undefined, title: readonly [string, string], description: readonly [string, string]): Metadata {
  const zh = publicPageLocale(language) === "zh";
  const languages = publicPageLanguages(path);
  const url = languages[zh ? "zh-CN" : "en"];
  return {
    title: title[zh ? 1 : 0], description: description[zh ? 1 : 0],
    alternates: { canonical: url, languages },
    openGraph: {
      title: title[zh ? 1 : 0], description: description[zh ? 1 : 0],
      url, siteName: "CanopyProof", locale: zh ? "zh_CN" : "en_US", type: "website",
      images: [{ url: "/icon.jpg", width: 400, height: 400, alt: "CanopyProof by Dropin logo" }],
    },
    twitter: { card: "summary_large_image", title: title[zh ? 1 : 0], description: description[zh ? 1 : 0], images: ["/icon.jpg"] },
    robots: { index: isProductionSite, follow: isProductionSite },
  };
}
