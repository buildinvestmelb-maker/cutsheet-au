import { fromBlob, fromUrl } from 'geotiff';
import type { GeoTIFFImage } from 'geotiff';
import {
  computeMetricPolygonAreaM2,
  ensureEpsgRegistered,
  getProjString,
  metricToWgs84,
  mga2020EpsgForLngLat,
  pointInPolygon2D,
  transformCoord,
  wgs84ToMetric,
} from './crs';
import { fillEnclosedSiteMaskHoles } from './rasterInterchange';
import type { DemGridData, StacTileInfo } from '../types/terrain';

const GCS_BUCKET = 'climate-and-sustainability';
const GCS_PUBLIC_PREFIX = `https://storage.googleapis.com/${GCS_BUCKET}/`;
const MAX_GRID_DIM = 900; // Keeps browser RAM & Worker compute super fast

/**
 * Converts a bucket-relative object path or direct storage.googleapis.com URL
 * into the CORS- and Range-enabled GCS JSON API media endpoint.
 */
export function toGcsMediaUrl(objectPathOrUrl: string): string {
  let objPath = objectPathOrUrl;
  if (objPath.startsWith(GCS_PUBLIC_PREFIX)) {
    objPath = objPath.slice(GCS_PUBLIC_PREFIX.length);
  } else if (objPath.startsWith(`gs://${GCS_BUCKET}/`)) {
    objPath = objPath.slice(`gs://${GCS_BUCKET}/`.length);
  }
  return `https://storage.googleapis.com/storage/v1/b/${GCS_BUCKET}/o/${encodeURIComponent(objPath)}?alt=media`;
}

/**
 * Resolves the verified GEM-15 STAC 10°×10° group ID and 1°×1° cell ID for an integer (lonFloor, latFloor).
 * Verified against live STAC catalog:
 *   e.g. (-38, 144) -> groupId = "m40_p140", cellId = "w144sm38"
 *   e.g. (-30, 144) -> groupId = "m30_p140", cellId = "w144sm30"
 *   e.g. (-31, 144) -> groupId = "m40_p140", cellId = "w144sm31"
 *   e.g. (-42, 145) -> groupId = "m50_p140", cellId = "w145sm42"
 */
export function getGem15TilePathInfo(lonFloor: number, latFloor: number): {
  groupId: string;
  cellId: string;
  itemObjectPath: string;
} {
  const latGroup = Math.floor(latFloor / 10) * 10;
  const lonGroup = Math.floor(lonFloor / 10) * 10;
  const fmtGroup = (v: number) => (v < 0 ? `m${Math.abs(v)}` : `p${v}`);
  const fmtCell = (v: number) => (v < 0 ? `m${Math.abs(v)}` : `${v}`);
  const groupId = `${fmtGroup(latGroup)}_${fmtGroup(lonGroup)}`;
  const cellId = `w${fmtCell(lonFloor)}s${fmtCell(latFloor)}`;
  const itemObjectPath = `gem-15/stac/gem-15/${groupId}/${cellId}/${cellId}.json`;
  return { groupId, cellId, itemObjectPath };
}

interface RawStacItem {
  id: string;
  bbox: [number, number, number, number];
  properties: {
    'gem:cell_id'?: string;
    'gem:group_id'?: string;
    'proj:epsg': number;
  };
  assets: {
    dtm?: { href: string };
    dsm?: { href: string };
  };
}

const stacItemCache = new Map<string, StacTileInfo | null>();

async function fetchStacTileInfo(lonFloor: number, latFloor: number): Promise<StacTileInfo | null> {
  const { groupId, cellId, itemObjectPath } = getGem15TilePathInfo(lonFloor, latFloor);
  const cacheKey = `${groupId}/${cellId}`;
  if (stacItemCache.has(cacheKey)) {
    return stacItemCache.get(cacheKey) ?? null;
  }

  const itemUrl = toGcsMediaUrl(itemObjectPath);
  const res = await fetch(itemUrl);
  if (res.status === 404) {
    stacItemCache.set(cacheKey, null);
    return null;
  }
  if (!res.ok) {
    throw new Error(`GEM-15 STAC lookup failed for ${cellId} (HTTP ${res.status})`);
  }
  const item = (await res.json()) as RawStacItem;
  if (!item.assets?.dtm?.href) {
    stacItemCache.set(cacheKey, null);
    return null;
  }

  const info: StacTileInfo = {
    cellId: item.properties['gem:cell_id'] ?? cellId,
    groupId: item.properties['gem:group_id'] ?? groupId,
    epsg: item.properties['proj:epsg'],
    bbox: item.bbox,
    dtmUrl: toGcsMediaUrl(item.assets.dtm.href),
    dsmUrl: item.assets.dsm?.href ? toGcsMediaUrl(item.assets.dsm.href) : '',
    itemUrl,
  };
  stacItemCache.set(cacheKey, info);
  return info;
}

