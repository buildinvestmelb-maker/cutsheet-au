import type {
  DemGridData,
  GeotechBorehole,
  GeotechConfig,
  SubsurfaceStrataSummary,
} from '../types/terrain';

export const DEFAULT_GEOTECH_CONFIG: GeotechConfig = {
  enabled: false,
  topsoilDepthM: 0.25,
  weatheredRockDepthM: 1.4,
  hardRockDepthM: 2.5,
  weatheredRockRateAudPerM3: 45,
  hardRockRateAudPerM3: 165,
  boreholes: [],
};

function clampDepth(v: number, fallback: number, min = 0, max = 30): number {
  if (!Number.isFinite(v)) return fallback;
  return Math.max(min, Math.min(max, v));
}

function clampRate(v: number, fallback: number): number {
  if (!Number.isFinite(v)) return fallback;
  return Math.max(0, Math.min(2000, v));
}

/**
 * Interpolates 3 subsurface depth horizons (Topsoil, Weathered Rock, Hard Rock) at a given
 * metric coordinate using Inverse Distance Weighting (IDW, p = 2) across user-placed boreholes,
 * falling back cleanly to uniform parametric horizons when no boreholes exist.
 */
export function sampleHorizonsAtMetric(
  easting: number,
  northing: number,
  config: GeotechConfig,
): { topsoilM: number; weatheredM: number; hardM: number } {
  const bhs = config.boreholes;
  if (!bhs || bhs.length === 0) {
    const t = clampDepth(config.topsoilDepthM, 0.25, 0, 5);
    const w = Math.max(t, clampDepth(config.weatheredRockDepthM, 1.4, 0, 20));
    const h = Math.max(w, clampDepth(config.hardRockDepthM, 2.5, 0, 30));
    return { topsoilM: t, weatheredM: w, hardM: h };
  }

  if (bhs.length === 1) {
    const b = bhs[0];
    const t = clampDepth(b.topsoilDepthM, 0.25, 0, 5);
    const w = Math.max(t, clampDepth(b.weatheredRockDepthM, 1.4, 0, 20));
    const h = Math.max(w, clampDepth(b.hardRockDepthM, 2.5, 0, 30));
    return { topsoilM: t, weatheredM: w, hardM: h };
  }

  let wSum = 0;
  let tSum = 0;
  let wrSum = 0;
  let hrSum = 0;

  for (let i = 0; i < bhs.length; i++) {
    const b = bhs[i];
    const dx = easting - b.easting;
    const dy = northing - b.northing;
    const d2 = dx * dx + dy * dy;
    if (d2 < 0.25) {
      const t = clampDepth(b.topsoilDepthM, 0.25, 0, 5);
      const w = Math.max(t, clampDepth(b.weatheredRockDepthM, 1.4, 0, 20));
      const h = Math.max(w, clampDepth(b.hardRockDepthM, 2.5, 0, 30));
      return { topsoilM: t, weatheredM: w, hardM: h };
    }
    const weight = 1 / d2;
    wSum += weight;
    tSum += weight * clampDepth(b.topsoilDepthM, 0.25, 0, 5);
    wrSum += weight * clampDepth(b.weatheredRockDepthM, 1.4, 0, 20);
    hrSum += weight * clampDepth(b.hardRockDepthM, 2.5, 0, 30);
  }

  const t = wSum > 0 ? tSum / wSum : 0.25;
  const w = Math.max(t, wSum > 0 ? wrSum / wSum : 1.4);
  const h = Math.max(w, wSum > 0 ? hrSum / wSum : 2.5);
  return { topsoilM: t, weatheredM: w, hardM: h };
}

/**
 * Splits gross cut earthworks into 4 physical geotechnical strata bands:
 * 1. Topsoil Strip
 * 2. Rip-able Soil / Clay
 * 3. Weathered / Rippable Rock
 * 4. Hard Rock (Hydraulic Hammer / Rock Breaker)
 * Also produces 3D subsurface elevation grids for WebGL rock horizon cutaway rendering.
 */
