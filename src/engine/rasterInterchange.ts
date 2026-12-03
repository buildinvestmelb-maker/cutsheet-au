/**
 * Bidirectional Projected MGA2020 Raster Interchange, Int16 Quantization,
 * Sparse Grading Patch Serialization & Polygon Mask Hole-Fill Hardening.
 *
 * Pure browser-first TypeScript (< 25 ms, zero external runtime dependencies).
 * Adapted from MIT-licensed pure algorithms in `dengxiaoning/cesium_dev_kit`
 * (`terrainInterchange.ts` & `terrainGrid.ts`) and extended for rectangular
 * Australian GDA2020 / MGA2020 projected grids (`EPSG:7846`–`7856`) with
 * GDAL_NODATA masking.
 */
import type { CutSheetTerrainPatch, DemGridData, GradingSculptFeature } from '../types/terrain';

const TIFF_ASCII = 2;
const TIFF_SHORT = 3;
const TIFF_LONG = 4;
const TIFF_DOUBLE = 12;

export const RASTER_NODATA = -9999;

export interface ParsedAsciiGrid {
  width: number;
  height: number;
  xllcorner: number;
  yllcorner: number;
  cellSizeX: number;
  cellSizeY: number;
  nodata: number;
  /** Row-major North -> South elevations (NaN for nodata cells) */
  values: Float32Array;
  validCount: number;
}

export interface QuantizedGrid {
  scaleM: number;
  offsetM: number;
  minM: number;
  maxM: number;
  nodata: number;
  data: Int16Array;
}

/**
 * Encodes any rectangular MGA2020 projected `DemGridData` elevation or delta band
 * (`proposed`, `dtm`, or `cutfill`) into an uncompressed IEEE Float32 GeoTIFF (`.tif`)
 * ready for direct drop-in to QGIS, Civil 3D, 12d Model, or HEC-RAS.
 */