/**
 * Resolves all intersecting 1°×1° GEM-15 STAC items for a WGS84 bounding box.
 */
export async function resolveGem15TilesForBbox(
  minLng: number,
  minLat: number,
  maxLng: number,
  maxLat: number,
): Promise<StacTileInfo[]> {
  const lonStart = Math.floor(minLng);
  const lonEnd = Math.floor(maxLng);
  const latStart = Math.floor(minLat);
  const latEnd = Math.floor(maxLat);

  const lookups: Promise<StacTileInfo | null>[] = [];
  for (let lon = lonStart; lon <= lonEnd; lon++) {
    for (let lat = latStart; lat <= latEnd; lat++) {
      lookups.push(fetchStacTileInfo(lon, lat));
    }
  }

  const results = await Promise.all(lookups);
  return results.filter((t): t is StacTileInfo => t !== null);
}

interface RasterWindowSlice {
  epsg: number;
  originX: number;
  originY: number;
  resX: number;
  resY: number; // negative for north-up
  width: number;
  height: number;
  bands: Float32Array[];
  nodata: number | null;
}

function isInvalidValue(v: number, nodata: number | null): boolean {
  if (!Number.isFinite(v)) return true;
  if (nodata !== null && Number.isFinite(nodata) && Math.abs(v - nodata) < 1e-5) return true;
  if (v < -10000 || v > 10000) return true;
  return false;
}

/**
 * Reads a windowed slice from a single COG image covering target bbox (in targetEpsg).
 */
async function readCogWindowForTargetBbox(
  url: string,
  tileEpsg: number,
  targetMinX: number,
  targetMinY: number,
  targetMaxX: number,
  targetMaxY: number,
  targetEpsg: number,
  samples: number[],
): Promise<RasterWindowSlice | null> {
  const tiff = await fromUrl(url, { allowFullFile: false });
  const image: GeoTIFFImage = await tiff.getImage();
  const imgW = image.getWidth();
  const imgH = image.getHeight();
  const [ox, oy] = image.getOrigin();
  const [rx, ry] = image.getResolution(); // rx > 0, ry < 0 for standard north-up COGs
  const gdalNodata = image.getGDALNoData();

  // Project 8 target bbox perimeter points (4 corners + 4 edge midpoints) into tileEpsg
  // so curved meridians across 6° UTM zone boundaries never clip edge pixels.
  const midX = (targetMinX + targetMaxX) * 0.5;
  const midY = (targetMinY + targetMaxY) * 0.5;
  const samplePts: [number, number][] = [
    transformCoord(targetMinX, targetMinY, targetEpsg, tileEpsg),
    transformCoord(midX, targetMinY, targetEpsg, tileEpsg),
    transformCoord(targetMaxX, targetMinY, targetEpsg, tileEpsg),
    transformCoord(targetMaxX, midY, targetEpsg, tileEpsg),
    transformCoord(targetMaxX, targetMaxY, targetEpsg, tileEpsg),
    transformCoord(midX, targetMaxY, targetEpsg, tileEpsg),
    transformCoord(targetMinX, targetMaxY, targetEpsg, tileEpsg),
    transformCoord(targetMinX, midY, targetEpsg, tileEpsg),
  ];

  let tMinX = Infinity;
  let tMaxX = -Infinity;
  let tMinY = Infinity;
  let tMaxY = -Infinity;
  for (const [cx, cy] of samplePts) {
    if (cx < tMinX) tMinX = cx;
    if (cx > tMaxX) tMaxX = cx;
    if (cy < tMinY) tMinY = cy;
    if (cy > tMaxY) tMaxY = cy;
  }

  // Compute pixel window with 2-pixel safety margin for bilinear interpolation
  const rawX0 = Math.floor((tMinX - ox) / rx) - 2;
  const rawX1 = Math.ceil((tMaxX - ox) / rx) + 2;
  const rawY0 = Math.floor((tMaxY - oy) / ry) - 2;
  const rawY1 = Math.ceil((tMinY - oy) / ry) + 2;

  const winX0 = Math.max(0, Math.min(imgW, Math.min(rawX0, rawX1)));
  const winX1 = Math.max(0, Math.min(imgW, Math.max(rawX0, rawX1)));
  const winY0 = Math.max(0, Math.min(imgH, Math.min(rawY0, rawY1)));
  const winY1 = Math.max(0, Math.min(imgH, Math.max(rawY0, rawY1)));

  const sliceW = winX1 - winX0;
  const sliceH = winY1 - winY0;
  if (sliceW <= 0 || sliceH <= 0) {
    return null;
  }

  // Clamp band sample indices to image sample count
  const availableSamples = image.getSamplesPerPixel();
  const validSamples = samples.filter((s) => s < availableSamples);
  if (validSamples.length === 0) validSamples.push(0);

  const rasters = await image.readRasters({
    window: [winX0, winY0, winX1, winY1],
    samples: validSamples,
  });

  const bands: Float32Array[] = [];
  for (let b = 0; b < validSamples.length; b++) {
    const raw = rasters[b] as ArrayLike<number>;
    if (raw instanceof Float32Array) {
      bands.push(raw);
    } else {
      const f32 = new Float32Array(raw.length);
      for (let i = 0; i < raw.length; i++) f32[i] = Number(raw[i]);
      bands.push(f32);
    }
  }

  return {
    epsg: tileEpsg,
    originX: ox + winX0 * rx,
    originY: oy + winY0 * ry,
    resX: rx,
    resY: ry,
    width: sliceW,
    height: sliceH,
    bands,
    nodata: gdalNodata ?? null,
  };
}