export function computeSubsurfaceStrata(
  grid: DemGridData,
  cutFillGrid: Float32Array,
  config: GeotechConfig,
): SubsurfaceStrataSummary {
  const n = grid.width * grid.height;
  const hardRockSurfaceGrid = new Float32Array(n);
  const weatheredRockSurfaceGrid = new Float32Array(n);
  hardRockSurfaceGrid.fill(Number.NaN);
  weatheredRockSurfaceGrid.fill(Number.NaN);

  const cellAreaM2 = grid.cellSizeX * grid.cellSizeY;
  const effectiveCellArea =
    grid.polygonAreaM2 > 0 && grid.sitePixelCount > 0
      ? grid.polygonAreaM2 / grid.sitePixelCount
      : cellAreaM2;

  const hasBoreholes = config.boreholes.length > 0;
  const defaultT = clampDepth(config.topsoilDepthM, 0.25, 0, 5);
  const defaultW = Math.max(defaultT, clampDepth(config.weatheredRockDepthM, 1.4, 0, 20));
  const defaultH = Math.max(defaultW, clampDepth(config.hardRockDepthM, 2.5, 0, 30));

  let topsoilCutM3 = 0;
  let soilClayCutM3 = 0;
  let weatheredRockCutM3 = 0;
  let hardRockCutM3 = 0;
  let maxRockCutDepthM = 0;

  for (let r = 0; r < grid.height; r++) {
    const ny = grid.originY - (r + 0.5) * grid.cellSizeY;
    const rowOff = r * grid.width;
    for (let c = 0; c < grid.width; c++) {
      const idx = rowOff + c;
      const z = grid.dtm[idx];
      if (!Number.isFinite(z)) continue;

      let dTop = defaultT;
      let dWeathered = defaultW;
      let dHard = defaultH;
      if (hasBoreholes) {
        const ex = grid.originX + (c + 0.5) * grid.cellSizeX;
        const h = sampleHorizonsAtMetric(ex, ny, config);
        dTop = h.topsoilM;
        dWeathered = h.weatheredM;
        dHard = h.hardM;
      }

      weatheredRockSurfaceGrid[idx] = z - dWeathered;
      hardRockSurfaceGrid[idx] = z - dHard;

      if (grid.siteMask[idx] !== 1) continue;
      const cutDepth = cutFillGrid[idx];
      if (!Number.isFinite(cutDepth) || cutDepth <= 0) continue;

      const topH = Math.min(cutDepth, dTop);
      const clayH = Math.max(0, Math.min(cutDepth, dWeathered) - dTop);
      const wRockH = Math.max(0, Math.min(cutDepth, dHard) - dWeathered);
      const hRockH = Math.max(0, cutDepth - dHard);

      topsoilCutM3 += topH * effectiveCellArea;
      soilClayCutM3 += clayH * effectiveCellArea;
      weatheredRockCutM3 += wRockH * effectiveCellArea;
      hardRockCutM3 += hRockH * effectiveCellArea;

      if (wRockH + hRockH > maxRockCutDepthM) {
        maxRockCutDepthM = wRockH + hRockH;
      }
    }
  }

  const totalCutM3 = topsoilCutM3 + soilClayCutM3 + weatheredRockCutM3 + hardRockCutM3;
  const weatheredRate = clampRate(config.weatheredRockRateAudPerM3, 45);
  const hardRate = clampRate(config.hardRockRateAudPerM3, 165);
  const weatheredRockAud = weatheredRockCutM3 * weatheredRate;
  const hardRockAud = hardRockCutM3 * hardRate;
  const rockExtraAud = weatheredRockAud + hardRockAud;

  const boreholeCount = config.boreholes.length;
  const isBoreholeInterpolated = boreholeCount > 0;
  const honestyLabel =
    boreholeCount >= 2
      ? `Borehole-Interpolated (IDW · ${boreholeCount} BH)`
      : boreholeCount === 1
        ? 'Borehole-Anchored (1 BH)'
        : 'Parametric Assumption (Verify via Geotech Log)';

  return {
    topsoilCutM3,
    soilClayCutM3,
    weatheredRockCutM3,
    hardRockCutM3,
    totalCutM3,
    weatheredRockAud,
    hardRockAud,
    rockExtraAud,
    hardRockSurfaceGrid,
    weatheredRockSurfaceGrid,
    isBoreholeInterpolated,
    boreholeCount,
    maxRockCutDepthM,
    honestyLabel,
  };
}

/**
 * Helper to create a new borehole record with sanitized defaults at any map coordinate.
 */
export function createGeotechBorehole(options: {
  existingCount: number;
  easting: number;
  northing: number;
  lng: number;
  lat: number;
  config: GeotechConfig;
}): GeotechBorehole {
  const num = options.existingCount + 1;
  return {
    id: `bh-${Date.now()}-${num}`,
    label: `BH-${num}`,
    easting: options.easting,
    northing: options.northing,
    lng: options.lng,
    lat: options.lat,
    topsoilDepthM: clampDepth(options.config.topsoilDepthM, 0.25, 0, 5),
    weatheredRockDepthM: clampDepth(options.config.weatheredRockDepthM, 1.4, 0, 20),
    hardRockDepthM: clampDepth(options.config.hardRockDepthM, 2.5, 0, 30),
  };
}