export function encodeProjectedGeoTiff(
  grid: DemGridData,
  values: Float32Array,
  options?: { maskToSite?: boolean },
): Uint8Array {
  const width = grid.width;
  const height = grid.height;
  const totalPx = width * height;
  if (values.length !== totalPx) {
    throw new Error(`GeoTIFF encode length mismatch: expected ${totalPx}, got ${values.length}.`);
  }

  const maskToSite = options?.maskToSite ?? true;
  const pixels = new Float32Array(totalPx);
  for (let i = 0; i < totalPx; i++) {
    const v = values[i];
    if ((maskToSite && grid.siteMask[i] !== 1) || !Number.isFinite(v)) {
      pixels[i] = RASTER_NODATA;
    } else {
      pixels[i] = v;
    }
  }

  const nodataAscii = `${RASTER_NODATA}\0`;
  const nodataBytes = nodataAscii.length;
  const nodataPadded = nodataBytes + (nodataBytes % 2);

  // 15 sorted IFD entries (TIFF spec requires ascending tag numbers)
  const ENTRY_COUNT = 15;
  const headerSize = 8;
  const ifdSize = 2 + ENTRY_COUNT * 12 + 4;
  const scaleBytes = 3 * 8; // ModelPixelScaleTag (33550): 3 doubles
  const tieBytes = 6 * 8; // ModelTiepointTag (33922): 6 doubles
  const geokeyBytes = 20 * 2; // GeoKeyDirectoryTag (34735): header + 4 keys = 20 shorts

  const ifdOffset = headerSize;
  const scaleOffset = ifdOffset + ifdSize;
  const tieOffset = scaleOffset + scaleBytes;
  const geokeyOffset = tieOffset + tieBytes;
  const nodataOffset = geokeyOffset + geokeyBytes;
  let pixelOffset = nodataOffset + nodataPadded;
  if (pixelOffset % 4 !== 0) pixelOffset += 4 - (pixelOffset % 4);

  const pixelBytes = totalPx * 4;
  const totalBytes = pixelOffset + pixelBytes;

  const buffer = new ArrayBuffer(totalBytes);
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  // Little-endian TIFF header ('II', magic 42, first IFD offset)
  view.setUint8(0, 0x49);
  view.setUint8(1, 0x49);
  view.setUint16(2, 42, true);
  view.setUint32(4, ifdOffset, true);

  let p = ifdOffset;
  view.setUint16(p, ENTRY_COUNT, true);
  p += 2;

  const writeEntry = (tag: number, type: number, count: number, value: number) => {
    view.setUint16(p, tag, true);
    view.setUint16(p + 2, type, true);
    view.setUint32(p + 4, count, true);
    const unitSize = type === TIFF_ASCII ? 1 : type === TIFF_SHORT ? 2 : type === TIFF_LONG ? 4 : 8;
    if (unitSize * count <= 4) {
      if (type === TIFF_SHORT) view.setUint16(p + 8, value, true);
      else view.setUint32(p + 8, value, true);
    } else {
      view.setUint32(p + 8, value, true);
    }
    p += 12;
  };

  writeEntry(256, TIFF_LONG, 1, width); // ImageWidth
  writeEntry(257, TIFF_LONG, 1, height); // ImageLength
  writeEntry(258, TIFF_SHORT, 1, 32); // BitsPerSample
  writeEntry(259, TIFF_SHORT, 1, 1); // Compression = None
  writeEntry(262, TIFF_SHORT, 1, 1); // PhotometricInterpretation = BlackIsZero
  writeEntry(273, TIFF_LONG, 1, pixelOffset); // StripOffsets
  writeEntry(277, TIFF_SHORT, 1, 1); // SamplesPerPixel
  writeEntry(278, TIFF_LONG, 1, height); // RowsPerStrip
  writeEntry(279, TIFF_LONG, 1, pixelBytes); // StripByteCounts
  writeEntry(284, TIFF_SHORT, 1, 1); // PlanarConfiguration = Chunky
  writeEntry(339, TIFF_SHORT, 1, 3); // SampleFormat = IEEE Float
  writeEntry(33550, TIFF_DOUBLE, 3, scaleOffset); // ModelPixelScaleTag
  writeEntry(33922, TIFF_DOUBLE, 6, tieOffset); // ModelTiepointTag
  writeEntry(34735, TIFF_SHORT, 20, geokeyOffset); // GeoKeyDirectoryTag
  writeEntry(42113, TIFF_ASCII, nodataBytes, nodataOffset); // GDAL_NODATA
  view.setUint32(p, 0, true); // Next IFD = 0

  // ModelPixelScaleTag (cellSizeX, cellSizeY, 0) in metres
  view.setFloat64(scaleOffset, grid.cellSizeX, true);
  view.setFloat64(scaleOffset + 8, grid.cellSizeY, true);
  view.setFloat64(scaleOffset + 16, 0, true);

  // ModelTiepointTag (top-left pixel corner at originX, originY)
  view.setFloat64(tieOffset, 0, true);
  view.setFloat64(tieOffset + 8, 0, true);
  view.setFloat64(tieOffset + 16, 0, true);
  view.setFloat64(tieOffset + 24, grid.originX, true);
  view.setFloat64(tieOffset + 32, grid.originY, true);
  view.setFloat64(tieOffset + 40, 0, true);

  // GeoKeyDirectoryTag: Projected GDA2020/MGA2020 CRS (EPSG:7846-7856 etc.) in metres
  const epsgCode = Number.isFinite(grid.epsg) && grid.epsg > 1000 ? Math.round(grid.epsg) : 7855;
  const geoKeys = [
    1, 1, 0, 4, // KeyDirectoryVersion=1, KeyRevision=1, MinorRevision=0, NumberOfKeys=4
    1024, 0, 1, 1, // GTModelTypeGeoKey = 1 (ModelTypeProjected)
    1025, 0, 1, 1, // GTRasterTypeGeoKey = 1 (RasterPixelIsArea)
    3072, 0, 1, epsgCode, // ProjectedCSTypeGeoKey = MGA2020 EPSG
    3076, 0, 1, 9001, // ProjLinearUnitsGeoKey = Linear_Meter
  ];
  for (let i = 0; i < geoKeys.length; i++) {
    view.setUint16(geokeyOffset + i * 2, geoKeys[i], true);
  }

  // GDAL_NODATA ASCII string
  for (let i = 0; i < nodataAscii.length; i++) {
    bytes[nodataOffset + i] = nodataAscii.charCodeAt(i);
  }

  // Write IEEE Float32 pixels (North -> South row-major, matching DemGridData)
  for (let i = 0; i < totalPx; i++) {
    view.setFloat32(pixelOffset + i * 4, pixels[i], true);
  }

  return bytes;
}

