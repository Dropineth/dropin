import { planetaryLayerCatalogVersion, planetaryLayers, type PlanetaryLayer } from "@/data/planetary-layers";
import type { PlanetaryLocale } from "@/data/planetary-reference";
import styles from "./PlanetaryLayerCatalog.module.css";

function LayerEntry({ layer, locale }: { layer: PlanetaryLayer; locale: PlanetaryLocale }) {
  const t = (en: string, zh: string) => locale === "zh" ? zh : en;
  const reference = layer.status === "reference";
  const unknown = t("Unknown", "未知");
  const fields = [
    [t("Admitted observation version", "已接纳的观测版本"), unknown],
    [t("Observation date", "观测日期"), unknown],
    [t("Spatial resolution", "空间分辨率"), unknown],
    [t("Coverage", "覆盖情况"), reference ? t("Generalized geographic outlines", "简化地理轮廓") : unknown],
    [t("Uncertainty", "不确定性"), reference ? layer.limitation[locale] : unknown],
    [t("Use rights on this portal", "本门户使用许可"), reference ? layer.licence[locale] : unknown],
    [t("Independent verification", "独立核验"), t("No verification record", "暂无核验记录")],
  ];

  return <details className={styles.entry} data-layer={layer.id} data-coverage={layer.status}>
    <summary>
      <span>{layer.label[locale]}</span>
      <span className={styles.state}>{reference ? t("Reference", "地理参考") : unknown}</span>
    </summary>
    <div className={styles.entryBody}>
      <div className={styles.source}>
        <p className={styles.sourceLabel}>{reference ? t("Source used here", "本门户使用的来源") : t("Source documentation", "来源文档")}</p>
        {layer.source ? <>
          <a href={layer.source.documentation} referrerPolicy="no-referrer">{layer.source.name}</a>
          {layer.source.edition && <p className={styles.metadata}>{t("Documented edition", "文档标注版本")} · {layer.source.edition}</p>}
        </> : <p className={styles.metadata}>{t("No source selected", "尚未选定来源")}</p>}
        {!reference && <p className={styles.metadata}>{layer.limitation[locale]}</p>}
      </div>
      <dl className={styles.fields}>
        {fields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
      </dl>
    </div>
  </details>;
}

export function PlanetaryLayerCatalog({ locale }: { locale: PlanetaryLocale }) {
  const t = (en: string, zh: string) => locale === "zh" ? zh : en;

  return <section className={styles.catalog} id="planetary-sources" aria-labelledby="planetary-sources-title" data-catalog-version={planetaryLayerCatalogVersion}>
    <header className={styles.heading}>
      <h2 id="planetary-sources-title">{t("Layer sources and coverage", "图层来源与覆盖情况")}</h2>
      <p>{t("Check what is available from each source. An unknown layer has no admitted observation here, so its values and coverage cannot be inferred.", "查看每项来源的可用资料。标为未知的图层在此暂无已接纳的观测，因此无法推断其数值或覆盖情况。")}</p>
    </header>
    <div className={styles.entries}>
      {planetaryLayers.map(layer => <LayerEntry key={layer.id} layer={layer} locale={locale} />)}
    </div>
    <p className={styles.version}>{t("Catalogue version", "目录版本")} · <code>{planetaryLayerCatalogVersion}</code></p>
  </section>;
}
