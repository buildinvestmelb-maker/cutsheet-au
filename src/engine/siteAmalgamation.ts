import polygonClipping, { type Polygon as ClipPolygon } from 'polygon-clipping';
import {
  computeMetricPolygonAreaM2,
  metricToWgs84,
  mga2020EpsgForLngLat,
  offsetPolygonInwardMetric,
  wgs84ToMetric,
} from './crs';
import type {
  AmalgamatedLot,
  AmalgamationUnlockBadge,
  SiteAmalgamationSummary,
} from '../types/terrain';

function ensureClosedMetricRing(ring: [number, number][]): [number, number][] {
  if (ring.length === 0) return [];
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (Math.hypot(first[0] - last[0], first[1] - last[1]) < 1e-4) {
    return ring;
  }
  return [...ring, [first[0], first[1]]];
}

function stripClosingMetric(ring: [number, number][]): [number, number][] {
  const pts = ring.slice();
  if (pts.length > 3) {
    const a = pts[0];
    const b = pts[pts.length - 1];
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-4) {
      pts.pop();
    }
  }
  return pts;
}

/**
 * Slightly inflates each parcel ring outward by `epsM` (e.g. 0.08 m) before unioning so adjacent
 * cadastral polygons with sub-centimetre GIS digitization slivers fuse cleanly into one super-lot.
 */
function inflateRingOutward(ring: [number, number][], epsM: number): [number, number][] {
  if (ring.length < 3 || epsM <= 0) return ring;
  let cx = 0;
  let cy = 0;
  for (const [x, y] of ring) {
    cx += x;
    cy += y;
  }
  cx /= ring.length;
  cy /= ring.length;

  return ring.map(([x, y]) => {
    const dx = x - cx;
    const dy = y - cy;
    const d = Math.hypot(dx, dy);
    if (d < 1e-6) return [x, y];
    return [x + (dx / d) * epsM, y + (dy / d) * epsM];
  });
}

/**
 * Computes minimum-area oriented bounding box (frontage × depth + dominant bearing) in native metric CRS.
 */
export function computeOrientedBoundsMetric(ringMetric: [number, number][]): {
  frontageM: number;
  depthM: number;
  orientationDeg: number;
  center: [number, number];
} {
  if (ringMetric.length < 3) {
    return { frontageM: 0, depthM: 0, orientationDeg: 0, center: [0, 0] };
  }

  let bestArea = Infinity;
  let bestW = 0;
  let bestH = 0;
  let bestAngle = 0;
  let bestCx = 0;
  let bestCy = 0;

  // Test edge orientations (fast rotating-calipers equivalent over parcel edges)
  const n = ringMetric.length;
  const step = Math.max(1, Math.floor(n / 36));
  for (let i = 0; i < n; i += step) {
    const a = ringMetric[i];
    const b = ringMetric[(i + 1) % n];
    const edgeLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (edgeLen < 0.25) continue;

    const theta = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const cos = Math.cos(-theta);
    const sin = Math.sin(-theta);

    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;

    for (const [x, y] of ringMetric) {
      const u = x * cos - y * sin;
      const v = x * sin + y * cos;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }

    const w = maxU - minU;
    const h = maxV - minV;
    const area = w * h;
    if (area < bestArea) {
      bestArea = area;
      bestW = w;
      bestH = h;
      bestAngle = theta;
      const cu = (minU + maxU) * 0.5;
      const cv = (minV + maxV) * 0.5;
      bestCx = cu * Math.cos(theta) - cv * Math.sin(theta);
      bestCy = cu * Math.sin(theta) + cv * Math.cos(theta);
    }
  }

  // Frontage is conventionally the wider dimension on amalgamated urban sites, or keep w/h clear
  const frontageM = Math.max(bestW, bestH);
  const depthM = Math.min(bestW, bestH);
  let orientationDeg = (bestAngle * 180) / Math.PI;
  if (bestH > bestW) orientationDeg += 90;
  orientationDeg = ((orientationDeg % 180) + 180) % 180;

  return {
    frontageM,
    depthM,
    orientationDeg,
    center: [bestCx, bestCy],
  };
}

function buildUnlockBadges(
  areaM2: number,
  frontageM: number,
  depthM: number,
  lotCount: number,
): AmalgamationUnlockBadge[] {
  const minSpan = Math.min(frontageM, depthM);
  return [
    {
      label: 'Townhouse Row / Terrace',
      detail: 'Requires >= 18 m frontage & >= 650 m²',
      unlocked: frontageM >= 18 && areaM2 >= 650,
    },
    {
      label: 'AS2890.1 Basement Ramp',
      detail: 'Requires >= 22 m frontage & >= 1,000 m²',
      unlocked: frontageM >= 22 && areaM2 >= 1000,
    },
    {
      label: 'NSW LMR / Mid-Rise Apt',
      detail: 'Requires >= 24 m frontage & >= 1,200 m²',
      unlocked: frontageM >= 24 && areaM2 >= 1200,
    },
    {
      label: 'Commercial / B-Double Pad',
      detail: 'Requires >= 45 m span & >= 3,500 m²',
      unlocked: minSpan >= 42 && areaM2 >= 3500,
    },
    {
      label: 'Broadacre / LLC Estate',
      detail: lotCount >= 2 ? 'Super-lot >= 1.0 ha' : 'Requires >= 1.0 ha (10,000 m²)',
      unlocked: areaM2 >= 10000,
    },
  ];
}

