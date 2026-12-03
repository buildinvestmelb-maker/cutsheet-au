import { metricToWgs84, mga2020EpsgForLngLat, wgs84ToMetric } from './crs';
import { computeOrientedBoundsMetric } from './siteAmalgamation';
import type { SandboxPlanOverlay } from '../types/terrain';

type QuadCorners = [[number, number], [number, number], [number, number], [number, number]];

/**
 * Computes initial 4 georeferenced WGS84 corners [TL, TR, BR, BL] fitted cleanly to the active site polygon.
 */
export function computeAutoFitCornersForSite(siteRingWgs84: [number, number][]): QuadCorners {
  let sumLng = 0;
  let sumLat = 0;
  for (const [lng, lat] of siteRingWgs84) {
    sumLng += lng;
    sumLat += lat;
  }
  const cxLng = sumLng / Math.max(1, siteRingWgs84.length);
  const cyLat = sumLat / Math.max(1, siteRingWgs84.length);
  const epsg = mga2020EpsgForLngLat(cxLng, cyLat);
  const metricRing = siteRingWgs84.map(([lng, lat]) => wgs84ToMetric(lng, lat, epsg));
  const obb = computeOrientedBoundsMetric(metricRing);

  const rad = (obb.orientationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const hw = Math.max(15, obb.frontageM * 0.52);
  const hh = Math.max(15, obb.depthM * 0.52);

  const toWgs = (u: number, v: number): [number, number] => {
    const x = obb.center[0] + u * cos - v * sin;
    const y = obb.center[1] + u * sin + v * cos;
    return metricToWgs84(x, y, epsg);
  };

  // [TL, TR, BR, BL]
  return [toWgs(-hw, hh), toWgs(hw, hh), toWgs(hw, -hh), toWgs(-hw, -hh)];
}

/**
 * Applies rotation (degrees) and uniform scale (%) around the centroid of baseCorners in metric space.
 */
export function transformPlanCorners(
  baseCorners: QuadCorners,
  rotationDeg: number,
  scalePct: number,
): QuadCorners {
  const cxLng = (baseCorners[0][0] + baseCorners[1][0] + baseCorners[2][0] + baseCorners[3][0]) * 0.25;
  const cyLat = (baseCorners[0][1] + baseCorners[1][1] + baseCorners[2][1] + baseCorners[3][1]) * 0.25;
  const epsg = mga2020EpsgForLngLat(cxLng, cyLat);

  const metric = baseCorners.map(([lng, lat]) => wgs84ToMetric(lng, lat, epsg));
  const mx = (metric[0][0] + metric[1][0] + metric[2][0] + metric[3][0]) * 0.25;
  const my = (metric[0][1] + metric[1][1] + metric[2][1] + metric[3][1]) * 0.25;

  const rad = (-rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const s = Math.max(0.15, Math.min(3.5, scalePct / 100));

  const out = metric.map(([x, y]) => {
    const dx = (x - mx) * s;
    const dy = (y - my) * s;
    const nx = mx + dx * cos - dy * sin;
    const ny = my + dx * sin + dy * cos;
    return metricToWgs84(nx, ny, epsg);
  });

  return [out[0], out[1], out[2], out[3]];
}

/**
 * Parses an ASCII CAD `.dxf` file (LINE, LWPOLYLINE, POLYLINE/VERTEX, CIRCLE) into GeoJSON.
 * Automatically detects whether coordinates are MGA2020/UTM metric (e.g. Easting > 100,000, Northing > 1,000,000),
 * local origin CAD coordinates (centred cleanly onto the active site centroid!), or WGS84 degrees.
 */
function parseAsciiDxfToGeoJson(
  text: string,
  siteRingWgs84: [number, number][] | null,
): { geoJson: GeoJSON.FeatureCollection; entityCount: number } {
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const pairs: [number, string][] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number.parseInt(lines[i].trim(), 10);
    if (!Number.isNaN(code)) {
      pairs.push([code, lines[i + 1].trim()]);
    }
  }

  interface RawPath {
    layer: string;
    closed: boolean;
    pts: [number, number][];
  }

  const paths: RawPath[] = [];
  let inEntities = false;
  let i = 0;

  while (i < pairs.length) {
    const [code, val] = pairs[i];
    if (code === 2 && val === 'ENTITIES') {
      inEntities = true;
      i++;
      continue;
    }
    if (inEntities && code === 0 && val === 'ENDSEC') {
      break;
    }
    if (!inEntities) {
      i++;
      continue;
    }

    if (code === 0 && val === 'LINE') {
      let layer = 'DXF';
      let x1 = NaN;
      let y1 = NaN;
      let x2 = NaN;
      let y2 = NaN;
      i++;
      while (i < pairs.length && pairs[i][0] !== 0) {
        const [c, v] = pairs[i];
        if (c === 8) layer = v;
        else if (c === 10) x1 = Number(v);
        else if (c === 20) y1 = Number(v);
        else if (c === 11) x2 = Number(v);
        else if (c === 21) y2 = Number(v);
        i++;
      }
      if (Number.isFinite(x1) && Number.isFinite(y1) && Number.isFinite(x2) && Number.isFinite(y2)) {
        paths.push({ layer, closed: false, pts: [[x1, y1], [x2, y2]] });
      }
      continue;
    }

    if (code === 0 && val === 'LWPOLYLINE') {
      let layer = 'DXF';
      let closed = false;
      const pts: [number, number][] = [];
      let curX: number | null = null;
      i++;
      while (i < pairs.length && pairs[i][0] !== 0) {
        const [c, v] = pairs[i];
        if (c === 8) layer = v;
        else if (c === 70) closed = (Number.parseInt(v, 10) & 1) === 1;
        else if (c === 10) curX = Number(v);
        else if (c === 20 && curX !== null) {
          const y = Number(v);
          if (Number.isFinite(curX) && Number.isFinite(y)) {
            pts.push([curX, y]);
          }
          curX = null;
        }
        i++;
      }
      if (pts.length >= 2) paths.push({ layer, closed, pts });
      continue;
    }

    if (code === 0 && val === 'POLYLINE') {
      let layer = 'DXF';
      let closed = false;
      const pts: [number, number][] = [];
      i++;
      while (i < pairs.length && pairs[i][0] !== 0) {
        const [c, v] = pairs[i];
        if (c === 8) layer = v;
        else if (c === 70) closed = (Number.parseInt(v, 10) & 1) === 1;
        i++;
      }
      while (i < pairs.length) {
        if (pairs[i][0] === 0 && pairs[i][1] === 'SEQEND') {
          i++;
          break;
        }
        if (pairs[i][0] === 0 && pairs[i][1] === 'VERTEX') {
          let vx = NaN;
          let vy = NaN;
          i++;
          while (i < pairs.length && pairs[i][0] !== 0) {
            if (pairs[i][0] === 10) vx = Number(pairs[i][1]);
            else if (pairs[i][0] === 20) vy = Number(pairs[i][1]);
            i++;
          }
          if (Number.isFinite(vx) && Number.isFinite(vy)) pts.push([vx, vy]);
        } else {
          i++;
        }
      }
      if (pts.length >= 2) paths.push({ layer, closed, pts });
      continue;
    }

    if (code === 0 && val === 'CIRCLE') {
      let layer = 'DXF';
      let cx = NaN;
      let cy = NaN;
      let r = NaN;
      i++;
      while (i < pairs.length && pairs[i][0] !== 0) {
        const [c, v] = pairs[i];
        if (c === 8) layer = v;
        else if (c === 10) cx = Number(v);
        else if (c === 20) cy = Number(v);
        else if (c === 40) r = Number(v);
        i++;
      }
      if (Number.isFinite(cx) && Number.isFinite(cy) && Number.isFinite(r) && r > 0) {
        const pts: [number, number][] = [];
        for (let k = 0; k < 24; k++) {
          const a = (k / 24) * Math.PI * 2;
          pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
        }
        paths.push({ layer, closed: true, pts });
      }
      continue;
    }

    i++;
  }

  if (paths.length === 0) {
    throw new Error('No supported DXF geometry (LINE, LWPOLYLINE, POLYLINE, CIRCLE) found.');
  }

  // Determine coordinate system of DXF points
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of paths) {
    for (const [x, y] of p.pts) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }

  const refLng =
    siteRingWgs84 && siteRingWgs84.length > 0
      ? siteRingWgs84.reduce((a, b) => a + b[0], 0) / siteRingWgs84.length
      : 144.9631;
  const refLat =
    siteRingWgs84 && siteRingWgs84.length > 0
      ? siteRingWgs84.reduce((a, b) => a + b[1], 0) / siteRingWgs84.length
      : -37.8136;
  const epsg = mga2020EpsgForLngLat(refLng, refLat);
  const [siteCx, siteCy] = wgs84ToMetric(refLng, refLat, epsg);

  const isWgs84 = minX >= 100 && maxX <= 160 && minY >= -50 && maxY <= -5;
  const isProjectedAu = minX >= 100000 && maxX <= 900000 && minY >= 5000000 && maxY <= 9000000;
  const rawCx = (minX + maxX) * 0.5;
  const rawCy = (minY + maxY) * 0.5;
  // Detect millimetres vs metres for local un-georeferenced CAD drawings
  const rawSpan = Math.max(maxX - minX, maxY - minY);
  const localScaleToM = !isWgs84 && !isProjectedAu && rawSpan > 5000 ? 0.001 : 1.0;

  const toWgs84 = ([x, y]: [number, number]): [number, number] => {
    if (isWgs84) return [x, y];
    if (isProjectedAu) return metricToWgs84(x, y, epsg);
    const mx = siteCx + (x - rawCx) * localScaleToM;
    const my = siteCy + (y - rawCy) * localScaleToM;
    return metricToWgs84(mx, my, epsg);
  };

  const features: GeoJSON.Feature[] = paths.slice(0, 2500).map((p) => {
    const coords = p.pts.map(toWgs84);
    if (p.closed && coords.length >= 3) {
      coords.push(coords[0]);
      return {
        type: 'Feature',
        properties: { layer: p.layer },
        geometry: { type: 'Polygon', coordinates: [coords] },
      };
    }
    return {
      type: 'Feature',
      properties: { layer: p.layer },
      geometry: { type: 'LineString', coordinates: coords },
    };
  });

  return {
    geoJson: { type: 'FeatureCollection', features },
    entityCount: paths.length,
  };
}

