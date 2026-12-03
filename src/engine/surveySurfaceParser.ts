import {
  computeMetricPolygonAreaM2,
  ensureEpsgRegistered,
  getProjString,
  metricToWgs84,
  mga2020EpsgForLngLat,
  pointInPolygon2D,
  wgs84ToMetric,
} from './crs';
import { parseLasArrayBuffer } from './lasParser';
import { fillEnclosedSiteMaskHoles, parseAsciiGridText } from './rasterInterchange';
import type { DemGridData, SitePolygon } from '../types/terrain';

export interface SurveyPoint3D {
  x: number;
  y: number;
  z: number;
}

export interface ParsedSurveySurface {
  grid: DemGridData;
  sitePolygon: SitePolygon;
  pointCount: number;
  formatLabel: string;
  coordinateMode: 'wgs84' | 'mga' | 'local';
}

const MAX_SURVEY_FILE_BYTES = 30 * 1024 * 1024;
const MAX_POINTS = 120_000;

function isLikelyAustralianWgs84(x: number, y: number): boolean {
  return x >= 110 && x <= 160 && y >= -46 && y <= -8;
}

function isLikelyAustralianMga(easting: number, northing: number): boolean {
  return easting >= 100_000 && easting <= 900_000 && northing >= 5_000_000 && northing <= 9_600_000;
}

function isReasonableElevation(z: number): boolean {
  return Number.isFinite(z) && z >= -100 && z <= 2500;
}

/**
 * Andrew's Monotone Chain 2D Convex Hull in metric [x, y] coordinates.
 */
