import { metricToWgs84, wgs84ToMetric } from './crs';
import {
  clipPolylineToMetricPolygon,
  polylineMetricLength,
  smoothPolylineChaikin,
} from './polygonClip';
import type {
  ContourInterval,
  DemGridData,
  HillshadeParams,
  HoverSample,
  LensMode,
  ProfileData,
  ProfilePoint,
  ProfileSightlineResult,
  SlopeBreakdown,
} from '../types/terrain';

/**
 * Computes Horn's 3x3 metric slope (%) and gradient derivatives (dz/dx, dz/dy) across the DEM grid.
 */
export function computeSlopeGrid(
  dtm: Float32Array,
  width: number,
  height: number,
  cellSizeX: number,
  cellSizeY: number,
): { slopePct: Float32Array; dzdx: Float32Array; dzdy: Float32Array } {
  const n = width * height;
  const slopePct = new Float32Array(n);
  const dzdx = new Float32Array(n);
  const dzdy = new Float32Array(n);
  slopePct.fill(Number.NaN);

  const inv8x = 1 / (8 * cellSizeX);
  const inv8y = 1 / (8 * cellSizeY);

  const sample = (r: number, c: number, fallback: number): number => {
    const cr = r < 0 ? 0 : r >= height ? height - 1 : r;
    const cc = c < 0 ? 0 : c >= width ? width - 1 : c;
    const v = dtm[cr * width + cc];
    return Number.isFinite(v) ? v : fallback;
  };

  for (let r = 0; r < height; r++) {
    for (let c = 0; c < width; c++) {
      const idx = r * width + c;
      const z = dtm[idx];
      if (!Number.isFinite(z)) continue;

      const a = sample(r - 1, c - 1, z);
      const b = sample(r - 1, c, z);
      const d = sample(r - 1, c + 1, z);
      const e = sample(r, c - 1, z);
      const g = sample(r, c + 1, z);
      const h = sample(r + 1, c - 1, z);
      const i = sample(r + 1, c, z);
      const j = sample(r + 1, c + 1, z);

      const gx = (d + 2 * g + j - (a + 2 * e + h)) * inv8x;
      // Note: row increases southward (northing decreases), so northward derivative is top - bottom
      const gy = (a + 2 * b + d - (h + 2 * i + j)) * inv8y;

      dzdx[idx] = gx;
      dzdy[idx] = gy;
      slopePct[idx] = Math.hypot(gx, gy) * 100;
    }
  }

  return { slopePct, dzdx, dzdy };
}

/**
 * Computes civil development slope band breakdown and canopy DTM confidence stats inside the site mask.
 * Scales hectare totals to true metric UTM polygonAreaM2 so area readouts stay 100% consistent across all cards.
 */
export function computeSlopeAndCanopyBreakdown(
  slopePct: Float32Array,
  ndsm: Float32Array,
  siteMask: Uint8Array,
  cellAreaM2: number,
  polygonAreaM2?: number,
  dzdx?: Float32Array,
  dzdy?: Float32Array,
): SlopeBreakdown {
  let total = 0;
  let cFlat = 0;
  let cMod = 0;
  let cBench = 0;
  let cSteep = 0;
  let sumSlope = 0;
  let maxSlope = 0;
  let canopy2 = 0;
  let canopy5 = 0;

  // 8-sector downhill solar aspect counters (N, NE, E, SE, S, SW, W, NW) + flat (< 1.5%)
  const aspCounts = [0, 0, 0, 0, 0, 0, 0, 0];
  let aspFlat = 0;

  for (let i = 0; i < slopePct.length; i++) {
    if (siteMask[i] !== 1) continue;
    const s = slopePct[i];
    if (!Number.isFinite(s)) continue;
    total++;
    sumSlope += s;
    if (s > maxSlope) maxSlope = s;

    if (s < 5) cFlat++;
    else if (s < 10) cMod++;
    else if (s < 15) cBench++;
    else cSteep++;

    if (dzdx && dzdy) {
      if (s < 1.5) {
        aspFlat++;
      } else {
        const gx = dzdx[i];
        const gy = dzdy[i];
        // Downhill direction vector is (-gx, -gy); clockwise bearing from North (0=N, 90=E, 180=S, 270=W)
        const az = ((Math.atan2(-gx, -gy) * 180) / Math.PI + 360) % 360;
        const bin = Math.floor(((az + 22.5) % 360) / 45);
        aspCounts[bin]++;
      }
    }

    const ch = ndsm[i];
    if (Number.isFinite(ch)) {
      if (ch >= 2) canopy2++;
      if (ch >= 5) canopy5++;
    }
  }

  const denom = Math.max(1, total);
  const totalHa =
    polygonAreaM2 && polygonAreaM2 > 0 ? polygonAreaM2 / 10000 : (total * cellAreaM2) / 10000;

  let aspect: SlopeBreakdown['aspect'];
  if (dzdx && dzdy) {
    const labels = ['North', 'North-East', 'East', 'South-East', 'South', 'South-West', 'West', 'North-West'];
    let bestBin = -1;
    let bestCnt = 0;
    for (let b = 0; b < 8; b++) {
      if (aspCounts[b] > bestCnt) {
        bestCnt = aspCounts[b];
        bestBin = b;
      }
    }
    const dominantLabel =
      aspFlat / denom >= 0.55 || bestBin < 0
        ? 'Predominantly Flat'
        : `${labels[bestBin]}-Facing`;

    aspect = {
      n: (aspCounts[0] / denom) * 100,
      ne: (aspCounts[1] / denom) * 100,
      e: (aspCounts[2] / denom) * 100,
      se: (aspCounts[3] / denom) * 100,
      s: (aspCounts[4] / denom) * 100,
      sw: (aspCounts[5] / denom) * 100,
      w: (aspCounts[6] / denom) * 100,
      nw: (aspCounts[7] / denom) * 100,
      flat: (aspFlat / denom) * 100,
      dominantLabel,
    };
  }

  return {
    flatPct: (cFlat / denom) * 100,
    moderatePct: (cMod / denom) * 100,
    benchingPct: (cBench / denom) * 100,
    steepPct: (cSteep / denom) * 100,
    flatHa: (cFlat / denom) * totalHa,
    moderateHa: (cMod / denom) * totalHa,
    benchingHa: (cBench / denom) * totalHa,
    steepHa: (cSteep / denom) * totalHa,
    avgSlopePct: sumSlope / denom,
    maxSlopePct: maxSlope,
    canopyCoverOver2mPct: (canopy2 / denom) * 100,
    canopyCoverOver5mPct: (canopy5 / denom) * 100,
    lowConfidenceHa: (canopy5 / denom) * totalHa,
    aspect,
  };
}

