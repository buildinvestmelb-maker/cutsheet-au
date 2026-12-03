import { metricToWgs84 } from './crs';
import type {
  CutFillParams,
  DemGridData,
  DesignPad,
  RetainingWallSegment,
  StructuralRetainingSummary,
} from '../types/terrain';

function sampleDtmMetric(grid: DemGridData, ex: number, ny: number): number {
  const c = Math.max(0, Math.min(grid.width - 1, Math.round((ex - grid.originX) / grid.cellSizeX - 0.5)));
  const r = Math.max(0, Math.min(grid.height - 1, Math.round((grid.originY - ny) / grid.cellSizeY - 0.5)));
  return grid.dtm[r * grid.width + c];
}

/**
 * Traces structural retaining wall edges (>1.0 m engineer certification threshold & >2.0 m heavy retaining)
 * across all custom graded building pads AND auto-terrace bench step boundaries.
 * Runs deterministically in < 8 ms in browser memory.
 */
export function analyzeStructuralRetainingWalls(options: {
  grid: DemGridData;
  proposedGrid: Float32Array;
  designPads: DesignPad[];
  cutFillParams: CutFillParams;
}): StructuralRetainingSummary {
  const { grid, proposedGrid, designPads, cutFillParams } = options;
  const segments: RetainingWallSegment[] = [];

  // 1. Trace every edge of every DesignPad at ~1.5 m sub-segment resolution
  for (const pad of designPads) {
    const padW = Math.max(4, Math.min(500, Number.isFinite(pad.widthM) ? pad.widthM : 24));
    const padD = Math.max(4, Math.min(500, Number.isFinite(pad.depthM) ? pad.depthM : 18));
    const padZ = Number.isFinite(pad.targetElevationM) ? pad.targetElevationM : grid.minDtm;
    const cutBatter = Math.max(0, Math.min(10, Number.isFinite(pad.cutBatterRatio) ? pad.cutBatterRatio : 2));
    const fillBatter = Math.max(0, Math.min(10, Number.isFinite(pad.fillBatterRatio) ? pad.fillBatterRatio : 2));
    const rotRad = ((Number.isFinite(pad.rotationDeg) ? pad.rotationDeg : 0) * Math.PI) / 180;
    const cosPos = Math.cos(rotRad);
    const sinPos = Math.sin(rotRad);
    const hw = padW * 0.5;
    const hd = padD * 0.5;

    const toMetric = (lx: number, ly: number): [number, number] => [
      pad.centerEasting + lx * cosPos - ly * sinPos,
      pad.centerNorthing + lx * sinPos + ly * cosPos,
    ];

    const edges: {
      side: 'N' | 'E' | 'S' | 'W';
      x0: number;
      y0: number;
      x1: number;
      y1: number;
      len: number;
    }[] = [
      { side: 'S', x0: -hw, y0: -hd, x1: hw, y1: -hd, len: padW },
      { side: 'E', x0: hw, y0: -hd, x1: hw, y1: hd, len: padD },
      { side: 'N', x0: hw, y0: hd, x1: -hw, y1: hd, len: padW },
      { side: 'W', x0: -hw, y0: hd, x1: -hw, y1: -hd, len: padD },
    ];

    for (const edge of edges) {
      const subCount = Math.max(6, Math.min(40, Math.round(edge.len / 1.5)));
      const nxL = (edge.y1 - edge.y0) / Math.max(1e-6, edge.len);
      const nyL = -(edge.x1 - edge.x0) / Math.max(1e-6, edge.len);
      const probeOffset = Math.max(0.8, grid.cellSizeX * 0.65);

      interface RunState {
        tStart: number;
        tEnd: number;
        tier: 'gt1m' | 'gt2m';
        kind: 'cut' | 'fill';
        isVerticalWall: boolean;
        maxH: number;
        sumH: number;
        sumBaseZ: number;
        sumTopZ: number;
        count: number;
      }

      let cur: RunState | null = null;

      const flushRun = (run: RunState | null) => {
        if (!run || run.count === 0) return;
        const p0L: [number, number] = [
          edge.x0 + (edge.x1 - edge.x0) * run.tStart,
          edge.y0 + (edge.y1 - edge.y0) * run.tStart,
        ];
        const p1L: [number, number] = [
          edge.x0 + (edge.x1 - edge.x0) * run.tEnd,
          edge.y0 + (edge.y1 - edge.y0) * run.tEnd,
        ];
        const startMetric = toMetric(p0L[0], p0L[1]);
        const endMetric = toMetric(p1L[0], p1L[1]);
        const segLen = Math.hypot(endMetric[0] - startMetric[0], endMetric[1] - startMetric[1]);
        if (segLen < 0.4) return;
        segments.push({
          id: `${pad.id}-${edge.side}-${segments.length}`,
          padId: pad.id,
          padName: pad.name,
          edgeSide: edge.side,
          startMetric,
          endMetric,
          startWgs84: metricToWgs84(startMetric[0], startMetric[1], grid.epsg),
          endWgs84: metricToWgs84(endMetric[0], endMetric[1], grid.epsg),
          lengthM: segLen,
          heightM: run.maxH,
          baseZ: run.sumBaseZ / run.count,
          topZ: run.sumTopZ / run.count,
          tier: run.tier,
          kind: run.kind,
          isVerticalWall: run.isVerticalWall,
        });
      };

      for (let s = 0; s < subCount; s++) {
        const t0 = s / subCount;
        const t1 = (s + 1) / subCount;
        const tm = (t0 + t1) * 0.5;
        const lx = edge.x0 + (edge.x1 - edge.x0) * tm + nxL * probeOffset;
        const ly = edge.y0 + (edge.y1 - edge.y0) * tm + nyL * probeOffset;
        const [ex, ny] = toMetric(lx, ly);
        const outerZ = sampleDtmMetric(grid, ex, ny);
        if (!Number.isFinite(outerZ)) {
          flushRun(cur);
          cur = null;
          continue;
        }

        const diff = outerZ - padZ; // >0 means existing ground above pad (cut edge)
        const h = Math.abs(diff);
        if (h < 1.0) {
          flushRun(cur);
          cur = null;
          continue;
        }

        const kind: 'cut' | 'fill' = diff >= 0 ? 'cut' : 'fill';
        const sideKey = edge.side.toLowerCase() as 'n' | 'e' | 's' | 'w';
        const edgeOverride = pad.edgeBatters?.[sideKey];
        const effBatter =
          edgeOverride !== undefined && Number.isFinite(edgeOverride)
            ? edgeOverride
            : kind === 'cut'
              ? cutBatter
              : fillBatter;
        const isVerticalWall = effBatter <= 0.05;
        const tier: 'gt1m' | 'gt2m' = h >= 2.0 ? 'gt2m' : 'gt1m';
        const baseZ = Math.min(padZ, outerZ);
        const topZ = Math.max(padZ, outerZ);

        if (
          cur &&
          cur.tier === tier &&
          cur.kind === kind &&
          cur.isVerticalWall === isVerticalWall
        ) {
          cur.tEnd = t1;
          if (h > cur.maxH) cur.maxH = h;
          cur.sumH += h;
          cur.sumBaseZ += baseZ;
          cur.sumTopZ += topZ;
          cur.count++;
        } else {
          flushRun(cur);
          cur = {
            tStart: t0,
            tEnd: t1,
            tier,
            kind,
            isVerticalWall,
            maxH: h,
            sumH: h,
            sumBaseZ: baseZ,
            sumTopZ: topZ,
            count: 1,
          };
        }
      }
      flushRun(cur);
    }
  }

  // 2. Also trace Auto-Terrace vertical bench steps >= 1.0 m across the site
  if (cutFillParams.gradingMode === 'auto-terrace' && proposedGrid.length === grid.width * grid.height) {
    const { width, height, originX, originY, cellSizeX, cellSizeY, siteMask, epsg } = grid;
    // Horizontal bench boundaries (row r vs r+1)
    for (let r = 0; r < height - 1; r++) {
      let cStart = -1;
      let runTier: 'gt1m' | 'gt2m' = 'gt1m';
      let runMaxH = 0;
      let runBaseZ = 0;
      let runTopZ = 0;
      let runCount = 0;

      const flushH = (cEnd: number) => {
        if (cStart < 0 || runCount === 0) return;
        const yEdge = originY - (r + 1) * cellSizeY;
        const x0 = originX + cStart * cellSizeX;
        const x1 = originX + cEnd * cellSizeX;
        const len = Math.abs(x1 - x0);
        if (len < Math.max(1.5, cellSizeX)) return;
        segments.push({
          id: `terrace-h-${r}-${cStart}`,
          padId: 'auto-terrace',
          padName: 'Auto-Terrace Bench',
          edgeSide: 'TERRACE',
          startMetric: [x0, yEdge],
          endMetric: [x1, yEdge],
          startWgs84: metricToWgs84(x0, yEdge, epsg),
          endWgs84: metricToWgs84(x1, yEdge, epsg),
          lengthM: len,
          heightM: runMaxH,
          baseZ: runBaseZ / runCount,
          topZ: runTopZ / runCount,
          tier: runTier,
          kind: 'cut',
          isVerticalWall: true,
        });
      };

      for (let c = 0; c < width; c++) {
        const i0 = r * width + c;
        const i1 = (r + 1) * width + c;
        const valid = siteMask[i0] === 1 && siteMask[i1] === 1;
        const z0 = proposedGrid[i0];
        const z1 = proposedGrid[i1];
        const h = valid && Number.isFinite(z0) && Number.isFinite(z1) ? Math.abs(z0 - z1) : 0;
        if (h >= 1.0) {
          const tier: 'gt1m' | 'gt2m' = h >= 2.0 ? 'gt2m' : 'gt1m';
          if (cStart >= 0 && runTier === tier) {
            if (h > runMaxH) runMaxH = h;
            runBaseZ += Math.min(z0, z1);
            runTopZ += Math.max(z0, z1);
            runCount++;
          } else {
            flushH(c);
            cStart = c;
            runTier = tier;
            runMaxH = h;
            runBaseZ = Math.min(z0, z1);
            runTopZ = Math.max(z0, z1);
            runCount = 1;
          }
        } else {
          flushH(c);
          cStart = -1;
          runCount = 0;
        }
      }
      flushH(width);
    }

    // Vertical bench boundaries (col c vs c+1)
    for (let c = 0; c < width - 1; c++) {
      let rStart = -1;
      let runTier: 'gt1m' | 'gt2m' = 'gt1m';
      let runMaxH = 0;
      let runBaseZ = 0;
      let runTopZ = 0;
      let runCount = 0;

      const flushV = (rEnd: number) => {
        if (rStart < 0 || runCount === 0) return;
        const xEdge = originX + (c + 1) * cellSizeX;
        const y0 = originY - rStart * cellSizeY;
        const y1 = originY - rEnd * cellSizeY;
        const len = Math.abs(y0 - y1);
        if (len < Math.max(1.5, cellSizeY)) return;
        segments.push({
          id: `terrace-v-${c}-${rStart}`,
          padId: 'auto-terrace',
          padName: 'Auto-Terrace Bench',
          edgeSide: 'TERRACE',
          startMetric: [xEdge, y0],
          endMetric: [xEdge, y1],
          startWgs84: metricToWgs84(xEdge, y0, epsg),
          endWgs84: metricToWgs84(xEdge, y1, epsg),
          lengthM: len,
          heightM: runMaxH,
          baseZ: runBaseZ / runCount,
          topZ: runTopZ / runCount,
          tier: runTier,
          kind: 'cut',
          isVerticalWall: true,
        });
      };

      for (let r = 0; r < height; r++) {
        const i0 = r * width + c;
        const i1 = r * width + (c + 1);
        const valid = siteMask[i0] === 1 && siteMask[i1] === 1;
        const z0 = proposedGrid[i0];
        const z1 = proposedGrid[i1];
        const h = valid && Number.isFinite(z0) && Number.isFinite(z1) ? Math.abs(z0 - z1) : 0;
        if (h >= 1.0) {
          const tier: 'gt1m' | 'gt2m' = h >= 2.0 ? 'gt2m' : 'gt1m';
          if (rStart >= 0 && runTier === tier) {
            if (h > runMaxH) runMaxH = h;
            runBaseZ += Math.min(z0, z1);
            runTopZ += Math.max(z0, z1);
            runCount++;
          } else {
            flushV(r);
            rStart = r;
            runTier = tier;
            runMaxH = h;
            runBaseZ = Math.min(z0, z1);
            runTopZ = Math.max(z0, z1);
            runCount = 1;
          }
        } else {
          flushV(r);
          rStart = -1;
          runCount = 0;
        }
      }
      flushV(height);
    }
  }

  let band1to2mLengthM = 0;
  let gt2mLengthM = 0;
  let maxHeightM = 0;
  let totalFaceAreaM2 = 0;

  const lineFeatures: GeoJSON.Feature<GeoJSON.LineString>[] = [];
  const labelFeatures: GeoJSON.Feature<GeoJSON.Point>[] = [];

  for (const seg of segments) {
    if (seg.tier === 'gt2m') gt2mLengthM += seg.lengthM;
    else band1to2mLengthM += seg.lengthM;
    if (seg.heightM > maxHeightM) maxHeightM = seg.heightM;
    totalFaceAreaM2 += seg.lengthM * seg.heightM;

    lineFeatures.push({
      type: 'Feature',
      properties: {
        id: seg.id,
        padName: seg.padName,
        edgeSide: seg.edgeSide,
        tier: seg.tier,
        kind: seg.kind,
        isVerticalWall: seg.isVerticalWall,
        heightM: Number(seg.heightM.toFixed(1)),
        lengthM: Number(seg.lengthM.toFixed(1)),
      },
      geometry: {
        type: 'LineString',
        coordinates: [seg.startWgs84, seg.endWgs84],
      },
    });

    if (seg.lengthM >= 4.0) {
      const midLng = (seg.startWgs84[0] + seg.endWgs84[0]) * 0.5;
      const midLat = (seg.startWgs84[1] + seg.endWgs84[1]) * 0.5;
      labelFeatures.push({
        type: 'Feature',
        properties: {
          tier: seg.tier,
          isVerticalWall: seg.isVerticalWall,
          label: `${seg.isVerticalWall ? 'RW' : 'STEP'} ${seg.heightM.toFixed(1)}m`,
        },
        geometry: {
          type: 'Point',
          coordinates: [midLng, midLat],
        },
      });
    }
  }

  return {
    gt1mLengthM: band1to2mLengthM + gt2mLengthM,
    band1to2mLengthM,
    gt2mLengthM,
    maxHeightM,
    totalFaceAreaM2,
    segments,
    geoJson: {
      type: 'FeatureCollection',
      features: lineFeatures,
    },
    labelPointsGeoJson: {
      type: 'FeatureCollection',
      features: labelFeatures.slice(0, 36),
    },
  };
}

