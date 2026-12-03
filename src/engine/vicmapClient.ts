import { computeWgs84PolygonAreaM2, pointInPolygon2D } from './crs';
import type { VicmapParcelInfo } from '../types/terrain';

const DATAVIC_WFS = 'https://opendata.maps.vic.gov.au/geoserver/wfs';
const VICMAP_TIMEOUT_MS = 12_000;
const NEARBY_LOT_DELTA_DEG = 0.0006; // ~65 m radius when estate address coord falls on road reserve

interface RawWfsFeature {
  type: 'Feature';
  properties: Record<string, unknown>;
  geometry: GeoJSON.Polygon | GeoJSON.MultiPolygon | null;
}

interface RawWfsCollection {
  type: 'FeatureCollection';
  features: RawWfsFeature[];
}

function stripClosingPoint(ring: number[][]): [number, number][] {
  const pts: [number, number][] = ring.map((c) => [Number(c[0]), Number(c[1])]);
  if (pts.length > 3) {
    const a = pts[0];
    const b = pts[pts.length - 1];
    if (Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9) {
      pts.pop();
    }
  }
  return pts;
}

function extractOuterRings(
  geom: GeoJSON.Polygon | GeoJSON.MultiPolygon | null,
): [number, number][][] {
  if (!geom) return [];
  if (geom.type === 'Polygon') {
    const ring = geom.coordinates?.[0];
    return ring && ring.length >= 3 ? [stripClosingPoint(ring)] : [];
  }
  if (geom.type === 'MultiPolygon') {
    const rings: [number, number][][] = [];
    for (const poly of geom.coordinates ?? []) {
      if (poly?.[0] && poly[0].length >= 3) {
        rings.push(stripClosingPoint(poly[0]));
      }
    }
    return rings;
  }
  return [];
}

function computeRingCentroid(ring: [number, number][]): [number, number] {
  let sumLng = 0;
  let sumLat = 0;
  for (const [lng, lat] of ring) {
    sumLng += lng;
    sumLat += lat;
  }
  return [sumLng / Math.max(1, ring.length), sumLat / Math.max(1, ring.length)];
}

function isReserveLot(props: Record<string, unknown>): boolean {
  const lot = String(props.parcel_lot_number ?? '').trim().toUpperCase();
  const spi = String(props.parcel_spi ?? '').trim().toUpperCase();
  return /^(RES|CM|R)\d*/.test(lot) || /^(RES|CM|R)\d*\\/.test(spi);
}

async function fetchVicmapWfs(cqlFilter: string, count: number): Promise<RawWfsFeature[]> {
  const url =
    `${DATAVIC_WFS}?service=WFS&version=2.0.0&request=GetFeature` +
    `&typeNames=open-data-platform:v_parcel_mp&outputFormat=application/json&srsName=EPSG:4326` +
    `&cql_filter=${encodeURIComponent(cqlFilter)}&count=${count}`;

  const controller = new AbortController();
  const timer =
    typeof window !== 'undefined'
      ? window.setTimeout(() => controller.abort(), VICMAP_TIMEOUT_MS)
      : setTimeout(() => controller.abort(), VICMAP_TIMEOUT_MS);

  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) {
      throw new Error(`DataVic Vicmap WFS lookup failed (HTTP ${res.status})`);
    }
    const fc = (await res.json()) as RawWfsCollection;
    return Array.isArray(fc.features) ? fc.features : [];
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') {
      throw new Error('DataVic Vicmap WFS timed out after 12 seconds. Try again or draw the boundary manually.');
    }
    throw err;
  } finally {
    if (typeof window !== 'undefined') {
      window.clearTimeout(timer);
    } else {
      clearTimeout(timer);
    }
  }
}

function pickBestContainingFeature(
  features: RawWfsFeature[],
  lng: number,
  lat: number,
): { feature: RawWfsFeature; ring: [number, number][] } | null {
  let bestFeature: RawWfsFeature | null = null;
  let bestRing: [number, number][] | null = null;
  let bestContainingArea = Infinity;
  let fallbackFeature: RawWfsFeature | null = null;
  let fallbackRing: [number, number][] | null = null;
  let fallbackArea = -1;

  for (const feat of features) {
    const rings = extractOuterRings(feat.geometry);
    for (const r of rings) {
      const area = computeWgs84PolygonAreaM2(r);
      if (area <= 0) continue;
      if (pointInPolygon2D(lng, lat, r)) {
        if (area < bestContainingArea) {
          bestContainingArea = area;
          bestRing = r;
          bestFeature = feat;
        }
      } else if (area > fallbackArea) {
        fallbackArea = area;
        fallbackRing = r;
        fallbackFeature = feat;
      }
    }
  }

  const chosenFeature = bestFeature ?? fallbackFeature;
  const chosenRing = bestRing ?? fallbackRing;
  return chosenFeature && chosenRing && chosenRing.length >= 3
    ? { feature: chosenFeature, ring: chosenRing }
    : null;
}