/**
 * Computes hillshade luminance [0..1] for each pixel using Horn's gradients and sun parameters.
 */
export function computeHillshadeScalar(
  dzdx: Float32Array,
  dzdy: Float32Array,
  dtm: Float32Array,
  params: HillshadeParams,
): Float32Array {
  const n = dtm.length;
  const out = new Float32Array(n);

  const altRad = (params.altitude * Math.PI) / 180;
  const azRad = ((360 - params.azimuth + 90) * Math.PI) / 180;
  const sinAlt = Math.sin(altRad);
  const cosAlt = Math.cos(altRad);
  const lx = cosAlt * Math.cos(azRad);
  const ly = cosAlt * Math.sin(azRad);
  const lz = sinAlt;
  const zf = params.exaggeration;

  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(dtm[i])) {
      out[i] = Number.NaN;
      continue;
    }
    const nx = -dzdx[i] * zf;
    const ny = -dzdy[i] * zf;
    const nz = 1;
    const invLen = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
    const dot = (nx * lx + ny * ly + nz * lz) * invLen;
    out[i] = Math.max(0, Math.min(1, dot));
  }
  return out;
}

/**
 * Renders an RGBA Uint8ClampedArray texture for the active Terrain Lens mode (for MapLibre ImageSource & 3D mesh).
 * Defaults to clipping strictly to `siteMask === 1`. Passing `bleedMarginPx = 1` paints a 1-cell margin outside
 * the pixel mask so Canvas 2D vector polygon clipping produces razor-sharp sub-pixel edges without dark fringing.
 */