/**
 * Loads a custom site sandbox file (PNG/JPG architectural plan, GeoJSON, or ASCII DXF) directly in the browser.
 */
export async function loadSandboxPlanFile(
  file: File,
  siteRingWgs84: [number, number][] | null,
): Promise<SandboxPlanOverlay> {
  const lower = file.name.toLowerCase();

  if (file.size === 0) {
    throw new Error('The selected file is empty (0 bytes). Please upload a valid site plan.');
  }

  if (lower.endsWith('.png') || lower.endsWith('.jpg') || lower.endsWith('.jpeg') || lower.endsWith('.webp')) {
    const imageUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('Could not read uploaded plan image.'));
      reader.readAsDataURL(file);
    });

    // Verify image actually decodes with valid non-zero dimensions before mounting to MapLibre
    await new Promise<void>((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        if (img.naturalWidth > 0 && img.naturalHeight > 0) {
          resolve();
        } else {
          reject(new Error('Invalid or corrupted image file. Please upload a valid PNG, JPG, or WebP site plan.'));
        }
      };
      img.onerror = () =>
        reject(new Error('Invalid or corrupted image file. Please upload a valid PNG, JPG, or WebP site plan.'));
      img.src = imageUrl;
    });

    const fallbackRing: [number, number][] = siteRingWgs84 && siteRingWgs84.length >= 3
      ? siteRingWgs84
      : [
          [144.962, -37.813],
          [144.964, -37.813],
          [144.964, -37.815],
          [144.962, -37.815],
        ];
    const baseCorners = computeAutoFitCornersForSite(fallbackRing);

    return {
      id: `plan-${Date.now()}`,
      fileName: file.name,
      kind: 'raster',
      imageUrl,
      baseCorners,
      corners: baseCorners,
      opacity: 0.72,
      rotationDeg: 0,
      scalePct: 100,
      visible: true,
      editPins: true,
      locked: false,
    };
  }

  if (lower.endsWith('.geojson') || lower.endsWith('.json')) {
    const text = await file.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error('Invalid JSON/GeoJSON file. Check file syntax and try again.');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('GeoJSON must be a valid Feature or FeatureCollection object.');
    }
    const obj = parsed as { type?: string; features?: unknown[]; geometry?: unknown };
    let rawFeatures: unknown[];
    if (obj.type === 'FeatureCollection' && Array.isArray(obj.features)) {
      rawFeatures = obj.features;
    } else if (obj.type === 'Feature' && obj.geometry) {
      rawFeatures = [obj];
    } else {
      throw new Error('GeoJSON must be a Feature or FeatureCollection.');
    }

    const hasValidNumericCoords = (coords: unknown): boolean => {
      if (!Array.isArray(coords) || coords.length === 0) return false;
      if (typeof coords[0] === 'number') {
        return (
          coords.length >= 2 &&
          Number.isFinite(coords[0]) &&
          Number.isFinite(coords[1]) &&
          Math.abs(coords[0]) <= 180 &&
          Math.abs(coords[1]) <= 90
        );
      }
      return coords.every((c) => hasValidNumericCoords(c));
    };

    const validFeatures: GeoJSON.Feature[] = [];
    for (const item of rawFeatures) {
      if (!item || typeof item !== 'object') continue;
      const feat = item as { type?: string; geometry?: { type?: string; coordinates?: unknown } | null };
      if (feat.type !== 'Feature' || !feat.geometry || typeof feat.geometry !== 'object') continue;
      if (typeof feat.geometry.type !== 'string' || !hasValidNumericCoords(feat.geometry.coordinates)) {
        continue;
      }
      validFeatures.push(item as GeoJSON.Feature);
    }

    if (validFeatures.length === 0) {
      throw new Error('GeoJSON contains no valid features with WGS84 numeric coordinates.');
    }

    const fc: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: validFeatures };

    return {
      id: `plan-${Date.now()}`,
      fileName: file.name,
      kind: 'vector',
      vectorGeoJson: fc,
      entityCount: fc.features.length,
      opacity: 0.88,
      rotationDeg: 0,
      scalePct: 100,
      visible: true,
      editPins: false,
      locked: true,
    };
  }

  if (lower.endsWith('.dxf')) {
    const text = await file.text();
    const { geoJson, entityCount } = parseAsciiDxfToGeoJson(text, siteRingWgs84);
    return {
      id: `plan-${Date.now()}`,
      fileName: file.name,
      kind: 'vector',
      vectorGeoJson: geoJson,
      entityCount,
      opacity: 0.9,
      rotationDeg: 0,
      scalePct: 100,
      visible: true,
      editPins: false,
      locked: true,
    };
  }

  throw new Error('Unsupported site plan format. Upload a PNG, JPG, ASCII DXF, or GeoJSON file.');
}