/**
 * Exports any `DemGridData` band as an ESRI ASCII Grid (`.asc`) compatible with
 * QGIS, ArcGIS, TUFLOW, HEC-RAS, and Australian ELVIS workflows.
 */
export function exportGridToAsciiGrid(
  grid: DemGridData,
  values: Float32Array,
  options?: { precision?: number; maskToSite?: boolean },
): string {
  const precision = Math.max(0, Math.min(6, options?.precision ?? 3));
  const maskToSite = options?.maskToSite ?? true;
  const { width, height, originX, originY, cellSizeX, cellSizeY } = grid;
  const yllcorner = originY - height * cellSizeY;
  const squareCells = Math.abs(cellSizeX - cellSizeY) < 1e-4;

  const lines: string[] = [
    `ncols         ${width}`,
    `nrows         ${height}`,
    `xllcorner     ${originX.toFixed(3)}`,
    `yllcorner     ${yllcorner.toFixed(3)}`,
  ];
  if (squareCells) {
    lines.push(`cellsize      ${cellSizeX.toFixed(4)}`);
  } else {
    lines.push(`dx            ${cellSizeX.toFixed(4)}`);
    lines.push(`dy            ${cellSizeY.toFixed(4)}`);
  }
  lines.push(`NODATA_value  ${RASTER_NODATA}`);

  for (let r = 0; r < height; r++) {
    const rowVals: string[] = new Array(width);
    const rowOff = r * width;
    for (let c = 0; c < width; c++) {
      const idx = rowOff + c;
      const v = values[idx];
      if ((maskToSite && grid.siteMask[idx] !== 1) || !Number.isFinite(v)) {
        rowVals[c] = String(RASTER_NODATA);
      } else {
        rowVals[c] = v.toFixed(precision);
      }
    }
    lines.push(rowVals.join(' '));
  }

  return lines.join('\n');
}

/**
 * Parses an ESRI ASCII Grid (`.asc`) DEM file (rectangular or square, supporting
 * both `xllcorner`/`yllcorner` and `xllcenter`/`yllcenter`, plus `cellsize` or `dx`/`dy`).
 */