/**
 * Generates a clean, legible regular grid of spot Cut/Fill depth annotations inside the site boundary
 * (e.g. "C 2.4m" red / "F 1.6m" blue / "±0.1m" neutral) for 2D map overlay and CAD/PDF cut sheets.
 */
export function buildCutFillSpotDepthGrid(
  grid: DemGridData,
  cutFillGrid: Float32Array | null,
): GeoJSON.FeatureCollection<GeoJSON.Point> {
  if (!cutFillGrid || cutFillGrid.length !== grid.width * grid.height) {
    return { type: 'FeatureCollection', features: [] };
  }

  // Find active site row/col bounding box
  let rMin = grid.height;
  let rMax = -1;
  let cMin = grid.width;
  let cMax = -1;
  for (let r = 0; r < grid.height; r++) {
    for (let c = 0; c < grid.width; c++) {
      if (grid.siteMask[r * grid.width + c] === 1) {
        if (r < rMin) rMin = r;
        if (r > rMax) rMax = r;
        if (c < cMin) cMin = c;
        if (c > cMax) cMax = c;
      }
    }
  }
  if (rMax < rMin || cMax < cMin) {
    return { type: 'FeatureCollection', features: [] };
  }

  const spanR = Math.max(1, rMax - rMin + 1);
  const spanC = Math.max(1, cMax - cMin + 1);
  const step = Math.max(3, Math.round(Math.max(spanR, spanC) / 4));

  const features: GeoJSON.Feature<GeoJSON.Point>[] = [];
  for (let r = rMin + Math.floor(step * 0.5); r <= rMax; r += step) {
    const ny = grid.originY - (r + 0.5) * grid.cellSizeY;
    for (let c = cMin + Math.floor(step * 0.5); c <= cMax; c += step) {
      const idx = r * grid.width + c;
      if (grid.siteMask[idx] !== 1) continue;
      const diff = cutFillGrid[idx]; // positive = Cut (existing > design), negative = Fill
      if (!Number.isFinite(diff)) continue;

      const ex = grid.originX + (c + 0.5) * grid.cellSizeX;
      const [lng, lat] = metricToWgs84(ex, ny, grid.epsg);
      const absM = Math.abs(diff);
      const kind = absM < 0.15 ? 'balanced' : diff > 0 ? 'cut' : 'fill';
      const label =
        kind === 'balanced'
          ? '0.0m'
          : kind === 'cut'
            ? `C ${absM.toFixed(1)}m`
            : `F ${absM.toFixed(1)}m`;

      features.push({
        type: 'Feature',
        properties: {
          label,
          kind,
          depthM: Number(diff.toFixed(2)),
          easting: Math.round(ex),
          northing: Math.round(ny),
        },
        geometry: {
          type: 'Point',
          coordinates: [lng, lat],
        },
      });
    }
  }

  return { type: 'FeatureCollection', features };
}
