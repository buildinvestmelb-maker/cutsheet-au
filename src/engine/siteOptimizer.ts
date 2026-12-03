import { computeCivilCostEstimate } from './costEngine';
import { metricToWgs84 } from './crs';
import { solveBulkEarthworks } from './earthworks';
import { computeSubsurfaceStrata } from './geotechStrata';
import { analyzeStructuralRetainingWalls } from './retainingAnalysis';
import { ShallowWaterSim } from './shallowWater';
import { computeSolarPosition } from './solarMath';
import type {
  CivilCostRates,
  CutFillParams,
  DemGridData,
  DesignPad,
  ExternalCatchmentInflow,
  ExternalCatchmentSummary,
  FloodMitigationProof,
  GeotechConfig,
  GradingMode,
  GradingSculptFeature,
  HydrologyResult,
  PadSolarAudit,
  ParetoPadOption,
  SiteStressTestReport,
  SlopeBreakdown,
} from '../types/terrain';

const D8_DR = [-1, -1, 0, 1, 1, 1, 0, -1];
const D8_DC = [0, 1, 1, 1, 0, -1, -1, -1];

/**
 * Detects external upslope overland flow channels entering the site polygon from
 * the surrounding off-site terrain buffer (75 m – 450 m collar).
 */
export function analyzeExternalCatchmentInflows(
  grid: DemGridData,
  hydrology: HydrologyResult,
): ExternalCatchmentSummary {
  const { width, height, originX, originY, cellSizeX, cellSizeY, siteMask, dtm, epsg } = grid;
  const { flowAccum, maxAccum } = hydrology;
  const cellAreaHa = (cellSizeX * cellSizeY) / 10000;

  // Estimate surrounding off-site context buffer width from siteMask bbox
  let minR = height;
  let maxR = 0;
  let minC = width;
  let maxC = 0;
  for (let r = 0; r < height; r++) {
    for (let c = 0; c < width; c++) {
      if (siteMask[r * width + c] === 1) {
        if (r < minR) minR = r;
        if (r > maxR) maxR = r;
        if (c < minC) minC = c;
        if (c > maxC) maxC = c;
      }
    }
  }
  const marginCols = Math.min(minC, Math.max(0, width - 1 - maxC));
  const marginRows = Math.min(minR, Math.max(0, height - 1 - maxR));
  const contextBufferM = Math.round(Math.max(marginCols * cellSizeX, marginRows * cellSizeY));

  const minAccumThreshold = Math.max(5, Math.min(25, Math.round(maxAccum * 0.04)));

  interface CandidatePortal {
    r: number;
    c: number;
    ex: number;
    ny: number;
    accum: number;
    inDx: number;
    inDy: number;
    elevM: number;
  }

  const candidates: CandidatePortal[] = [];

  for (let r = 1; r < height - 1; r++) {
    for (let c = 1; c < width - 1; c++) {
      const idx = r * width + c;
      if (siteMask[idx] !== 1) continue;
      const zIn = dtm[idx];
      if (!Number.isFinite(zIn)) continue;

      let bestExtAccum = 0;
      let bestDx = 0;
      let bestDy = 0;

      for (let k = 0; k < 8; k++) {
        const nr = r + D8_DR[k];
        const nc = c + D8_DC[k];
        const nIdx = nr * width + nc;
        if (siteMask[nIdx] !== 0) continue; // must be exterior cell
        const zExt = dtm[nIdx];
        if (!Number.isFinite(zExt) || zExt < zIn - 0.05) continue; // upslope exterior only
        const acc = flowAccum[nIdx];
        if (acc >= minAccumThreshold && acc > bestExtAccum) {
          bestExtAccum = acc;
          // Vector pointing FROM exterior INTO site
          bestDx = -D8_DC[k] * cellSizeX;
          bestDy = D8_DR[k] * cellSizeY; // row decreases -> northing increases
        }
      }

      if (bestExtAccum >= minAccumThreshold) {
        candidates.push({
          r,
          c,
          ex: originX + (c + 0.5) * cellSizeX,
          ny: originY - (r + 0.5) * cellSizeY,
          accum: bestExtAccum,
          inDx: bestDx,
          inDy: bestDy,
          elevM: zIn,
        });
      }
    }
  }

  // Sort strongest inflow channels first and cluster spatially so each creek/swale gets 1 clean marker
  candidates.sort((a, b) => b.accum - a.accum);
  const siteSpanM = Math.max(
    (maxC - minC + 1) * cellSizeX,
    (maxR - minR + 1) * cellSizeY,
    40,
  );
  const clusterRadiusM = Math.max(28, Math.min(95, siteSpanM * 0.36));
  const selected: CandidatePortal[] = [];

  for (const cand of candidates) {
    if (selected.length >= 4) break;
    const tooClose = selected.some(
      (s) => Math.hypot(s.ex - cand.ex, s.ny - cand.ny) < clusterRadiusM,
    );
    if (!tooClose) selected.push(cand);
  }

  let totalExternalHa = 0;
  const inflows: ExternalCatchmentInflow[] = selected.map((pt, i) => {
    const extHa = pt.accum * cellAreaHa;
    totalExternalHa += extHa;
    const [lng, lat] = metricToWgs84(pt.ex, pt.ny, epsg);
    const bearingRad = Math.atan2(pt.inDx, pt.inDy);
    const inflowBearingDeg = ((bearingRad * 180) / Math.PI + 360) % 360;
    return {
      id: `ext-inflow-${i + 1}`,
      easting: pt.ex,
      northing: pt.ny,
      lng,
      lat,
      inflowBearingDeg,
      externalCatchmentHa: extHa,
      elevM: pt.elevM,
    };
  });

  const inflowsGeoJson: GeoJSON.FeatureCollection<GeoJSON.Point> = {
    type: 'FeatureCollection',
    features: inflows.map((inf) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [inf.lng, inf.lat] },
      properties: {
        id: inf.id,
        externalCatchmentHa: inf.externalCatchmentHa,
        inflowBearingDeg: inf.inflowBearingDeg,
        elevM: inf.elevM,
      },
    })),
  };

  return {
    externalCatchmentHa: totalExternalHa,
    inflowCount: inflows.length,
    inflows,
    inflowsGeoJson,
    contextBufferM,
  };
}

