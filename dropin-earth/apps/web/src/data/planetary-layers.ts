import type { ReferenceText } from "./planetary-reference";

export const planetaryLayerCatalogVersion = "canopyproof.planetary-layers.v1";

type Source = Readonly<{
  name: string;
  documentation: `https://${string}`;
  edition: string | null;
}>;

type ReferenceLayer = Readonly<{
  id: "geographic-context";
  label: ReferenceText;
  status: "reference";
  source: Source;
  licence: ReferenceText;
  limitation: ReferenceText;
}>;

type EvidenceLayer = Readonly<{
  id: string;
  label: ReferenceText;
  status: "unknown";
  source: Source | null;
  limitation: ReferenceText;
}>;

export type PlanetaryLayer = ReferenceLayer | EvidenceLayer;

// Source documentation describes possible inputs. Admitting an observation
// requires its actual source version, rights, coverage and review records.
export const planetaryLayers = [
  {
    id: "geographic-context",
    label: { en: "Geographic context", zh: "地理背景" },
    status: "reference",
    source: { name: "Natural Earth", documentation: "https://www.naturalearthdata.com/about/terms-of-use/", edition: null },
    licence: { en: "Public domain for the Natural Earth outlines.", zh: "Natural Earth 轮廓数据属于公有领域。" },
    limitation: {
      en: "Simplified outlines for orientation. Positional uncertainty has not been quantified for this derivative.",
      zh: "供定位参考的简化轮廓。该衍生数据的坐标误差尚未量化。",
    },
  },
  {
    id: "terrain",
    label: { en: "Terrain", zh: "地形" },
    status: "unknown",
    source: { name: "NASA Shuttle Radar Topography Mission (SRTM)", documentation: "https://www.earthdata.nasa.gov/data/instruments/srtm", edition: null },
    limitation: { en: "An elevation model needs a documented vertical datum, void handling and accuracy assessment.", zh: "高程模型需说明垂直基准、空值处理方式与精度评估。" },
  },
  {
    id: "climate",
    label: { en: "Climate", zh: "气候" },
    status: "unknown",
    source: { name: "ECMWF ERA5", documentation: "https://www.ecmwf.int/en/forecasts/dataset/ecmwf-reanalysis-v5", edition: "ERA5" },
    limitation: { en: "Reanalysis values describe a model grid and have uncertainty at local scales.", zh: "再分析数值描述模型网格，应用于局地时有不确定性。" },
  },
  {
    id: "soil",
    label: { en: "Soil", zh: "土壤" },
    status: "unknown",
    source: { name: "ISRIC SoilGrids", documentation: "https://www.isric.org/explore/soilgrids", edition: null },
    limitation: { en: "Soil predictions need their depth interval, units and local uncertainty.", zh: "土壤预测需注明深度范围、单位及局地不确定性。" },
  },
  {
    id: "hydrology",
    label: { en: "Hydrology", zh: "水文" },
    status: "unknown",
    source: { name: "HydroBASINS", documentation: "https://www.hydrosheds.org/products/hydrobasins", edition: null },
    limitation: { en: "Catchment boundaries describe drainage context. Local flow and water quality require observations.", zh: "流域边界提供汇流背景。局地流量与水质仍需观测。" },
  },
  {
    id: "forest",
    label: { en: "Forest and land cover", zh: "森林与土地覆盖" },
    status: "unknown",
    source: { name: "ESA WorldCover", documentation: "https://esa-worldcover.org/en/data-access", edition: "2021 v200" },
    limitation: { en: "A land-cover class does not measure tree density, biomass, forest condition or restoration outcomes.", zh: "土地覆盖类别无法衡量树木密度、生物量、森林状况或修复成果。" },
  },
  {
    id: "biodiversity",
    label: { en: "Biodiversity", zh: "生物多样性" },
    status: "unknown",
    source: { name: "Global Biodiversity Information Facility (GBIF)", documentation: "https://www.gbif.org/occurrence-data", edition: null },
    limitation: { en: "Occurrence records have uneven sampling and coordinate precision. Missing records cannot establish species absence.", zh: "物种出现记录的采样密度与坐标精度不一。缺少记录无法证明物种不存在。" },
  },
  {
    id: "plant-suitability",
    label: { en: "Plant suitability", zh: "植物适生性" },
    status: "unknown",
    source: null,
    limitation: { en: "Suitability requires a species-specific model, local constraints and field validation.", zh: "适生性评估需要物种专用模型、局地限制条件与实地验证。" },
  },
  {
    id: "ecological-risk",
    label: { en: "Ecological risk", zh: "生态风险" },
    status: "unknown",
    source: { name: "NASA FIRMS", documentation: "https://firms.modaps.eosdis.nasa.gov/", edition: null },
    limitation: { en: "Satellite fire detections are one possible input. Risk and reversal assessments need wider evidence and independent review.", zh: "卫星火情探测是可用输入之一。风险与逆转评估还需更全面的证据和独立审核。" },
  },
  {
    id: "carbon-evidence",
    label: { en: "Carbon evidence", zh: "碳证据" },
    status: "unknown",
    source: { name: "IPCC inventory guidance, volume 4", documentation: "https://www.ipcc-nggip.iges.or.jp/public/2006gl/vol4.html", edition: "2006 IPCC Guidelines" },
    limitation: { en: "An annual net removals estimate needs observations, a defined baseline, a versioned method and quantified uncertainty. Issuance and retirement require separate registry records.", zh: "年度净固碳量估算需要观测数据、明确的基线、注明版本的方法和量化的不确定性。签发与注销还需各自的登记记录。" },
  },
  {
    id: "satellite",
    label: { en: "Satellite imagery", zh: "卫星影像" },
    status: "unknown",
    source: { name: "NASA Global Imagery Browse Services (GIBS)", documentation: "https://www.earthdata.nasa.gov/data/tools/gibs", edition: null },
    limitation: { en: "Record the exact product, capture time, pixel size, processing and cloud coverage before relying on imagery.", zh: "使用影像前需记录具体产品、采集时间、像元大小、处理方法及云量。" },
  },
  {
    id: "lidar",
    label: { en: "LiDAR", zh: "激光雷达（LiDAR）" },
    status: "unknown",
    source: { name: "NASA Global Ecosystem Dynamics Investigation (GEDI)", documentation: "https://www.earthdata.nasa.gov/data/instruments/gedi", edition: null },
    limitation: { en: "A LiDAR footprint or point cloud needs acquisition metadata, coverage, georeferencing and error bounds.", zh: "LiDAR 足印或点云需提供采集资料、覆盖范围、地理配准与误差范围。" },
  },
  {
    id: "3dgs",
    label: { en: "3D Gaussian splatting", zh: "三维高斯泼溅（3DGS）" },
    status: "unknown",
    source: null,
    limitation: { en: "A visual reconstruction needs its source captures, permission, coordinate system and scale before it can support measurement.", zh: "三维重建如要支持测量，需提供原始影像、使用许可、坐标系及比例尺。" },
  },
  {
    id: "field-observation",
    label: { en: "Field observations", zh: "地面观测" },
    status: "unknown",
    source: null,
    limitation: { en: "A public field record needs an acquisition date, sampling method, rights and a shareable location. Sensitive locations stay protected.", zh: "公开地面记录需具备采集日期、抽样方法、使用权利及可公开的地点。敏感位置继续受保护。" },
  },
] as const satisfies readonly PlanetaryLayer[];
