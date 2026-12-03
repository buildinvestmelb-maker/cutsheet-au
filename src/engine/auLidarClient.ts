import { fromArrayBuffer } from 'geotiff';
import {
  computeMetricPolygonAreaM2,
  ensureEpsgRegistered,
  getProjString,
  metricToWgs84,
  mga2020EpsgForLngLat,
  pointInPolygon2D,
  wgs84ToMetric,
} from './crs';
import { detectStateForPolygon } from './stateOverlayRegistry';
import type { AustralianStateCode, DemGridData, DemSourceType } from '../types/terrain';

export interface PublicLidarProviderInfo {
  state: AustralianStateCode;
  sourceType: Exclude<DemSourceType, 'gem15' | 'local-geotiff'>;
  label: string;
  shortBadge: string;
  nativeGsdM: number;
  verticalDatum: 'AHD';
  attribution: string;
  endpoints: {
    name: string;
    exportImageUrl: string;
    bboxIn3857: boolean;
  }[];
}

const QLD_LIDAR_PROVIDER: PublicLidarProviderInfo = {
  state: 'QLD',
  sourceType: 'qld-lidar',
  label: 'QLD Spatial Sub-Metre LiDAR (AHD)',
  shortBadge: 'QLD LiDAR · AHD',
  nativeGsdM: 0.5,
  verticalDatum: 'AHD',
  attribution:
    'Elevation data © State of Queensland (DNRMMRRD Spatial Imagery) & Geoscience Australia (CC-BY 4.0) · Vertical Datum: AHD',
  endpoints: [
    {
      name: 'QLD 0.5m–1m LiDAR TimeSeries',
      exportImageUrl:
        'https://spatial-img.information.qld.gov.au/arcgis/rest/services/Elevation/DEM_TimeSeries_AllUsers/ImageServer/exportImage',
      bboxIn3857: false,
    },
    {
      name: 'QLD Statewide Ortho DTM (QldDem)',
      exportImageUrl:
        'https://spatial-img.information.qld.gov.au/arcgis/rest/services/Elevation/QldDem/ImageServer/exportImage',
      bboxIn3857: false,
    },
  ],
};

const NSW_LIDAR_PROVIDER: PublicLidarProviderInfo = {
  state: 'NSW',
  sourceType: 'nsw-lidar',
  label: 'NSW Spatial Services 5m LiDAR DEM (AHD)',
  shortBadge: 'NSW 5m LiDAR · AHD',
  nativeGsdM: 5.0,
  verticalDatum: 'AHD',
  attribution:
    'Elevation data © NSW Spatial Services (DCS / DFSI, CC-BY 4.0) · Vertical Datum: AHD',
  endpoints: [
    {
      name: 'NSW 5m LiDAR Elevation',
      exportImageUrl:
        'https://maps.six.nsw.gov.au/arcgis/rest/services/public/NSW_5M_Elevation/ImageServer/exportImage',
      bboxIn3857: true,
    },
  ],
};

export function getPublicLidarProviderForState(
  state: AustralianStateCode | null,
): PublicLidarProviderInfo | null {
  if (state === 'QLD') return QLD_LIDAR_PROVIDER;
  if (state === 'NSW') return NSW_LIDAR_PROVIDER;
  return null;
}

function lngLatToWebMercator(lng: number, lat: number): [number, number] {
  const x = (lng * 20037508.342789244) / 180;
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const y =
    Math.log(Math.tan(((90 + clampedLat) * Math.PI) / 360)) * 6378137.0;
  return [x, y];
}

function isInvalidElev(v: number, nodata: number | null): boolean {
  if (!Number.isFinite(v)) return true;
  if (nodata !== null && Number.isFinite(nodata) && Math.abs(v - nodata) < 1e-3) return true;
  if (v <= -500 || v >= 3500) return true;
  return false;
}

const MAX_LIDAR_DIM = 360;
const REQUEST_TIMEOUT_MS = 10_000;

/**
 * Probes ArcGIS ImageServer catalog footprints to determine actual native pixel size (LowPS) & raster names
 * so coarse 30.9 m SRTM in remote QLD is never upsampled and falsely labelled as sub-metre public LiDAR.
 */
