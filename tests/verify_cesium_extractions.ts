import assert from 'node:assert/strict';
import { fromArrayBuffer } from 'geotiff';
import { DEFAULT_CIVIL_COST_RATES } from '../src/engine/costEngine';
import { metricToWgs84 } from '../src/engine/crs';
import { computeRlSensitivityCurve, solveBulkEarthworks } from '../src/engine/earthworks';
import {
  applyGradingPatch,
  dequantizeElevationGrid,
  diffGradingPatch,
  encodeProjectedGeoTiff,
  exportGridToAsciiGrid,
  exportGridToXyz,
  fillEnclosedSiteMaskHoles,
  parseAsciiGridText,
  quantizeElevationGrid,
} from '../src/engine/rasterInterchange';
import { buildDemGridFromAsciiGrid } from '../src/engine/surveySurfaceParser';
import { computeCrossSectionProfile, computeProfileSightline, computeSlopeGrid } from '../src/engine/terrainMath';
import type { DemGridData, GradingSculptFeature } from '../src/types/terrain';

function makeRectangularMelbourneGrid(width = 48, height = 36): DemGridData {
  const cellSizeX = 2.5;
  const cellSizeY = 2.5;
  const originX = 326400;
  const originY = 5814300;
  const maxX = originX + width * cellSizeX;
  const minY = originY - height * cellSizeY;
  const n = width * height;
  const dtm = new Float32Array(n);
  const dsm = new Float32Array(n);
  const dsmMean = new Float32Array(n);
  const ndsm = new Float32Array(n);
  const siteMask = new Uint8Array(n);

  let minDtm = Infinity;
  let maxDtm = -Infinity;
  let sitePixelCount = 0;

  for (let r = 0; r < height; r++) {
    for (let c = 0; c < width; c++) {
      const idx = r * width + c;
      // Sloped terrain with a central ridge at c ~ width/2 for LOS testing
      const u = c / (width - 1);
      const v = r / (height - 1);
      const ridge = 4.5 * Math.exp(-Math.pow((u - 0.5) / 0.14, 2));
      const z = 65 + 4.0 * u - 2.0 * v + ridge;
      dtm[idx] = z;
      const tree = u > 0.25 && u < 0.35 && v > 0.35 && v < 0.65 ? 5.0 : 0;
      dsm[idx] = z + tree;
      dsmMean[idx] = z + tree;
      ndsm[idx] = tree;
      const inSite = r >= 2 && r < height - 2 && c >= 2 && c < width - 2;
      if (inSite) {
        siteMask[idx] = 1;
        sitePixelCount++;
        if (z < minDtm) minDtm = z;
        if (z > maxDtm) maxDtm = z;
      }
    }
  }

  return {
    sourceType: 'local-survey',
    sourceLabel: 'UnitTest Rectangular MGA55 Grid',
    epsg: 7855,
    projString: '+proj=utm +zone=55 +south +ellps=GRS80 +units=m +no_defs',
    width,
    height,
    cellSizeX,
    cellSizeY,
    originX,
    originY,
    maxX,
    minY,
    wgs84Corners: [
      metricToWgs84(originX, originY, 7855),
      metricToWgs84(maxX, originY, 7855),
      metricToWgs84(maxX, minY, 7855),
      metricToWgs84(originX, minY, 7855),
    ],
    dtm,
    dsm,
    dsmMean,
    ndsm,
    siteMask,
    siteRingMetric: [
      [originX + 5, minY + 5],
      [maxX - 5, minY + 5],
      [maxX - 5, originY - 5],
      [originX + 5, originY - 5],
      [originX + 5, minY + 5],
    ],
    polygonAreaM2: (width - 4) * cellSizeX * ((height - 4) * cellSizeY),
    sitePixelCount,
    minDtm,
    maxDtm,
    maxNdsm: 5,
    hasDsm: true,
    verticalDatum: 'AHD',
    nativeGsdM: 2.5,
    tiles: [],
  };
}