export function renderLensRgba(options: {
  mode: LensMode;
  width: number;
  height: number;
  dtm: Float32Array;
  ndsm: Float32Array;
  slopePct: Float32Array;
  dzdx: Float32Array;
  dzdy: Float32Array;
  siteMask: Uint8Array;
  cutFillGrid: Float32Array | null;
  suitabilityGrid?: Float32Array | null;
  hillshadeParams: HillshadeParams;
  minDtm: number;
  maxDtm: number;
  maskOutsideSite?: boolean;
  bleedMarginPx?: number;
}): Uint8ClampedArray {
  const {
    mode,
    width,
    height,
    dtm,
    ndsm,
    slopePct,
    dzdx,
    dzdy,
    siteMask,
    cutFillGrid,
    suitabilityGrid,
    hillshadeParams,
    minDtm,
    maxDtm,
    maskOutsideSite = true,
    bleedMarginPx = 0,
  } = options;

  const n = width * height;
  const rgba = new Uint8ClampedArray(n * 4);
  const shade = computeHillshadeScalar(dzdx, dzdy, dtm, hillshadeParams);
  const elevSpan = Math.max(1, maxDtm - minDtm);

  // Optional 1-pixel morphological dilation mask for seamless anti-aliased vector polygon clipping
  let renderMask: Uint8Array = siteMask;
  if (maskOutsideSite && bleedMarginPx > 0) {
    renderMask = new Uint8Array(n);
    const pad = Math.min(2, bleedMarginPx);
    for (let r = 0; r < height; r++) {
      for (let c = 0; c < width; c++) {
        const idx = r * width + c;
        if (siteMask[idx] === 1) {
          renderMask[idx] = 1;
          continue;
        }
        let near = false;
        for (let dr = -pad; dr <= pad && !near; dr++) {
          const nr = r + dr;
          if (nr < 0 || nr >= height) continue;
          const rowOff = nr * width;
          for (let dc = -pad; dc <= pad; dc++) {
            const nc = c + dc;
            if (nc < 0 || nc >= width) continue;
            if (siteMask[rowOff + nc] === 1) {
              near = true;
              break;
            }
          }
        }
        if (near) renderMask[idx] = 1;
      }
    }
  }

  // Determine robust cut/fill max scale strictly across site pixels
  let maxAbsCf = 2.0;
  if (mode === 'cutfill' && cutFillGrid) {
    let maxFound = 0;
    for (let i = 0; i < n; i++) {
      if (siteMask[i] !== 1) continue;
      const v = cutFillGrid[i];
      if (Number.isFinite(v)) {
        const av = Math.abs(v);
        if (av > maxFound) maxFound = av;
      }
    }
    maxAbsCf = Math.max(1.0, Math.min(20, maxFound * 0.85));
  }

  const sampleNearestCutFill = (idx: number): number => {
    if (!cutFillGrid) return Number.NaN;
    if (Number.isFinite(cutFillGrid[idx])) return cutFillGrid[idx];
    const r = (idx / width) | 0;
    const c = idx - r * width;
    let sum = 0;
    let cnt = 0;
    for (let dr = -1; dr <= 1; dr++) {
      const nr = r + dr;
      if (nr < 0 || nr >= height) continue;
      for (let dc = -1; dc <= 1; dc++) {
        const nc = c + dc;
        if (nc < 0 || nc >= width) continue;
        const ni = nr * width + nc;
        if (siteMask[ni] === 1 && Number.isFinite(cutFillGrid[ni])) {
          sum += cutFillGrid[ni];
          cnt++;
        }
      }
    }
    return cnt > 0 ? sum / cnt : Number.NaN;
  };

  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const z = dtm[i];
    if (!Number.isFinite(z)) {
      rgba[o + 3] = 0;
      continue;
    }

    const inside = siteMask[i] === 1;
    const inRender = renderMask[i] === 1;
    if (maskOutsideSite && !inRender) {
      rgba[o + 3] = 0;
      continue;
    }

    const treatInside = inside || (maskOutsideSite && bleedMarginPx > 0 && inRender);
    const hs = Number.isFinite(shade[i]) ? shade[i] : 0.6;
    const light = 0.35 + hs * 0.78;

    let r = 0;
    let g = 0;
    let b = 0;
    let a = treatInside ? 225 : 105;

    if (mode === 'hillshade') {
      // Subtle civil hypsometric slate-to-sand tint modulated by crisp hillshade
      const t = Math.max(0, Math.min(1, (z - minDtm) / elevSpan));
      const baseR = 96 + t * 112;
      const baseG = 128 + t * 88;
      const baseB = 136 + t * 44;
      r = baseR * light;
      g = baseG * light;
      b = baseB * light;
      a = treatInside ? 228 : 110;
    } else if (mode === 'slope') {
      const s = slopePct[i];
      if (s < 5) {
        // 0-5% Flat (developable emerald)
        r = 34;
        g = 197;
        b = 94;
      } else if (s < 10) {
        // 5-10% Moderate (yellow-amber)
        r = 234;
        g = 179;
        b = 8;
      } else if (s < 15) {
        // 10-15% Benching / retaining (orange)
        r = 249;
        g = 115;
        b = 22;
      } else {
        // >15% Steep (crimson)
        r = 239;
        g = 68;
        b = 68;
      }
      const shadeMod = 0.58 + hs * 0.52;
      r *= shadeMod;
      g *= shadeMod;
      b *= shadeMod;
      a = treatInside ? 215 : 88;
    } else if (mode === 'aspect') {
      const s = slopePct[i];
      if (!Number.isFinite(s) || s < 1.5) {
        // Flat ground: neutral cool slate
        const v = 135 * light;
        r = v * 0.92;
        g = v * 0.96;
        b = v * 1.04;
      } else {
        // Southern-hemisphere solar-intuitive aspect wheel: N=Warm Amber/Gold, E=Cyan/Teal, S=Deep Indigo, W=Coral
        const az = ((Math.atan2(-dzdx[i], -dzdy[i]) * 180) / Math.PI + 360) % 360;
        const sector = Math.floor(((az + 22.5) % 360) / 45);
        const palette: [number, number, number][] = [
          [245, 190, 42],  // N  (best AU sun — warm gold)
          [163, 217, 68],  // NE (morning sun — fresh lime)
          [45, 200, 178],  // E  (cool morning — teal)
          [56, 152, 232],  // SE (cool — sky blue)
          [79, 98, 214],   // S  (shaded AU slope — indigo)
          [150, 92, 224],  // SW (cool afternoon — violet)
          [239, 108, 72],  // W  (hot afternoon — coral)
          [249, 155, 52],  // NW (warm afternoon — amber-orange)
        ];
        const [pr, pg, pb] = palette[sector] ?? palette[0];
        const shadeMod = 0.56 + hs * 0.54;
        r = pr * shadeMod;
        g = pg * shadeMod;
        b = pb * shadeMod;
      }
      a = treatInside ? 218 : 88;
    } else if (mode === 'elevation') {
      // 5-stop civil hypsometric elevation ramp modulated by crisp hillshade
      const t = Math.max(0, Math.min(1, (z - minDtm) / elevSpan));
      const stops: [number, number, number][] = [
        [22, 114, 118],  // 0.00 valley teal
        [72, 168, 108],  // 0.25 low emerald
        [214, 198, 96],  // 0.50 mid ochre
        [216, 128, 66],  // 0.75 upper ridge sienna
        [240, 232, 218], // 1.00 crest cream
      ];
      const scaled = t * (stops.length - 1);
      const lo = Math.min(stops.length - 2, Math.floor(scaled));
      const f = scaled - lo;
      const shadeMod = 0.52 + hs * 0.62;
      r = (stops[lo][0] + (stops[lo + 1][0] - stops[lo][0]) * f) * shadeMod;
      g = (stops[lo][1] + (stops[lo + 1][1] - stops[lo][1]) * f) * shadeMod;
      b = (stops[lo][2] + (stops[lo + 1][2] - stops[lo][2]) * f) * shadeMod;
      a = treatInside ? 226 : 98;
    } else if (mode === 'sweetspot') {
      // Multi-objective physical suitability (0=constrained crimson -> 55=amber -> 80+=vibrant emerald/cyan sweet-spot)
      const sc = suitabilityGrid && Number.isFinite(suitabilityGrid[i]) ? suitabilityGrid[i] : 50;
      const t = Math.max(0, Math.min(1, sc / 100));
      const stops: [number, number, number][] = [
        [215, 58, 73],   // 0   constrained crimson
        [245, 158, 11],  // 35  caution amber
        [234, 212, 74],  // 60  workable gold
        [34, 197, 94],   // 80  strong emerald
        [20, 232, 198],  // 100 peak sweet-spot mint-cyan
      ];
      const scaled = t * (stops.length - 1);
      const lo = Math.min(stops.length - 2, Math.floor(scaled));
      const f = scaled - lo;
      const shadeMod = 0.56 + hs * 0.56;
      r = (stops[lo][0] + (stops[lo + 1][0] - stops[lo][0]) * f) * shadeMod;
      g = (stops[lo][1] + (stops[lo + 1][1] - stops[lo][1]) * f) * shadeMod;
      b = (stops[lo][2] + (stops[lo + 1][2] - stops[lo][2]) * f) * shadeMod;
      a = treatInside ? 226 : 90;
    } else if (mode === 'canopy') {
      const ch = ndsm[i];
      if (ch < 2.0) {
        // Bare earth / grass / low features: subtle shaded slate
        const v = 60 + hs * 105;
        r = v * 0.85;
        g = v * 0.95;
        b = v * 1.05;
        a = treatInside ? 155 : 65;
      } else if (ch < 5.0) {
        // 2-5m shrubs / low structures
        r = 20;
        g = 184;
        b = 166;
        a = treatInside ? 220 : 120;
      } else if (ch < 12.0) {
        // 5-12m trees / buildings (moderate DTM uncertainty)
        r = 245;
        g = 158;
        b = 11;
        a = treatInside ? 235 : 135;
      } else {
        // >12m tall dense canopy (lower bare-earth DTM confidence)
        r = 244;
        g = 63;
        b = 94;
        a = treatInside ? 245 : 145;
      }
    } else if (mode === 'cutfill') {
      const cf = treatInside ? sampleNearestCutFill(i) : Number.NaN;
      if (!treatInside || !Number.isFinite(cf)) {
        // Outside site: transparent when clipped, subtle hillshade context otherwise
        if (maskOutsideSite) {
          rgba[o + 3] = 0;
          continue;
        }
        const v = 50 + hs * 115;
        r = v * 0.88;
        g = v * 0.94;
        b = v;
        a = 95;
      } else {
        const shadeMod = 0.65 + hs * 0.45;
        if (Math.abs(cf) < 0.15) {
          // Balanced grade zone (within ±15cm)
          r = 214 * shadeMod;
          g = 224 * shadeMod;
          b = 228 * shadeMod;
          a = 155;
        } else if (cf > 0) {
          // CUT (Red)
          const t = Math.min(1, cf / maxAbsCf);
          r = (235 + 20 * t) * shadeMod;
          g = (145 - 108 * t) * shadeMod;
          b = (120 - 90 * t) * shadeMod;
          a = Math.round(170 + 75 * t);
        } else {
          // FILL (Blue)
          const t = Math.min(1, -cf / maxAbsCf);
          r = (115 - 88 * t) * shadeMod;
          g = (175 - 65 * t) * shadeMod;
          b = (235 + 20 * t) * shadeMod;
          a = Math.round(170 + 75 * t);
        }
      }
    }

    rgba[o] = Math.max(0, Math.min(255, Math.round(r)));
    rgba[o + 1] = Math.max(0, Math.min(255, Math.round(g)));
    rgba[o + 2] = Math.max(0, Math.min(255, Math.round(b)));
    rgba[o + 3] = Math.max(0, Math.min(255, a));
  }

  return rgba;
}

