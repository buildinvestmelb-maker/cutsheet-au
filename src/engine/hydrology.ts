import { metricToWgs84 } from './crs';
import {
  clipPolylineToMetricPolygon,
  pointInMetricRing,
  polylineMetricLength,
  smoothPolylineChaikin,
} from './polygonClip';
import type { BasinFeature, HydrologyResult } from '../types/terrain';

// 8-neighbor offsets (E, SE, S, SW, W, NW, N, NE)
const DR = [0, 1, 1, 1, 0, -1, -1, -1];
const DC = [1, 1, 0, -1, -1, -1, 0, 1];
const SQRT2 = Math.SQRT2;

/**
 * Lightweight typed-array binary min-heap for Priority-Flood depression filling (zero GC pressure).
 */
class MinHeap {
  private keys: Float64Array;
  private vals: Int32Array;
  public size = 0;

  constructor(capacity: number) {
    this.keys = new Float64Array(capacity);
    this.vals = new Int32Array(capacity);
  }

  push(key: number, val: number): void {
    let i = this.size++;
    if (i >= this.keys.length) {
      const nextCap = this.keys.length * 2;
      const nk = new Float64Array(nextCap);
      const nv = new Int32Array(nextCap);
      nk.set(this.keys);
      nv.set(this.vals);
      this.keys = nk;
      this.vals = nv;
    }
    this.keys[i] = key;
    this.vals[i] = val;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.keys[p] <= this.keys[i]) break;
      const tk = this.keys[p];
      const tv = this.vals[p];
      this.keys[p] = this.keys[i];
      this.vals[p] = this.vals[i];
      this.keys[i] = tk;
      this.vals[i] = tv;
      i = p;
    }
  }

  pop(): number {
    const top = this.vals[0];
    const last = --this.size;
    if (last > 0) {
      this.keys[0] = this.keys[last];
      this.vals[0] = this.vals[last];
      let i = 0;
      while (true) {
        const l = (i << 1) + 1;
        const r = l + 1;
        let smallest = i;
        if (l < last && this.keys[l] < this.keys[smallest]) smallest = l;
        if (r < last && this.keys[r] < this.keys[smallest]) smallest = r;
        if (smallest === i) break;
        const tk = this.keys[i];
        const tv = this.vals[i];
        this.keys[i] = this.keys[smallest];
        this.vals[i] = this.vals[smallest];
        this.keys[smallest] = tk;
        this.vals[smallest] = tv;
        i = smallest;
      }
    }
    return top;
  }
}

export interface HydrologyCore {
  filled: Float32Array;
  depressionDepth: Float32Array;
  flowDir: Int8Array; // 0..7 or -1 for outlet/nodata
  flowAccum: Float32Array;
  maxAccum: number;
  basins: BasinFeature[];
  basinsGeoJson: GeoJSON.FeatureCollection<GeoJSON.Polygon>;
  basinPointsGeoJson: GeoJSON.FeatureCollection<GeoJSON.Point>;
  totalDepressionVolumeM3: number;
}

/**
 * Runs Priority-Flood depression filling (Barnes et al. 2014) + D8 Flow Direction & Flow Accumulation
 * + Low-Point Retarding Basin detection on the buffered metric DTM.
 * Uphill catchment area from the internal buffer is preserved in `flowAccum`, while all visual outputs
 * (basins, peak catchment stats, and streamlines) are strictly clipped to the selected site polygon.
 */
