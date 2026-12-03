import { addProtocol } from 'maplibre-gl';
import { ensureEpsgRegistered, metricToWgs84, wgs84ToMetric } from './crs';
import type { DemGridData } from '../types/terrain';

let registered = false;
let activeGrid: DemGridData | null = null;
let activeBoundsWgs84: [number, number, number, number] | null = null;
let activeSiteFeather: Float32Array | null = null;
let flatZeroTilePng: ArrayBuffer | null = null;

/**
 * Updates the active DEM grid served by the MapLibre `cutsheet-dem://` Terrarium protocol.
 * Precomputes a tight site-mask feather map (1.0 inside selected polygon, smoothly tapering to 0.0
 * over ~2 cells outside) so Live 3D Map extrudes strictly the selected site without lifting surrounds.
 */
export function setActiveMapDemGrid(grid: DemGridData | null): void {
  activeGrid = grid;
  if (!grid) {
    activeBoundsWgs84 = null;
    activeSiteFeather = null;
    return;
  }
  ensureEpsgRegistered(grid.epsg);

  // Build tight 2.2-cell smooth feather map around siteMask === 1
  const w = grid.width;
  const h = grid.height;
  const mask = grid.siteMask;
  const feather = new Float32Array(w * h);
  const R = 2.2;
  const rInt = Math.ceil(R);

  for (let r = 0; r < h; r++) {
    for (let c = 0; c < w; c++) {
      const idx = r * w + c;
      if (mask[idx] === 1) {
        feather[idx] = 1.0;
        continue;
      }
      let minD2 = Infinity;
      const r0 = Math.max(0, r - rInt);
      const r1 = Math.min(h - 1, r + rInt);
      const c0 = Math.max(0, c - rInt);
      const c1 = Math.min(w - 1, c + rInt);
      for (let nr = r0; nr <= r1; nr++) {
        const dy = nr - r;
        const rowOff = nr * w;
        for (let nc = c0; nc <= c1; nc++) {
          if (mask[rowOff + nc] === 1) {
            const dx = nc - c;
            const d2 = dx * dx + dy * dy;
            if (d2 < minD2) minD2 = d2;
          }
        }
      }
      if (minD2 < R * R) {
        const t = Math.max(0, 1 - Math.sqrt(minD2) / R);
        feather[idx] = t * t * (3 - 2 * t);
      }
    }
  }
  activeSiteFeather = feather;

  // Tight WGS84 bounds around selected polygon (padded ~3 cells for feather) for fast tile culling
  let minLng = Infinity;
  let maxLng = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  if (grid.siteRingMetric.length >= 3) {
    let minE = Infinity;
    let maxE = -Infinity;
    let minN = Infinity;
    let maxN = -Infinity;
    for (const [ex, ny] of grid.siteRingMetric) {
      if (ex < minE) minE = ex;
      if (ex > maxE) maxE = ex;
      if (ny < minN) minN = ny;
      if (ny > maxN) maxN = ny;
    }
    const padX = grid.cellSizeX * 3.5;
    const padY = grid.cellSizeY * 3.5;
    const corners: [number, number][] = [
      metricToWgs84(minE - padX, maxN + padY, grid.epsg),
      metricToWgs84(maxE + padX, maxN + padY, grid.epsg),
      metricToWgs84(maxE + padX, minN - padY, grid.epsg),
      metricToWgs84(minE - padX, minN - padY, grid.epsg),
    ];
    for (const [lng, lat] of corners) {
      if (lng < minLng) minLng = lng;
      if (lng > maxLng) maxLng = lng;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
    }
  } else {
    for (const [lng, lat] of grid.wgs84Corners) {
      if (lng < minLng) minLng = lng;
      if (lng > maxLng) maxLng = lng;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
    }
  }
  activeBoundsWgs84 = [minLng, minLat, maxLng, maxLat];
}

function tileToLngLat(x: number, y: number, z: number): [number, number] {
  const n = 2 ** z;
  const lng = (x / n) * 360 - 180;
  const latRad = Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n)));
  const lat = (latRad * 180) / Math.PI;
  return [lng, lat];
}

function encodeTerrariumPixel(hMeters: number, out: Uint8ClampedArray, offset: number): void {
  const v = Math.max(0, Math.min(65535.99, hMeters + 32768));
  const r = Math.floor(v / 256);
  const rem = v - r * 256;
  const g = Math.floor(rem);
  const b = Math.floor((rem - g) * 256);
  out[offset] = r;
  out[offset + 1] = g;
  out[offset + 2] = b;
  out[offset + 3] = 255;
}

async function canvasToPngBuffer(canvas: HTMLCanvasElement): Promise<ArrayBuffer> {
  return new Promise<ArrayBuffer>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error('Failed to encode Terrarium DEM tile PNG'));
        return;
      }
      blob.arrayBuffer().then(resolve, reject);
    }, 'image/png');
  });
}