function computeConvexHull2D(points: [number, number][]): [number, number][] {
  if (points.length <= 3) return points;
  const pts = points
    .slice()
    .sort((a, b) => (a[0] === b[0] ? a[1] - b[1] : a[0] - b[0]));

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

/**
 * Parses Australian surveyor CSV / TXT / XYZ files:
 * Supports headered files (Easting/Northing/RL, Lng/Lat/Z, PNEZD) and headerless files
 * with automatic detection of P,E,N,Z vs P,N,E,Z vs E,N,Z vs Lng,Lat,Z.
 */
export function parseSurveyCsvPoints(text: string): SurveyPoint3D[] {
  const rawLines = text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#') && !l.startsWith('//'));

  if (rawLines.length < 3) return [];

  // Detect delimiter from first 5 lines
  const sample = rawLines.slice(0, 5).join('\n');
  const commaCount = (sample.match(/,/g) ?? []).length;
  const tabCount = (sample.match(/\t/g) ?? []).length;
  const semiCount = (sample.match(/;/g) ?? []).length;
  const splitLine = (line: string): string[] => {
    if (commaCount >= tabCount && commaCount >= semiCount && commaCount > 0) {
      return line.split(',').map((s) => s.trim().replace(/^"|"$/g, ''));
    }
    if (semiCount > tabCount && semiCount > 0) {
      return line.split(';').map((s) => s.trim().replace(/^"|"$/g, ''));
    }
    if (tabCount > 0) {
      return line.split('\t').map((s) => s.trim().replace(/^"|"$/g, ''));
    }
    return line.split(/\s+/).map((s) => s.trim());
  };

  const firstCells = splitLine(rawLines[0]);
  const numericInFirst = firstCells.filter((c) => c !== '' && Number.isFinite(Number(c))).length;
  const hasHeader = numericInFirst < Math.min(3, firstCells.length);

  let idxX = -1;
  let idxY = -1;
  let idxZ = -1;

  if (hasHeader) {
    const headers = firstCells.map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ''));
    headers.forEach((h, i) => {
      if (idxX === -1 && /^(e|east|easting|x|lng|lon|long|longitude)$/.test(h)) idxX = i;
      if (idxY === -1 && /^(n|north|northing|y|lat|latitude)$/.test(h)) idxY = i;
      if (idxZ === -1 && /^(z|rl|elev|elevation|height|alt|altitude|ahd|dtm|level)$/.test(h)) idxZ = i;
    });
  }

  const dataLines = hasHeader ? rawLines.slice(1) : rawLines;

  // If columns weren't resolved by header, infer from first 10 valid numeric rows
  if (idxX === -1 || idxY === -1 || idxZ === -1) {
    const sampleRows: number[][] = [];
    for (let i = 0; i < Math.min(dataLines.length, 25); i++) {
      const cells = splitLine(dataLines[i]);
      const nums = cells.map((c) => Number(c));
      if (nums.filter((v) => Number.isFinite(v)).length >= 3) {
        sampleRows.push(nums);
      }
      if (sampleRows.length >= 8) break;
    }

    if (sampleRows.length === 0) return [];
    const maxCols = Math.max(...sampleRows.map((r) => r.length));
    const colMeans: (number | null)[] = [];
    for (let c = 0; c < maxCols; c++) {
      const vals = sampleRows.map((r) => r[c]).filter((v) => Number.isFinite(v));
      colMeans.push(vals.length >= Math.ceil(sampleRows.length * 0.6) ? vals.reduce((a, b) => a + b, 0) / vals.length : null);
    }

    // 1. Check MGA Northing (~5M..9.6M) + Easting (~100k..900k)
    const mgaN = colMeans.findIndex((m) => m !== null && m >= 5_000_000 && m <= 9_600_000);
    const mgaE = colMeans.findIndex((m, idx) => idx !== mgaN && m !== null && m >= 100_000 && m <= 900_000);
    if (mgaN !== -1 && mgaE !== -1) {
      idxX = mgaE;
      idxY = mgaN;
      // Find elevation column after max(mgaE, mgaN) first, else any remaining numeric column in [-100, 2500]
      for (let c = Math.max(mgaE, mgaN) + 1; c < maxCols; c++) {
        const m = colMeans[c];
        if (m !== null && isReasonableElevation(m)) {
          idxZ = c;
          break;
        }
      }
      if (idxZ === -1) {
        idxZ = colMeans.findIndex(
          (m, idx) => idx !== mgaE && idx !== mgaN && m !== null && isReasonableElevation(m),
        );
      }
    } else {
      // 2. Check Australian WGS84 Lng (110..160) & Lat (-46..-8)
      const wgsLng = colMeans.findIndex((m) => m !== null && m >= 110 && m <= 160);
      const wgsLat = colMeans.findIndex((m, idx) => idx !== wgsLng && m !== null && m >= -46 && m <= -8);
      if (wgsLng !== -1 && wgsLat !== -1) {
        idxX = wgsLng;
        idxY = wgsLat;
        for (let c = 0; c < maxCols; c++) {
          if (c === wgsLng || c === wgsLat) continue;
          const m = colMeans[c];
          if (m !== null && isReasonableElevation(m)) {
            idxZ = c;
            break;
          }
        }
      } else {
        // 3. Fallback: first 3 numeric columns (or cols 1,2,3 if col 0 is sequential integer point IDs)
        const numCols = colMeans.map((m, idx) => (m !== null ? idx : -1)).filter((i) => i >= 0);
        if (numCols.length >= 4) {
          // Check if first numeric column is sequential IDs (1, 2, 3...)
          const c0 = numCols[0];
          const isSeq = sampleRows.every(
            (r, ri) => ri === 0 || Math.abs(r[c0] - sampleRows[ri - 1][c0] - 1) < 1e-6,
          );
          if (isSeq) {
            idxX = numCols[1];
            idxY = numCols[2];
            idxZ = numCols[3];
          } else {
            idxX = numCols[0];
            idxY = numCols[1];
            idxZ = numCols[2];
          }
        } else if (numCols.length >= 3) {
          idxX = numCols[0];
          idxY = numCols[1];
          idxZ = numCols[2];
        }
      }
    }
  }

  if (idxX < 0 || idxY < 0 || idxZ < 0) return [];

  const points: SurveyPoint3D[] = [];
  for (let i = 0; i < dataLines.length && points.length < MAX_POINTS; i++) {
    const cells = splitLine(dataLines[i]);
    const x = Number(cells[idxX]);
    const y = Number(cells[idxY]);
    const z = Number(cells[idxZ]);
    if (Number.isFinite(x) && Number.isFinite(y) && isReasonableElevation(z)) {
      points.push({ x, y, z });
    }
  }

  return points;
}

/**
 * Parses 3D elevation points from AutoCAD / Civil 3D ASCII `.DXF` surveys:
 * Extracts POINT, LWPOLYLINE contours (code 38 elevation), 3D POLYLINE/VERTEX,
 * 3DFACE vertices & centroids, and 3D LINE endpoints.
 */