/**
 * Generates Marching-Squares elevation contour GeoJSON in WGS84 at the requested metric interval.
 * When `siteRingMetric` is supplied, clips every contour cleanly to the selected site boundary.
 */
export function generateContoursGeoJson(
  dtm: Float32Array,
  width: number,
  height: number,
  originX: number,
  originY: number,
  cellSizeX: number,
  cellSizeY: number,
  epsg: number,
  interval: ContourInterval,
  minDtm: number,
  maxDtm: number,
  siteRingMetric?: [number, number][],
): GeoJSON.FeatureCollection<GeoJSON.LineString> {
  const features: GeoJSON.Feature<GeoJSON.LineString>[] = [];
  if (!Number.isFinite(minDtm) || !Number.isFinite(maxDtm) || maxDtm <= minDtm) {
    return { type: 'FeatureCollection', features };
  }

  const hasRing = Boolean(siteRingMetric && siteRingMetric.length >= 3);
  let rMin = 0;
  let rMax = height - 2;
  let cMin = 0;
  let cMax = width - 2;
  if (hasRing) {
    let minE = Infinity;
    let maxE = -Infinity;
    let minN = Infinity;
    let maxN = -Infinity;
    for (const [ex, ny] of siteRingMetric!) {
      if (ex < minE) minE = ex;
      if (ex > maxE) maxE = ex;
      if (ny < minN) minN = ny;
      if (ny > maxN) maxN = ny;
    }
    cMin = Math.max(0, Math.floor((minE - originX) / cellSizeX) - 2);
    cMax = Math.min(width - 2, Math.ceil((maxE - originX) / cellSizeX) + 2);
    rMin = Math.max(0, Math.floor((originY - maxN) / cellSizeY) - 2);
    rMax = Math.min(height - 2, Math.ceil((originY - minN) / cellSizeY) + 2);
  }

  const startLevel = Math.ceil(minDtm / interval) * interval;
  const endLevel = Math.floor(maxDtm / interval) * interval;
  const maxLevels = 160; // Guard against extreme mountain reliefs at 0.5m interval
  const totalLevels = Math.round((endLevel - startLevel) / interval);
  const stepMultiplier = totalLevels > maxLevels ? Math.ceil(totalLevels / maxLevels) : 1;
  const effInterval = interval * stepMultiplier;
  const majorInterval = effInterval * 5;

  const toMetric = (gx: number, gy: number): [number, number] => [
    originX + (gx + 0.5) * cellSizeX,
    originY - (gy + 0.5) * cellSizeY,
  ];

  for (let level = startLevel; level <= endLevel + 1e-6; level += effInterval) {
    const roundedLevel = Math.round(level * 100) / 100;
    const isMajor =
      Math.abs(roundedLevel % majorInterval) < 1e-4 ||
      Math.abs(Math.abs(roundedLevel % majorInterval) - majorInterval) < 1e-4;

    // Collect cell segments as [x1, y1, x2, y2] in grid coordinates, then chain connected polylines
    const segments: [number, number, number, number][] = [];

    for (let r = rMin; r <= rMax; r++) {
      for (let c = cMin; c <= cMax; c++) {
        const z0 = dtm[r * width + c]; // TL
        const z1 = dtm[r * width + c + 1]; // TR
        const z2 = dtm[(r + 1) * width + c + 1]; // BR
        const z3 = dtm[(r + 1) * width + c]; // BL
        if (!Number.isFinite(z0) || !Number.isFinite(z1) || !Number.isFinite(z2) || !Number.isFinite(z3)) {
          continue;
        }

        let mask = 0;
        if (z0 >= level) mask |= 8;
        if (z1 >= level) mask |= 4;
        if (z2 >= level) mask |= 2;
        if (z3 >= level) mask |= 1;
        if (mask === 0 || mask === 15) continue;

        const interp = (va: number, vb: number) => {
          const d = vb - va;
          if (Math.abs(d) < 1e-9) return 0.5;
          return Math.max(0, Math.min(1, (level - va) / d));
        };

        // Edge points: top(0), right(1), bottom(2), left(3)
        const top: [number, number] = [c + interp(z0, z1), r];
        const right: [number, number] = [c + 1, r + interp(z1, z2)];
        const bottom: [number, number] = [c + interp(z3, z2), r + 1];
        const left: [number, number] = [c, r + interp(z0, z3)];

        const pushSeg = (p1: [number, number], p2: [number, number]) => {
          segments.push([p1[0], p1[1], p2[0], p2[1]]);
        };

        switch (mask) {
          case 1:
          case 14:
            pushSeg(left, bottom);
            break;
          case 2:
          case 13:
            pushSeg(bottom, right);
            break;
          case 3:
          case 12:
            pushSeg(left, right);
            break;
          case 4:
          case 11:
            pushSeg(top, right);
            break;
          case 5: {
            const center = (z0 + z1 + z2 + z3) * 0.25;
            if (center >= level) {
              pushSeg(left, top);
              pushSeg(bottom, right);
            } else {
              pushSeg(left, bottom);
              pushSeg(top, right);
            }
            break;
          }
          case 6:
          case 9:
            pushSeg(top, bottom);
            break;
          case 7:
          case 8:
            pushSeg(left, top);
            break;
          case 10: {
            const center = (z0 + z1 + z2 + z3) * 0.25;
            if (center >= level) {
              pushSeg(left, bottom);
              pushSeg(top, right);
            } else {
              pushSeg(left, top);
              pushSeg(bottom, right);
            }
            break;
          }
        }
      }
    }

    if (segments.length === 0) continue;

    // Stitch adjacent segments into continuous polylines for crisp MapLibre rendering & labels
    const keyOf = (x: number, y: number) => `${Math.round(x * 1000)},${Math.round(y * 1000)}`;
    const adj = new Map<string, number[]>();
    for (let i = 0; i < segments.length; i++) {
      const [x1, y1, x2, y2] = segments[i];
      const k1 = keyOf(x1, y1);
      const k2 = keyOf(x2, y2);
      const l1 = adj.get(k1);
      if (l1) l1.push(i);
      else adj.set(k1, [i]);
      const l2 = adj.get(k2);
      if (l2) l2.push(i);
      else adj.set(k2, [i]);
    }

    const used = new Uint8Array(segments.length);
    for (let i = 0; i < segments.length; i++) {
      if (used[i]) continue;
      used[i] = 1;
      const [x1, y1, x2, y2] = segments[i];
      const chain: [number, number][] = [
        [x1, y1],
        [x2, y2],
      ];

      // Extend forward
      let curKey = keyOf(x2, y2);
      while (true) {
        const list = adj.get(curKey);
        if (!list) break;
        let nextIdx = -1;
        for (const cand of list) {
          if (!used[cand]) {
            nextIdx = cand;
            break;
          }
        }
        if (nextIdx === -1) break;
        used[nextIdx] = 1;
        const s = segments[nextIdx];
        const kA = keyOf(s[0], s[1]);
        if (kA === curKey) {
          chain.push([s[2], s[3]]);
          curKey = keyOf(s[2], s[3]);
        } else {
          chain.push([s[0], s[1]]);
          curKey = kA;
        }
      }

      // Extend backward
      let headKey = keyOf(x1, y1);
      while (true) {
        const list = adj.get(headKey);
        if (!list) break;
        let prevIdx = -1;
        for (const cand of list) {
          if (!used[cand]) {
            prevIdx = cand;
            break;
          }
        }
        if (prevIdx === -1) break;
        used[prevIdx] = 1;
        const s = segments[prevIdx];
        const kA = keyOf(s[0], s[1]);
        if (kA === headKey) {
          chain.unshift([s[2], s[3]]);
          headKey = keyOf(s[2], s[3]);
        } else {
          chain.unshift([s[0], s[1]]);
          headKey = kA;
        }
      }

      if (chain.length < 2) continue;

      const metricChain = chain.map(([gx, gy]) => toMetric(gx, gy));
      const smoothed = smoothPolylineChaikin(metricChain, 1);
      const clippedList = hasRing
        ? clipPolylineToMetricPolygon(smoothed, siteRingMetric!)
        : [smoothed];

      for (const sub of clippedList) {
        if (sub.length < 2) continue;
        if (hasRing && polylineMetricLength(sub) < 2) continue;
        features.push({
          type: 'Feature',
          properties: {
            elevation: roundedLevel,
            label: `${roundedLevel}m`,
            isMajor,
          },
          geometry: {
            type: 'LineString',
            coordinates: sub.map(([ex, ny]) => metricToWgs84(ex, ny, epsg)),
          },
        });
      }
    }
  }

  return { type: 'FeatureCollection', features };
}

