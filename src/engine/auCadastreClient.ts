import { computeWgs84PolygonAreaM2, pointInPolygon2D } from './crs';
import type { AustralianStateCode, ParcelInfo } from '../types/terrain';

export interface CadastreParcelHit {
  ring: [number, number][];
  name: string;
  parcel: ParcelInfo;
  state: AustralianStateCode;
}

interface RawGeoJsonFeature {
  type: 'Feature';
  properties?: Record<string, unknown> | null;
  geometry?: GeoJSON.Polygon | GeoJSON.MultiPolygon | null;
}

interface RawGeoJsonCollection {
  type?: 'FeatureCollection';
  features?: RawGeoJsonFeature[];
  error?: { code?: number; message?: string };
}

// Official public Australian state & territory cadastral endpoints (all CORS-verified directly from browser)
const NSW_LOT_QUERY =
  'https://portal.spatial.nsw.gov.au/server/rest/services/NSW_Land_Parcel_Property_Theme/MapServer/8/query';
const QLD_PARCEL_QUERY =
  'https://spatial-gis.information.qld.gov.au/arcgis/rest/services/PlanningCadastre/LandParcelPropertyFramework/MapServer/4/query';
const WA_ADDR_PARCEL_QUERY =
  'https://public-services.slip.wa.gov.au/public/rest/services/SLIP_Public_Services/Places_and_Addresses_WFS/MapServer/2/query';
const WA_CADASTRE_QUERY =
  'https://public-services.slip.wa.gov.au/public/rest/services/SLIP_Public_Services/Property_and_Planning/MapServer/2/query';
const TAS_PARCEL_QUERY =
  'https://services.thelist.tas.gov.au/arcgis/rest/services/Public/CadastreParcels/MapServer/0/query';
const ACT_BLOCK_QUERY =
  'https://services1.arcgis.com/E5n4f1VY84i0xSjy/ArcGIS/rest/services/ACTGOV_BLOCKS/FeatureServer/0/query';
const NT_PARCEL_QUERY =
  'https://gis-d.nt.gov.au/arcgis/rest/services/NT_CADASTRE/MapServer/0/query';

export interface StateCadastreRasterOverlay {
  state: Exclude<AustralianStateCode, 'ACT'>;
  sourceId: string;
  layerId: string;
  tileUrl: string;
  bounds: [number, number, number, number];
}

function buildArcGisGoldParcelTileUrl(
  mapServerBase: string,
  layerId: number,
  options?: { where?: string; width?: number },
): string {
  const layerSpec: Record<string, unknown> = {
    id: layerId,
    source: { type: 'mapLayer', mapLayerId: layerId },
    drawingInfo: {
      showLabels: false,
      renderer: {
        type: 'simple',
        symbol: {
          type: 'esriSFS',
          style: 'esriSFSSolid',
          color: [0, 0, 0, 0],
          outline: {
            type: 'esriSLS',
            style: 'esriSLSSolid',
            color: [250, 204, 21, 230],
            width: options?.width ?? 1.05,
          },
        },
      },
    },
  };
  if (options?.where) {
    layerSpec.definitionExpression = options.where;
  }
  // Fully percent-encode dynamicLayers JSON so MapLibre only substitutes {bbox-epsg-3857}
  const encodedDyn = encodeURIComponent(JSON.stringify([layerSpec]));
  return (
    `${mapServerBase}/export` +
    `?bbox={bbox-epsg-3857}&bboxSR=3857&imageSR=3857&size=512,512&dpi=96` +
    `&format=png32&transparent=true&layers=show:${layerId}&dynamicLayers=${encodedDyn}&f=image`
  );
}

const VIC_WMS_GOLD_SLD = encodeURIComponent(
  '<StyledLayerDescriptor version="1.0.0" xmlns="http://www.opengis.net/sld">' +
    '<NamedLayer><Name>open-data-platform:v_parcel_mp</Name>' +
    '<UserStyle><FeatureTypeStyle><Rule><PolygonSymbolizer>' +
    '<Stroke><CssParameter name="stroke">#facc15</CssParameter>' +
    '<CssParameter name="stroke-width">1.1</CssParameter>' +
    '<CssParameter name="stroke-opacity">0.9</CssParameter></Stroke>' +
    '</PolygonSymbolizer></Rule></FeatureTypeStyle></UserStyle></NamedLayer>' +
    '</StyledLayerDescriptor>',
);