export function parseSurveyDxfPoints(text: string): SurveyPoint3D[] {
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const pairs: { code: number; value: string }[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number.parseInt(lines[i].trim(), 10);
    if (!Number.isFinite(code)) continue;
    pairs.push({ code, value: lines[i + 1].trim() });
  }

  const points: SurveyPoint3D[] = [];
  let inEntities = false;
  let i = 0;

  const pushPt = (x: number, y: number, z: number) => {
    if (points.length >= MAX_POINTS) return;
    if (Number.isFinite(x) && Number.isFinite(y) && isReasonableElevation(z)) {
      points.push({ x, y, z });
    }
  };

  while (i < pairs.length) {
    const p = pairs[i];
    if (p.code === 0 && p.value === 'SECTION') {
      if (i + 1 < pairs.length && pairs[i + 1].code === 2 && pairs[i + 1].value === 'ENTITIES') {
        inEntities = true;
        i += 2;
        continue;
      }
    }
    if (p.code === 0 && p.value === 'ENDSEC') {
      inEntities = false;
      i++;
      continue;
    }

    if (!inEntities) {
      i++;
      continue;
    }

    if (p.code === 0) {
      const entity = p.value;
      i++;
      const attrs: { code: number; value: string }[] = [];
      while (i < pairs.length && pairs[i].code !== 0) {
        attrs.push(pairs[i]);
        i++;
      }

      if (entity === 'POINT') {
        let x = Number.NaN;
        let y = Number.NaN;
        let z = Number.NaN;
        for (const a of attrs) {
          if (a.code === 10) x = Number(a.value);
          else if (a.code === 20) y = Number(a.value);
          else if (a.code === 30) z = Number(a.value);
        }
        if (Number.isFinite(z)) pushPt(x, y, z);
      } else if (entity === 'LWPOLYLINE') {
        let elev = Number.NaN;
        const verts: [number, number][] = [];
        let curX = Number.NaN;
        for (const a of attrs) {
          if (a.code === 38) elev = Number(a.value);
          else if (a.code === 10) curX = Number(a.value);
          else if (a.code === 20 && Number.isFinite(curX)) {
            const cy = Number(a.value);
            if (Number.isFinite(cy)) verts.push([curX, cy]);
            curX = Number.NaN;
          }
        }
        if (Number.isFinite(elev) && verts.length > 0) {
          for (let v = 0; v < verts.length; v++) {
            pushPt(verts[v][0], verts[v][1], elev);
            // Densify long contour line segments so ridges & valleys interpolate accurately
            if (v + 1 < verts.length) {
              const dx = verts[v + 1][0] - verts[v][0];
              const dy = verts[v + 1][1] - verts[v][1];
              const dist = Math.hypot(dx, dy);
              if (dist > 4 && dist < 500) {
                const steps = Math.min(25, Math.floor(dist / 3));
                for (let s = 1; s < steps; s++) {
                  const t = s / steps;
                  pushPt(verts[v][0] + dx * t, verts[v][1] + dy * t, elev);
                }
              }
            }
          }
        }
      } else if (entity === 'VERTEX') {
        let x = Number.NaN;
        let y = Number.NaN;
        let z = Number.NaN;
        for (const a of attrs) {
          if (a.code === 10) x = Number(a.value);
          else if (a.code === 20) y = Number(a.value);
          else if (a.code === 30) z = Number(a.value);
        }
        if (Number.isFinite(z)) pushPt(x, y, z);
      } else if (entity === '3DFACE') {
        const xs: Record<number, number> = {};
        const ys: Record<number, number> = {};
        const zs: Record<number, number> = {};
        for (const a of attrs) {
          if (a.code >= 10 && a.code <= 13) xs[a.code - 10] = Number(a.value);
          else if (a.code >= 20 && a.code <= 23) ys[a.code - 20] = Number(a.value);
          else if (a.code >= 30 && a.code <= 33) zs[a.code - 30] = Number(a.value);
        }
        let sx = 0;
        let sy = 0;
        let sz = 0;
        let sc = 0;
        for (let k = 0; k < 4; k++) {
          if (Number.isFinite(xs[k]) && Number.isFinite(ys[k]) && Number.isFinite(zs[k])) {
            pushPt(xs[k], ys[k], zs[k]);
            sx += xs[k];
            sy += ys[k];
            sz += zs[k];
            sc++;
          }
        }
        if (sc >= 3) pushPt(sx / sc, sy / sc, sz / sc);
      } else if (entity === 'LINE') {
        let x0 = Number.NaN;
        let y0 = Number.NaN;
        let z0 = Number.NaN;
        let x1 = Number.NaN;
        let y1 = Number.NaN;
        let z1 = Number.NaN;
        for (const a of attrs) {
          if (a.code === 10) x0 = Number(a.value);
          else if (a.code === 20) y0 = Number(a.value);
          else if (a.code === 30) z0 = Number(a.value);
          else if (a.code === 11) x1 = Number(a.value);
          else if (a.code === 21) y1 = Number(a.value);
          else if (a.code === 31) z1 = Number(a.value);
        }
        if (Number.isFinite(z0) && Number.isFinite(z1) && (Math.abs(z0) > 1e-4 || Math.abs(z1) > 1e-4)) {
          pushPt(x0, y0, z0);
          pushPt(x1, y1, z1);
        }
      }
      continue;
    }

    i++;
  }

  // Filter out pure 2D drawings where every single Z is literally 0
  let nonZeroZ = 0;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const pt of points) {
    if (Math.abs(pt.z) > 1e-4) nonZeroZ++;
    if (pt.z < minZ) minZ = pt.z;
    if (pt.z > maxZ) maxZ = pt.z;
  }
  if (points.length < 4 || (nonZeroZ === 0 && Math.abs(maxZ - minZ) < 1e-4)) {
    return [];
  }

  return points;
}