function pickNearestNonRoadFeature(
  features: RawWfsFeature[],
  lng: number,
  lat: number,
): { feature: RawWfsFeature; ring: [number, number][] } | null {
  const nonRoad = features.filter((f) => String(f.properties?.parcel_road ?? 'N') !== 'Y');
  if (nonRoad.length === 0) return null;

  const standardLots = nonRoad.filter((f) => !isReserveLot(f.properties ?? {}));
  const pool = standardLots.length > 0 ? standardLots : nonRoad;

  let best: { feature: RawWfsFeature; ring: [number, number][]; distSq: number } | null = null;
  for (const feat of pool) {
    const rings = extractOuterRings(feat.geometry);
    for (const ring of rings) {
      const area = computeWgs84PolygonAreaM2(ring);
      if (area <= 10) continue;
      const [cLng, cLat] = computeRingCentroid(ring);
      const distSq = (cLng - lng) ** 2 + (cLat - lat) ** 2;
      if (!best || distSq < best.distSq) {
        best = { feature: feat, ring, distSq };
      }
    }
  }

  return best ? { feature: best.feature, ring: best.ring } : null;
}

function formatVicmapHit(
  feature: RawWfsFeature,
  ring: [number, number][],
): { ring: [number, number][]; name: string; parcel: VicmapParcelInfo } {
  const props = feature.properties ?? {};
  const spi = String(props.parcel_spi ?? props.parcel_pfi ?? 'Vicmap Parcel').trim();
  const lotNumber = props.parcel_lot_number ? String(props.parcel_lot_number).trim() : null;
  const planNumber = props.parcel_plan_number ? String(props.parcel_plan_number).trim() : null;
  const pfi = String(props.parcel_pfi ?? '').trim();
  const lgaCode = props.parcel_lga_code ? String(props.parcel_lga_code).trim() : null;

  const displayName =
    lotNumber && planNumber
      ? `Lot ${lotNumber} / ${planNumber}`
      : spi !== 'Vicmap Parcel'
        ? `Parcel ${spi}`
        : `Vicmap Parcel ${pfi}`;

  return {
    ring,
    name: displayName,
    parcel: {
      spi,
      identifierLabel: 'VIC SPI',
      lotNumber,
      planNumber,
      pfi,
      lgaCode,
      state: 'VIC',
      agency: 'DataVic Vicmap WFS',
    },
  };
}

/**
 * 1-Click Vicmap Cadastral Parcel Snap:
 * Queries DataVic WFS (`open-data-platform:v_parcel_mp`) at a WGS84 coordinate
 * and returns the exact legal title polygon ring & SPI metadata.
 *
 * When a 3-decimal estate/address coordinate (such as Woodlea Estate) lands on a
 * road reserve (`parcel_road === 'Y'`), falls back to a tight ~65 m polygon query
 * selecting the nearest adjoining non-road lot.
 */
export async function fetchVicmapParcelAtPoint(
  lng: number,
  lat: number,
): Promise<{ ring: [number, number][]; name: string; parcel: VicmapParcelInfo } | null> {
  if (lng < 140.8 || lng > 150.2 || lat < -39.3 || lat > -33.8) {
    return null;
  }

  const pointCql = `INTERSECTS(geom,POINT(${lat.toFixed(6)} ${lng.toFixed(6)}))`;
  const exactFeatures = await fetchVicmapWfs(pointCql, 8);
  const exactNonRoad = exactFeatures.filter(
    (f) => String(f.properties?.parcel_road ?? 'N') !== 'Y',
  );

  if (exactNonRoad.length > 0) {
    const picked = pickBestContainingFeature(exactNonRoad, lng, lat);
    if (picked) {
      return formatVicmapHit(picked.feature, picked.ring);
    }
  }

  // Exact point landed on a road reserve or gap: look for the nearest non-road lot within ~65 m.
  const minLat = (lat - NEARBY_LOT_DELTA_DEG).toFixed(6);
  const maxLat = (lat + NEARBY_LOT_DELTA_DEG).toFixed(6);
  const minLng = (lng - NEARBY_LOT_DELTA_DEG).toFixed(6);
  const maxLng = (lng + NEARBY_LOT_DELTA_DEG).toFixed(6);
  const polyCql = `INTERSECTS(geom,POLYGON((${minLat} ${minLng},${minLat} ${maxLng},${maxLat} ${maxLng},${maxLat} ${minLng},${minLat} ${minLng})))`;
  const nearbyFeatures = await fetchVicmapWfs(polyCql, 20);
  const nearbyPicked = pickNearestNonRoadFeature(nearbyFeatures, lng, lat);
  if (nearbyPicked) {
    return formatVicmapHit(nearbyPicked.feature, nearbyPicked.ring);
  }

  // Last resort: return the exact road parcel if no non-road lot was nearby.
  if (exactFeatures.length > 0) {
    const fallbackPicked = pickBestContainingFeature(exactFeatures, lng, lat);
    if (fallbackPicked) {
      return formatVicmapHit(fallbackPicked.feature, fallbackPicked.ring);
    }
  }

  return null;
}