function sampleSliceBilinear(
  slice: RasterWindowSlice,
  bandIdx: number,
  x: number,
  y: number,
): number {
  const fx = (x - slice.originX) / slice.resX - 0.5;
  const fy = (y - slice.originY) / slice.resY - 0.5;
  if (fx < -0.5 || fy < -0.5 || fx > slice.width - 0.5 || fy > slice.height - 0.5) {
    return Number.NaN;
  }

  const cfx = Math.max(0, Math.min(slice.width - 1, fx));
  const cfy = Math.max(0, Math.min(slice.height - 1, fy));
  const x0 = Math.floor(cfx);
  const y0 = Math.floor(cfy);
  const x1 = Math.min(slice.width - 1, x0 + 1);
  const y1 = Math.min(slice.height - 1, y0 + 1);
  const tx = cfx - x0;
  const ty = cfy - y0;

  const band = slice.bands[bandIdx];
  const v00 = band[y0 * slice.width + x0];
  const v10 = band[y0 * slice.width + x1];
  const v01 = band[y1 * slice.width + x0];
  const v11 = band[y1 * slice.width + x1];

  const ok00 = !isInvalidValue(v00, slice.nodata);
  const ok10 = !isInvalidValue(v10, slice.nodata);
  const ok01 = !isInvalidValue(v01, slice.nodata);
  const ok11 = !isInvalidValue(v11, slice.nodata);

  if (ok00 && ok10 && ok01 && ok11) {
    const top = v00 * (1 - tx) + v10 * tx;
    const bot = v01 * (1 - tx) + v11 * tx;
    return top * (1 - ty) + bot * ty;
  }

  // Fallback weighted average of valid corners
  let wSum = 0;
  let vSum = 0;
  const w00 = (1 - tx) * (1 - ty);
  const w10 = tx * (1 - ty);
  const w01 = (1 - tx) * ty;
  const w11 = tx * ty;
  if (ok00) {
    wSum += w00;
    vSum += v00 * w00;
  }
  if (ok10) {
    wSum += w10;
    vSum += v10 * w10;
  }
  if (ok01) {
    wSum += w01;
    vSum += v01 * w01;
  }
  if (ok11) {
    wSum += w11;
    vSum += v11 * w11;
  }
  return wSum > 0.001 ? vSum / wSum : Number.NaN;
}

/**
 * Loads GEM-15 DTM + DSM COGs covering a WGS84 site polygon via GCS JSON API windowed HTTP range requests.
 * Automatically stitches across 1° tile boundaries (including UTM zone boundaries).
 */