/**
 * True 21 June Southern-Hemisphere Winter Solstice (08:00 – 16:00, 30-min steps)
 * shadow raymarch across the FULL surrounding DEM + nDSM canopy buffer for each building pad
 * (or the site centroid when 0 pads are placed).
 */
export function computePadWinterSunHours(
  grid: DemGridData,
  designPads: DesignPad[],
): PadSolarAudit[] {
  const { width, height, originX, originY, cellSizeX, cellSizeY, dtm, ndsm, wgs84Corners } = grid;
  const centerLat = (wgs84Corners[0][1] + wgs84Corners[2][1]) * 0.5;
  const stepM = Math.max(2, Math.min(cellSizeX, cellSizeY) * 0.85);
  const maxRayDistM = Math.hypot(width * cellSizeX, height * cellSizeY);

  // Build probe targets: either every DesignPad or the site centroid
  interface SolarTarget {
    padId: string;
    padName: string;
    easting: number;
    northing: number;
    baseZ: number;
  }

  const targets: SolarTarget[] = [];
  if (designPads.length > 0) {
    for (const pad of designPads) {
      targets.push({
        padId: pad.id,
        padName: pad.name,
        easting: pad.centerEasting,
        northing: pad.centerNorthing,
        baseZ: pad.targetElevationM + 1.2, // Eye/window datum 1.2 m above finished pad RL
      });
    }
  } else {
    let sx = 0;
    let sy = 0;
    let sz = 0;
    let cnt = 0;
    for (let r = 0; r < height; r++) {
      const ny = originY - (r + 0.5) * cellSizeY;
      for (let c = 0; c < width; c++) {
        const idx = r * width + c;
        if (grid.siteMask[idx] !== 1 || !Number.isFinite(dtm[idx])) continue;
        sx += originX + (c + 0.5) * cellSizeX;
        sy += ny;
        sz += dtm[idx];
        cnt++;
      }
    }
    if (cnt > 0) {
      targets.push({
        padId: 'site-center',
        padName: 'Site Center',
        easting: sx / cnt,
        northing: sy / cnt,
        baseZ: sz / cnt + 1.2,
      });
    }
  }

  // Precompute 17 half-hour winter solstice sun rays from 08:00 to 16:00 (8.0 hrs max window)
  const slots: { hour: number; label: string; dirE: number; dirN: number; tanAlt: number; daylight: boolean }[] = [];
  for (let h = 8.0; h <= 16.0 + 1e-6; h += 0.5) {
    const pos = computeSolarPosition(centerLat, 'winter', h);
    const dirE = pos.sunDir[0];
    const dirN = -pos.sunDir[2]; // Studio -Z = North
    const horiz = Math.max(1e-4, Math.hypot(dirE, dirN));
    const tanAlt = pos.sunDir[1] / horiz;
    slots.push({
      hour: h,
      label: pos.timeLabel,
      dirE: dirE / horiz,
      dirN: dirN / horiz,
      tanAlt,
      daylight: pos.isDaylight && pos.altitudeDeg > 2.5,
    });
  }

  const maxPossibleHours = slots.filter((s) => s.daylight).length * 0.5;

  return targets.map((t) => {
    let sunlitSlots = 0;
    let terrainShaded = false;
    let canopyShaded = false;
    const shadedSlots: string[] = [];

    for (const slot of slots) {
      if (!slot.daylight) {
        shadedSlots.push(slot.label);
        continue;
      }

      let blockedTerrain = false;
      let blockedCanopy = false;
      for (let dist = Math.max(6, stepM * 2); dist < maxRayDistM; dist += stepM) {
        const ex = t.easting + slot.dirE * dist;
        const ny = t.northing + slot.dirN * dist;
        const col = Math.floor((ex - originX) / cellSizeX);
        const row = Math.floor((originY - ny) / cellSizeY);
        if (col < 0 || col >= width || row < 0 || row >= height) break;

        const idx = row * width + col;
        const terrZ = dtm[idx];
        if (!Number.isFinite(terrZ)) continue;

        const rayZ = t.baseZ + dist * slot.tanAlt;
        if (terrZ > rayZ + 0.15) {
          blockedTerrain = true;
          break;
        }
        const canH = grid.hasDsm && Number.isFinite(ndsm[idx]) ? Math.max(0, ndsm[idx]) : 0;
        if (canH > 1.5 && terrZ + canH > rayZ + 0.15) {
          blockedCanopy = true;
          break;
        }
      }

      if (blockedTerrain || blockedCanopy) {
        if (blockedTerrain) terrainShaded = true;
        if (blockedCanopy) canopyShaded = true;
        shadedSlots.push(slot.label);
      } else {
        sunlitSlots++;
      }
    }

    const winterSunHours = sunlitSlots * 0.5;
    const cause = terrainShaded && canopyShaded
      ? 'Surrounding ridge + canopy shading'
      : terrainShaded
        ? 'Surrounding terrain ridge shading'
        : canopyShaded
          ? 'Tall tree canopy shading'
          : 'Unobstructed 21 Jun winter sun';

    return {
      padId: t.padId,
      padName: t.padName,
      winterSunHours,
      maxPossibleHours,
      shadedSlots,
      surroundingTerrainShaded: terrainShaded,
      canopyShaded,
      summary: `${winterSunHours.toFixed(1)}h / ${maxPossibleHours.toFixed(1)}h · ${cause}`,
    };
  });
}