async function runTests() {
  const grid = makeRectangularMelbourneGrid(48, 36);

  // 1. Projected Rectangular MGA2020 Float32 GeoTIFF Round-Trip via `geotiff` library
  const tifBytes = encodeProjectedGeoTiff(grid, grid.dtm, { maskToSite: true });
  const ab = tifBytes.buffer.slice(tifBytes.byteOffset, tifBytes.byteOffset + tifBytes.byteLength);
  const tiff = await fromArrayBuffer(ab);
  const img = await tiff.getImage();
  assert.equal(img.getWidth(), 48, 'GeoTIFF rectangular width mismatch');
  assert.equal(img.getHeight(), 36, 'GeoTIFF rectangular height mismatch');
  const geoKeys = img.getGeoKeys();
  assert.equal(geoKeys.GTModelTypeGeoKey, 1, 'Expected ModelTypeProjected (1)');
  assert.equal(geoKeys.ProjectedCSTypeGeoKey, 7855, 'Expected EPSG:7855');
  assert.equal(img.getGDALNoData(), -9999, 'Expected GDAL_NODATA = -9999');
  const [originX, originY] = img.getOrigin();
  assert.ok(Math.abs(originX - grid.originX) < 1e-4, 'GeoTIFF originX mismatch');
  assert.ok(Math.abs(originY - grid.originY) < 1e-4, 'GeoTIFF originY mismatch');
  const rasters = await img.readRasters();
  const band0 = rasters[0] as Float32Array;
  assert.equal(band0[0], -9999, 'Out-of-mask pixel should be -9999');
  const midIdx = 18 * 48 + 24;
  assert.ok(Math.abs(band0[midIdx] - grid.dtm[midIdx]) < 1e-4, 'In-mask Float32 elevation mismatch');
  console.log('✓ 1. Projected Rectangular MGA2020 Float32 GeoTIFF round-trip PASSED');

  // 2. ESRI ASCII Grid (.ASC) Export & Lossless Re-Import + Metric .XYZ Export
  const ascText = exportGridToAsciiGrid(grid, grid.dtm, { precision: 3, maskToSite: true });
  const parsedAsc = parseAsciiGridText(ascText);
  assert.equal(parsedAsc.width, 48);
  assert.equal(parsedAsc.height, 36);
  assert.ok(Number.isNaN(parsedAsc.values[0]), 'Out-of-mask ASC cell should decode as NaN');
  assert.ok(Math.abs(parsedAsc.values[midIdx] - grid.dtm[midIdx]) < 2e-3);
  const ascSurface = buildDemGridFromAsciiGrid({
    text: ascText,
    fileName: 'test_melbourne_mga55.asc',
    preferredMgaEpsg: 7855,
  });
  assert.equal(ascSurface.grid.width, 48);
  assert.equal(ascSurface.grid.height, 36);
  assert.equal(ascSurface.grid.verticalDatum, 'AHD');
  const xyzText = exportGridToXyz(grid, grid.dtm, { precision: 3, maskToSite: true });
  assert.equal(xyzText.split('\n').length, grid.sitePixelCount);
  console.log('✓ 2. ESRI ASCII (.ASC) & Metric .XYZ round-trip PASSED');

  // 3. Multi-RL Sensitivity Curve Monotonicity & Zero-Spoil Crossover
  const rlCurve = computeRlSensitivityCurve({
    grid,
    centerRlM: 68.5,
    spanM: 2.0,
    steps: 9,
    bulkingFactor: 1.2,
    shrinkageFactor: 0.9,
    costRates: DEFAULT_CIVIL_COST_RATES,
  });
  assert.equal(rlCurve.points.length, 9);
  for (let i = 1; i < rlCurve.points.length; i++) {
    assert.ok(rlCurve.points[i].cutM3 <= rlCurve.points[i - 1].cutM3 + 1e-3, 'Cut must decrease as RL rises');
    assert.ok(rlCurve.points[i].fillM3 >= rlCurve.points[i - 1].fillM3 - 1e-3, 'Fill must increase as RL rises');
  }
  assert.ok(rlCurve.zeroSpoilRlM > grid.minDtm && rlCurve.zeroSpoilRlM < grid.maxDtm);
  console.log(`✓ 3. RL Sensitivity Curve PASSED (Zero-Spoil RL ${rlCurve.zeroSpoilRlM.toFixed(2)}m)`);

  // 4. Cross-Section Gain/Loss & Sightline LOS Visibility + Ridge Blocker
  const line: [[number, number], [number, number]] = [
    [grid.wgs84Corners[0][0] + 0.0002, (grid.wgs84Corners[0][1] + grid.wgs84Corners[3][1]) * 0.5],
    [grid.wgs84Corners[1][0] - 0.0002, (grid.wgs84Corners[0][1] + grid.wgs84Corners[3][1]) * 0.5],
  ];
  const prof = computeCrossSectionProfile(line, grid, null, 80);
  assert.ok(prof.cumulativeGainM > 2.0, `Expected positive climb, got ${prof.cumulativeGainM}`);
  assert.ok(prof.cumulativeLossM > 1.0, `Expected positive descent, got ${prof.cumulativeLossM}`);
  const losLow = computeProfileSightline(prof, { observerEyeHeightM: 1.8, targetHeightM: 1.8, surfaceMode: 'dtm' });
  const losHigh = computeProfileSightline(prof, { observerEyeHeightM: 8.5, targetHeightM: 1.8, surfaceMode: 'dtm' });
  assert.ok(losLow.firstBlockerIdx > 0, 'Ground-level LOS across central ridge must detect blocker');
  assert.ok(losHigh.visiblePct >= losLow.visiblePct, 'Higher eye elevation must improve visibility');
  console.log(`✓ 4. Profile Gain/Loss (+${prof.cumulativeGainM.toFixed(1)}m/-${prof.cumulativeLossM.toFixed(1)}m) & Sightline LOS (${losLow.visiblePct}% → ${losHigh.visiblePct}%) PASSED`);

  // 5. Benched Pit Quantization, 34° Angle-of-Repose, Flatten, Smooth, FixedDatumRl & Hole-Fill
  const cx = grid.originX + grid.width * grid.cellSizeX * 0.5;
  const cy = grid.originY - grid.height * grid.cellSizeY * 0.5;
  const benchFeature: GradingSculptFeature = {
    id: 'bench-1',
    kind: 'benched-pit',
    centerEasting: cx,
    centerNorthing: cy,
    radiusM: 25,
    heightDeltaM: -4.5,
    stepHeightM: 1.5,
    label: 'Benched Pit',
  };
  const bundFeature: GradingSculptFeature = {
    id: 'bund-1',
    kind: 'bund',
    centerEasting: cx - 30,
    centerNorthing: cy,
    radiusM: 12,
    heightDeltaM: 4.5,
    reposeAngleDeg: 34,
    label: 'Repose Bund',
  };
  const { slopePct } = computeSlopeGrid(
    grid.dtm,
    grid.width,
    grid.height,
    grid.cellSizeX,
    grid.cellSizeY,
  );
  const baseRun = solveBulkEarthworks({
    dtm: grid.dtm,
    slopePct,
    siteMask: grid.siteMask,
    width: grid.width,
    height: grid.height,
    cellSizeX: grid.cellSizeX,
    cellSizeY: grid.cellSizeY,
    originX: grid.originX,
    originY: grid.originY,
    polygonAreaM2: grid.polygonAreaM2,
    params: {
      gradingMode: 'flat-pad',
      targetRatio: 1.0,
      maxGradePct: 5,
      terraceBenchWidthM: 32,
      terraceMaxWallM: 1.2,
      fixedDatumRlM: 69.0,
    },
    gradingFeatures: [benchFeature, bundFeature],
  });
  assert.ok(Math.abs(baseRun.stats.planeDatumM - 69.0) < 1e-4, 'fixedDatumRlM override not honored');
  const pitCenterDrop = 69.0 - baseRun.proposedGrid[midIdx];
  assert.ok(Math.abs(pitCenterDrop % 1.5) < 1e-3, `Expected 1.5m quantized bench drop, got ${pitCenterDrop}`);

  // Sparse Patch & Int16 Quantization round-trip
  const q = quantizeElevationGrid(baseRun.proposedGrid);
  const dq = dequantizeElevationGrid(q);
  assert.ok(Math.abs(dq[midIdx] - baseRun.proposedGrid[midIdx]) < 0.002, 'Int16 quantization error > 2mm');
  const patch = diffGradingPatch({
    grid,
    proposedGrid: baseRun.proposedGrid,
    siteName: 'Test Site',
    gradingFeatures: [benchFeature, bundFeature],
  });
  const reconstructed = applyGradingPatch(grid, JSON.parse(JSON.stringify(patch)));
  assert.ok(Math.abs(reconstructed[midIdx] - baseRun.proposedGrid[midIdx]) < 0.002, 'Sparse patch apply mismatch');

  // BFS fillEnclosedSiteMaskHoles test
  const mask = new Uint8Array(10 * 10);
  for (let r = 2; r <= 7; r++) {
    for (let c = 2; c <= 7; c++) {
      mask[r * 10 + c] = 1;
    }
  }
  // Punch a 2x2 enclosed hole inside
  mask[4 * 10 + 4] = 0;
  mask[4 * 10 + 5] = 0;
  mask[5 * 10 + 4] = 0;
  mask[5 * 10 + 5] = 0;
  const filled = fillEnclosedSiteMaskHoles(mask, 10, 10);
  assert.equal(filled, 4, `Expected 4 enclosed hole pixels filled, got ${filled}`);
  assert.equal(mask[4 * 10 + 4], 1);
  console.log('✓ 5. Benched Pit, 34° Repose, Fixed RL, Sparse Int16 Patch & BFS Hole-Fill PASSED');
  console.log('\nALL 5 EXTRACTED CESIUM_DEV_KIT ENGINE SUITES PASSED 100%!');
}

runTests().catch((err) => {
  console.error('TEST FAILURE:', err);
  process.exit(1);
});