async function getFlatZeroTilePng(): Promise<ArrayBuffer> {
  if (flatZeroTilePng) return flatZeroTilePng;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const img = ctx.createImageData(256, 256);
    const data = img.data;
    // Terrarium 0m = (128, 0, 0, 255)
    for (let i = 0; i < data.length; i += 4) {
      data[i] = 128;
      data[i + 1] = 0;
      data[i + 2] = 0;
      data[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  }
  flatZeroTilePng = await canvasToPngBuffer(canvas);
  return flatZeroTilePng;
}

function sampleFeatheredRelativeDtm(grid: DemGridData, easting: number, northing: number): number {
  const fx = (easting - grid.originX) / grid.cellSizeX - 0.5;
  const fy = (grid.originY - northing) / grid.cellSizeY - 0.5;
  const maxX = grid.width - 1;
  const maxY = grid.height - 1;

  if (fx < 0 || fy < 0 || fx > maxX || fy > maxY) {
    return 0;
  }

  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(maxX, x0 + 1);
  const y1 = Math.min(maxY, y0 + 1);
  const tx = fx - x0;
  const ty = fy - y0;

  const i00 = y0 * grid.width + x0;
  const i10 = y0 * grid.width + x1;
  const i01 = y1 * grid.width + x0;
  const i11 = y1 * grid.width + x1;

  const featherArr = activeSiteFeather;
  const fWeight = featherArr
    ? (featherArr[i00] * (1 - tx) + featherArr[i10] * tx) * (1 - ty) +
      (featherArr[i01] * (1 - tx) + featherArr[i11] * tx) * ty
    : 1;
  if (fWeight <= 0.001) return 0;

  const dtm = grid.dtm;
  const base = Number.isFinite(grid.minDtm) ? grid.minDtm : 0;

  const v00 = dtm[i00];
  const v10 = dtm[i10];
  const v01 = dtm[i01];
  const v11 = dtm[i11];

  const z00 = Number.isFinite(v00) ? Math.max(0, v00 - base) : 0;
  const z10 = Number.isFinite(v10) ? Math.max(0, v10 - base) : 0;
  const z01 = Number.isFinite(v01) ? Math.max(0, v01 - base) : 0;
  const z11 = Number.isFinite(v11) ? Math.max(0, v11 - base) : 0;

  const relH = (z00 * (1 - tx) + z10 * tx) * (1 - ty) + (z01 * (1 - tx) + z11 * tx) * ty;
  return Math.max(0, relH * fWeight);
}

/**
 * Registers the MapLibre `cutsheet-dem://` custom protocol once.
 * URL format: `cutsheet-dem://{revision}/{z}/{x}/{y}`
 */
export function ensureMapTerrainProtocolRegistered(): void {
  if (registered) return;
  registered = true;

  addProtocol('cutsheet-dem', async (params) => {
    const match = params.url.match(/cutsheet-dem:\/\/[^/]+\/(\d+)\/(\d+)\/(\d+)/);
    if (!match || !activeGrid || !activeBoundsWgs84) {
      return { data: await getFlatZeroTilePng() };
    }

    const z = Number(match[1]);
    const tx = Number(match[2]);
    const ty = Number(match[3]);

    const [tileMinLng, tileMaxLat] = tileToLngLat(tx, ty, z);
    const [tileMaxLng, tileMinLat] = tileToLngLat(tx + 1, ty + 1, z);

    const [gMinLng, gMinLat, gMaxLng, gMaxLat] = activeBoundsWgs84;

    // Fast path: tile doesn't overlap our loaded site DEM -> flat 0m tile
    if (
      tileMaxLng < gMinLng ||
      tileMinLng > gMaxLng ||
      tileMaxLat < gMinLat ||
      tileMinLat > gMaxLat
    ) {
      return { data: await getFlatZeroTilePng() };
    }

    const grid = activeGrid;
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return { data: await getFlatZeroTilePng() };
    }

    // Build 17x17 exact UTM control mesh via proj4, then bilinearly interpolate per pixel (~2ms/tile!)
    const ctrlN = 16;
    const ctrlE = new Float64Array((ctrlN + 1) * (ctrlN + 1));
    const ctrlNort = new Float64Array((ctrlN + 1) * (ctrlN + 1));

    for (let cy = 0; cy <= ctrlN; cy++) {
      const fy = ty + cy / ctrlN;
      for (let cx = 0; cx <= ctrlN; cx++) {
        const fx = tx + cx / ctrlN;
        const [lng, lat] = tileToLngLat(fx, fy, z);
        const [e, n] = wgs84ToMetric(lng, lat, grid.epsg);
        const idx = cy * (ctrlN + 1) + cx;
        ctrlE[idx] = e;
        ctrlNort[idx] = n;
      }
    }

    const img = ctx.createImageData(size, size);
    const data = img.data;
    const step = size / ctrlN; // 16 px per sub-cell

    for (let py = 0; py < size; py++) {
      const gy = (py + 0.5) / step;
      const cy0 = Math.min(ctrlN - 1, Math.floor(gy));
      const cy1 = cy0 + 1;
      const uy = gy - cy0;

      for (let px = 0; px < size; px++) {
        const gx = (px + 0.5) / step;
        const cx0 = Math.min(ctrlN - 1, Math.floor(gx));
        const cx1 = cx0 + 1;
        const ux = gx - cx0;

        const i00 = cy0 * (ctrlN + 1) + cx0;
        const i10 = cy0 * (ctrlN + 1) + cx1;
        const i01 = cy1 * (ctrlN + 1) + cx0;
        const i11 = cy1 * (ctrlN + 1) + cx1;

        const e =
          (ctrlE[i00] * (1 - ux) + ctrlE[i10] * ux) * (1 - uy) +
          (ctrlE[i01] * (1 - ux) + ctrlE[i11] * ux) * uy;
        const n =
          (ctrlNort[i00] * (1 - ux) + ctrlNort[i10] * ux) * (1 - uy) +
          (ctrlNort[i01] * (1 - ux) + ctrlNort[i11] * ux) * uy;

        const h = sampleFeatheredRelativeDtm(grid, e, n);
        encodeTerrariumPixel(h, data, (py * size + px) * 4);
      }
    }

    ctx.putImageData(img, 0, 0);
    return { data: await canvasToPngBuffer(canvas) };
  });
}