export function parseAsciiGridText(text: string): ParsedAsciiGrid {
  if (typeof text !== 'string' || !text.trim()) {
    throw new Error('ASCII Grid (.asc) file is empty.');
  }

  const lines = text.split(/\r?\n/);
  const headers = new Map<string, number>();
  let dataStartLine = 0;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    const match = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)\s+([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)$/);
    if (match) {
      headers.set(match[1].toLowerCase(), Number(match[2]));
      dataStartLine = i + 1;
    } else {
      dataStartLine = i;
      break;
    }
  }

  const width = Math.round(headers.get('ncols') ?? NaN);
  const height = Math.round(headers.get('nrows') ?? NaN);
  const cellSize = headers.get('cellsize');
  const cellSizeX = headers.get('dx') ?? cellSize ?? NaN;
  const cellSizeY = headers.get('dy') ?? cellSize ?? NaN;
  const nodata = headers.get('nodata_value') ?? RASTER_NODATA;

  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 2 || height < 2) {
    throw new Error('Invalid ESRI ASCII Grid header: missing valid ncols/nrows.');
  }
  if (width * height > 2_500_000) {
    throw new Error(
      `ASCII Grid (${width}×${height}) exceeds 2.5M cell browser limit. Crop to site boundary first.`,
    );
  }
  if (!Number.isFinite(cellSizeX) || !Number.isFinite(cellSizeY) || cellSizeX <= 0 || cellSizeY <= 0) {
    throw new Error('Invalid ESRI ASCII Grid header: missing positive cellsize (or dx/dy).');
  }

  let xllcorner = headers.get('xllcorner');
  if (xllcorner === undefined) {
    const xllcenter = headers.get('xllcenter');
    if (xllcenter !== undefined) xllcorner = xllcenter - cellSizeX * 0.5;
  }
  let yllcorner = headers.get('yllcorner');
  if (yllcorner === undefined) {
    const yllcenter = headers.get('yllcenter');
    if (yllcenter !== undefined) yllcorner = yllcenter - cellSizeY * 0.5;
  }
  if (xllcorner === undefined || yllcorner === undefined || !Number.isFinite(xllcorner) || !Number.isFinite(yllcorner)) {
    throw new Error('Invalid ESRI ASCII Grid header: missing xllcorner/yllcorner (or xllcenter/yllcenter).');
  }

  const totalCells = width * height;
  const values = new Float32Array(totalCells);
  values.fill(Number.NaN);

  let cursor = 0;
  let validCount = 0;
  for (let li = dataStartLine; li < lines.length && cursor < totalCells; li++) {
    const trimmed = lines[li].trim();
    if (!trimmed) continue;
    const tokens = trimmed.split(/\s+/);
    for (let t = 0; t < tokens.length && cursor < totalCells; t++) {
      const v = Number(tokens[t]);
      if (Number.isFinite(v) && Math.abs(v - nodata) > 1e-4) {
        values[cursor] = v;
        validCount++;
      }
      cursor++;
    }
  }

  if (cursor < totalCells || validCount < 4) {
    throw new Error(
      `ASCII Grid data incomplete (${cursor}/${totalCells} cells read, ${validCount} valid elevations).`,
    );
  }

  return {
    width,
    height,
    xllcorner,
    yllcorner,
    cellSizeX,
    cellSizeY,
    nodata,
    values,
    validCount,
  };
}

/**
 * Exports true metric MGA2020 `Easting Northing RL` (`.xyz`) spot grid for Civil 3D / 12d / Trimble.
 */
export function exportGridToXyz(
  grid: DemGridData,
  values: Float32Array,
  options?: { precision?: number; maskToSite?: boolean },
): string {
  const precision = Math.max(0, Math.min(4, options?.precision ?? 3));
  const maskToSite = options?.maskToSite ?? true;
  const lines: string[] = [];
  for (let r = 0; r < grid.height; r++) {
    const ny = grid.originY - (r + 0.5) * grid.cellSizeY;
    const rowOff = r * grid.width;
    for (let c = 0; c < grid.width; c++) {
      const idx = rowOff + c;
      if (maskToSite && grid.siteMask[idx] !== 1) continue;
      const v = values[idx];
      if (!Number.isFinite(v)) continue;
      const ex = grid.originX + (c + 0.5) * grid.cellSizeX;
      lines.push(`${ex.toFixed(3)} ${ny.toFixed(3)} ${v.toFixed(precision)}`);
    }
  }
  return lines.join('\n');
}

/**
 * Quantizes a Float32 elevation grid into Int16 (2 bytes/cell, sub-mm resolution on typical sites).
 */