async function probeQldCatalogNativeGsd(
  exportImageUrl: string,
  minLng: number,
  minLat: number,
  maxLng: number,
  maxLat: number,
  outerSignal?: AbortSignal,
): Promise<{ nativeGsdM: number; isSrtmOnly: boolean } | null> {
  if (!exportImageUrl.includes('DEM_TimeSeries_AllUsers')) return null;
  const ctrl = new AbortController();
  const timeout = setTimeout(() => ctrl.abort(), 4500);
  const onAbort = () => ctrl.abort();
  outerSignal?.addEventListener('abort', onAbort);
  try {
    const queryUrl = exportImageUrl.replace(/\/exportImage$/i, '/query');
    const qs = new URLSearchParams({
      geometry: `${minLng.toFixed(6)},${minLat.toFixed(6)},${maxLng.toFixed(6)},${maxLat.toFixed(6)}`,
      geometryType: 'esriGeometryEnvelope',
      inSR: '4326',
      spatialRel: 'esriSpatialRelIntersects',
      outFields: 'Name,LowPS',
      returnGeometry: 'false',
      f: 'json',
    });
    const res = await fetch(`${queryUrl}?${qs.toString()}`, { signal: ctrl.signal });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      features?: { attributes?: { Name?: string; LowPS?: number } }[];
    };
    const feats = json.features ?? [];
    if (feats.length === 0) return null;

    let finestGsd = Infinity;
    let hasNonSrtmLidar = false;
    for (const f of feats) {
      const name = String(f.attributes?.Name ?? '').toUpperCase();
      const rawPs = Number(f.attributes?.LowPS ?? NaN);
      // LowPS on QLD TimeSeries can be in degrees (~9e-6 = 1m, ~2.7e-4 = 30m) or metres
      const psM =
        Number.isFinite(rawPs) && rawPs > 0
          ? rawPs < 0.01
            ? rawPs * 111_320
            : rawPs
          : Infinity;
      const isSrtm = name.includes('SRTM') || psM > 5.0;
      if (!isSrtm && psM < finestGsd) {
        finestGsd = psM;
        hasNonSrtmLidar = true;
      } else if (!hasNonSrtmLidar && psM < finestGsd) {
        finestGsd = psM;
      }
    }
    if (!Number.isFinite(finestGsd)) return null;
    return {
      nativeGsdM: Math.max(0.25, Number(finestGsd.toFixed(2))),
      isSrtmOnly: !hasNonSrtmLidar || finestGsd > 5.0,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
    outerSignal?.removeEventListener('abort', onAbort);
  }
}