export function computeHydrologyCore(
  dtm: Float32Array,
  siteMask: Uint8Array,
  width: number,
  height: number,
  originX: number,
  originY: number,
  cellSizeX: number,
  cellSizeY: number,
  epsg: number,
  siteRingMetric?: [number, number][],
): HydrologyCore {
  const n = width * height;
  const filled = new Float32Array(n);
  const depressionDepth = new Float32Array(n);
  const closed = new Uint8Array(n);
  const heap = new MinHeap(Math.max(1024, n));

  filled.set(dtm);

  // 1. Seed Priority-Flood with all valid boundary cells (or cells adjacent to NoData)
  for (let r = 0; r < height; r++) {
    for (let c = 0; c < width; c++) {
      const idx = r * width + c;
      const z = dtm[idx];
      if (!Number.isFinite(z)) {
        closed[idx] = 1;
        continue;
      }
      let isEdge = r === 0 || r === height - 1 || c === 0 || c === width - 1;
      if (!isEdge) {
        for (let d = 0; d < 8; d++) {
          const nIdx = (r + DR[d]) * width + (c + DC[d]);
          if (!Number.isFinite(dtm[nIdx])) {
            isEdge = true;
            break;
          }
        }
      }
      if (isEdge) {
        closed[idx] = 1;
        heap.push(z, idx);
      }
    }
  }

  // Tiny elevation epsilon ensures filled depressions drain deterministically out the pour point
  const EPS = 1e-4;

  while (heap.size > 0) {
    const idx = heap.pop();
    const r = (idx / width) | 0;
    const c = idx - r * width;
    const zc = filled[idx];

    for (let d = 0; d < 8; d++) {
      const nr = r + DR[d];
      const nc = c + DC[d];
      if (nr < 0 || nr >= height || nc < 0 || nc >= width) continue;
      const nIdx = nr * width + nc;
      if (closed[nIdx]) continue;
      closed[nIdx] = 1;

      const zn = dtm[nIdx];
      if (zn <= zc + EPS) {
        const raised = zc + EPS;
        filled[nIdx] = raised;
        depressionDepth[nIdx] = Math.max(0, raised - zn);
      } else {
        filled[nIdx] = zn;
      }
      heap.push(filled[nIdx], nIdx);
    }
  }

  // 2. D8 Flow Direction (steepest descent on filled DEM)
  const flowDir = new Int8Array(n);
  flowDir.fill(-1);
  const inDegree = new Int32Array(n);
  const distScale = [
    cellSizeX,
    Math.hypot(cellSizeX, cellSizeY),
    cellSizeY,
    Math.hypot(cellSizeX, cellSizeY),
    cellSizeX,
    Math.hypot(cellSizeX, cellSizeY),
    cellSizeY,
    Math.hypot(cellSizeX, cellSizeY),
  ];

  for (let r = 0; r < height; r++) {
    for (let c = 0; c < width; c++) {
      const idx = r * width + c;
      const z = filled[idx];
      if (!Number.isFinite(z)) continue;

      let bestDir = -1;
      let bestSlope = 0;
      for (let d = 0; d < 8; d++) {
        const nr = r + DR[d];
        const nc = c + DC[d];
        if (nr < 0 || nr >= height || nc < 0 || nc >= width) continue;
        const nIdx = nr * width + nc;
        const zn = filled[nIdx];
        if (!Number.isFinite(zn)) continue;
        const slope = (z - zn) / distScale[d];
        if (slope > bestSlope) {
          bestSlope = slope;
          bestDir = d;
        }
      }
      flowDir[idx] = bestDir;
      if (bestDir !== -1) {
        const target = (r + DR[bestDir]) * width + (c + DC[bestDir]);
        inDegree[target]++;
      }
    }
  }

  // 3. Flow Accumulation via O(N) Kahn's topological sort
  const flowAccum = new Float32Array(n);
  const queue = new Int32Array(n);
  let qHead = 0;
  let qTail = 0;

  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(filled[i])) {
      flowAccum[i] = 0;
      continue;
    }
    flowAccum[i] = 1;
    if (inDegree[i] === 0) {
      queue[qTail++] = i;
    }
  }

  let globalMaxAccum = 1;
  while (qHead < qTail) {
    const idx = queue[qHead++];
    const acc = flowAccum[idx];
    if (acc > globalMaxAccum) globalMaxAccum = acc;

    const d = flowDir[idx];
    if (d !== -1) {
      const r = (idx / width) | 0;
      const c = idx - r * width;
      const nextIdx = (r + DR[d]) * width + (c + DC[d]);
      flowAccum[nextIdx] += acc;
      if (--inDegree[nextIdx] === 0) {
        queue[qTail++] = nextIdx;
      }
    }
  }

  // Report peak catchment strictly across cells inside the selected site polygon
  // (retaining full upstream catchment inflows computed across the buffer)
  let siteMaxAccum = 0;
  for (let i = 0; i < n; i++) {
    if (siteMask[i] === 1 && flowAccum[i] > siteMaxAccum) {
      siteMaxAccum = flowAccum[i];
    }
  }
  const maxAccum = siteMaxAccum > 0 ? siteMaxAccum : globalMaxAccum;

  // 4. Identify Natural Low-Point Depressions strictly INSIDE the selected site polygon
  const cellAreaM2 = cellSizeX * cellSizeY;
  const depVisited = new Uint8Array(n);
  const basins: BasinFeature[] = [];
  let totalDepressionVolumeM3 = 0;
  const DEPTH_THRESHOLD = 0.15; // >= 15cm natural ponding depression
  const hasRing = Boolean(siteRingMetric && siteRingMetric.length >= 3);

  for (let r = 0; r < height; r++) {
    for (let c = 0; c < width; c++) {
      const startIdx = r * width + c;
      if (
        siteMask[startIdx] !== 1 ||
        depVisited[startIdx] ||
        depressionDepth[startIdx] < DEPTH_THRESHOLD
      ) {
        continue;
      }

      // BFS cluster restricted strictly to siteMask === 1
      const cells: number[] = [];
      let bHead = 0;
      depVisited[startIdx] = 1;
      cells.push(startIdx);
      let sumE = 0;
      let sumN = 0;
      let vol = 0;
      let maxD = 0;

      while (bHead < cells.length) {
        const cur = cells[bHead++];
        const cr = (cur / width) | 0;
        const cc = cur - cr * width;
        const depth = depressionDepth[cur];

        const ex = originX + (cc + 0.5) * cellSizeX;
        const ny = originY - (cr + 0.5) * cellSizeY;
        sumE += ex * depth;
        sumN += ny * depth;
        vol += depth * cellAreaM2;
        if (depth > maxD) maxD = depth;

        for (let d = 0; d < 8; d++) {
          const nr = cr + DR[d];
          const nc = cc + DC[d];
          if (nr < 0 || nr >= height || nc < 0 || nc >= width) continue;
          const nIdx = nr * width + nc;
          if (
            siteMask[nIdx] === 1 &&
            !depVisited[nIdx] &&
            depressionDepth[nIdx] >= DEPTH_THRESHOLD
          ) {
            depVisited[nIdx] = 1;
            cells.push(nIdx);
          }
        }
      }

      if (cells.length < 2 || vol < 25) continue;

      const weightSum = vol / cellAreaM2;
      const centE = sumE / Math.max(1e-6, weightSum);
      const centN = sumN / Math.max(1e-6, weightSum);
      const [lng, lat] = metricToWgs84(centE, centN, epsg);

      // Compute convex hull strictly bounded inside the selected site polygon
      const pts: [number, number][] = [];
      for (const cur of cells) {
        const cr = (cur / width) | 0;
        const cc = cur - cr * width;
        const cx = originX + (cc + 0.5) * cellSizeX;
        const cy = originY - (cr + 0.5) * cellSizeY;
        const x0 = originX + cc * cellSizeX;
        const x1 = x0 + cellSizeX;
        const y1 = originY - cr * cellSizeY;
        const y0 = y1 - cellSizeY;
        const corners: [number, number][] = [
          [x0, y0],
          [x1, y0],
          [x1, y1],
          [x0, y1],
        ];
        for (const corner of corners) {
          if (!hasRing || pointInMetricRing(corner[0], corner[1], siteRingMetric!)) {
            pts.push(corner);
          } else {
            pts.push([cx, cy]);
          }
        }
      }
      const hullMetric = convexHull2D(pts);
      const ringWgs84 = hullMetric.map(([e, nCoord]) => metricToWgs84(e, nCoord, epsg));
      if (ringWgs84.length >= 3) {
        ringWgs84.push(ringWgs84[0]);
      }

      totalDepressionVolumeM3 += vol;
      basins.push({
        id: basins.length + 1,
        lng,
        lat,
        easting: centE,
        northing: centN,
        areaM2: cells.length * cellAreaM2,
        volumeM3: vol,
        maxDepthM: maxD,
        ringWgs84,
      });
    }
  }

  // Sort basins largest detention volume first (top 20)
  basins.sort((a, b) => b.volumeM3 - a.volumeM3);
  const topBasins = basins.slice(0, 20);

  const basinsGeoJson: GeoJSON.FeatureCollection<GeoJSON.Polygon> = {
    type: 'FeatureCollection',
    features: topBasins
      .filter((b) => b.ringWgs84.length >= 4)
      .map((b) => ({
        type: 'Feature',
        properties: {
          id: b.id,
          volumeM3: Math.round(b.volumeM3),
          areaM2: Math.round(b.areaM2),
          maxDepthM: Number(b.maxDepthM.toFixed(2)),
          label: `Basin #${b.id} (${Math.round(b.volumeM3).toLocaleString()} m³)`,
        },
        geometry: {
          type: 'Polygon',
          coordinates: [b.ringWgs84],
        },
      })),
  };

  const basinPointsGeoJson: GeoJSON.FeatureCollection<GeoJSON.Point> = {
    type: 'FeatureCollection',
    features: topBasins.map((b) => ({
      type: 'Feature',
      properties: {
        id: b.id,
        volumeM3: Math.round(b.volumeM3),
        maxDepthM: Number(b.maxDepthM.toFixed(2)),
        label: `LP${b.id} · ${b.maxDepthM.toFixed(1)}m`,
      },
      geometry: {
        type: 'Point',
        coordinates: [b.lng, b.lat],
      },
    })),
  };

  return {
    filled,
    depressionDepth,
    flowDir,
    flowAccum,
    maxAccum,
    basins: topBasins,
    basinsGeoJson,
    basinPointsGeoJson,
    totalDepressionVolumeM3,
  };
}

