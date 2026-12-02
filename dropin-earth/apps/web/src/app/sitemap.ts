import { lifeRoutes, isProductionSite } from "../data/life/navigation";
import type { MetadataRoute } from "next";
import { planetaryHref, planetaryLanguages, planetaryViews } from "../data/planetary";
import { publicPageLanguages } from "../data/public-page-metadata";

const bilingualPublicPages = ["/about", "/ecology", "/explorer", "/faq", "/feedback"] as const;

const routes = [
  "",
  "/earth",
  "/evidence",
  "/participation",
  "/trust",
  "/zh",
  "/zh/earth",
  "/zh/evidence",
  "/zh/participation",
  "/zh/trust",
  "/dashboard/global",
  "/funding",
  "/governance",
  "/mobile/report",
  "/partners",
  "/reports/esg",
  "/risk",
  "/status",
  "/terra",
] as const;

export default function sitemap(): MetadataRoute.Sitemap {
  if (!isProductionSite) return [];
  const planetaryAlternates = new Map(planetaryViews.flatMap(view => {
    const languages = planetaryLanguages(view);
    return (["en", "zh"] as const).map(locale => [planetaryHref(locale, view), { languages }] as const);
  }));
  const publicAlternates = new Map<string, { languages: ReturnType<typeof publicPageLanguages> }>(bilingualPublicPages.flatMap((route) => {
    const languages = publicPageLanguages(route);
    return [[route, { languages }], [`${route}?lang=zh`, { languages }]] as const;
  }));
  return [...routes, ...publicAlternates.keys(), ...lifeRoutes, ...lifeRoutes.map(route => `/en${route}`)].map((route) => ({
    url: `https://canopyproof.org${route || "/"}`,
    ...(lifeRoutes.includes(route.replace(/^\/en/, "")) ? { alternates: { languages: { "zh-CN": `https://canopyproof.org${route.replace(/^\/en/, "")}`, en: `https://canopyproof.org/en${route.replace(/^\/en/, "")}` } } } : { lastModified: new Date("2026-05-17T00:00:00.000Z") }),
    ...(planetaryAlternates.has(route || "/") ? { alternates: planetaryAlternates.get(route || "/"), lastModified: new Date("2026-10-11T00:00:00.000Z") } : {}),
    ...(publicAlternates.has(route) ? { alternates: publicAlternates.get(route) } : {}),
    changeFrequency: route === "" ? "weekly" : "monthly",
    priority: route === "" ? 1 : 0.7,
  }));
}