/**
 * Bounded, 100%-coverage transparent gold (#facc15) parcel boundary tile layers for 7 states/territories.
 * MapLibre clips 512px tile fetches strictly to each state's geographic bounds at zoom >= 14.
 * (ACT uses a lightweight vector GeoJSON viewport query since ACTmapi serves a FeatureServer.)
 */
export const AU_CADASTRE_RASTER_OVERLAYS: StateCadastreRasterOverlay[] = [
  {
    state: 'VIC',
    sourceId: 'cadastre-raster-vic',
    layerId: 'cadastre-raster-layer-vic',
    tileUrl:
      'https://opendata.maps.vic.gov.au/geoserver/wms?service=WMS&version=1.1.1&request=GetMap' +
      '&layers=open-data-platform:v_parcel_mp&srs=EPSG:3857&bbox={bbox-epsg-3857}' +
      `&width=512&height=512&format=image/png&transparent=true&sld_body=${VIC_WMS_GOLD_SLD}`,
    bounds: [140.96, -39.2, 150.0, -33.98],
  },
  {
    state: 'NSW',
    sourceId: 'cadastre-raster-nsw',
    layerId: 'cadastre-raster-layer-nsw',
    tileUrl: buildArcGisGoldParcelTileUrl(
      'https://portal.spatial.nsw.gov.au/server/rest/services/NSW_Land_Parcel_Property_Theme/MapServer',
      8,
      { where: 'classsubtype=1', width: 1.05 },
    ),
    bounds: [140.99, -37.55, 153.65, -28.15],
  },
  {
    state: 'QLD',
    sourceId: 'cadastre-raster-qld',
    layerId: 'cadastre-raster-layer-qld',
    tileUrl: buildArcGisGoldParcelTileUrl(
      'https://spatial-gis.information.qld.gov.au/arcgis/rest/services/PlanningCadastre/LandParcelPropertyFramework/MapServer',
      4,
      { where: "PARCEL_TYP <> 'Road Type Parcel'", width: 1.0 },
    ),
    bounds: [137.99, -29.2, 153.6, -10.0],
  },
  {
    state: 'WA',
    sourceId: 'cadastre-raster-wa',
    layerId: 'cadastre-raster-layer-wa',
    tileUrl: buildArcGisGoldParcelTileUrl(
      'https://public-services.slip.wa.gov.au/public/rest/services/SLIP_Public_Services/Property_and_Planning/MapServer',
      2,
      { width: 1.05 },
    ),
    bounds: [112.9, -35.2, 129.0, -13.6],
  },
  {
    state: 'SA',
    sourceId: 'cadastre-raster-sa',
    layerId: 'cadastre-raster-layer-sa',
    tileUrl: buildArcGisGoldParcelTileUrl(
      'https://lsa1.geohub.sa.gov.au/server/rest/services/BaseMaps/StreetMapCased_wmas/MapServer',
      32,
      { width: 1.25 },
    ),
    bounds: [129.0, -38.1, 141.0, -25.99],
  },
  {
    state: 'TAS',
    sourceId: 'cadastre-raster-tas',
    layerId: 'cadastre-raster-layer-tas',
    tileUrl: buildArcGisGoldParcelTileUrl(
      'https://services.thelist.tas.gov.au/arcgis/rest/services/Public/CadastreParcels/MapServer',
      0,
      { width: 1.05 },
    ),
    bounds: [143.8, -43.7, 148.5, -39.5],
  },
  {
    state: 'NT',
    sourceId: 'cadastre-raster-nt',
    layerId: 'cadastre-raster-layer-nt',
    tileUrl: buildArcGisGoldParcelTileUrl(
      'https://gis-d.nt.gov.au/arcgis/rest/services/NT_CADASTRE/MapServer',
      0,
      { where: "PARCEL_TYPE <> 'ROAD'", width: 1.05 },
    ),
    bounds: [129.0, -26.0, 138.0, -10.9],
  },
];

export const ACT_CADASTRE_BOUNDS: [number, number, number, number] = [148.76, -35.93, 149.4, -35.12];

function cleanStr(v: unknown): string {
  if (v === null || v === undefined) return '';
  return String(v).replace(/\s+/g, ' ').trim();
}