/**
 * Spatial-hash Shepard IDW surface gridder (deterministic, < 45 ms for typical AU surveys).
 */
export function buildDemGridFromSurveyPoints(options: {
  rawPoints: SurveyPoint3D[];
  fileName: string;
  formatLabel: string;
  existingSitePolygon?: SitePolygon | null;
  preferredMgaEpsg?: number;
  fallbackCenterLngLat?: [number, number];
}): ParsedSurveySurface {
  const {
    rawPoints,
    fileName,
    formatLabel,
    existingSitePolygon,
    preferredMgaEpsg,
    fallbackCenterLngLat = [144.9631, -37.8136],
  } = options;

  if (rawPoints.length < 4) {
    throw new Error(
      'Survey file needs at least 4 valid 3D points (X/Easting, Y/Northing, Z/Elevation) to interpolate a terrain surface.',
    );
  }

  // Deduplicate exact XY coincidences (averaging Z)
  const dedupMap = new Map<string, { x: number; y: number; zSum: number; count: number }>();
  for (const pt of rawPoints) {
    const key = `${Math.round(pt.x * 100)}_${Math.round(pt.y * 100)}`;
    const existing = dedupMap.get(key);
    if (existing) {
      existing.zSum += pt.z;
      existing.count++;
    } else {
      dedupMap.set(key, { x: pt.x, y: pt.y, zSum: pt.z, count: 1 });
    }
  }
  const cleanPoints: SurveyPoint3D[] = Array.from(dedupMap.values()).map((v) => ({
    x: v.x,
    y: v.y,
    z: v.zSum / v.count,
  }));

  if (cleanPoints.length < 4) {
    throw new Error('Survey file contains fewer than 4 distinct XY spot locations.');
  }

  // Detect coordinate system
  let sumX = 0;
  let sumY = 0;
  for (const pt of cleanPoints) {
    sumX += pt.x;
    sumY += pt.y;
  }
  const meanX = sumX / cleanPoints.length;
  const meanY = sumY / cleanPoints.length;

  let coordinateMode: 'wgs84' | 'mga' | 'local' = 'local';
  let epsg = preferredMgaEpsg && preferredMgaEpsg >= 7849 && preferredMgaEpsg <= 7856 ? preferredMgaEpsg : 7855;
  let metricPts: SurveyPoint3D[] = [];

  if (isLikelyAustralianWgs84(meanX, meanY)) {
    coordinateMode = 'wgs84';
    epsg = mga2020EpsgForLngLat(meanX, meanY);
    ensureEpsgRegistered(epsg);
    metricPts = cleanPoints.map((pt) => {
      const [ex, ny] = wgs84ToMetric(pt.x, pt.y, epsg);
      return { x: ex, y: ny, z: pt.z };
    });
  } else if (isLikelyAustralianMga(meanX, meanY)) {
    coordinateMode = 'mga';
    if (!preferredMgaEpsg && existingSitePolygon && existingSitePolygon.ring.length >= 3) {
      const cLng = existingSitePolygon.ring.reduce((s, c) => s + c[0], 0) / existingSitePolygon.ring.length;
      const cLat = existingSitePolygon.ring.reduce((s, c) => s + c[1], 0) / existingSitePolygon.ring.length;
      epsg = mga2020EpsgForLngLat(cLng, cLat);
    }
    ensureEpsgRegistered(epsg);
    metricPts = cleanPoints;
  } else {
    // Local engineering coordinates (e.g., 0..250m) -> anchor cleanly onto active site centroid or fallback AU location
    coordinateMode = 'local';
    let anchorLng = fallbackCenterLngLat[0];
    let anchorLat = fallbackCenterLngLat[1];
    if (existingSitePolygon && existingSitePolygon.ring.length >= 3) {
      anchorLng = existingSitePolygon.ring.reduce((s, c) => s + c[0], 0) / existingSitePolygon.ring.length;
      anchorLat = existingSitePolygon.ring.reduce((s, c) => s + c[1], 0) / existingSitePolygon.ring.length;
    }
    epsg = mga2020EpsgForLngLat(anchorLng, anchorLat);
    ensureEpsgRegistered(epsg);
    const [anchorE, anchorN] = wgs84ToMetric(anchorLng, anchorLat, epsg);
    metricPts = cleanPoints.map((pt) => ({
      x: anchorE + (pt.x - meanX),
      y: anchorN + (pt.y - meanY),
      z: pt.z,
    }));
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const pt of metricPts) {
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }

  const spanX = maxX - minX;
  const spanY = maxY - minY;
  if (spanX < 2 || spanY < 2) {
    throw new Error('Survey points are collinear or span less than 2 metres — cannot construct a 2D surface.');
  }
  if (spanX > 25_000 || spanY > 25_000) {
    throw new Error('Survey extent exceeds 25 km — check coordinate columns or MGA zone.');
  }

  // Build convex hull polygon in metric CRS & WGS84
  const hullMetric = computeConvexHull2D(metricPts.map((p) => [p.x, p.y]));
  if (hullMetric.length < 3) {
    throw new Error('Unable to build a valid boundary hull from survey points.');
  }

  // Decide whether to clip to existingSitePolygon (if it meaningfully overlaps survey bounds) or use the survey hull
  let siteRingMetric = hullMetric;
  let siteRingWgs84: [number, number][] = hullMetric.map(([x, y]) => metricToWgs84(x, y, epsg));
  let siteName = fileName.replace(/\.(csv|txt|xyz|dxf)$/i, '');

  if (existingSitePolygon && existingSitePolygon.ring.length >= 3) {
    const existingMetric = existingSitePolygon.ring.map(([lng, lat]) => wgs84ToMetric(lng, lat, epsg));
    let eMinX = Infinity;
    let eMaxX = -Infinity;
    let eMinY = Infinity;
    let eMaxY = -Infinity;
    for (const [ex, ny] of existingMetric) {
      if (ex < eMinX) eMinX = ex;
      if (ex > eMaxX) eMaxX = ex;
      if (ny < eMinY) eMinY = ny;
      if (ny > eMaxY) eMaxY = ny;
    }
    const overlaps = !(eMaxX < minX || eMinX > maxX || eMaxY < minY || eMinY > maxY);
    if (overlaps && coordinateMode !== 'local') {
      siteRingMetric = existingMetric;
      siteRingWgs84 = existingSitePolygon.ring;
      siteName = existingSitePolygon.name || siteName;
      minX = Math.min(minX, eMinX);
      maxX = Math.max(maxX, eMaxX);
      minY = Math.min(minY, eMinY);
      maxY = Math.max(maxY, eMaxY);
    }
  }

  const maxSpan = Math.max(maxX - minX, maxY - minY);
  const padM = Math.max(4, Math.min(25, maxSpan * 0.08));
  const gridMinX = minX - padM;
  const gridMaxX = maxX + padM;
  const gridMinY = minY - padM;
  const gridMaxY = maxY + padM;

  // Choose sub-metre / crisp grid resolution capped safely at 220 cells on longest edge
  const targetMaxCells = 200;
  const rawCell = Math.max(gridMaxX - gridMinX, gridMaxY - gridMinY) / targetMaxCells;
  const cellSize = Math.max(0.5, Math.min(5.0, Math.round(rawCell * 4) / 4));
  const width = Math.max(24, Math.min(240, Math.ceil((gridMaxX - gridMinX) / cellSize)));
  const height = Math.max(24, Math.min(240, Math.ceil((gridMaxY - gridMinY) / cellSize)));

  const originX = gridMinX;
  const originY = gridMinY + height * cellSize;
  const finalMaxX = originX + width * cellSize;
  const finalMinY = gridMinY;

  // Spatial bucket index for O(1) nearby survey point lookup during IDW
  const bucketSize = Math.max(cellSize * 4, Math.sqrt(((maxX - minX) * (maxY - minY)) / Math.max(16, metricPts.length)) * 2.2);
  const bCols = Math.max(1, Math.ceil((finalMaxX - originX) / bucketSize));
  const bRows = Math.max(1, Math.ceil((originY - finalMinY) / bucketSize));
  const buckets: SurveyPoint3D[][] = Array.from({ length: bCols * bRows }, () => []);

  for (const pt of metricPts) {
    const bc = Math.max(0, Math.min(bCols - 1, Math.floor((pt.x - originX) / bucketSize)));
    const br = Math.max(0, Math.min(bRows - 1, Math.floor((originY - pt.y) / bucketSize)));
    buckets[br * bCols + bc].push(pt);
  }

  const totalCells = width * height;
  const dtm = new Float32Array(totalCells);
  const dsm = new Float32Array(totalCells);
  const dsmMean = new Float32Array(totalCells);
  const ndsm = new Float32Array(totalCells);
  const siteMask = new Uint8Array(totalCells);

  let minDtm = Infinity;
  let maxDtm = -Infinity;
  let sitePixelCount = 0;

  const maxSearchRings = Math.max(bCols, bRows);

  for (let r = 0; r < height; r++) {
    const ny = originY - (r + 0.5) * cellSize;
    const br0 = Math.max(0, Math.min(bRows - 1, Math.floor((originY - ny) / bucketSize)));
    for (let c = 0; c < width; c++) {
      const ex = originX + (c + 0.5) * cellSize;
      const bc0 = Math.max(0, Math.min(bCols - 1, Math.floor((ex - originX) / bucketSize)));

      let wSum = 0;
      let wzSum = 0;
      let found = 0;
      let exactZ: number | null = null;

      // Collect points from expanding bucket rings until we have at least 6 neighbours
      for (let ring = 0; ring <= maxSearchRings; ring++) {
        const rStart = Math.max(0, br0 - ring);
        const rEnd = Math.min(bRows - 1, br0 + ring);
        const cStart = Math.max(0, bc0 - ring);
        const cEnd = Math.min(bCols - 1, bc0 + ring);

        for (let br = rStart; br <= rEnd; br++) {
          for (let bc = cStart; bc <= cEnd; bc++) {
            if (ring > 0 && br !== rStart && br !== rEnd && bc !== cStart && bc !== cEnd) continue;
            const list = buckets[br * bCols + bc];
            for (let k = 0; k < list.length; k++) {
              const pt = list[k];
              const d2 = (ex - pt.x) * (ex - pt.x) + (ny - pt.y) * (ny - pt.y);
              if (d2 < 1e-6) {
                exactZ = pt.z;
                break;
              }
              const w = 1 / d2;
              wSum += w;
              wzSum += w * pt.z;
              found++;
            }
            if (exactZ !== null) break;
          }
          if (exactZ !== null) break;
        }
        if (exactZ !== null || (found >= 6 && ring >= 1)) break;
      }

      const z = exactZ !== null ? exactZ : wSum > 0 ? wzSum / wSum : metricPts[0].z;
      const idx = r * width + c;
      dtm[idx] = z;
      dsm[idx] = z;
      dsmMean[idx] = z;
      ndsm[idx] = 0;

      if (pointInPolygon2D(ex, ny, siteRingMetric)) {
        siteMask[idx] = 1;
        sitePixelCount++;
        if (z < minDtm) minDtm = z;
        if (z > maxDtm) maxDtm = z;
      }
    }
  }

  // Harden against self-intersecting hand-drawn polygons leaving enclosed ungraded holes
  if (fillEnclosedSiteMaskHoles(siteMask, width, height) > 0) {
    sitePixelCount = 0;
    minDtm = Infinity;
    maxDtm = -Infinity;
    for (let i = 0; i < totalCells; i++) {
      if (siteMask[i] !== 1 || !Number.isFinite(dtm[i])) continue;
      sitePixelCount++;
      if (dtm[i] < minDtm) minDtm = dtm[i];
      if (dtm[i] > maxDtm) maxDtm = dtm[i];
    }
  }

  if (sitePixelCount === 0) {
    // Fallback mask all cells inside bounding box
    for (let i = 0; i < totalCells; i++) {
      siteMask[i] = 1;
      if (dtm[i] < minDtm) minDtm = dtm[i];
      if (dtm[i] > maxDtm) maxDtm = dtm[i];
    }
    sitePixelCount = totalCells;
  }

  const wgs84Corners: [
    [number, number],
    [number, number],
    [number, number],
    [number, number],
  ] = [
    metricToWgs84(originX, originY, epsg),
    metricToWgs84(finalMaxX, originY, epsg),
    metricToWgs84(finalMaxX, finalMinY, epsg),
    metricToWgs84(originX, finalMinY, epsg),
  ];

  const polygonAreaM2 = computeMetricPolygonAreaM2(siteRingMetric);
  const verticalDatum = coordinateMode === 'local' ? 'LOCAL' : 'AHD';

  const grid: DemGridData = {
    sourceType: 'local-survey',
    sourceLabel: `Survey ${formatLabel} (${cleanPoints.length.toLocaleString()} pts · ${cellSize.toFixed(1)}m)`,
    epsg,
    projString: getProjString(epsg),
    width,
    height,
    cellSizeX: cellSize,
    cellSizeY: cellSize,
    originX,
    originY,
    maxX: finalMaxX,
    minY: finalMinY,
    wgs84Corners,
    dtm,
    dsm,
    dsmMean,
    ndsm,
    siteMask,
    siteRingMetric,
    polygonAreaM2,
    sitePixelCount,
    minDtm,
    maxDtm,
    maxNdsm: 0,
    hasDsm: false,
    verticalDatum,
    nativeGsdM: cellSize,
    attribution: `Private Client Survey (${formatLabel}, ${cleanPoints.length.toLocaleString()} spot points, ${verticalDatum}) · Processed 100% locally in browser`,
    tiles: [],
  };

  return {
    grid,
    sitePolygon: {
      ring: siteRingWgs84,
      name: siteName,
      parcel: existingSitePolygon?.parcel ?? null,
    },
    pointCount: cleanPoints.length,
    formatLabel,
    coordinateMode,
  };
}