export function quantizeElevationGrid(values: Float32Array): QuantizedGrid {
  const nodata = -32768;
  let minM = Infinity;
  let maxM = -Infinity;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!Number.isFinite(v)) continue;
    if (v < minM) minM = v;
    if (v > maxM) maxM = v;
  }
  if (!Number.isFinite(minM)) {
    minM = 0;
    maxM = 1;
  } else if (maxM - minM < 1e-6) {
    maxM = minM + 1;
  }

  const offsetM = (minM + maxM) * 0.5;
  const scaleM = (maxM - minM) / 65534;
  const data = new Int16Array(values.length);
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!Number.isFinite(v)) {
      data[i] = nodata;
    } else {
      const q = Math.round((v - offsetM) / scaleM);
      data[i] = q < -32767 ? -32767 : q > 32767 ? 32767 : q;
    }
  }

  return { scaleM, offsetM, minM, maxM, nodata, data };
}

/**
 * Restores a Float32 elevation grid from an Int16 quantized grid.
 */
export function dequantizeElevationGrid(quantized: QuantizedGrid): Float32Array {
  const out = new Float32Array(quantized.data.length);
  for (let i = 0; i < quantized.data.length; i++) {
    const q = quantized.data[i];
    out[i] = q === quantized.nodata ? Number.NaN : q * quantized.scaleM + quantized.offsetM;
  }
  return out;
}

/**
 * Computes a compact JSON-serializable sparse grading delta patch (`CutSheetTerrainPatch`)
 * storing only cells where `|proposed - baseline| > toleranceM` using Int16 quantization.
 */
export function diffGradingPatch(options: {
  grid: DemGridData;
  proposedGrid: Float32Array;
  siteName: string;
  gradingFeatures: GradingSculptFeature[];
  toleranceM?: number;
}): CutSheetTerrainPatch {
  const { grid, proposedGrid, siteName, gradingFeatures, toleranceM = 0.01 } = options;
  const n = grid.width * grid.height;
  const quantized = quantizeElevationGrid(proposedGrid);

  const indices: number[] = [];
  const qValues: number[] = [];
  for (let i = 0; i < n; i++) {
    if (grid.siteMask[i] !== 1) continue;
    const baseZ = grid.dtm[i];
    const propZ = proposedGrid[i];
    if (!Number.isFinite(baseZ) || !Number.isFinite(propZ)) continue;
    if (Math.abs(propZ - baseZ) > toleranceM) {
      indices.push(i);
      qValues.push(quantized.data[i]);
    }
  }

  return {
    kind: 'cutsheet-au:terrain-patch',
    version: 1,
    siteName,
    epsg: grid.epsg,
    verticalDatum: grid.verticalDatum ?? 'EGM96',
    width: grid.width,
    height: grid.height,
    originX: grid.originX,
    originY: grid.originY,
    cellSizeX: grid.cellSizeX,
    cellSizeY: grid.cellSizeY,
    scaleM: quantized.scaleM,
    offsetM: quantized.offsetM,
    indices,
    qValues,
    gradingFeatures,
  };
}

/**
 * Validates and applies a `CutSheetTerrainPatch` onto a baseline `DemGridData`,
 * returning the reconstructed Float32 proposed elevation grid.
 */
export function applyGradingPatch(grid: DemGridData, patch: CutSheetTerrainPatch): Float32Array {
  if (!patch || patch.kind !== 'cutsheet-au:terrain-patch' || patch.version !== 1) {
    throw new Error('Invalid CutSheet terrain patch file.');
  }
  if (patch.width !== grid.width || patch.height !== grid.height) {
    throw new Error(
      `Terrain patch dimensions (${patch.width}×${patch.height}) do not match active site grid (${grid.width}×${grid.height}).`,
    );
  }
  if (patch.epsg !== grid.epsg) {
    throw new Error(
      `Terrain patch CRS (EPSG:${patch.epsg}) does not match active site CRS (EPSG:${grid.epsg}).`,
    );
  }
  const tolM = Math.max(2, grid.cellSizeX * 2);
  if (
    Math.abs(patch.originX - grid.originX) > tolM ||
    Math.abs(patch.originY - grid.originY) > tolM
  ) {
    throw new Error('Terrain patch geographic origin does not match active site extent.');
  }
  if (!Number.isFinite(patch.scaleM) || !Number.isFinite(patch.offsetM)) {
    throw new Error('Terrain patch quantization metadata is corrupted.');
  }

  const out = new Float32Array(grid.dtm);
  const count = Math.min(patch.indices.length, patch.qValues.length);
  for (let k = 0; k < count; k++) {
    const idx = patch.indices[k];
    if (idx < 0 || idx >= out.length) continue;
    const q = patch.qValues[k];
    if (!Number.isFinite(q) || q === -32768) continue;
    out[idx] = q * patch.scaleM + patch.offsetM;
  }
  return out;
}