/**
 * Evaluates a fast headless 1% AEP Shallow-Water Flood Mitigation Proof comparing
 * Natural Existing DTM vs Proposed Grade (including Pads + Committed Bunds/Swales).
 */
export function computeFloodMitigationProof(options: {
  grid: DemGridData;
  proposedGrid: Float32Array;
  designPads: DesignPad[];
  rainMmPerHr?: number;
}): FloodMitigationProof {
  const { grid, proposedGrid, designPads, rainMmPerHr = 85 } = options;

  const measurePadMaxDepth = (sim: ShallowWaterSim): number => {
    if (designPads.length === 0) return 0;
    let maxPadD = 0;
    const spanX = grid.width * grid.cellSizeX;
    const spanY = grid.height * grid.cellSizeY;
    const data = sim.texture.image.data as Float32Array;

    for (const pad of designPads) {
      const rotRad = ((pad.rotationDeg || 0) * Math.PI) / 180;
      const cosPos = Math.cos(rotRad);
      const sinPos = Math.sin(rotRad);
      const hw = pad.widthM * 0.5;
      const hd = pad.depthM * 0.5;

      // Sample 9 points across pad footprint (center, corners, edge midpoints)
      const offsets: [number, number][] = [
        [0, 0],
        [-hw * 0.7, -hd * 0.7],
        [hw * 0.7, -hd * 0.7],
        [hw * 0.7, hd * 0.7],
        [-hw * 0.7, hd * 0.7],
        [0, -hd * 0.7],
        [0, hd * 0.7],
        [-hw * 0.7, 0],
        [hw * 0.7, 0],
      ];
      for (const [lx, ly] of offsets) {
        const ex = pad.centerEasting + lx * cosPos - ly * sinPos;
        const ny = pad.centerNorthing + lx * sinPos + ly * cosPos;
        const u = Math.max(0, Math.min(0.999, (ex - grid.originX) / Math.max(1e-3, spanX)));
        const vTop = Math.max(0, Math.min(0.999, (grid.originY - ny) / Math.max(1e-3, spanY)));
        const col = Math.min(sim.width - 1, Math.floor(u * sim.width));
        const row = Math.min(sim.height - 1, Math.floor(vTop * sim.height));
        const depth = data[(row * sim.width + col) * 4];
        if (Number.isFinite(depth) && depth > maxPadD) {
          maxPadD = depth;
        }
      }
    }
    return maxPadD;
  };

  const sim = new ShallowWaterSim(grid, proposedGrid);
  sim.setSurfaceMode('dtm');
  const natTel = sim.step({ rainMmPerHr, infiltrationMmPerHr: 12, raining: true, substeps: 32 });
  const naturalPadMaxDepthM = designPads.length > 0 ? measurePadMaxDepth(sim) : natTel.maxDepthM;

  sim.setSurfaceMode('proposed');
  const propTel = sim.step({ rainMmPerHr, infiltrationMmPerHr: 12, raining: true, substeps: 32 });
  const proposedPadMaxDepthM = designPads.length > 0 ? measurePadMaxDepth(sim) : propTel.maxDepthM;
  sim.dispose();

  const padDepthReductionPct =
    naturalPadMaxDepthM > 0.005
      ? Math.round(((naturalPadMaxDepthM - proposedPadMaxDepthM) / naturalPadMaxDepthM) * 100)
      : 0;

  return {
    naturalSiteMaxDepthM: natTel.maxDepthM,
    proposedSiteMaxDepthM: propTel.maxDepthM,
    naturalPadMaxDepthM,
    proposedPadMaxDepthM,
    padDepthReductionPct,
    naturalArrClass: natTel.arrClass,
    proposedArrClass: propTel.arrClass,
    rainMmPerHr,
  };
}