async function fetchSingleLidarEndpoint(
  endpoint: PublicLidarProviderInfo['endpoints'][number],
  provider: PublicLidarProviderInfo,
  ringWgs84: [number, number][],
  targetEpsg: number,
  bufMinLng: number,
  bufMinLat: number,
  bufMaxLng: number,
  bufMaxLat: number,
  reqWidth: number,
  reqHeight: number,
  outerSignal?: AbortSignal,
): Promise<DemGridData | null> {
  const ctrl = new AbortController();
  const timeout = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  const onOuterAbort = () => ctrl.abort();
  outerSignal?.addEventListener('abort', onOuterAbort);

  try {
    // Reject remote QLD sites where DEM_TimeSeries_AllUsers only contains 30.9m SRTM (fall back honestly to GEM-15!)
    let detectedNativeGsdM = provider.nativeGsdM;
    if (provider.sourceType === 'qld-lidar') {
      const probe = await probeQldCatalogNativeGsd(
        endpoint.exportImageUrl,
        bufMinLng,
        bufMinLat,
        bufMaxLng,
        bufMaxLat,
        ctrl.signal,
      );
      if (probe) {
        if (probe.isSrtmOnly) return null;
        detectedNativeGsdM = probe.nativeGsdM;
      }
    }

    let bboxParam: string;
    let bboxSR: string;
    if (endpoint.bboxIn3857) {
      const [xMin, yMin] = lngLatToWebMercator(bufMinLng, bufMinLat);
      const [xMax, yMax] = lngLatToWebMercator(bufMaxLng, bufMaxLat);
      bboxParam = `${xMin.toFixed(2)},${yMin.toFixed(2)},${xMax.toFixed(2)},${yMax.toFixed(2)}`;
      bboxSR = '3857';
    } else {
      bboxParam = `${bufMinLng.toFixed(6)},${bufMinLat.toFixed(6)},${bufMaxLng.toFixed(6)},${bufMaxLat.toFixed(6)}`;
      bboxSR = '4326';
    }

    const params = new URLSearchParams({
      bbox: bboxParam,
      bboxSR,
      imageSR: String(targetEpsg),
      size: `${reqWidth},${reqHeight}`,
      format: 'tiff',
      pixelType: 'F32',
      noData: '-9999',
      interpolation: 'RSP_BilinearInterpolation',
      f: 'image',
    });

    const url = `${endpoint.exportImageUrl}?${params.toString()}`;
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) return null;

    const ctype = res.headers.get('content-type') || '';
    if (ctype.includes('json') || ctype.includes('html') || ctype.includes('text')) {
      return null;
    }

    const arrayBuf = await res.arrayBuffer();
    if (arrayBuf.byteLength < 256) return null;

    const tiff = await fromArrayBuffer(arrayBuf);
    const image = await tiff.getImage();
    const width = image.getWidth();
    const height = image.getHeight();
    if (width < 8 || height < 8) return null;

    const [ox, oy] = image.getOrigin();
    const [rx, ry] = image.getResolution();
    const gdalNodata = image.getGDALNoData();

    const rasters = await image.readRasters({ samples: [0] });
    const rawBand = rasters[0] as ArrayLike<number>;
    if (!rawBand || rawBand.length < width * height) return null;

    const cellSizeX = Math.abs(rx);
    const cellSizeY = Math.abs(ry);
    if (!Number.isFinite(cellSizeX) || !Number.isFinite(cellSizeY) || cellSizeX <= 0 || cellSizeY <= 0) {
      return null;
    }

    const originX = Math.min(ox, ox + width * rx);
    const originY = Math.max(oy, oy + height * ry);
    const maxX = originX + width * cellSizeX;
    const minY = originY - height * cellSizeY;
    const flipY = ry > 0;

    const dtm = new Float32Array(width * height);
    const dsm = new Float32Array(width * height);
    const dsmMean = new Float32Array(width * height);
    const ndsm = new Float32Array(width * height);

    for (let r = 0; r < height; r++) {
      const srcR = flipY ? height - 1 - r : r;
      for (let c = 0; c < width; c++) {
        const srcIdx = srcR * width + c;
        const dstIdx = r * width + c;
        const v = Number(rawBand[srcIdx]);
        if (isInvalidElev(v, gdalNodata ?? -9999)) {
          dtm[dstIdx] = Number.NaN;
          dsm[dstIdx] = Number.NaN;
          dsmMean[dstIdx] = Number.NaN;
          ndsm[dstIdx] = 0;
        } else {
          dtm[dstIdx] = v;
          dsm[dstIdx] = v;
          dsmMean[dstIdx] = v;
          ndsm[dstIdx] = 0;
        }
      }
    }

    const siteRingMetric = ringWgs84.map(([lng, lat]) => wgs84ToMetric(lng, lat, targetEpsg));
    const polygonAreaM2 = computeMetricPolygonAreaM2(siteRingMetric);
    const siteMask = new Uint8Array(width * height);

    let totalInsideCells = 0;
    let validInsideCells = 0;
    let minDtm = Infinity;
    let maxDtm = -Infinity;

    for (let r = 0; r < height; r++) {
      const ny = originY - (r + 0.5) * cellSizeY;
      for (let c = 0; c < width; c++) {
        const ex = originX + (c + 0.5) * cellSizeX;
        const idx = r * width + c;
        const inside = pointInPolygon2D(ex, ny, siteRingMetric);
        siteMask[idx] = inside ? 1 : 0;
        if (inside) {
          totalInsideCells++;
          const v = dtm[idx];
          if (Number.isFinite(v)) {
            validInsideCells++;
            if (v < minDtm) minDtm = v;
            if (v > maxDtm) maxDtm = v;
          }
        }
      }
    }

    // Require strong coverage inside the site polygon (>= 65% valid & >= 20 cells) so partial/blank LiDAR
    // zones cleanly fall back to statewide DTM or Google GEM-15 instead of showing broken voids.
    const validFraction = totalInsideCells > 0 ? validInsideCells / totalInsideCells : 0;
    if (validInsideCells < 20 || validFraction < 0.65 || !Number.isFinite(minDtm)) {
      return null;
    }

    const wgs84Corners: [
      [number, number],
      [number, number],
      [number, number],
      [number, number],
    ] = [
      metricToWgs84(originX, originY, targetEpsg),
      metricToWgs84(maxX, originY, targetEpsg),
      metricToWgs84(maxX, minY, targetEpsg),
      metricToWgs84(originX, minY, targetEpsg),
    ];

    const actualGsd = (cellSizeX + cellSizeY) * 0.5;
    const gsdStr = actualGsd < 2 ? `${actualGsd.toFixed(1)}m` : `${actualGsd.toFixed(1)}m`;

    return {
      sourceType: provider.sourceType,
      sourceLabel: `${endpoint.name} (${gsdStr} AHD)`,
      epsg: targetEpsg,
      projString: getProjString(targetEpsg),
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
      sitePixelCount: validInsideCells,
      minDtm,
      maxDtm,
      maxNdsm: 0,
      hasDsm: false,
      verticalDatum: provider.verticalDatum,
      attribution: provider.attribution,
      nativeGsdM: detectedNativeGsdM,
      tiles: [],
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
    outerSignal?.removeEventListener('abort', onOuterAbort);
  }
}