/**
 * BFS boundary flood-fill that repairs enclosed interior holes inside `siteMask`
 * caused by self-intersecting / bowtie hand-drawn polygons (ray-cast even-odd artifact).
 * Mutates `siteMask` in-place and returns the count of newly filled pixels.
 */
export function fillEnclosedSiteMaskHoles(
  siteMask: Uint8Array,
  width: number,
  height: number,
): number {
  const total = width * height;
  if (width < 3 || height < 3 || siteMask.length !== total) return 0;

  const outside = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const push = (idx: number) => {
    if (siteMask[idx] === 1 || outside[idx] === 1) return;
    outside[idx] = 1;
    queue[tail++] = idx;
  };

  for (let c = 0; c < width; c++) {
    push(c);
    push((height - 1) * width + c);
  }
  for (let r = 0; r < height; r++) {
    push(r * width);
    push(r * width + (width - 1));
  }

  while (head < tail) {
    const idx = queue[head++];
    const r = (idx / width) | 0;
    const c = idx - r * width;
    if (r > 0) push(idx - width);
    if (r < height - 1) push(idx + width);
    if (c > 0) push(idx - 1);
    if (c < width - 1) push(idx + 1);
  }

  let filledCount = 0;
  for (let i = 0; i < total; i++) {
    if (siteMask[i] === 0 && outside[i] === 0) {
      siteMask[i] = 1;
      filledCount++;
    }
  }
  return filledCount;
}

function triggerBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function sanitizeSlug(name: string): string {
  return (name || 'cutsheet-site')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48) || 'cutsheet-site';
}

export function downloadProjectedGeoTiff(options: {
  grid: DemGridData;
  values: Float32Array;
  siteName: string;
  bandLabel: 'proposed' | 'cutfill' | 'dtm';
}): void {
  const bytes = encodeProjectedGeoTiff(options.grid, options.values, { maskToSite: true });
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: 'image/tiff' });
  const slug = sanitizeSlug(options.siteName);
  triggerBlobDownload(blob, `${slug}_${options.bandLabel}_epsg${options.grid.epsg}.tif`);
}

export function downloadAsciiGrid(options: {
  grid: DemGridData;
  values: Float32Array;
  siteName: string;
  bandLabel: 'proposed' | 'cutfill' | 'dtm';
}): void {
  const text = exportGridToAsciiGrid(options.grid, options.values, { precision: 3, maskToSite: true });
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const slug = sanitizeSlug(options.siteName);
  triggerBlobDownload(blob, `${slug}_${options.bandLabel}_epsg${options.grid.epsg}.asc`);
}

export function downloadMetricXyz(options: {
  grid: DemGridData;
  values: Float32Array;
  siteName: string;
  bandLabel: 'proposed' | 'dtm';
}): void {
  const text = exportGridToXyz(options.grid, options.values, { precision: 3, maskToSite: true });
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const slug = sanitizeSlug(options.siteName);
  triggerBlobDownload(blob, `${slug}_${options.bandLabel}_epsg${options.grid.epsg}.xyz`);
}

export function downloadGradingPatchJson(patch: CutSheetTerrainPatch): void {
  const json = JSON.stringify(patch);
  const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
  const slug = sanitizeSlug(patch.siteName);
  triggerBlobDownload(blob, `${slug}_grading.cutsheet.json`);
}