/**
 * Topologically amalgamates 1 or more cadastral parcels in native Australian MGA2020 metric space,
 * dissolving internal lot boundaries while checking contiguity (holdout gaps), oriented frontage/depth,
 * blended acquisition cost, and statutory development unlocks.
 */
export function computeSiteAmalgamation(lots: AmalgamatedLot[]): SiteAmalgamationSummary | null {
  if (lots.length === 0) return null;

  // Compute centroid across all lots to lock a single metric MGA2020 projection
  let sumLng = 0;
  let sumLat = 0;
  let ptCount = 0;
  for (const lot of lots) {
    for (const [lng, lat] of lot.ring) {
      sumLng += lng;
      sumLat += lat;
      ptCount++;
    }
  }
  const epsg = mga2020EpsgForLngLat(sumLng / Math.max(1, ptCount), sumLat / Math.max(1, ptCount));

  // Project each lot to metric CRS
  const metricPolys: ClipPolygon[] = [];
  const metricPolysBuffered: ClipPolygon[] = [];
  let sumLotAreaM2 = 0;
  let totalAcquisitionAud = 0;

  for (const lot of lots) {
    const rawMetric = lot.ring.map(([lng, lat]) => wgs84ToMetric(lng, lat, epsg));
    sumLotAreaM2 += lot.areaM2 > 0 ? lot.areaM2 : computeMetricPolygonAreaM2(rawMetric);
    totalAcquisitionAud += Math.max(0, lot.acquisitionPriceAud || 0);
    metricPolys.push([ensureClosedMetricRing(rawMetric)]);
    metricPolysBuffered.push([ensureClosedMetricRing(inflateRingOutward(rawMetric, 0.12))]);
  }

  // Run topological boolean union via polygon-clipping
  let unionMulti = polygonClipping.union(metricPolys[0], ...metricPolys.slice(1));
  let usedBufferSnap = false;
  if (unionMulti.length > 1 && lots.length > 1) {
    // Retry with 12cm snap tolerance to bridge cadastral digitization slivers between neighbouring titles
    const snappedUnion = polygonClipping.union(
      metricPolysBuffered[0],
      ...metricPolysBuffered.slice(1),
    );
    if (snappedUnion.length < unionMulti.length) {
      unionMulti = snappedUnion;
      usedBufferSnap = true;
    }
  }

  const componentCount = unionMulti.length;
  const isContiguous = componentCount === 1;

  // Pick the largest merged outer polygon (or convex hull bridge if non-contiguous so analysis never crashes)
  let primaryOuterMetric: [number, number][] = [];
  let primaryArea = -1;
  for (const poly of unionMulti) {
    const outer = stripClosingMetric(poly[0] as [number, number][]);
    const a = computeMetricPolygonAreaM2(outer);
    if (a > primaryArea) {
      primaryArea = a;
      primaryOuterMetric = outer;
    }
  }

  // Fallback to first lot if degenerate
  if (primaryOuterMetric.length < 3) {
    primaryOuterMetric = lots[0].ring.map(([lng, lat]) => wgs84ToMetric(lng, lat, epsg));
    primaryArea = computeMetricPolygonAreaM2(primaryOuterMetric);
  } else if (usedBufferSnap) {
    // Undo the 12cm outward snap buffer on the exterior perimeter while keeping internal slivers healed
    const restored = offsetPolygonInwardMetric(primaryOuterMetric, 0.12);
    const restoredArea = computeMetricPolygonAreaM2(restored);
    if (restored.length >= 3 && restoredArea > sumLotAreaM2 * 0.9) {
      primaryOuterMetric = restored;
      primaryArea = restoredArea;
    }
  }

  const mergedRingWgs84: [number, number][] = primaryOuterMetric.map(([x, y]) =>
    metricToWgs84(x, y, epsg),
  );

  const oriented = computeOrientedBoundsMetric(primaryOuterMetric);
  // Preserve exact sum of constituent cadastral lot areas when sliver-snapped so zero buffer inflation leaks into NDA/RLV
  const totalAreaM2 = isContiguous
    ? usedBufferSnap
      ? sumLotAreaM2
      : primaryArea
    : sumLotAreaM2;
  const totalAreaHa = totalAreaM2 / 10000;
  const blendedLandRatePerM2 = totalAreaM2 > 0 ? totalAcquisitionAud / totalAreaM2 : 0;

  let warning: string | null = null;
  if (!isContiguous) {
    warning = `Selected parcels form ${componentCount} non-contiguous islands — click any unacquired middle ("holdout") lot to fuse into a single super-lot, or remove separated parcels.`;
  }

  return {
    lotCount: lots.length,
    isContiguous,
    componentCount,
    totalAreaM2,
    totalAreaHa,
    totalAcquisitionAud,
    blendedLandRatePerM2,
    frontageM: oriented.frontageM,
    depthM: oriented.depthM,
    orientationDeg: oriented.orientationDeg,
    mergedRing: mergedRingWgs84,
    constituentRings: lots.map((l) => ({
      id: l.id,
      name: l.name,
      spi: l.parcel.spi,
      ring: l.ring,
    })),
    unlocks: buildUnlockBadges(totalAreaM2, oriented.frontageM, oriented.depthM, lots.length),
    warning,
  };
}