export async function loadGem15ForPolygon(
  ringWgs84: [number, number][],
  onProgress?: (msg: string) => void,
): Promise<DemGridData> {
  if (ringWgs84.length < 3) {
    throw new Error('Site polygon requires at least 3 vertices.');
  }

  onProgress?.('Resolving GEM-15 STAC tiles...');

  let minLng = Infinity;
  let maxLng = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  let sumLng = 0;
  let sumLat = 0;
  for (const [lng, lat] of ringWgs84) {
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    sumLng += lng;
    sumLat += lat;
  }
  const centroidLng = sumLng / ringWgs84.length;
  const centroidLat = sumLat / ringWgs84.length;

  // Small degree buffer (~350m) for STAC discovery so drainage edges stay outside site
  const degBuf = 0.004;
  const tiles = await resolveGem15TilesForBbox(
    minLng - degBuf,
    minLat - degBuf,
    maxLng + degBuf,
    maxLat + degBuf,
  );

  if (tiles.length === 0) {
    throw new Error(
      'No Google GEM-15 elevation tiles found covering this polygon. Please select a land area within Australia.',
    );
  }

  // Compute local Australian MGA2020 zone (Zones 49–56, EPSG:7849–7856) from polygon centroid
  // so tiles stitch seamlessly across both 1° tile borders and 6° UTM zone boundaries.
  const primaryEpsg = mga2020EpsgForLngLat(centroidLng, centroidLat);
  ensureEpsgRegistered(primaryEpsg);
  for (const t of tiles) ensureEpsgRegistered(t.epsg);

  // Project site polygon to primary native metric UTM CRS
  const siteRingMetric = ringWgs84.map(([lng, lat]) => wgs84ToMetric(lng, lat, primaryEpsg));
  const polygonAreaM2 = computeMetricPolygonAreaM2(siteRingMetric);

  let siteMinE = Infinity;
  let siteMaxE = -Infinity;
  let siteMinN = Infinity;
  let siteMaxN = -Infinity;
  for (const [e, n] of siteRingMetric) {
    if (e < siteMinE) siteMinE = e;
    if (e > siteMaxE) siteMaxE = e;
    if (n < siteMinN) siteMinN = n;
    if (n > siteMaxN) siteMaxN = n;
  }

  // Metric buffer for hillshade & D8 overland drainage around site
  const siteSpan = Math.max(siteMaxE - siteMinE, siteMaxN - siteMinN);
  const bufferM = Math.max(150, Math.min(450, Math.round((siteSpan * 0.16) / 15) * 15));

  // Snap target grid to exact 15m GEM-15 pixel grid
  let cellSize = 15;
  const rawMinE = Math.floor((siteMinE - bufferM) / 15) * 15;
  const rawMaxE = Math.ceil((siteMaxE + bufferM) / 15) * 15;
  const rawMinN = Math.floor((siteMinN - bufferM) / 15) * 15;
  const rawMaxN = Math.ceil((siteMaxN + bufferM) / 15) * 15;

  let width = Math.round((rawMaxE - rawMinE) / cellSize);
  let height = Math.round((rawMaxN - rawMinN) / cellSize);

  // Cap ultra-large regional polygons cleanly to MAX_GRID_DIM
  if (width > MAX_GRID_DIM || height > MAX_GRID_DIM) {
    const scale = Math.max(width / MAX_GRID_DIM, height / MAX_GRID_DIM);
    cellSize = Math.ceil((cellSize * scale) / 5) * 5;
    width = Math.max(4, Math.ceil((rawMaxE - rawMinE) / cellSize));
    height = Math.max(4, Math.ceil((rawMaxN - rawMinN) / cellSize));
  }

  const originX = rawMinE;
  const originY = rawMaxN;
  const maxX = originX + width * cellSize;
  const minY = originY - height * cellSize;

  onProgress?.(
    `Streaming GEM-15 COG range (${tiles.map((t) => t.cellId).join(', ')}) — ${width}×${height} @ ${cellSize}m...`,
  );

  // Stream DTM + DSM windowed HTTP range slices across intersecting tiles in parallel
  const tileReads = await Promise.all(
    tiles.map(async (tile) => {
      const dtmPromise = readCogWindowForTargetBbox(
        tile.dtmUrl,
        tile.epsg,
        originX,
        minY,
        maxX,
        originY,
        primaryEpsg,
        [0],
      );
      const dsmPromise = tile.dsmUrl
        ? readCogWindowForTargetBbox(
            tile.dsmUrl,
            tile.epsg,
            originX,
            minY,
            maxX,
            originY,
            primaryEpsg,
            [0, 3], // Band 1: dsm mean, Band 4: dsm_percentile_95
          ).catch(() => null)
        : Promise.resolve(null);

      const [dtmSlice, dsmSlice] = await Promise.all([dtmPromise, dsmPromise]);
      return { tile, dtmSlice, dsmSlice };
    }),
  );

  onProgress?.('Stitching metric elevation & canopy grids...');

  const totalPx = width * height;
  const dtm = new Float32Array(totalPx);
  const dsm = new Float32Array(totalPx);
  const dsmMean = new Float32Array(totalPx);
  const ndsm = new Float32Array(totalPx);
  const siteMask = new Uint8Array(totalPx);

  dtm.fill(Number.NaN);
  dsm.fill(Number.NaN);
  dsmMean.fill(Number.NaN);
  ndsm.fill(0);

  let hasAnyDsm = false;
  let validDtmCount = 0;

  for (let row = 0; row < height; row++) {
    const ny = originY - (row + 0.5) * cellSize;
    for (let col = 0; col < width; col++) {
      const ex = originX + (col + 0.5) * cellSize;
      const idx = row * width + col;

      const inside = pointInPolygon2D(ex, ny, siteRingMetric);
      siteMask[idx] = inside ? 1 : 0;

      // Sample first valid tile covering (ex, ny)
      for (const { dtmSlice, dsmSlice } of tileReads) {
        if (!dtmSlice) continue;
        const [tx, ty] =
          dtmSlice.epsg === primaryEpsg ? [ex, ny] : transformCoord(ex, ny, primaryEpsg, dtmSlice.epsg);

        const dtmVal = sampleSliceBilinear(dtmSlice, 0, tx, ty);
        if (Number.isFinite(dtmVal)) {
          dtm[idx] = dtmVal;
          validDtmCount++;

          if (dsmSlice) {
            const dsmMeanVal = sampleSliceBilinear(dsmSlice, 0, tx, ty);
            const dsm95Val =
              dsmSlice.bands.length > 1
                ? sampleSliceBilinear(dsmSlice, 1, tx, ty)
                : dsmMeanVal;
            const surfaceVal = Number.isFinite(dsm95Val) ? dsm95Val : dsmMeanVal;
            if (Number.isFinite(surfaceVal)) {
              dsm[idx] = surfaceVal;
              dsmMean[idx] = Number.isFinite(dsmMeanVal) ? dsmMeanVal : surfaceVal;
              ndsm[idx] = Math.max(0, surfaceVal - dtmVal);
              hasAnyDsm = true;
            } else {
              dsm[idx] = dtmVal;
              dsmMean[idx] = dtmVal;
              ndsm[idx] = 0;
            }
          } else {
            dsm[idx] = dtmVal;
            dsmMean[idx] = dtmVal;
            ndsm[idx] = 0;
          }
          break;
        }
      }
    }
  }

  if (validDtmCount === 0) {
    throw new Error(
      'GEM-15 tile returned only NoData pixels for this polygon (likely over ocean or water). Try drawing over land.',
    );
  }

  // Harden against self-intersecting hand-drawn polygons leaving enclosed interior mask holes
  fillEnclosedSiteMaskHoles(siteMask, width, height);

  // Record exact GEM-15 pixels inside polygon (for <25 px resolution guardrail) before small-parcel fallback
  let rawSitePixelCount = 0;
  for (let i = 0; i < totalPx; i++) {
    if (siteMask[i] === 1 && Number.isFinite(dtm[i])) rawSitePixelCount++;
  }
  if (rawSitePixelCount < 4) {
    for (let row = 0; row < height; row++) {
      const cellTop = originY - row * cellSize;
      const cellBot = cellTop - cellSize;
      if (cellTop < siteMinN || cellBot > siteMaxN) continue;
      for (let col = 0; col < width; col++) {
        const cellLeft = originX + col * cellSize;
        const cellRight = cellLeft + cellSize;
        if (cellRight < siteMinE || cellLeft > siteMaxE) continue;
        siteMask[row * width + col] = 1;
      }
    }
  }

  let minDtm = Infinity;
  let maxDtm = -Infinity;
  let maxNdsm = 0;
  let siteValidCount = 0;
  for (let i = 0; i < totalPx; i++) {
    if (siteMask[i] !== 1) continue;
    const v = dtm[i];
    if (Number.isFinite(v)) {
      siteValidCount++;
      if (v < minDtm) minDtm = v;
      if (v > maxDtm) maxDtm = v;
    }
    if (ndsm[i] > maxNdsm) maxNdsm = ndsm[i];
  }
  if (siteValidCount === 0) {
    for (let i = 0; i < totalPx; i++) {
      const v = dtm[i];
      if (Number.isFinite(v)) {
        if (v < minDtm) minDtm = v;
        if (v > maxDtm) maxDtm = v;
      }
      if (ndsm[i] > maxNdsm) maxNdsm = ndsm[i];
    }
  }

  const wgs84Corners: [
    [number, number],
    [number, number],
    [number, number],
    [number, number],
  ] = [
    metricToWgs84(originX, originY, primaryEpsg), // Top-Left
    metricToWgs84(maxX, originY, primaryEpsg), // Top-Right
    metricToWgs84(maxX, minY, primaryEpsg), // Bottom-Right
    metricToWgs84(originX, minY, primaryEpsg), // Bottom-Left
  ];

  return {
    sourceType: 'gem15',
    sourceLabel: `Google GEM-15 (${tiles.map((t) => t.cellId).join(', ')})`,
    epsg: primaryEpsg,
    projString: getProjString(primaryEpsg),
    width,
    height,
    cellSizeX: cellSize,
    cellSizeY: cellSize,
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
    sitePixelCount: rawSitePixelCount,
    minDtm,
    maxDtm,
    maxNdsm,
    hasDsm: hasAnyDsm,
    verticalDatum: 'EGM96',
    nativeGsdM: 15,
    attribution: 'Elevation data produced by Google (GEM-15, CC-BY 4.0) · Vertical Datum: EGM96',
    tiles,
  };
}