/**
 * Automatically streams live public sub-metre / high-resolution Australian LiDAR DEMs directly
 * from verified CORS-enabled state ImageServers (QLD 0.5m–1.0m AHD & NSW 5.0m AHD).
 * Returns null gracefully if outside state coverage or timed out, allowing seamless fallback to GEM-15.
 */
export async function fetchPublicAuLidarForPolygon(
  ringWgs84: [number, number][],
  onProgress?: (msg: string) => void,
  signal?: AbortSignal,
): Promise<DemGridData | null> {
  if (!ringWgs84 || ringWgs84.length < 3) return null;

  const state = detectStateForPolygon(ringWgs84);
  const provider = getPublicLidarProviderForState(state);
  if (!provider) return null;

  let minLng = Infinity;
  let maxLng = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const [lng, lat] of ringWgs84) {
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }

  const centerLng = (minLng + maxLng) * 0.5;
  const centerLat = (minLat + maxLat) * 0.5;
  const targetEpsg = mga2020EpsgForLngLat(centerLng, centerLat);
  ensureEpsgRegistered(targetEpsg);

  // Project bounds to compute true metric span & catchment buffer
  const ringMetric = ringWgs84.map(([lng, lat]) => wgs84ToMetric(lng, lat, targetEpsg));
  let minE = Infinity;
  let maxE = -Infinity;
  let minN = Infinity;
  let maxN = -Infinity;
  for (const [e, n] of ringMetric) {
    if (e < minE) minE = e;
    if (e > maxE) maxE = e;
    if (n < minN) minN = n;
    if (n > maxN) maxN = n;
  }

  const spanE = Math.max(20, maxE - minE);
  const spanN = Math.max(20, maxN - minN);
  // Skip public LiDAR streaming for massive > 6 km rural expanses (where GEM-15 COG tiling is superior)
  if (spanE > 6000 || spanN > 6000) return null;

  const bufferM = Math.max(75, Math.min(180, Math.max(spanE, spanN) * 0.35));
  const [bufMinLng, bufMinLat] = metricToWgs84(minE - bufferM, minN - bufferM, targetEpsg);
  const [bufMaxLng, bufMaxLat] = metricToWgs84(maxE + bufferM, maxN + bufferM, targetEpsg);

  const totalW = spanE + bufferM * 2;
  const totalH = spanN + bufferM * 2;
  const targetGsd = Math.max(
    provider.nativeGsdM,
    Math.max(totalW, totalH) / MAX_LIDAR_DIM,
  );
  const reqWidth = Math.max(48, Math.min(MAX_LIDAR_DIM, Math.round(totalW / targetGsd)));
  const reqHeight = Math.max(48, Math.min(MAX_LIDAR_DIM, Math.round(totalH / targetGsd)));

  for (const endpoint of provider.endpoints) {
    if (signal?.aborted) return null;
    onProgress?.(
      `Streaming ${endpoint.name} (${targetGsd.toFixed(1)}m AHD · ${reqWidth}×${reqHeight})...`,
    );
    const grid = await fetchSingleLidarEndpoint(
      endpoint,
      provider,
      ringWgs84,
      targetEpsg,
      bufMinLng,
      bufMinLat,
      bufMaxLng,
      bufMaxLat,
      reqWidth,
      reqHeight,
      signal,
    );
    if (grid) return grid;
  }

  return null;
}
