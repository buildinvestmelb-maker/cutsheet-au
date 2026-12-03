import { computeWgs84PolygonAreaM2, pointInPolygon2D } from './crs';
import type { VicmapParcelInfo } from '../types/terrain';

const DATAVIC_WFS = 'https://opendata.maps.vic.gov.au/geoserver/wfs';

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

/**
 * 1-Click Vicmap Cadastral Parcel Snap:
 * Queries DataVic WFS (`open-data-platform:v_parcel_mp`) at a clicked WGS84 coordinate
 * and returns the exact legal title polygon ring & SPI metadata.
 */
export async function fetchVicmapParcelAtPoint(
  lng: number,
  lat: number,
): Promise<{ ring: [number, number][]; name: string; parcel: VicmapParcelInfo } | null> {
  if (lng < 140.8 || lng > 150.2 || lat < -39.3 || lat > -33.8) {
    return null;
  }

  const cql = `INTERSECTS(geom,POINT(${lat.toFixed(6)} ${lng.toFixed(6)}))`;
  const url =
    `${DATAVIC_WFS}?service=WFS&version=2.0.0&request=GetFeature` +
    `&typeNames=open-data-platform:v_parcel_mp&outputFormat=application/json&srsName=EPSG:4326` +
    `&cql_filter=${encodeURIComponent(cql)}&count=8`;

  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Vicmap parcel lookup failed (HTTP ${res.status})`);
  }
  const fc = (await res.json()) as RawWfsCollection;
  if (!fc.features || fc.features.length === 0) {
    return null;
  }

  const nonRoad = fc.features.filter((f) => String(f.properties?.parcel_road ?? 'N') !== 'Y');
  const candidates = nonRoad.length > 0 ? nonRoad : fc.features;

  let bestFeature: RawWfsFeature | null = null;
  let bestRing: [number, number][] | null = null;
  let bestContainingArea = Infinity;
  let fallbackFeature: RawWfsFeature | null = null;
  let fallbackRing: [number, number][] | null = null;
  let fallbackArea = -1;

  for (const feat of candidates) {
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

  if (!bestFeature) {
    bestFeature = fallbackFeature;
    bestRing = fallbackRing;
  }

  if (!bestFeature || !bestRing || bestRing.length < 3) {
    return null;
  }

  const props = bestFeature.properties ?? {};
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
    ring: bestRing,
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