export function bilinearSampleGrid(
  arr: Float32Array | null,
  width: number,
  height: number,
  fx: number,
  fy: number,
): number | null {
  if (!arr || fx < 0 || fy < 0 || fx > width - 1 || fy > height - 1) return null;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(width - 1, x0 + 1);
  const y1 = Math.min(height - 1, y0 + 1);
  const tx = fx - x0;
  const ty = fy - y0;

  const v00 = arr[y0 * width + x0];
  const v10 = arr[y0 * width + x1];
  const v01 = arr[y1 * width + x0];
  const v11 = arr[y1 * width + x1];
  if (
    Number.isFinite(v00) &&
    Number.isFinite(v10) &&
    Number.isFinite(v01) &&
    Number.isFinite(v11)
  ) {
    return (v00 * (1 - tx) + v10 * tx) * (1 - ty) + (v01 * (1 - tx) + v11 * tx) * ty;
  }
  const nearest = arr[Math.round(fy) * width + Math.round(fx)];
  return Number.isFinite(nearest) ? nearest : null;
}

/**
 * Samples live elevation, canopy, slope, cut/fill, and upstream catchment at any WGS84 cursor coordinate.
 */
export function sampleGridAtLngLat(
  lng: number,
  lat: number,
  grid: DemGridData,
  slopePct: Float32Array | null,
  cutFillGrid: Float32Array | null,
  flowAccum: Float32Array | null,
): HoverSample | null {
  const [easting, northing] = wgs84ToMetric(lng, lat, grid.epsg);
  const fx = (easting - grid.originX) / grid.cellSizeX - 0.5;
  const fy = (grid.originY - northing) / grid.cellSizeY - 0.5;

  if (fx < 0 || fy < 0 || fx > grid.width - 1 || fy > grid.height - 1) {
    return null;
  }

  const col = Math.round(fx);
  const row = Math.round(fy);
  const idx = row * grid.width + col;

  const dtmM = bilinearSampleGrid(grid.dtm, grid.width, grid.height, fx, fy);
  const dsmM = bilinearSampleGrid(grid.dsm, grid.width, grid.height, fx, fy);
  const ndsmM = bilinearSampleGrid(grid.ndsm, grid.width, grid.height, fx, fy);
  const slopeVal = bilinearSampleGrid(slopePct, grid.width, grid.height, fx, fy);
  const cfVal = bilinearSampleGrid(cutFillGrid, grid.width, grid.height, fx, fy);
  const accumCells = flowAccum ? flowAccum[idx] : Number.NaN;
  const flowAccumHa = Number.isFinite(accumCells)
    ? (accumCells * grid.cellSizeX * grid.cellSizeY) / 10000
    : null;

  return {
    lng,
    lat,
    easting,
    northing,
    dtmM,
    dsmM,
    ndsmM,
    slopePct: slopeVal,
    cutFillM: cfVal,
    flowAccumHa,
    insideSite: grid.siteMask[idx] === 1,
  };
}

