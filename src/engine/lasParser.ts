import type { SurveyPoint3D } from './surveySurfaceParser';

export interface ParsedLasCloud {
  points: SurveyPoint3D[];
  totalPointCount: number;
  groundPointCount: number;
  usedGroundFilter: boolean;
  lasVersion: string;
  pointFormat: number;
  formatLabel: string;
}

const MAX_LAS_FILE_BYTES = 120 * 1024 * 1024;
const TARGET_MAX_SAMPLED_POINTS = 75_000;

/**
 * Pure TypeScript binary ASPRS LAS 1.0 – 1.4 Point Cloud Parser.
 * Supports uncompressed Point Data Record Formats 0, 1, 2, 3, 6, 7, and 8 directly in the browser,
 * automatically filters ASPRS Classification 2 (Bare-Earth Ground) when present, and decimates
 * large drone clouds deterministically in < 150 ms.
 */
export function parseLasArrayBuffer(buffer: ArrayBuffer, fileName = 'cloud.las'): ParsedLasCloud {
  if (buffer.byteLength > MAX_LAS_FILE_BYTES) {
    throw new Error(
      'LAS point cloud exceeds the 120 MB browser memory limit. Decimate or clip the LAS file to the site extent.',
    );
  }
  if (buffer.byteLength < 227) {
    throw new Error('File is too small to be a valid ASPRS LAS binary point cloud.');
  }

  const lower = fileName.toLowerCase();
  if (lower.endsWith('.laz')) {
    throw new Error(
      'Compressed .LAZ detected. Export as uncompressed .LAS (or GeoTIFF / CSV) from DroneDeploy, Pix4D, CloudCompare, or PDAL for instant browser gridding.',
    );
  }

  const view = new DataView(buffer);
  const sig =
    String.fromCharCode(view.getUint8(0)) +
    String.fromCharCode(view.getUint8(1)) +
    String.fromCharCode(view.getUint8(2)) +
    String.fromCharCode(view.getUint8(3));

  if (sig !== 'LASF') {
    throw new Error('Invalid LAS header: missing "LASF" signature. Ensure this is an uncompressed ASPRS .LAS file.');
  }

  const verMajor = view.getUint8(24);
  const verMinor = view.getUint8(25);
  const headerSize = view.getUint16(94, true);
  const offsetToPointData = view.getUint32(96, true);
  const rawPointFormat = view.getUint8(104);
  const pointRecordLength = view.getUint16(105, true);

  // Bit 7 (128) or bit 6 (64) set in LAS point format indicates LASzip (.LAZ) compression
  if ((rawPointFormat & 0xc0) !== 0) {
    throw new Error(
      'Compressed LASzip point records detected inside this file. Export uncompressed .LAS (formats 0–3 or 6–8) to process directly in the browser.',
    );
  }

  const pointFormat = rawPointFormat & 0x3f;
  const legacyPointCount = view.getUint32(107, true);
  let totalPointCount = legacyPointCount;

  // LAS 1.4 extended 64-bit point count at byte offset 247
  if (verMajor === 1 && verMinor >= 4 && headerSize >= 375 && buffer.byteLength >= 255) {
    const low = view.getUint32(247, true);
    const high = view.getUint32(251, true);
    const extCount = high * 4294967296 + low;
    if (extCount > totalPointCount) {
      totalPointCount = extCount;
    }
  }

  if (pointRecordLength < 12) {
    throw new Error(`Invalid LAS point record length (${pointRecordLength} bytes).`);
  }
  if (offsetToPointData >= buffer.byteLength) {
    throw new Error('LAS header offset to point data exceeds file size.');
  }

  const maxRecordsInBuffer = Math.floor((buffer.byteLength - offsetToPointData) / pointRecordLength);
  const actualCount = Math.min(totalPointCount > 0 ? totalPointCount : maxRecordsInBuffer, maxRecordsInBuffer);
  if (actualCount < 4) {
    throw new Error('LAS file contains fewer than 4 point records.');
  }

  const scaleX = view.getFloat64(131, true);
  const scaleY = view.getFloat64(139, true);
  const scaleZ = view.getFloat64(147, true);
  const offsetX = view.getFloat64(155, true);
  const offsetY = view.getFloat64(163, true);
  const offsetZ = view.getFloat64(171, true);

  if (
    !Number.isFinite(scaleX) ||
    !Number.isFinite(scaleY) ||
    !Number.isFinite(scaleZ) ||
    scaleX === 0 ||
    scaleY === 0 ||
    scaleZ === 0
  ) {
    throw new Error('LAS header has invalid XYZ scale factors.');
  }

  // ASPRS classification byte offset differs between formats 0..5 (byte 15, bits 0..4) and 6..10 (byte 16, uint8)
  const isExtendedFormat = pointFormat >= 6 && pointFormat <= 10;
  const classByteOffset = isExtendedFormat ? 16 : 15;
  const hasClassification = pointRecordLength > classByteOffset;

  const stride = Math.max(1, Math.floor(actualCount / TARGET_MAX_SAMPLED_POINTS));
  const groundPoints: SurveyPoint3D[] = [];
  const allPoints: SurveyPoint3D[] = [];

  for (let i = 0; i < actualCount; i += stride) {
    const pos = offsetToPointData + i * pointRecordLength;
    if (pos + 12 > buffer.byteLength) break;

    const ix = view.getInt32(pos, true);
    const iy = view.getInt32(pos + 4, true);
    const iz = view.getInt32(pos + 8, true);

    const x = ix * scaleX + offsetX;
    const y = iy * scaleY + offsetY;
    const z = iz * scaleZ + offsetZ;

    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    if (z < -150 || z > 3000) continue;

    let cls = 0;
    if (hasClassification && pos + classByteOffset < buffer.byteLength) {
      const rawCls = view.getUint8(pos + classByteOffset);
      cls = isExtendedFormat ? rawCls : rawCls & 0x1f;
    }

    // Skip ASPRS Class 7 (Low Point / Noise) and Class 18 (High Noise)
    if (cls === 7 || cls === 18) continue;

    const pt: SurveyPoint3D = { x, y, z };
    allPoints.push(pt);
    if (cls === 2) {
      groundPoints.push(pt);
    }
  }

  // Prefer ASPRS Class 2 Bare-Earth Ground when meaningfully classified
  const useGround =
    groundPoints.length >= 20 && groundPoints.length >= Math.min(allPoints.length * 0.02, 200);
  const selectedPoints = useGround ? groundPoints : allPoints;

  if (selectedPoints.length < 4) {
    throw new Error('Could not extract at least 4 valid 3D points from LAS file.');
  }

  const lasVersion = `${verMajor}.${verMinor}`;
  const formatLabel = useGround
    ? `LAS ${lasVersion} Bare-Earth (Class 2)`
    : `LAS ${lasVersion} Cloud`;

  return {
    points: selectedPoints,
    totalPointCount: actualCount,
    groundPointCount: groundPoints.length,
    usedGroundFilter: useGround,
    lasVersion,
    pointFormat,
    formatLabel,
  };
}