/**
 * Tier 2 / BYO Local Survey Mode: parses a user-dropped GeoTIFF (.tif/.tiff) fully in browser memory via fromBlob().
 * Supports metric projected CRS (UTM, GDA94/GDA2020 MGA, VicGrid) as well as geographic WGS84 GeoTIFFs.
 */
export async function loadLocalGeoTiff(
  file: File,
  customSiteRingWgs84?: [number, number][],
  onProgress?: (msg: string) => void,
): Promise<{ grid: DemGridData; siteRingWgs84: [number, number][] }> {
  onProgress?.(`Reading local GeoTIFF "${file.name}"...`);

  if (file.size < 16) {
    throw new Error('This file is too small to be a valid GeoTIFF (.tif). Upload a georeferenced elevation GeoTIFF.');
  }
  const headBytes = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  const isLittleEndianTiff =
    headBytes[0] === 0x49 && headBytes[1] === 0x49 && (headBytes[2] === 42 || headBytes[2] === 43);
  const isBigEndianTiff =
    headBytes[0] === 0x4d && headBytes[1] === 0x4d && (headBytes[3] === 42 || headBytes[3] === 43);
  if (!isLittleEndianTiff && !isBigEndianTiff) {
    throw new Error(
      'Invalid GeoTIFF file header. Please upload a standard or Cloud-Optimised GeoTIFF (.tif / .tiff).',
    );
  }

  let tiff;
  let image;
  try {
    tiff = await fromBlob(file);
    image = await tiff.getImage();
  } catch {
    throw new Error(
      'Could not decode GeoTIFF elevation bands. Ensure the file is an uncompressed, Deflate, or LZW elevation GeoTIFF.',
    );
  }
  const geoKeys = image.getGeoKeys() as Record<string, number | undefined>;
  const rawW = image.getWidth();
  const rawH = image.getHeight();
  const [ox, oy] = image.getOrigin();
  const [rx, ry] = image.getResolution();
  const gdalNodata = image.getGDALNoData();
  const samplesCount = image.getSamplesPerPixel();

  const projectedEpsg = geoKeys?.ProjectedCSTypeGeoKey;
  const geographicEpsg = geoKeys?.GeographicTypeGeoKey;
  const srcEpsg =
    projectedEpsg && projectedEpsg !== 32767
      ? projectedEpsg
      : geographicEpsg && geographicEpsg !== 32767
        ? geographicEpsg
        : 4326;

  // Downsample ultra-large local LiDAR files cleanly so client-side analysis remains responsive
  const scale = Math.max(1, rawW / MAX_GRID_DIM, rawH / MAX_GRID_DIM);
  const targetW = Math.max(4, Math.round(rawW / scale));
  const targetH = Math.max(4, Math.round(rawH / scale));

  onProgress?.(`Decoding ${file.name} (${targetW}×${targetH})...`);

  const readSamples = samplesCount >= 2 ? [0, 1] : [0];
  const rasters = await image.readRasters({
    width: targetW,
    height: targetH,
    samples: readSamples,
    resampleMethod: 'bilinear',
  });

  const rawBand0 = rasters[0] as ArrayLike<number>;
  const rawBand1 = readSamples.length > 1 ? (rasters[1] as ArrayLike<number>) : null;

  const isGeographic = srcEpsg === 4326 || srcEpsg === 4283 || srcEpsg === 7844;

  // Compute native bounding box of the raster
  const srcMinX = Math.min(ox, ox + rawW * rx);
  const srcMaxX = Math.max(ox, ox + rawW * rx);
  const srcMinY = Math.min(oy, oy + rawH * ry);
  const srcMaxY = Math.max(oy, oy + rawH * ry);

  let finalEpsg = srcEpsg;
  let width = targetW;
  let height = targetH;
  let originX = srcMinX;
  let originY = srcMaxY;
  let cellSizeX = (srcMaxX - srcMinX) / width;
  let cellSizeY = (srcMaxY - srcMinY) / height;

  let dtm = new Float32Array(width * height);
  let dsm = new Float32Array(width * height);
  let dsmMean = new Float32Array(width * height);
  let ndsm = new Float32Array(width * height);

  if (isGeographic) {
    // Reproject geographic GeoTIFF into local metric MGA2020 / UTM zone so areas/slopes/volumes are true metric
    const centerLng = (srcMinX + srcMaxX) * 0.5;
    const centerLat = (srcMinY + srcMaxY) * 0.5;
    finalEpsg = mga2020EpsgForLngLat(centerLng, centerLat);
    ensureEpsgRegistered(finalEpsg);

    const cornersUtm: [number, number][] = [
      wgs84ToMetric(srcMinX, srcMinY, finalEpsg),
      wgs84ToMetric(srcMaxX, srcMinY, finalEpsg),
      wgs84ToMetric(srcMaxX, srcMaxY, finalEpsg),
      wgs84ToMetric(srcMinX, srcMaxY, finalEpsg),
    ];
    let minE = Infinity;
    let maxE = -Infinity;
    let minN = Infinity;
    let maxN = -Infinity;
    for (const [e, n] of cornersUtm) {
      if (e < minE) minE = e;
      if (e > maxE) maxE = e;
      if (n < minN) minN = n;
      if (n > maxN) maxN = n;
    }

    originX = minE;
    originY = maxN;
    cellSizeX = (maxE - minE) / width;
    cellSizeY = (maxN - minN) / height;

    const srcSlice: RasterWindowSlice = {
      epsg: 4326,
      originX: ox,
      originY: oy,
      resX: (rawW * rx) / targetW,
      resY: (rawH * ry) / targetH,
      width: targetW,
      height: targetH,
      bands: [
        Float32Array.from(rawBand0),
        ...(rawBand1 ? [Float32Array.from(rawBand1)] : []),
      ],
      nodata: gdalNodata ?? null,
    };

    for (let r = 0; r < height; r++) {
      const ny = originY - (r + 0.5) * cellSizeY;
      for (let c = 0; c < width; c++) {
        const ex = originX + (c + 0.5) * cellSizeX;
        const [lng, lat] = metricToWgs84(ex, ny, finalEpsg);
        const idx = r * width + c;
        const v0 = sampleSliceBilinear(srcSlice, 0, lng, lat);
        dtm[idx] = v0;
        const v1 = rawBand1 ? sampleSliceBilinear(srcSlice, 1, lng, lat) : v0;
        dsm[idx] = Number.isFinite(v1) ? v1 : v0;
        dsmMean[idx] = dsm[idx];
        ndsm[idx] = Number.isFinite(v0) && Number.isFinite(dsm[idx]) ? Math.max(0, dsm[idx] - v0) : 0;
      }
    }
  } else {
    ensureEpsgRegistered(finalEpsg);
    const flipY = ry > 0; // Normally ry < 0 (north-up); handle rare south-up files
    for (let r = 0; r < height; r++) {
      const srcR = flipY ? height - 1 - r : r;
      for (let c = 0; c < width; c++) {
        const srcIdx = srcR * width + c;
        const dstIdx = r * width + c;
        const v0 = Number(rawBand0[srcIdx]);
        if (isInvalidValue(v0, gdalNodata ?? null)) {
          dtm[dstIdx] = Number.NaN;
          dsm[dstIdx] = Number.NaN;
          dsmMean[dstIdx] = Number.NaN;
          ndsm[dstIdx] = 0;
        } else {
          dtm[dstIdx] = v0;
          const v1 = rawBand1 ? Number(rawBand1[srcIdx]) : v0;
          const sVal = !isInvalidValue(v1, gdalNodata ?? null) ? v1 : v0;
          dsm[dstIdx] = sVal;
          dsmMean[dstIdx] = sVal;
          ndsm[dstIdx] = Math.max(0, sVal - v0);
        }
      }
    }
  }

  const maxX = originX + width * cellSizeX;
  const minY = originY - height * cellSizeY;

  const wgs84Corners: [
    [number, number],
    [number, number],
    [number, number],
    [number, number],
  ] = [
    metricToWgs84(originX, originY, finalEpsg),
    metricToWgs84(maxX, originY, finalEpsg),
    metricToWgs84(maxX, minY, finalEpsg),
    metricToWgs84(originX, minY, finalEpsg),
  ];

  // Default site polygon: inset 3% inside GeoTIFF footprint so edges have clean neighbors
  const insetX = (maxX - originX) * 0.03;
  const insetY = (originY - minY) * 0.03;
  const defaultMetricRing: [number, number][] = [
    [originX + insetX, originY - insetY],
    [maxX - insetX, originY - insetY],
    [maxX - insetX, minY + insetY],
    [originX + insetX, minY + insetY],
  ];

  const siteRingWgs84: [number, number][] =
    customSiteRingWgs84 && customSiteRingWgs84.length >= 3
      ? customSiteRingWgs84
      : defaultMetricRing.map(([e, n]) => metricToWgs84(e, n, finalEpsg));

  const siteRingMetric = siteRingWgs84.map(([lng, lat]) => wgs84ToMetric(lng, lat, finalEpsg));
  const polygonAreaM2 = computeMetricPolygonAreaM2(siteRingMetric);

  const siteMask = new Uint8Array(width * height);
  let minDtm = Infinity;
  let maxDtm = -Infinity;
  let maxNdsm = 0;
  let validCount = 0;
  let sitePixelCount = 0;

  for (let r = 0; r < height; r++) {
    const ny = originY - (r + 0.5) * cellSizeY;
    for (let c = 0; c < width; c++) {
      const ex = originX + (c + 0.5) * cellSizeX;
      const idx = r * width + c;
      const inside = pointInPolygon2D(ex, ny, siteRingMetric);
      siteMask[idx] = inside ? 1 : 0;
      const v = dtm[idx];
      if (Number.isFinite(v)) {
        validCount++;
        if (inside) {
          sitePixelCount++;
          if (v < minDtm) minDtm = v;
          if (v > maxDtm) maxDtm = v;
          if (ndsm[idx] > maxNdsm) maxNdsm = ndsm[idx];
        }
      }
    }
  }

  if (validCount === 0) {
    throw new Error(`No valid elevation pixels found in "${file.name}".`);
  }
  if (fillEnclosedSiteMaskHoles(siteMask, width, height) > 0) {
    sitePixelCount = 0;
    minDtm = Infinity;
    maxDtm = -Infinity;
    maxNdsm = 0;
    for (let i = 0; i < dtm.length; i++) {
      if (siteMask[i] !== 1) continue;
      const v = dtm[i];
      if (!Number.isFinite(v)) continue;
      sitePixelCount++;
      if (v < minDtm) minDtm = v;
      if (v > maxDtm) maxDtm = v;
      if (ndsm[i] > maxNdsm) maxNdsm = ndsm[i];
    }
  }
  if (sitePixelCount === 0) {
    for (let i = 0; i < dtm.length; i++) {
      const v = dtm[i];
      if (Number.isFinite(v)) {
        if (v < minDtm) minDtm = v;
        if (v > maxDtm) maxDtm = v;
      }
      if (ndsm[i] > maxNdsm) maxNdsm = ndsm[i];
    }
  }

  const grid: DemGridData = {
    sourceType: 'local-geotiff',
    sourceLabel: `Local GeoTIFF: ${file.name} (${cellSizeX.toFixed(1)}m)`,
    epsg: finalEpsg,
    projString: getProjString(finalEpsg),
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
    minDtm,
    maxDtm,
    maxNdsm,
    hasDsm: rawBand1 !== null,
    verticalDatum: 'LOCAL',
    nativeGsdM: cellSizeX,
    attribution: `Uploaded Survey GeoTIFF (${file.name})`,
    tiles: [],
  };

  return { grid, siteRingWgs84 };
}