/**
 * Samples an interactive cross-section elevation profile along a 2-point WGS84 line.
 */
export function computeCrossSectionProfile(
  line: [[number, number], [number, number]],
  grid: DemGridData,
  proposedGrid: Float32Array | null,
  numSamples = 140,
): ProfileData {
  const [e0, n0] = wgs84ToMetric(line[0][0], line[0][1], grid.epsg);
  const [e1, n1] = wgs84ToMetric(line[1][0], line[1][1], grid.epsg);
  const totalDistanceM = Math.hypot(e1 - e0, n1 - n0);

  const points: ProfilePoint[] = [];
  let minDtmM = Infinity;
  let maxDtmM = -Infinity;
  let maxGradePct = 0;
  let firstValidDtm: number | null = null;
  let lastValidDtm: number | null = null;
  let prevDtm: number | null = null;
  let prevDist = 0;
  let cumulativeGainM = 0;
  let cumulativeLossM = 0;

  const steps = Math.max(20, numSamples);
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const ex = e0 + (e1 - e0) * t;
    const ny = n0 + (n1 - n0) * t;
    const dist = totalDistanceM * t;
    const [lng, lat] = metricToWgs84(ex, ny, grid.epsg);

    const fx = (ex - grid.originX) / grid.cellSizeX - 0.5;
    const fy = (grid.originY - ny) / grid.cellSizeY - 0.5;
    const dtmM = bilinearSampleGrid(grid.dtm, grid.width, grid.height, fx, fy);
    const dsmM = bilinearSampleGrid(grid.dsm, grid.width, grid.height, fx, fy);
    const proposedM = bilinearSampleGrid(proposedGrid, grid.width, grid.height, fx, fy);

    if (dtmM !== null) {
      if (dtmM < minDtmM) minDtmM = dtmM;
      if (dtmM > maxDtmM) maxDtmM = dtmM;
      if (firstValidDtm === null) firstValidDtm = dtmM;
      lastValidDtm = dtmM;
      if (prevDtm !== null && dist > prevDist) {
        const dz = dtmM - prevDtm;
        if (dz > 0) cumulativeGainM += dz;
        else cumulativeLossM += -dz;
        const g = (Math.abs(dz) / (dist - prevDist)) * 100;
        if (g > maxGradePct) maxGradePct = g;
      }
      prevDtm = dtmM;
      prevDist = dist;
    }

    points.push({
      distanceM: dist,
      lng,
      lat,
      dtmM,
      dsmM,
      proposedM,
    });
  }

  const netElevationDiffM =
    firstValidDtm !== null && lastValidDtm !== null ? lastValidDtm - firstValidDtm : 0;
  const avgGradePct =
    totalDistanceM > 0.1 ? (Math.abs(netElevationDiffM) / totalDistanceM) * 100 : 0;

  return {
    line,
    totalDistanceM,
    points,
    minDtmM: Number.isFinite(minDtmM) ? minDtmM : 0,
    maxDtmM: Number.isFinite(maxDtmM) ? maxDtmM : 0,
    avgGradePct,
    maxGradePct,
    netElevationDiffM,
    cumulativeGainM,
    cumulativeLossM,
  };
}

