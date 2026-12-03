import { metricToWgs84 } from './crs';
import type { DemGridData } from '../types/terrain';

const ESRI_IMAGERY_URL =
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile';

function lngLatToTileFloat(lng: number, lat: number, zoom: number): [number, number] {
  const n = 2 ** zoom;
  const x = ((lng + 180) / 360) * n;
  const latRad = (lat * Math.PI) / 180;
  const y =
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  return [x, y];
}

function loadImageCors(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

const drapeCache = new Map<string, HTMLCanvasElement>();

/**
 * Fetches CORS-enabled Esri World Imagery slippy tiles covering the DEM grid and warps them
 * into a georeferenced UTM-aligned HTMLCanvasElement for crisp 3D terrain draping.
 */
export async function buildSatelliteDrapeCanvas(
  grid: DemGridData,
): Promise<HTMLCanvasElement> {
  const cacheKey = `${grid.epsg}_${Math.round(grid.originX)}_${Math.round(grid.originY)}_${grid.width}_${grid.height}`;
  const cached = drapeCache.get(cacheKey);
  if (cached) return cached;

  const corners = grid.wgs84Corners;
  let minLng = Infinity;
  let maxLng = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const [lng, lat] of corners) {
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }

  // Pick highest zoom level keeping tile count <= 49 (<= 7x7) for fast load & crisp imagery
  let zoom = 18;
  while (zoom > 10) {
    const [tx0, ty0] = lngLatToTileFloat(minLng, maxLat, zoom);
    const [tx1, ty1] = lngLatToTileFloat(maxLng, minLat, zoom);
    const cols = Math.floor(tx1) - Math.floor(tx0) + 1;
    const rows = Math.floor(ty1) - Math.floor(ty0) + 1;
    if (cols * rows <= 49 && cols <= 8 && rows <= 8) break;
    zoom--;
  }

  const [ftx0, fty0] = lngLatToTileFloat(minLng, maxLat, zoom);
  const [ftx1, fty1] = lngLatToTileFloat(maxLng, minLat, zoom);
  const tileX0 = Math.floor(ftx0);
  const tileX1 = Math.floor(ftx1);
  const tileY0 = Math.floor(fty0);
  const tileY1 = Math.floor(fty1);

  const tilesX = tileX1 - tileX0 + 1;
  const tilesY = tileY1 - tileY0 + 1;
  const tileSize = 256;

  // Assemble Web Mercator mosaic canvas
  const mosaic = document.createElement('canvas');
  mosaic.width = tilesX * tileSize;
  mosaic.height = tilesY * tileSize;
  const mCtx = mosaic.getContext('2d');
  if (!mCtx) {
    return mosaic;
  }
  mCtx.fillStyle = '#18222e';
  mCtx.fillRect(0, 0, mosaic.width, mosaic.height);

  const jobs: Promise<void>[] = [];
  for (let ty = tileY0; ty <= tileY1; ty++) {
    for (let tx = tileX0; tx <= tileX1; tx++) {
      const url = `${ESRI_IMAGERY_URL}/${zoom}/${ty}/${tx}`;
      jobs.push(
        loadImageCors(url).then((img) => {
          if (img) {
            mCtx.drawImage(img, (tx - tileX0) * tileSize, (ty - tileY0) * tileSize, tileSize, tileSize);
          }
        }),
      );
    }
  }
  await Promise.all(jobs);

  // Warp Mercator mosaic cleanly into UTM-aligned output canvas matching exact DEM grid orientation
  // Compute affine transform from UTM corners (accounts for UTM grid convergence!)
  const maxOut = 1280;
  const aspect = grid.width / Math.max(1, grid.height);
  const outW = aspect >= 1 ? maxOut : Math.max(256, Math.round(maxOut * aspect));
  const outH = aspect >= 1 ? Math.max(256, Math.round(maxOut / aspect)) : maxOut;

  const outCanvas = document.createElement('canvas');
  outCanvas.width = outW;
  outCanvas.height = outH;
  const oCtx = outCanvas.getContext('2d');
  if (!oCtx) return mosaic;

  // Use exact 4-corner UTM -> Mercator mosaic coordinates with crisp affine mapping
  const toMosaicPx = (ex: number, ny: number): [number, number] => {
    const [lng, lat] = metricToWgs84(ex, ny, grid.epsg);
    const [ftx, fty] = lngLatToTileFloat(lng, lat, zoom);
    return [(ftx - tileX0) * tileSize, (fty - tileY0) * tileSize];
  };

  const pTL = toMosaicPx(grid.originX, grid.originY);
  const pTR = toMosaicPx(grid.maxX, grid.originY);
  const pBL = toMosaicPx(grid.originX, grid.minY);

  // Inverse of affine map [out(u,v) -> mosaic(mx,my)]:
  // mx = pTL[0] + (pTR[0] - pTL[0]) * (ox / outW) + (pBL[0] - pTL[0]) * (oy / outH)
  // my = pTL[1] + (pTR[1] - pTL[1]) * (ox / outW) + (pBL[1] - pTL[1]) * (oy / outH)
  const a11 = (pTR[0] - pTL[0]) / outW;
  const a12 = (pBL[0] - pTL[0]) / outH;
  const a21 = (pTR[1] - pTL[1]) / outW;
  const a22 = (pBL[1] - pTL[1]) / outH;
  const det = a11 * a22 - a12 * a21;

  if (Math.abs(det) > 1e-8) {
    // Invert 2x2 matrix to draw mosaic onto outCanvas using hardware-accelerated 2D canvas transform
    const inv11 = a22 / det;
    const inv12 = -a12 / det;
    const inv21 = -a21 / det;
    const inv22 = a11 / det;
    const tx = -(inv11 * pTL[0] + inv12 * pTL[1]);
    const ty = -(inv21 * pTL[0] + inv22 * pTL[1]);

    oCtx.imageSmoothingEnabled = true;
    oCtx.imageSmoothingQuality = 'high';
    oCtx.setTransform(inv11, inv21, inv12, inv22, tx, ty);
    oCtx.drawImage(mosaic, 0, 0);
    oCtx.setTransform(1, 0, 0, 1, 0, 0);
  } else {
    oCtx.drawImage(mosaic, 0, 0, outW, outH);
  }

  // Limit cache size cleanly
  if (drapeCache.size > 6) {
    const firstKey = drapeCache.keys().next().value;
    if (firstKey) drapeCache.delete(firstKey);
  }
  drapeCache.set(cacheKey, outCanvas);
  return outCanvas;
}