function titleCase(raw: string): string {
  if (!raw) return '';
  return raw
    .toLowerCase()
    .replace(/\b([a-z])/g, (m) => m.toUpperCase());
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
  geom: GeoJSON.Polygon | GeoJSON.MultiPolygon | null | undefined,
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
 * Selects the best parcel polygon from a set of intersecting cadastral features:
 * 1. Prefer the lowest rank tier (e.g. active land parcel over roads/easements/retired blocks).
 * 2. Within that tier, prefer polygons strictly containing the click point, choosing the
 *    tightest (smallest positive area) legal lot so individual lots beat enclosing parent/superlots.
 * 3. Fallback to the largest valid polygon if point-in-polygon misses due to tolerance.
 */
function pickBestFeatureRing(
  features: RawGeoJsonFeature[],
  lng: number,
  lat: number,
  rankFn: (props: Record<string, unknown>) => number,
): { feature: RawGeoJsonFeature; ring: [number, number][] } | null {
  if (!features || features.length === 0) return null;

  const ranked = features
    .map((f) => ({ feature: f, rank: rankFn(f.properties ?? {}) }))
    .sort((a, b) => a.rank - b.rank);

  const bestRank = ranked[0].rank;
  const tier = ranked.filter((r) => r.rank === bestRank).map((r) => r.feature);

  let bestContaining: { feature: RawGeoJsonFeature; ring: [number, number][]; area: number } | null =
    null;
  let fallback: { feature: RawGeoJsonFeature; ring: [number, number][]; area: number } | null =
    null;

  for (const feat of tier) {
    const rings = extractOuterRings(feat.geometry);
    for (const ring of rings) {
      const area = computeWgs84PolygonAreaM2(ring);
      if (area <= 1) continue;
      if (pointInPolygon2D(lng, lat, ring)) {
        if (!bestContaining || area < bestContaining.area) {
          bestContaining = { feature: feat, ring, area };
        }
      } else if (!fallback || area > fallback.area) {
        fallback = { feature: feat, ring, area };
      }
    }
  }

  const chosen = bestContaining ?? fallback;
  return chosen ? { feature: chosen.feature, ring: chosen.ring } : null;
}

async function fetchJsonWithTimeout<T>(
  url: string,
  timeoutMs = 12000,
  externalSignal?: AbortSignal,
): Promise<T> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  const onExternalAbort = () => controller.abort();
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  } finally {
    window.clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

async function queryArcGisPointGeoJson(
  endpoint: string,
  lng: number,
  lat: number,
  extraParams?: Record<string, string>,
): Promise<RawGeoJsonFeature[]> {
  const params = new URLSearchParams({
    geometry: `${lng.toFixed(6)},${lat.toFixed(6)}`,
    geometryType: 'esriGeometryPoint',
    inSR: '4326',
    spatialRel: 'esriSpatialRelIntersects',
    outFields: '*',
    returnGeometry: 'true',
    outSR: '4326',
    resultRecordCount: '12',
    f: 'geojson',
    ...extraParams,
  });

  const data = await fetchJsonWithTimeout<RawGeoJsonCollection>(
    `${endpoint}?${params.toString()}`,
    12000,
  );
  if (data.error) {
    throw new Error(data.error.message || `ArcGIS error ${data.error.code ?? ''}`);
  }
  return data.features ?? [];
}

// ======================== STATE POINT PARCEL ADAPTERS ========================

/** NSW Spatial Services (DCS / SIX Maps) — Lot Layer (ID 8) */
export async function fetchNswParcelAtPoint(
  lng: number,
  lat: number,
): Promise<CadastreParcelHit | null> {
  const features = await queryArcGisPointGeoJson(NSW_LOT_QUERY, lng, lat);
  const picked = pickBestFeatureRing(features, lng, lat, (props) => {
    const sub = Number(props.classsubtype ?? 1);
    if (sub === 1) return 0; // Standard Lot
    if (sub === 2 || sub === 3) return 3; // Road / Unidentified
    return 1;
  });
  if (!picked) return null;

  const p = picked.feature.properties ?? {};
  const lotNumber = cleanStr(p.lotnumber) || null;
  const section = cleanStr(p.sectionnumber) || null;
  const planNumber = cleanStr(p.planlabel) || (p.plannumber ? `DP${cleanStr(p.plannumber)}` : null);
  const lotIdString = cleanStr(p.lotidstring);
  const cadId = cleanStr(p.cadid || p.objectid);

  const spi =
    lotIdString ||
    (lotNumber && planNumber
      ? `${lotNumber}/${section ?? ''}/${planNumber}`
      : planNumber || `CAD-${cadId}`);

  const name =
    lotNumber && planNumber
      ? `Lot ${lotNumber}${section ? ` Sec ${section}` : ''} / ${planNumber}`
      : lotIdString
        ? `Parcel ${lotIdString}`
        : `NSW Lot ${cadId}`;

  return {
    ring: picked.ring,
    name,
    state: 'NSW',
    parcel: {
      spi,
      identifierLabel: 'NSW Lot/DP',
      lotNumber,
      planNumber,
      pfi: cadId,
      lgaCode: null,
      state: 'NSW',
      agency: 'NSW Spatial Services',
    },
  };
}

/** Queensland Spatial (QSpatial DCDB) — Cadastral Parcels (ID 4) */
export async function fetchQldParcelAtPoint(
  lng: number,
  lat: number,
): Promise<CadastreParcelHit | null> {
  const features = await queryArcGisPointGeoJson(QLD_PARCEL_QUERY, lng, lat);
  const picked = pickBestFeatureRing(features, lng, lat, (props) => {
    const typ = cleanStr(props.parcel_typ).toLowerCase();
    if (typ.includes('road') || typ.includes('easement') || typ.includes('watercourse')) return 3;
    if (typ.includes('lot')) return 0;
    return 1;
  });
  if (!picked) return null;

  const p = picked.feature.properties ?? {};
  const lotNumber = cleanStr(p.lot) || null;
  const planNumber = cleanStr(p.plan) || null;
  const lotplan = cleanStr(p.lotplan);
  const locality = cleanStr(p.locality) || null;
  const shire = cleanStr(p.shire_name) || null;
  const tenure = cleanStr(p.tenure) || null;
  const oid = cleanStr(p.objectid);

  const spi = lotplan || (lotNumber && planNumber ? `${lotNumber}${planNumber}` : `QLD-${oid}`);
  const baseLabel =
    lotNumber && planNumber
      ? `Lot ${lotNumber} / ${planNumber}`
      : lotplan
        ? `Parcel ${lotplan}`
        : `QLD Parcel ${oid}`;
  const name = locality ? `${baseLabel} · ${locality}` : baseLabel;

  return {
    ring: picked.ring,
    name,
    state: 'QLD',
    parcel: {
      spi,
      identifierLabel: 'QLD Lot/Plan',
      lotNumber,
      planNumber,
      pfi: oid,
      lgaCode: shire,
      state: 'QLD',
      agency: 'QLD Spatial DCDB',
      tenure,
    },
  };
}

/** Western Australia Landgate SLIP — LGATE-002 (Cadastre Address) + LGATE-001 (Rural/Unaddressed) fallback */
export async function fetchWaParcelAtPoint(
  lng: number,
  lat: number,
): Promise<CadastreParcelHit | null> {
  let features = await queryArcGisPointGeoJson(WA_ADDR_PARCEL_QUERY, lng, lat).catch(() => []);
  let usedFallback = false;

  if (features.length === 0) {
    features = await queryArcGisPointGeoJson(WA_CADASTRE_QUERY, lng, lat);
    usedFallback = true;
  }

  const picked = pickBestFeatureRing(features, lng, lat, () => 0);
  if (!picked) return null;

  const p = picked.feature.properties ?? {};
  const lotNumber = cleanStr(p.lot_number) || null;
  const landId = cleanStr(p.land_id || p.objectid);
  const roadNum = cleanStr(p.road_number_1);
  const roadName = cleanStr(p.road_name);
  const roadType = cleanStr(p.road_type);
  const locality = cleanStr(p.locality);

  const street = [roadNum, roadName, roadType].filter(Boolean).join(' ');
  const address = [street, locality].filter(Boolean).join(', ') || null;

  let name: string;
  if (address) {
    name = titleCase(address);
  } else if (lotNumber && locality) {
    name = `Lot ${lotNumber} · ${titleCase(locality)}`;
  } else if (lotNumber) {
    name = `Lot ${lotNumber} (WA)`;
  } else {
    name = `WA Parcel #${landId}`;
  }

  const spi = cleanStr(p.land_id)
    ? `LAND-${cleanStr(p.land_id)}`
    : `WA-${cleanStr(p.objectid) || landId}`;

  return {
    ring: picked.ring,
    name,
    state: 'WA',
    parcel: {
      spi,
      identifierLabel: usedFallback ? 'WA Parcel ID' : 'WA Land ID',
      lotNumber,
      planNumber: null,
      pfi: landId,
      lgaCode: locality ? titleCase(locality) : null,
      state: 'WA',
      agency: 'Landgate SLIP',
      address: address ? titleCase(address) : null,
    },
  };
}

/** Tasmania theLIST — Public CadastreParcels (ID 0) */
export async function fetchTasParcelAtPoint(
  lng: number,
  lat: number,
): Promise<CadastreParcelHit | null> {
  const features = await queryArcGisPointGeoJson(TAS_PARCEL_QUERY, lng, lat);
  const picked = pickBestFeatureRing(features, lng, lat, (props) => {
    const t1 = cleanStr(props.CAD_TYPE1).toLowerCase();
    const t2 = cleanStr(props.CAD_TYPE2).toLowerCase();
    if (t1.includes('casement') || t2.includes('road') || t1.includes('hydro')) return 3;
    if (t1.includes('private') || t1.includes('crown')) return 0;
    return 1;
  });
  if (!picked) return null;

  const p = picked.feature.properties ?? {};
  const pidNum = Number(p.PID ?? 0);
  const pid = pidNum > 0 ? String(pidNum) : '';
  const cid = cleanStr(p.CID || p.OBJECTID);
  const vol = cleanStr(p.VOLUME);
  const fol = cleanStr(p.FOLIO);
  const volFol = vol && fol ? `${vol}/${fol}` : null;
  const propAdd = cleanStr(p.PROP_ADD1) || cleanStr(p.PROP_ADD);
  const propName = cleanStr(p.PROP_NAME);
  const tenure = cleanStr(p.TENURE_TY) || null;

  const spi = pid ? `PID ${pid}` : volFol ? `CT ${volFol}` : `CID ${cid}`;
  const name = propAdd
    ? titleCase(propAdd)
    : propName
      ? titleCase(propName)
      : pid
        ? `TAS PID ${pid}`
        : `TAS Parcel ${cid}`;

  return {
    ring: picked.ring,
    name,
    state: 'TAS',
    parcel: {
      spi,
      identifierLabel: 'TAS PID',
      lotNumber: pid || null,
      planNumber: volFol,
      pfi: cid,
      lgaCode: null,
      state: 'TAS',
      agency: 'theLIST Tasmania',
      address: propAdd ? titleCase(propAdd) : null,
      tenure,
    },
  };
}

/** ACTmapi / ACT Government Open Data — ACTGOV_BLOCKS (excludes RETIRED historical blocks) */
export async function fetchActParcelAtPoint(
  lng: number,
  lat: number,
): Promise<CadastreParcelHit | null> {
  const features = await queryArcGisPointGeoJson(ACT_BLOCK_QUERY, lng, lat, {
    where: "CURRENT_LIFECYCLE_STAGE<>'RETIRED'",
  });
  const picked = pickBestFeatureRing(features, lng, lat, (props) => {
    const stage = cleanStr(props.CURRENT_LIFECYCLE_STAGE).toUpperCase();
    if (stage === 'REGISTERED') return 0;
    if (stage === 'APPROVED') return 1;
    return 2;
  });
  if (!picked) return null;

  const p = picked.feature.properties ?? {};
  const block = cleanStr(p.BLOCK_NUMBER);
  const section = cleanStr(p.SECTION_NUMBER);
  const division = cleanStr(p.DIVISION_NAME);
  const blockKey = cleanStr(p.BLOCK_KEY || p.OBJECTID);
  const planNumbers = cleanStr(p.PLAN_NUMBERS) || null;
  const addresses = cleanStr(p.ADDRESSES) || null;
  const divLabel = division ? titleCase(division) : 'ACT';

  const spi =
    block && section ? `Blk ${block} Sec ${section} (${divLabel})` : `ACT-${blockKey}`;
  const name =
    block && section
      ? `Block ${block}, Sec ${section} · ${divLabel}`
      : `ACT Block ${blockKey}`;

  return {
    ring: picked.ring,
    name,
    state: 'ACT',
    parcel: {
      spi,
      identifierLabel: 'ACT Block',
      lotNumber: block || null,
      planNumber: planNumbers,
      pfi: blockKey,
      lgaCode: divLabel,
      state: 'ACT',
      agency: 'ACTmapi Open Data',
      address: addresses,
    },
  };
}

/** Northern Territory LIS Cadastre — NT_CADASTRE (ID 0) */
export async function fetchNtParcelAtPoint(
  lng: number,
  lat: number,
): Promise<CadastreParcelHit | null> {
  const features = await queryArcGisPointGeoJson(NT_PARCEL_QUERY, lng, lat);
  const picked = pickBestFeatureRing(features, lng, lat, (props) => {
    const typ = cleanStr(props.PARCEL_TYPE).toUpperCase();
    const status = cleanStr(props.STATUS_CODE).toUpperCase();
    if (typ.includes('ROAD')) return 3;
    if (status === 'A' && typ === 'LOT') return 0;
    if (status === 'A') return 1;
    return 2;
  });
  if (!picked) return null;

  const p = picked.feature.properties ?? {};
  const lotNumber = cleanStr(p.PARCEL) || null;
  const planNumber = cleanStr(p.SURVEY_PLAN_NUMBER) || cleanStr(p.SURVEY_ID) || null;
  const location = cleanStr(p.LOCATION_NAME) || cleanStr(p.SUBURB);
  const laisKey = cleanStr(p.LAISKEY).replace(/\s+/g, '-');
  const pfi = cleanStr(p.PFI || p.UFI);
  const tenure = cleanStr(p.TENURE_REFERENCE_DESCRIPTION) || null;
  const streetNum = cleanStr(p.STREET_NUMBER);
  const streetName = cleanStr(p.STREET_NAME);
  const suburb = cleanStr(p.SUBURB);
  const address = [streetNum, streetName, suburb].filter(Boolean).join(' ') || null;

  const spi =
    laisKey || (lotNumber && planNumber ? `Lot ${lotNumber} / ${planNumber}` : `NT-${pfi}`);
  const name = lotNumber
    ? `Lot ${lotNumber}${location ? ` · ${titleCase(location)}` : ''}`
    : address
      ? titleCase(address)
      : `NT Parcel ${pfi}`;

  return {
    ring: picked.ring,
    name,
    state: 'NT',
    parcel: {
      spi,
      identifierLabel: 'NT LAIS',
      lotNumber,
      planNumber,
      pfi,
      lgaCode: location ? titleCase(location) : null,
      state: 'NT',
      agency: 'NT LIS Cadastre',
      address: address ? titleCase(address) : null,
      tenure,
    },
  };
}

// ======================== ACT VECTOR PARCEL OVERLAY ========================

function boxesOverlap(
  a: [number, number, number, number],
  b: [number, number, number, number],
): boolean {
  return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
}

/**
 * Fetches live ACT cadastral block boundaries intersecting the viewport (zoom >= 14.2).
 * Only fires when the viewport overlaps the ACT bounding box; all other 7 states/territories
 * render 100% complete parcel boundaries via bounded MapLibre raster tile sources above.
 */
export async function fetchActCadastreViewportGeoJson(
  bbox: [number, number, number, number],
  signal?: AbortSignal,
): Promise<GeoJSON.FeatureCollection<GeoJSON.Polygon | GeoJSON.MultiPolygon>> {
  if (!boxesOverlap(bbox, ACT_CADASTRE_BOUNDS)) {
    return { type: 'FeatureCollection', features: [] };
  }

  const west = Math.max(bbox[0], ACT_CADASTRE_BOUNDS[0]);
  const south = Math.max(bbox[1], ACT_CADASTRE_BOUNDS[1]);
  const east = Math.min(bbox[2], ACT_CADASTRE_BOUNDS[2]);
  const north = Math.min(bbox[3], ACT_CADASTRE_BOUNDS[3]);
  if (west >= east || south >= north) {
    return { type: 'FeatureCollection', features: [] };
  }

  const params = new URLSearchParams({
    geometry: `${west.toFixed(6)},${south.toFixed(6)},${east.toFixed(6)},${north.toFixed(6)}`,
    geometryType: 'esriGeometryEnvelope',
    inSR: '4326',
    spatialRel: 'esriSpatialRelIntersects',
    where: "CURRENT_LIFECYCLE_STAGE<>'RETIRED'",
    outFields: 'CURRENT_LIFECYCLE_STAGE',
    returnGeometry: 'true',
    outSR: '4326',
    resultRecordCount: '1000',
    f: 'geojson',
  });

  const data = await fetchJsonWithTimeout<RawGeoJsonCollection>(
    `${ACT_BLOCK_QUERY}?${params.toString()}`,
    10000,
    signal,
  );
  if (data.error || !data.features) {
    return { type: 'FeatureCollection', features: [] };
  }

  const features: GeoJSON.Feature<GeoJSON.Polygon | GeoJSON.MultiPolygon>[] = [];
  for (const feat of data.features) {
    if (!feat.geometry) continue;
    if (feat.geometry.type !== 'Polygon' && feat.geometry.type !== 'MultiPolygon') continue;
    features.push({
      type: 'Feature',
      properties: { state: 'ACT' },
      geometry: feat.geometry,
    });
  }

  return { type: 'FeatureCollection', features };
}