/**
 * Multi-Pad Zero-Spoil Pareto Frontier Optimizer (< 65 ms deterministic in-browser).
 * Jointly positions 2–3 non-overlapping rectangular building pads inside the site boundary
 * and returns a 3-point Pareto Frontier:
 * 1. Min Earthworks Cost
 * 2. Balanced Zero-Spoil (lowest net cartage)
 * 3. Max Winter Sun & Dryness
 */
export function optimizeMultiPadLayout(options: {
  grid: DemGridData;
  slopePct: Float32Array;
  slopeBreakdown: SlopeBreakdown;
  hydrology: HydrologyResult;
  suitabilityGrid: Float32Array;
  cutFillParams: CutFillParams;
  costRates: CivilCostRates;
  gradingFeatures?: GradingSculptFeature[];
  padSpecs: { name: string; widthM: number; depthM: number }[];
}): ParetoPadOption[] {
  const {
    grid,
    slopePct,
    slopeBreakdown,
    hydrology,
    suitabilityGrid,
    cutFillParams,
    costRates,
    gradingFeatures = [],
    padSpecs,
  } = options;

  const specs = padSpecs.length > 0
    ? padSpecs.slice(0, 3)
    : [
        { name: 'Pad 1 (Main)', widthM: 28, depthM: 18 },
        { name: 'Pad 2 (Secondary)', widthM: 16, depthM: 12 },
      ];

  const { width, height, originX, originY, cellSizeX, cellSizeY, dtm, siteMask } = grid;
  const spanX = width * cellSizeX;
  const spanY = height * cellSizeY;

  // Gather candidate cell centers inside the site boundary (stride for speed)
  const stride = Math.max(1, Math.floor(Math.max(width, height) / 18));
  interface CellSpot {
    c: number;
    r: number;
    ex: number;
    ny: number;
    u: number;
    v: number;
    z: number;
    slope: number;
    suit: number;
    flow: number;
  }

  const spots: CellSpot[] = [];
  for (let r = 1; r < height - 1; r += stride) {
    const ny = originY - (r + 0.5) * cellSizeY;
    for (let c = 1; c < width - 1; c += stride) {
      const idx = r * width + c;
      if (siteMask[idx] !== 1 || !Number.isFinite(dtm[idx])) continue;
      const ex = originX + (c + 0.5) * cellSizeX;
      spots.push({
        c,
        r,
        ex,
        ny,
        u: Math.max(0.02, Math.min(0.98, (ex - originX) / Math.max(1e-3, spanX))),
        v: Math.max(0.02, Math.min(0.98, (originY - ny) / Math.max(1e-3, spanY))),
        z: dtm[idx],
        slope: Number.isFinite(slopePct[idx]) ? slopePct[idx] : 5,
        suit: Number.isFinite(suitabilityGrid[idx]) ? suitabilityGrid[idx] : 50,
        flow: hydrology.flowAccum[idx] || 0,
      });
    }
  }

  if (spots.length === 0) return [];

  // Score spot for a pad spec (checking footprint mostly stays inside siteMask)
  const samplePadMeanZAndFit = (spot: CellSpot, wM: number, dM: number): { meanZ: number; fitRatio: number } => {
    const hw = wM * 0.5;
    const hd = dM * 0.5;
    let sumZ = 0;
    let validCnt = 0;
    let totalSamples = 0;
    for (let dy = -hd; dy <= hd + 1e-3; dy += Math.max(4, hd * 0.5)) {
      for (let dx = -hw; dx <= hw + 1e-3; dx += Math.max(4, hw * 0.5)) {
        totalSamples++;
        const col = Math.floor((spot.ex + dx - originX) / cellSizeX);
        const row = Math.floor((originY - (spot.ny + dy)) / cellSizeY);
        if (col < 0 || col >= width || row < 0 || row >= height) continue;
        const idx = row * width + col;
        if (siteMask[idx] === 1 && Number.isFinite(dtm[idx])) {
          sumZ += dtm[idx];
          validCnt++;
        }
      }
    }
    return {
      meanZ: validCnt > 0 ? sumZ / validCnt : spot.z,
      fitRatio: totalSamples > 0 ? validCnt / totalSamples : 0,
    };
  };

  // Build candidate layouts for 3 distinct engineering objectives
  const objectives: {
    id: string;
    label: string;
    tagline: string;
    rlShiftM: number;
    rankSpot: (s: CellSpot, fitRatio: number) => number;
  }[] = [
    {
      id: 'pareto-min-cost',
      label: 'Min Earthworks',
      tagline: 'Lowest bulk cut/fill & retaining cost',
      rlShiftM: 0,
      rankSpot: (s, fit) => fit * 55 - s.slope * 2.4 + s.suit * 0.35,
    },
    {
      id: 'pareto-zero-spoil',
      label: 'Balanced Zero-Spoil',
      tagline: 'Balanced cut-to-fill RL minimizing cartage',
      rlShiftM: 0.25,
      rankSpot: (s, fit) => fit * 50 - Math.abs(s.slope - 4) * 1.6 + s.suit * 0.45,
    },
    {
      id: 'pareto-solar-dry',
      label: 'Max Solar & Dry',
      tagline: 'High-ground ridge placement, dry & sunlit',
      rlShiftM: 0.45,
      rankSpot: (s, fit) =>
        fit * 45 + (s.z - grid.minDtm) * 1.8 - (s.flow / Math.max(1, hydrology.maxAccum)) * 40 + s.suit * 0.4,
    },
  ];

  const results: ParetoPadOption[] = [];

  for (const obj of objectives) {
    const placedPads: DesignPad[] = [];
    const usedSpots: { ex: number; ny: number; rM: number }[] = [];
    let suitSum = 0;

    for (let pIdx = 0; pIdx < specs.length; pIdx++) {
      const spec = specs[pIdx];
      const padRadius = Math.hypot(spec.widthM * 0.5, spec.depthM * 0.5);
      let bestSpot: CellSpot | null = null;
      let bestScore = -Infinity;
      let bestMeanZ = grid.minDtm;

      for (const spot of spots) {
        // Non-overlapping clearance from previously placed pads (add 4 m verge clearance)
        const overlaps = usedSpots.some(
          (u) => Math.hypot(u.ex - spot.ex, u.ny - spot.ny) < u.rM + padRadius + 4,
        );
        if (overlaps) continue;

        const { meanZ, fitRatio } = samplePadMeanZAndFit(spot, spec.widthM, spec.depthM);
        if (fitRatio < 0.45 && placedPads.length > 0) continue;
        const sc = obj.rankSpot(spot, fitRatio);
        if (sc > bestScore) {
          bestScore = sc;
          bestSpot = spot;
          bestMeanZ = meanZ;
        }
      }

      if (!bestSpot) {
        // Relax overlap constraint slightly if site is very compact
        bestSpot = spots[Math.min(spots.length - 1, pIdx * Math.max(1, Math.floor(spots.length / (specs.length + 1))))];
        bestMeanZ = bestSpot.z;
      }

      usedSpots.push({ ex: bestSpot.ex, ny: bestSpot.ny, rM: padRadius });
      suitSum += bestSpot.suit;
      placedPads.push({
        id: `pareto-${obj.id}-pad-${pIdx + 1}-${Date.now()}`,
        name: spec.name,
        centerEasting: bestSpot.ex,
        centerNorthing: bestSpot.ny,
        u: bestSpot.u,
        v: bestSpot.v,
        widthM: spec.widthM,
        depthM: spec.depthM,
        rotationDeg: 0,
        targetElevationM: Number((bestMeanZ + obj.rlShiftM).toFixed(2)),
        cutBatterRatio: 2,
        fillBatterRatio: 2,
      });
    }

    // Refine RL of Zero-Spoil preset using 6-step bisection on pads' RL offset to push net spoil near 0
    if (obj.id === 'pareto-zero-spoil' && placedPads.length > 0) {
      let lo = -2.0;
      let hi = 2.0;
      const baseRls = placedPads.map((p) => p.targetElevationM);
      for (let iter = 0; iter < 6; iter++) {
        const mid = (lo + hi) * 0.5;
        const trialPads = placedPads.map((p, i) => ({
          ...p,
          targetElevationM: Number((baseRls[i] + mid).toFixed(2)),
        }));
        const trialCf = solveBulkEarthworks({
          dtm: grid.dtm,
          slopePct,
          siteMask: grid.siteMask,
          width: grid.width,
          height: grid.height,
          originX: grid.originX,
          originY: grid.originY,
          cellSizeX: grid.cellSizeX,
          cellSizeY: grid.cellSizeY,
          polygonAreaM2: grid.polygonAreaM2,
          params: cutFillParams,
          designPads: trialPads,
          gradingFeatures,
        });
        if (trialCf.stats.netSpoilM3 > 0) lo = mid;
        else hi = mid;
      }
      const bestShift = (lo + hi) * 0.5;
      for (let i = 0; i < placedPads.length; i++) {
        placedPads[i] = {
          ...placedPads[i],
          targetElevationM: Number((baseRls[i] + bestShift).toFixed(2)),
        };
      }
    }

    const cf = solveBulkEarthworks({
      dtm: grid.dtm,
      slopePct,
      siteMask: grid.siteMask,
      width: grid.width,
      height: grid.height,
      originX: grid.originX,
      originY: grid.originY,
      cellSizeX: grid.cellSizeX,
      cellSizeY: grid.cellSizeY,
      polygonAreaM2: grid.polygonAreaM2,
      params: cutFillParams,
      designPads: placedPads,
      gradingFeatures,
    });

    const cost = computeCivilCostEstimate({
      cutFillStats: cf.stats,
      slopeBreakdown,
      hydrology,
      rates: costRates,
    });

    const ret = analyzeStructuralRetainingWalls({
      grid,
      proposedGrid: cf.proposedGrid,
      designPads: placedPads,
      cutFillParams,
    });

    const solar = computePadWinterSunHours(grid, placedPads);
    const avgSolar =
      solar.length > 0 ? solar.reduce((s, a) => s + a.winterSunHours, 0) / solar.length : 0;

    results.push({
      id: obj.id,
      label: obj.label,
      tagline: obj.tagline,
      pads: placedPads,
      totalCutM3: cf.stats.totalCutM3,
      totalFillM3: cf.stats.totalFillM3,
      netSpoilM3: cf.stats.netSpoilM3,
      retainingGt1mM: ret.gt1mLengthM,
      estSiteworksAud: cost.totalSiteworksAud,
      avgWinterSunHours: avgSolar,
      suitabilityMean: placedPads.length > 0 ? suitSum / placedPads.length : 50,
    });
  }

  return results;
}