/**
 * Pure deterministic Line-of-Sight (LOS) visibility check along a cross-section profile.
 * Adapted from `cesium_dev_kit`'s `computeSightlineVisibility` and extended to support
 * Bare-Earth DTM, Proposed Grade, or DSM Canopy obstruction surfaces.
 */
export function computeProfileSightline(
  profile: ProfileData,
  options?: {
    observerEyeHeightM?: number;
    targetHeightM?: number;
    surfaceMode?: 'dtm' | 'proposed' | 'dsm';
  },
): ProfileSightlineResult {
  const observerEyeHeightM = options?.observerEyeHeightM ?? 1.8;
  const targetHeightM = options?.targetHeightM ?? 1.8;
  const surfaceMode = options?.surfaceMode ?? 'dtm';
  const pts = profile.points;
  const n = pts.length;

  const surfaceAt = (p: ProfilePoint): number | null => {
    if (surfaceMode === 'dsm') return p.dsmM ?? p.dtmM;
    if (surfaceMode === 'proposed') return p.proposedM ?? p.dtmM;
    return p.dtmM;
  };

  const groundAt = (p: ProfilePoint): number | null => {
    if (surfaceMode === 'proposed') return p.proposedM ?? p.dtmM;
    return p.dtmM;
  };

  if (n === 0) {
    return {
      visibleFlags: [],
      visiblePct: 100,
      firstBlockerIdx: -1,
      firstBlockerDistanceM: null,
      firstBlockerElevationM: null,
      firstBlockerLngLat: null,
      observerEyeRlM: 0,
      targetEndRlM: 0,
      surfaceMode,
    };
  }

  const startGround = groundAt(pts[0]) ?? surfaceAt(pts[0]) ?? 0;
  const endGround = groundAt(pts[n - 1]) ?? surfaceAt(pts[n - 1]) ?? startGround;
  const observerEyeRlM = startGround + observerEyeHeightM;
  const targetEndRlM = endGround + targetHeightM;
  const eyeDist = pts[0].distanceM;

  const visibleFlags: boolean[] = new Array(n).fill(true);
  let visibleCount = 1;
  let firstBlockerIdx = -1;
  let firstBlockerPeakIdx = -1;

  for (let j = 1; j < n; j++) {
    const tgtGround = groundAt(pts[j]);
    if (tgtGround === null) {
      visibleFlags[j] = false;
      continue;
    }
    const tgtZ = tgtGround + targetHeightM;
    const span = pts[j].distanceM - eyeDist;
    let blocked = false;
    let blockerK = -1;

    if (span > 1e-4) {
      for (let k = 1; k < j; k++) {
        const surfZ = surfaceAt(pts[k]);
        if (surfZ === null) continue;
        const t = (pts[k].distanceM - eyeDist) / span;
        const rayZ = observerEyeRlM + (tgtZ - observerEyeRlM) * t;
        if (surfZ > rayZ + 0.02) {
          blocked = true;
          if (blockerK === -1) blockerK = k;
          break;
        }
      }
    }

    visibleFlags[j] = !blocked;
    if (!blocked) {
      visibleCount++;
    } else if (firstBlockerIdx === -1) {
      firstBlockerIdx = j;
      firstBlockerPeakIdx = blockerK >= 0 ? blockerK : j;
    }
  }

  const blockerPt = firstBlockerPeakIdx >= 0 ? pts[firstBlockerPeakIdx] : null;
  const blockerElev = blockerPt ? surfaceAt(blockerPt) : null;

  return {
    visibleFlags,
    visiblePct: Math.round((visibleCount / n) * 100),
    firstBlockerIdx: firstBlockerPeakIdx,
    firstBlockerDistanceM: blockerPt ? blockerPt.distanceM : null,
    firstBlockerElevationM: blockerElev,
    firstBlockerLngLat: blockerPt ? [blockerPt.lng, blockerPt.lat] : null,
    observerEyeRlM,
    targetEndRlM,
    surfaceMode,
  };
}