/**
 * Builds a direct lossless `DemGridData` from an ESRI ASCII Grid (`.asc`) DEM file.
 * Supports both projected Australian MGA2020 coordinates (exact pixel-for-pixel preservation)
 * and WGS84 degree grids (projected seamlessly to MGA2020).
 */
export function buildDemGridFromAsciiGrid(options: {
  text: string;
  fileName: string;
  existingSitePolygon?: SitePolygon | null;
  preferredMgaEpsg?: number;
  fallbackCenterLngLat?: [number, number];
}): ParsedSurveySurface {
  const parsed = parseAsciiGridText(options.text);
  const { width, height, xllcorner, yllcorner, cellSizeX, cellSizeY, values, validCount } = parsed;

  const isWgs84Deg =
    xllcorner >= 110 &&
    xllcorner <= 156 &&
    yllcorner >= -46 &&
    yllcorner <= -8 &&
    cellSizeX < 0.1 &&
    cellSizeY < 0.1;

  if (isWgs84Deg) {
    const stride = Math.max(1, Math.floor(Math.sqrt(validCount / 30_000)));
    const pts: SurveyPoint3D[] = [];
    const topLat = yllcorner + height * cellSizeY;
    for (let r = 0; r < height; r += stride) {
      const lat = topLat - (r + 0.5) * cellSizeY;
      for (let c = 0; c < width; c += stride) {
        const z = values[r * width + c];
        if (!Number.isFinite(z)) continue;
        const lng = xllcorner + (c + 0.5) * cellSizeX;
        pts.push({ x: lng, y: lat, z });
      }
    }
    return buildDemGridFromSurveyPoints({
      rawPoints: pts,
      fileName: options.fileName,
      formatLabel: 'ESRI ASCII (.ASC)',
      existingSitePolygon: options.existingSitePolygon,
      preferredMgaEpsg: options.preferredMgaEpsg,
      fallbackCenterLngLat: options.fallbackCenterLngLat,
    });
  }

  const isMga =
    xllcorner >= 100_000 && xllcorner <= 900_000 && yllcorner >= 4_500_000 && yllcorner <= 9_000_000;
  let epsg = options.preferredMgaEpsg ?? 7855;
  if (!options.preferredMgaEpsg && options.fallbackCenterLngLat) {
    epsg = mga2020EpsgForLngLat(options.fallbackCenterLngLat[0], options.fallbackCenterLngLat[1]);
  }
  ensureEpsgRegistered(epsg);

  let originX = xllcorner;
  let minY = yllcorner;
  if (!isMga) {
    const [anchorLng, anchorLat] = options.fallbackCenterLngLat ?? [144.9631, -37.8136];
    epsg = mga2020EpsgForLngLat(anchorLng, anchorLat);
    ensureEpsgRegistered(epsg);
    const [aE, aN] = wgs84ToMetric(anchorLng, anchorLat, epsg);
    originX = aE - width * cellSizeX * 0.5;
    minY = aN - height * cellSizeY * 0.5;
  }

  const maxX = originX + width * cellSizeX;
  const originY = minY + height * cellSizeY;
  const totalCells = width * height;

  const dtm = new Float32Array(values);
  const dsm = new Float32Array(values);
  const dsmMean = new Float32Array(values);
  const ndsm = new Float32Array(totalCells);
  const siteMask = new Uint8Array(totalCells);

  let minCol = width;
  let maxCol = 0;
  let minRow = height;
  let maxRow = 0;
  let minDtm = Infinity;
  let maxDtm = -Infinity;
  let sitePixelCount = 0;

  for (let r = 0; r < height; r++) {
    for (let c = 0; c < width; c++) {
      const idx = r * width + c;
      const z = dtm[idx];
      if (!Number.isFinite(z)) continue;
      siteMask[idx] = 1;
      sitePixelCount++;
      if (z < minDtm) minDtm = z;
      if (z > maxDtm) maxDtm = z;
      if (c < minCol) minCol = c;
      if (c > maxCol) maxCol = c;
      if (r < minRow) minRow = r;
      if (r > maxRow) maxRow = r;
    }
  }

  const ringMinE = originX + minCol * cellSizeX;
  const ringMaxE = originX + (maxCol + 1) * cellSizeX;
  const ringMaxN = originY - minRow * cellSizeY;
  const ringMinN = originY - (maxRow + 1) * cellSizeY;

  const siteRingMetric: [number, number][] = [
    [ringMinE, ringMinN],
    [ringMaxE, ringMinN],
    [ringMaxE, ringMaxN],
    [ringMinE, ringMaxN],
    [ringMinE, ringMinN],
  ];
  const siteRingWgs84: [number, number][] = siteRingMetric.map(([e, n]) => metricToWgs84(e, n, epsg));
  const wgs84Corners: [
    [number, number],
    [number, number],
    [number, number],
    [number, number],
  ] = [
    metricToWgs84(originX, originY, epsg),
    metricToWgs84(maxX, originY, epsg),
    metricToWgs84(maxX, minY, epsg),
    metricToWgs84(originX, minY, epsg),
  ];

  const polygonAreaM2 = computeMetricPolygonAreaM2(siteRingMetric);
  const verticalDatum = isMga ? 'AHD' : 'LOCAL';
  const siteName = options.fileName.replace(/\.[^.]+$/, '') || 'Uploaded ASCII Grid';

  const grid: DemGridData = {
    sourceType: 'local-survey',
    sourceLabel: `ESRI ASCII Grid (${width}×${height} · ${cellSizeX.toFixed(1)}m)`,
    epsg,
    projString: getProjString(epsg),
    width,
    height,
    cellSizeX,
    cellSizeY,
    originX,
    originY,
    maxX,
    minY,
    wgs84Corners,
    dtm,
    dsm,
    dsmMean,
    ndsm,
    siteMask,
    siteRingMetric,
    polygonAreaM2,
    sitePixelCount,
    minDtm: Number.isFinite(minDtm) ? minDtm : 0,
    maxDtm: Number.isFinite(maxDtm) ? maxDtm : 0,
    maxNdsm: 0,
    hasDsm: false,
    verticalDatum,
    nativeGsdM: cellSizeX,
    attribution: `Uploaded ESRI ASCII Grid (${options.fileName}, ${validCount.toLocaleString()} valid cells, ${verticalDatum}) · Processed 100% locally in browser`,
    tiles: [],
  };

  return {
    grid,
    sitePolygon: {
      ring: siteRingWgs84,
      name: siteName,
      parcel: options.existingSitePolygon?.parcel ?? null,
    },
    pointCount: validCount,
    formatLabel: 'ESRI ASCII (.ASC)',
    coordinateMode: isMga ? 'mga' : 'local',
  };
}

