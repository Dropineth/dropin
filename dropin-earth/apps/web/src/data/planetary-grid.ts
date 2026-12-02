import { cellArea, cellToChildren, cellToLatLng, cellToParent, getResolution, isPentagon, isValidCell, latLngToCell, UNITS } from "h3-js";

export type GridPoint = Readonly<{ latitude: number; longitude: number }>;
type ProjectedPoint = Readonly<{ eastMetres: number; northMetres: number }>;

export const PLANNING_GRID_WIDTH_METRES = 3_000;
export const H3_MAX_RESOLUTION = 15;
const H3_CACHE_CAPACITY = 64;
const RAD = Math.PI / 180;
const WGS84_A = 6_378_137;
const WGS84_E2 = 1 - (1 - 1 / 298.257223563) ** 2;
const WGS84_E = Math.sqrt(WGS84_E2);
const COS_STANDARD_PARALLEL = Math.cos(30 * RAD);
const CEA_SCALE = COS_STANDARD_PARALLEL / Math.sqrt(1 - WGS84_E2 / 4);

export function readGridPoint(latitude: string, longitude: string): GridPoint | null {
  const decimal = /^[+-]?(?:\d{1,3}(?:\.\d{0,8})?|\.\d{1,8})$/;
  if (!decimal.test(latitude) || !decimal.test(longitude)) return null;
  const point = { latitude: Number(latitude), longitude: Number(longitude) };
  return validPoint(point) ? point : null;
}

function validPoint({ latitude, longitude }: GridPoint) {
  return Number.isFinite(latitude) && Math.abs(latitude) <= 90 &&
    Number.isFinite(longitude) && Math.abs(longitude) <= 180;
}

function canonicalLongitude(value: number) {
  return value === 180 ? -180 : value;
}

/** EPSG:6933 (WGS 84 / NSIDC EASE-Grid 2.0 Global), ellipsoidal CEA. */
function projectPlanningPoint({ latitude, longitude }: GridPoint): ProjectedPoint {
  const sin = Math.sin(latitude * RAD);
  const esin = WGS84_E * sin;
  const q = (1 - WGS84_E2) *
    (sin / (1 - esin * esin) + Math.atanh(esin) / WGS84_E);
  return {
    eastMetres: WGS84_A * CEA_SCALE * canonicalLongitude(longitude) * RAD,
    northMetres: WGS84_A * q / (2 * CEA_SCALE),
  };
}

/**
 * Versioned equal-area planning lattice, independent of the H3 hierarchy.
 * 3 km refers to the distance across flats in EPSG:6933, not a ground distance.
 * Edges of the CRS domain clip the lattice; pole and antimeridian topology is not H3.
 */
export function readPlanningCell(point: GridPoint) {
  if (!validPoint(point)) throw new RangeError("Invalid WGS84 coordinate");
  if (Math.abs(point.latitude) > 86) return null;
  const { eastMetres, northMetres } = projectPlanningPoint(point);
  const width = PLANNING_GRID_WIDTH_METRES;
  const rowStep = Math.sqrt(3) * width / 2;
  const row = northMetres / rowStep;
  const column = eastMetres / width - row / 2;
  const diagonal = -column - row;
  let q = Math.round(column);
  let r = Math.round(row);
  const s = Math.round(diagonal);
  const dq = Math.abs(q - column);
  const dr = Math.abs(r - row);
  const ds = Math.abs(s - diagonal);
  if (dq > dr && dq > ds) q = -r - s;
  else if (dr > ds) r = -q - s;
  return {
    id: `ease6933-hex3km-v1:${q}:${r}`,
    crs: "EPSG:6933",
    widthMetres: width,
    center: { eastMetres: width * (q + r / 2), northMetres: rowStep * r },
    evidenceStatus: "unknown",
  } as const;
}

function buildH3Summary(id: string) {
  const resolution = getResolution(id);
  const [latitude, longitude] = cellToLatLng(id);
  return Object.freeze({
    id,
    resolution,
    center: Object.freeze({ latitude, longitude }),
    areaSquareMetres: cellArea(id, UNITS.m2),
    pentagon: isPentagon(id),
    parent: resolution > 0 ? cellToParent(id, resolution - 1) : null,
    children: Object.freeze(resolution < H3_MAX_RESOLUTION ? cellToChildren(id, resolution + 1) : []),
    evidenceStatus: "unknown",
  } as const);
}

const h3Cache = new Map<string, ReturnType<typeof buildH3Summary>>();

/** Expand at most one level. Never materialize a descendant tree or global grid. */
export function readH3Cell(id: string) {
  if (!/^[0-9a-f]{15}$/.test(id) || !isValidCell(id)) throw new RangeError("Invalid H3 cell");
  const cached = h3Cache.get(id);
  const summary = cached ?? buildH3Summary(id);
  if (cached) h3Cache.delete(id);
  else if (h3Cache.size === H3_CACHE_CAPACITY) {
    const oldest = h3Cache.keys().next().value;
    if (oldest !== undefined) h3Cache.delete(oldest);
  }
  h3Cache.set(id, summary);
  return summary;
}

export type H3Cell = ReturnType<typeof readH3Cell>;

export function locateH3Cell(point: GridPoint, resolution: number): H3Cell {
  if (!validPoint(point)) throw new RangeError("Invalid WGS84 coordinate");
  if (!Number.isInteger(resolution) || resolution < 0 || resolution > H3_MAX_RESOLUTION) {
    throw new RangeError("Invalid H3 resolution");
  }
  return readH3Cell(latLngToCell(point.latitude, canonicalLongitude(point.longitude), resolution));
}