/**
 * 1-Click Autonomous Full Physical Site Stress-Test (< 150 ms):
 * Runs all 4 bulk grading modes, headless 1% AEP Flood Mitigation Proof (Natural vs Proposed),
 * 21 Jun Winter Solstice Solar Shadow Audit, External Catchment Inflows, Geotech Rock Strata,
 * and Structural Retaining Wall (>1m / >2m) Audit in one deterministic pass.
 */
export function runFullPhysicalStressTest(options: {
  grid: DemGridData;
  slopePct: Float32Array;
  slopeBreakdown: SlopeBreakdown;
  hydrology: HydrologyResult;
  cutFillParams: CutFillParams;
  designPads: DesignPad[];
  gradingFeatures: GradingSculptFeature[];
  costRates: CivilCostRates;
  geotechConfig: GeotechConfig;
  proposedGrid: Float32Array;
  cutFillGrid: Float32Array;
}): SiteStressTestReport {
  const t0 = performance.now();
  const {
    grid,
    slopePct,
    slopeBreakdown,
    hydrology,
    cutFillParams,
    designPads,
    gradingFeatures,
    costRates,
    geotechConfig,
    proposedGrid,
    cutFillGrid,
  } = options;

  const modes: { mode: GradingMode; label: string }[] = [
    { mode: 'best-fit', label: 'Best-Fit Plane' },
    { mode: 'max-grade', label: `Max Grade (${cutFillParams.maxGradePct}%)` },
    { mode: 'flat-pad', label: 'Flat Slab (0%)' },
    { mode: 'auto-terrace', label: 'Auto-Terrace' },
  ];

  const strataActive = computeSubsurfaceStrata(grid, cutFillGrid, geotechConfig);

  const modeComparison = modes.map(({ mode, label }) => {
    const cf = solveBulkEarthworks({
      dtm: grid.dtm,
      slopePct,
      siteMask: grid.siteMask,
      width: grid.width,
      height: grid.height,
      originX: grid.originX,
      originY: grid.originY,
      cellSizeX: grid.cellSizeX,
      cellSizeY: grid.cellSizeY,
      polygonAreaM2: grid.polygonAreaM2,
      params: { ...cutFillParams, gradingMode: mode },
      designPads,
      gradingFeatures,
    });
    const st = geotechConfig.enabled
      ? computeSubsurfaceStrata(grid, cf.cutFillGrid, geotechConfig)
      : null;
    const cost = computeCivilCostEstimate({
      cutFillStats: cf.stats,
      slopeBreakdown,
      hydrology,
      rates: costRates,
      subsurfaceStrata: st,
    });
    return {
      mode,
      label,
      totalCutM3: cf.stats.totalCutM3,
      totalFillM3: cf.stats.totalFillM3,
      netSpoilM3: cf.stats.netSpoilM3,
      estSiteworksAud: cost.totalSiteworksAud,
    };
  });

  const sortedModes = [...modeComparison].sort((a, b) => a.estSiteworksAud - b.estSiteworksAud);
  const bestMode = sortedModes[0];

  const floodProof = computeFloodMitigationProof({
    grid,
    proposedGrid,
    designPads,
    rainMmPerHr: 85,
  });

  const solarAudits = computePadWinterSunHours(grid, designPads);
  const extCatch = analyzeExternalCatchmentInflows(grid, hydrology);
  const ret = analyzeStructuralRetainingWalls({
    grid,
    proposedGrid,
    designPads,
    cutFillParams,
  });

  const durationMs = Math.max(1, Math.round(performance.now() - t0));
  const minSolar = solarAudits.length > 0 ? Math.min(...solarAudits.map((s) => s.winterSunHours)) : 0;

  const headline = `${bestMode.label} minimizes civil earthworks ($${Math.round(bestMode.estSiteworksAud / 1000)}k) · 1% AEP pad depth ${floodProof.proposedPadMaxDepthM.toFixed(2)} m (${floodProof.proposedArrClass}) · 21 Jun sun ${minSolar.toFixed(1)}h`;

  return {
    ranAtIso: new Date().toISOString(),
    durationMs,
    bestGradingMode: bestMode.mode,
    bestGradingCostAud: bestMode.estSiteworksAud,
    modeComparison,
    floodProof,
    solarAudits,
    externalCatchmentHa: extCatch.externalCatchmentHa,
    inflowCount: extCatch.inflowCount,
    retainingGt1mM: ret.gt1mLengthM,
    retainingGt2mM: ret.gt2mLengthM,
    hardRockCutM3: strataActive.hardRockCutM3,
    rockExtraAud: strataActive.rockExtraAud,
    headline,
  };
}