/**
 * Main entrypoint for importing a surveyor `.CSV`, `.TXT`, `.XYZ`, `.ASC` ESRI ASCII Grid,
 * 3D `.DXF`, or Drone `.LAS` elevation file.
 */
export async function parseSurveySurfaceFile(
  file: File,
  options?: {
    existingSitePolygon?: SitePolygon | null;
    preferredMgaEpsg?: number;
    fallbackCenterLngLat?: [number, number];
  },
): Promise<ParsedSurveySurface> {
  const ext = file.name.toLowerCase().split('.').pop() ?? '';

  if (ext === 'las' || ext === 'laz') {
    const buffer = await file.arrayBuffer();
    const parsedLas = parseLasArrayBuffer(buffer, file.name);
    return buildDemGridFromSurveyPoints({
      rawPoints: parsedLas.points,
      fileName: file.name,
      formatLabel: parsedLas.formatLabel,
      existingSitePolygon: options?.existingSitePolygon,
      preferredMgaEpsg: options?.preferredMgaEpsg,
      fallbackCenterLngLat: options?.fallbackCenterLngLat,
    });
  }

  if (file.size > MAX_SURVEY_FILE_BYTES) {
    throw new Error('Survey file exceeds 30 MB browser limit. Export a cropped survey CSV, ASC, or DXF.');
  }

  const text = await file.text();

  if (ext === 'asc') {
    return buildDemGridFromAsciiGrid({
      text,
      fileName: file.name,
      existingSitePolygon: options?.existingSitePolygon,
      preferredMgaEpsg: options?.preferredMgaEpsg,
      fallbackCenterLngLat: options?.fallbackCenterLngLat,
    });
  }

  if (ext === 'dxf') {
    const pts = parseSurveyDxfPoints(text);
    if (pts.length < 4) {
      throw new Error(
        'No 3D elevation points or elevated contours found in DXF (expected 3D POINT, elevated LWPOLYLINE, 3DFACE, or 3D POLYLINE).',
      );
    }
    return buildDemGridFromSurveyPoints({
      rawPoints: pts,
      fileName: file.name,
      formatLabel: 'DXF 3D',
      existingSitePolygon: options?.existingSitePolygon,
      preferredMgaEpsg: options?.preferredMgaEpsg,
      fallbackCenterLngLat: options?.fallbackCenterLngLat,
    });
  }

  if (ext === 'csv' || ext === 'txt' || ext === 'xyz') {
    const pts = parseSurveyCsvPoints(text);
    if (pts.length < 4) {
      throw new Error(
        'Could not parse at least 4 valid 3D survey rows. Expected CSV columns such as Easting, Northing, Elevation (or P,N,E,Z or Lng,Lat,RL).',
      );
    }
    return buildDemGridFromSurveyPoints({
      rawPoints: pts,
      fileName: file.name,
      formatLabel: ext.toUpperCase(),
      existingSitePolygon: options?.existingSitePolygon,
      preferredMgaEpsg: options?.preferredMgaEpsg,
      fallbackCenterLngLat: options?.fallbackCenterLngLat,
    });
  }

  throw new Error(
    `Unsupported survey surface format (.${ext}). Use .TIF, .ASC, .LAS, .CSV, .XYZ, .TXT, or 3D .DXF.`,
  );
}