/**
 * Extracts Chaikin-smoothed overland flow streamlines clipped strictly to the selected site polygon,
 * preserving exact upstream -> downstream vertex order for directional flow arrows & animated water flow.
 */
export function buildStreamlinesGeoJson(
  flowDir: Int8Array,
  flowAccum: Float32Array,
  width: number,
  height: number,
  originX: number,
  originY: number,
  cellSizeX: number,
  cellSizeY: number,
  epsg: number,
  thresholdCells: number,
  siteRingMetric?: [number, number][],
): GeoJSON.FeatureCollection<GeoJSON.LineString> {
  const n = width * height;
  const effThresh = Math.max(3, thresholdCells);
  const cellAreaHa = (cellSizeX * cellSizeY) / 10000;
  const hasRing = Boolean(siteRingMetric && siteRingMetric.length >= 3);

  // Metric bounding box of selected polygon for fast O(1) reach rejection
  let siteMinE = Infinity;
  let siteMaxE = -Infinity;
  let siteMinN = Infinity;
  let siteMaxN = -Infinity;
  if (hasRing) {
    for (const [ex, ny] of siteRingMetric!) {
      if (ex < siteMinE) siteMinE = ex;
      if (ex > siteMaxE) siteMaxE = ex;
      if (ny < siteMinN) siteMinN = ny;
      if (ny > siteMaxN) siteMaxN = ny;
    }
    const pad = Math.max(cellSizeX, cellSizeY) * 2;
    siteMinE -= pad;
    siteMaxE += pad;
    siteMinN -= pad;
    siteMaxN += pad;
  }

  // Count how many upstream channel cells feed into each channel cell
  const upstreamChannelCount = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (flowAccum[i] < effThresh) continue;
    const d = flowDir[i];
    if (d === -1) continue;
    const r = (i / width) | 0;
    const c = i - r * width;
    const nextIdx = (r + DR[d]) * width + (c + DC[d]);
    if (flowAccum[nextIdx] >= effThresh) {
      upstreamChannelCount[nextIdx]++;
    }
  }

  const features: GeoJSON.Feature<GeoJSON.LineString>[] = [];
  const visitedEdge = new Uint8Array(n);

  const cellToMetric = (idx: number): [number, number] => {
    const r = (idx / width) | 0;
    const c = idx - r * width;
    return [originX + (c + 0.5) * cellSizeX, originY - (r + 0.5) * cellSizeY];
  };

  const sampleAccumAtMetric = (ex: number, ny: number): number => {
    const c = Math.max(0, Math.min(width - 1, Math.round((ex - originX) / cellSizeX - 0.5)));
    const r = Math.max(0, Math.min(height - 1, Math.round((originY - ny) / cellSizeY - 0.5)));
    return flowAccum[r * width + c];
  };

  // Start tracing at channel heads (upstreamChannelCount === 0) and confluences (>= 2)
  for (let i = 0; i < n; i++) {
    if (flowAccum[i] < effThresh) continue;
    if (upstreamChannelCount[i] === 1) continue; // Interior of reach, will be traced from head/confluence

    const d0 = flowDir[i];
    if (d0 === -1) continue;

    // Trace reach strictly upstream -> downstream until confluence, outlet, or visited edge
    const p0 = cellToMetric(i);
    const metricPts: [number, number][] = [p0];
    let rMinE = p0[0];
    let rMaxE = p0[0];
    let rMinN = p0[1];
    let rMaxN = p0[1];
    let cur = i;
    let maxReachAccum = flowAccum[i];
    let guard = 0;

    while (guard++ < n) {
      const d = flowDir[cur];
      if (d === -1 || visitedEdge[cur]) break;
      visitedEdge[cur] = 1;

      const r = (cur / width) | 0;
      const c = cur - r * width;
      const next = (r + DR[d]) * width + (c + DC[d]);
      const pNext = cellToMetric(next);
      metricPts.push(pNext);
      if (pNext[0] < rMinE) rMinE = pNext[0];
      if (pNext[0] > rMaxE) rMaxE = pNext[0];
      if (pNext[1] < rMinN) rMinN = pNext[1];
      if (pNext[1] > rMaxN) rMaxN = pNext[1];
      if (flowAccum[next] > maxReachAccum) maxReachAccum = flowAccum[next];

      cur = next;
      // Stop reach segment cleanly at major confluences so line thickness steps up cleanly
      if (upstreamChannelCount[cur] >= 2) break;
    }

    if (metricPts.length < 2) continue;

    // Skip reaches entirely outside the selected site polygon bounding box
    if (
      hasRing &&
      (rMaxE < siteMinE || rMinE > siteMaxE || rMaxN < siteMinN || rMinN > siteMaxN)
    ) {
      continue;
    }

    // Apply 2 Chaikin corner-cutting passes BEFORE polygon clipping so channels curve organically
    // and terminate cleanly at the site boundary while preserving exact upstream -> downstream direction
    const smoothed = smoothPolylineChaikin(metricPts, 2);
    const clippedPolylines = hasRing
      ? clipPolylineToMetricPolygon(smoothed, siteRingMetric!)
      : [smoothed];

    for (const sub of clippedPolylines) {
      if (sub.length < 2) continue;
      if (hasRing && polylineMetricLength(sub) < 4) continue;

      let localMaxAccum = effThresh;
      for (const [ex, ny] of sub) {
        const a = sampleAccumAtMetric(ex, ny);
        if (a > localMaxAccum) localMaxAccum = a;
      }
      const peakAccum = hasRing ? localMaxAccum : maxReachAccum;
      const catchmentHa = peakAccum * cellAreaHa;
      const weight = Math.max(1, Math.min(5, Math.log2(Math.max(1, peakAccum / effThresh)) + 1));

      features.push({
        type: 'Feature',
        properties: {
          accum: Math.round(peakAccum),
          catchmentHa: Number(catchmentHa.toFixed(2)),
          weight: Number(weight.toFixed(2)),
        },
        geometry: {
          type: 'LineString',
          coordinates: sub.map(([ex, ny]) => metricToWgs84(ex, ny, epsg)),
        },
      });
    }
  }

  return { type: 'FeatureCollection', features };
}