/**
 * Updates only the polygon mask on an existing loaded local GeoTIFF so users can draw sub-sites without re-parsing the file.
 */
export function remaskExistingGrid(grid: DemGridData, ringWgs84: [number, number][]): DemGridData {
  ensureEpsgRegistered(grid.epsg);
  const siteRingMetric = ringWgs84.map(([lng, lat]) => wgs84ToMetric(lng, lat, grid.epsg));
  const polygonAreaM2 = computeMetricPolygonAreaM2(siteRingMetric);
  const siteMask = new Uint8Array(grid.width * grid.height);
  let sitePixelCount = 0;
  let minDtm = Infinity;
  let maxDtm = -Infinity;
  let maxNdsm = 0;

  for (let r = 0; r < grid.height; r++) {
    const ny = grid.originY - (r + 0.5) * grid.cellSizeY;
    for (let c = 0; c < grid.width; c++) {
      const ex = grid.originX + (c + 0.5) * grid.cellSizeX;
      const idx = r * grid.width + c;
      const inside = pointInPolygon2D(ex, ny, siteRingMetric);
      siteMask[idx] = inside ? 1 : 0;
    }
  }

  fillEnclosedSiteMaskHoles(siteMask, grid.width, grid.height);

  for (let idx = 0; idx < siteMask.length; idx++) {
    if (siteMask[idx] === 1 && Number.isFinite(grid.dtm[idx])) {
      sitePixelCount++;
      const v = grid.dtm[idx];
      if (v < minDtm) minDtm = v;
      if (v > maxDtm) maxDtm = v;
      if (grid.ndsm[idx] > maxNdsm) maxNdsm = grid.ndsm[idx];
    }
  }

  return {
    ...grid,
    siteMask,
    siteRingMetric,
    polygonAreaM2,
    sitePixelCount,
    minDtm: sitePixelCount > 0 ? minDtm : grid.minDtm,
    maxDtm: sitePixelCount > 0 ? maxDtm : grid.maxDtm,
    maxNdsm: sitePixelCount > 0 ? maxNdsm : grid.maxNdsm,
  };
}
