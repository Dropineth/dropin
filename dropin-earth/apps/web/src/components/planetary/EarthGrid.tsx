"use client";

import { useState, type FormEvent } from "react";
import type { GridPoint, H3Cell, readPlanningCell } from "@/data/planetary-grid";
import { planetaryPath, type PlanetaryLocale } from "@/data/planetary-reference";
import styles from "./EarthGrid.module.css";

type Result = {
  point: GridPoint;
  h3: H3Cell;
  planning: ReturnType<typeof readPlanningCell>;
};

const levels = Array.from({ length: 16 }, (_, level) => level);
const initialPoint = { latitude: "6.8", longitude: "-5.3" };
const coordinateInput = (value: number) => value.toFixed(8);

export function EarthGrid({ locale, selectedPoint }: { locale: PlanetaryLocale; selectedPoint: GridPoint | null }) {
  const t = (en: string, zh: string) => locale === "zh" ? zh : en;
  const [previousPoint, setPreviousPoint] = useState(selectedPoint);
  const [input, setInput] = useState(initialPoint);
  const [resolution, setResolution] = useState(4);
  const [result, setResult] = useState<Result | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<"coordinate" | "unavailable" | null>(null);

  if (previousPoint !== selectedPoint) {
    setPreviousPoint(selectedPoint);
    if (selectedPoint) {
      setInput({ latitude: coordinateInput(selectedPoint.latitude), longitude: coordinateInput(selectedPoint.longitude) });
      setError(null);
    }
  }

  async function query(cellId?: string) {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      // H3 is only needed after a search or drilldown. The globe and evidence
      // catalogue do not need the index bundle in their initial payload.
      const grid = await import("@/data/planetary-grid");
      if (cellId) {
        const h3 = grid.readH3Cell(cellId);
        const point = h3.center;
        setResolution(h3.resolution);
        setInput({ latitude: coordinateInput(point.latitude), longitude: coordinateInput(point.longitude) });
        setResult({ point, h3, planning: grid.readPlanningCell(point) });
      } else {
        const point = grid.readGridPoint(input.latitude.trim(), input.longitude.trim());
        if (point === null) {
          setError("coordinate");
          return;
        }
        setResult({ point, h3: grid.locateH3Cell(point, resolution), planning: grid.readPlanningCell(point) });
      }
    } catch {
      setError("unavailable");
    } finally {
      setPending(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void query();
  }

  const format = new Intl.NumberFormat(locale === "zh" ? "zh-CN" : "en", { maximumSignificantDigits: 6 });
  const area = result && (result.h3.areaSquareMetres >= 1_000_000
    ? `${format.format(result.h3.areaSquareMetres / 1_000_000)} km²`
    : `${format.format(result.h3.areaSquareMetres)} m²`);

  return <section className={styles.section} id="grid" aria-labelledby="grid-heading">
    <header className={styles.heading}>
      <h2 id="grid-heading">{t("Find a grid cell", "查询空间网格")}</h2>
      <p>{t("Select a point on the globe or enter WGS84 coordinates. Change H3 resolution to explore scales from continental context to individual sites.", "在地球上选点，或输入 WGS84 坐标。可通过 H3 分辨率，从大洲范围逐级查看具体地点。")}</p>
    </header>
    <form className={styles.form} onSubmit={submit} aria-describedby="grid-coordinate-hint">
      <label>{t("Latitude", "纬度")}<input name="latitude" inputMode="decimal" value={input.latitude} onChange={event => setInput({ ...input, latitude: event.target.value })} maxLength={13} required /></label>
      <label>{t("Longitude", "经度")}<input name="longitude" inputMode="decimal" value={input.longitude} onChange={event => setInput({ ...input, longitude: event.target.value })} maxLength={13} required /></label>
      <label>{t("H3 resolution", "H3 分辨率")}<select value={resolution} onChange={event => setResolution(Number(event.target.value))}>
        {levels.map(level => <option key={level} value={level}>R{level}</option>)}
      </select></label>
      <button type="submit" disabled={pending}>{pending ? t("Calculating…", "计算中…") : t("Find cell", "查询网格")}</button>
    </form>
    <p id="grid-coordinate-hint" className={styles.hint}>{t("Decimal degrees. Latitude −90 to 90, longitude −180 to 180. Globe picks are approximate.", "使用十进制度。纬度 −90 至 90，经度 −180 至 180。地球选点仅为近似位置。")}</p>
    {error && <p className={styles.error} role="alert">{error === "coordinate"
      ? t("Enter valid latitude and longitude values with up to eight decimal places.", "请输入有效的经纬度，小数位最多八位。")
      : t("The grid calculator could not load. Try again.", "暂时无法加载网格计算，请重试。")}</p>}
    <div aria-live="polite" aria-atomic="true" className={styles.status}>
      {result && <p>{t("Result", "查询结果")} · {coordinateInput(result.point.latitude)}, {coordinateInput(result.point.longitude)} · {t("Environmental data unknown", "环境数据未知")}</p>}
    </div>
    {result && <div className={styles.results} aria-busy={pending}>
      <section className={styles.result} aria-labelledby="h3-heading" data-h3-resolution={result.h3.resolution}>
        <h3 id="h3-heading">H3 · R{result.h3.resolution}</h3>
        <dl>
          <div><dt>{t("Cell ID", "网格编号")}</dt><dd><code>{result.h3.id}</code></dd></div>
          <div><dt>{t("Cell area", "网格面积")}</dt><dd>{area}</dd></div>
          <div><dt>{t("Cell topology", "网格拓扑")}</dt><dd>{result.h3.pentagon ? t("Pentagon", "五边形") : t("Hexagon", "六边形")}</dd></div>
        </dl>
        <div className={styles.drill}>
          {result.h3.parent && <button type="button" onClick={() => void query(result.h3.parent ?? undefined)} disabled={pending}>{t("Parent cell", "上一级网格")} · R{result.h3.resolution - 1}</button>}
          {result.h3.children.length > 0 && <details key={result.h3.id}>
            <summary>{t("Child cells", "下一级网格")} · R{result.h3.resolution + 1}</summary>
            <ul>{result.h3.children.map(id => <li key={id}><button type="button" disabled={pending} onClick={() => void query(id)}><code>{id}</code></button></li>)}</ul>
          </details>}
        </div>
      </section>
      <section className={styles.result} aria-labelledby="planning-heading">
        <h3 id="planning-heading">{t("3 km planning grid", "3 公里生态规划网格")}</h3>
        {result.planning
          ? <dl>
            <div><dt>{t("Cell ID", "网格编号")}</dt><dd><code>{result.planning.id}</code></dd></div>
            <div><dt>{t("Coordinate system", "坐标参考系")}</dt><dd>{result.planning.crs}</dd></div>
            <div><dt>{t("Width across flats", "投影对边距")}</dt><dd>3 km</dd></div>
          </dl>
          : <p>{t("This point is outside the planning grid’s 86°S–86°N projection domain. The H3 result is still available.", "该点超出规划网格南纬 86° 至北纬 86° 的投影适用范围，仍可查看 H3 结果。")}</p>}
        <p>{t("This separate equal-area grid supports regional planning. Its width is measured in the projection. Review site surveys for ground distances and boundaries.", "独立的等面积网格用于区域规划，宽度按投影平面计算。地面距离和地块边界请查阅现场测绘资料。")}</p>
      </section>
    </div>}
    <p className={styles.hint}>{t("This tool calculates spatial index geometry. Published observations, AHIN infrastructure mappings and carbon evidence require their own authorized sources.", "本工具计算空间网格几何。公开观测、AHIN 基础设施映射及碳证据须分别查验获得授权的来源。")}</p>
    <nav className={styles.links} aria-label={t("Earth sources and records", "地球图层来源与记录")}>
      <a href={planetaryPath("/evidence#planetary-sources", locale)}>{t("Layer sources", "图层来源")}</a>
      <a href={locale === "zh" ? "/explorer?lang=zh" : "/explorer"}>{t("Public records", "公开记录")}</a>
      <a href={locale === "zh" ? "/ecology?lang=zh#methodology" : "/ecology#methodology"}>{t("Ecology methods", "生态方法")}</a>
    </nav>
  </section>;
}