export function assembleHydrologyResult(
  core: HydrologyCore,
  width: number,
  height: number,
  originX: number,
  originY: number,
  cellSizeX: number,
  cellSizeY: number,
  epsg: number,
  thresholdCells: number,
  siteRingMetric?: [number, number][],
): HydrologyResult {
  const streamlinesGeoJson = buildStreamlinesGeoJson(
    core.flowDir,
    core.flowAccum,
    width,
    height,
    originX,
    originY,
    cellSizeX,
    cellSizeY,
    epsg,
    thresholdCells,
    siteRingMetric,
  );
  return {
    flowAccum: core.flowAccum,
    depressionDepth: core.depressionDepth,
    maxAccum: core.maxAccum,
    streamlinesGeoJson,
    basins: core.basins,
    basinsGeoJson: core.basinsGeoJson,
    basinPointsGeoJson: core.basinPointsGeoJson,
    totalDepressionVolumeM3: core.totalDepressionVolumeM3,
  };
}

/**
 * Monotone Chain 2D Convex Hull for depression basin footprint polygons.
 */
function convexHull2D(points: [number, number][]): [number, number][] {
  if (points.length <= 3) return points;
  const pts = [...points].sort((a, b) => (a[0] === b[0] ? a[1] - b[1] : a[0] - b[0]));

  const cross = (o: [number, number], a: [number, number], b: [number, number]) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

  const lower: [number, number][] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }

  const upper: [number, number][] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }

  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

// Keep SQRT2 exported/referenced only if needed internally
export const D8_DIAGONAL_FACTOR = SQRT2;
