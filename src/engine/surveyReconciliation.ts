import { ensureEpsgRegistered, metricToWgs84, wgs84ToMetric } from './crs';
import type { DemGridData, ProgressReconciliationResult } from '../types/terrain';

function sampleGridBilinear(grid: DemGridData, easting: number, northing: number): number {
  const fx = (easting - grid.originX) / grid.cellSizeX - 0.5;
  const fy = (grid.originY - northing) / grid.cellSizeY - 0.5;
  if (fx < -0.5 || fy < -0.5 || fx > grid.width - 0.5 || fy > grid.height - 0.5) {
    return Number.NaN;
  }
  const c0 = Math.max(0, Math.min(grid.width - 1, Math.floor(fx)));
  const r0 = Math.max(0, Math.min(grid.height - 1, Math.floor(fy)));
  const c1 = Math.min(grid.width - 1, c0 + 1);
  const r1 = Math.min(grid.height - 1, r0 + 1);
  const tx = Math.max(0, Math.min(1, fx - c0));
  const ty = Math.max(0, Math.min(1, fy - r0));

  const z00 = grid.dtm[r0 * grid.width + c0];
  const z10 = grid.dtm[r0 * grid.width + c1];
  const z01 = grid.dtm[r1 * grid.width + c0];
  const z11 = grid.dtm[r1 * grid.width + c1];

  if (
    Number.isFinite(z00) &&
    Number.isFinite(z10) &&
    Number.isFinite(z01) &&
    Number.isFinite(z11)
  ) {
    return (z00 * (1 - tx) + z10 * tx) * (1 - ty) + (z01 * (1 - tx) + z11 * tx) * ty;
  }
  if (Number.isFinite(z00)) return z00;
  return Number.NaN;
}

/**
 * Renders a crisp 2D Progress Diff Heatmap PNG data URL:
 * - Crimson/Orange: Excavated to date (Survey B lower than Baseline A)
 * - Gold/Amber: Stockpile mound sitting above both Baseline A and Design Grade
 * - Cyan/Blue: Placed engineered fill to date
 */
function renderProgressDiffHeatmap(
  baselineGrid: DemGridData,
  proposedGrid: Float32Array | null,
  surveyBGrid: Float32Array,
): string {
  if (typeof document === 'undefined') return '';
  const { width, height, dtm, siteMask } = baselineGrid;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  const img = ctx.createImageData(width, height);
  const data = img.data;

  for (let i = 0; i < width * height; i++) {
    const o = i * 4;
    if (siteMask[i] !== 1) {
      data[o + 3] = 0;
      continue;
    }
    const baseZ = dtm[i];
    const bZ = surveyBGrid[i];
    if (!Number.isFinite(baseZ) || !Number.isFinite(bZ)) {
      data[o + 3] = 0;
      continue;
    }

    const diff = baseZ - bZ; // >0 = excavated cut, <0 = raised fill/stockpile
    const propZ = proposedGrid && Number.isFinite(proposedGrid[i]) ? proposedGrid[i] : baseZ;
    const aboveBoth = bZ - Math.max(baseZ, propZ);

    if (aboveBoth >= 0.3) {
      // Gold stockpile highlight
      const t = Math.min(1, aboveBoth / 3.0);
      data[o] = 250;
      data[o + 1] = Math.round(180 + 45 * (1 - t));
      data[o + 2] = 20;
      data[o + 3] = Math.round(150 + 85 * t);
    } else if (diff >= 0.1) {
      // Excavated cut to date (coral -> crimson)
      const t = Math.min(1, diff / 3.0);
      data[o] = Math.round(239);
      data[o + 1] = Math.round(115 - 65 * t);
      data[o + 2] = Math.round(70 - 25 * t);
      data[o + 3] = Math.round(125 + 95 * t);
    } else if (diff <= -0.1) {
      // Filled to date (sky -> deep cyan-blue)
      const t = Math.min(1, Math.abs(diff) / 3.0);
      data[o] = Math.round(56 - 20 * t);
      data[o + 1] = Math.round(189 - 45 * t);
      data[o + 2] = Math.round(248);
      data[o + 3] = Math.round(125 + 95 * t);
    } else {
      // Within +/- 0.10 m tolerance (subtle emerald)
      data[o] = 34;
      data[o + 1] = 197;
      data[o + 2] = 94;
      data[o + 3] = 45;
    }
  }

  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL('image/png');
}

/**
 * Reconciles a second Progress / As-Built drone or surveyor surface ("Survey B")
 * against the Baseline Terrain ("Survey A") and the active Proposed Design Grade.
 * Computes exact Excavated-to-Date, Filled-to-Date, Remaining Cut/Fill to Design,
 * % Earthworks Completion, and localized Stockpile Volume (m³) & Tonnes.
 */
export function reconcileProgressSurvey(options: {
  baselineGrid: DemGridData;
  proposedGrid: Float32Array | null;
  surveyBSource: DemGridData;
  surveyBName: string;
  surveyBPointCount: number;
  bulkDensityTPerM3?: number;
}): ProgressReconciliationResult {
  const {
    baselineGrid,
    proposedGrid,
    surveyBSource,
    surveyBName,
    surveyBPointCount,
    bulkDensityTPerM3 = 1.65,
  } = options;

  const density = Number.isFinite(bulkDensityTPerM3)
    ? Math.max(0.8, Math.min(3.0, bulkDensityTPerM3))
    : 1.65;

  const sameEpsg = baselineGrid.epsg === surveyBSource.epsg;
  if (!sameEpsg) {
    ensureEpsgRegistered(baselineGrid.epsg);
    ensureEpsgRegistered(surveyBSource.epsg);
  }

  const n = baselineGrid.width * baselineGrid.height;
  const resampledB = new Float32Array(n);
  resampledB.fill(Number.NaN);

  const cellAreaM2 = baselineGrid.cellSizeX * baselineGrid.cellSizeY;
  const effectiveCellArea =
    baselineGrid.polygonAreaM2 > 0 && baselineGrid.sitePixelCount > 0
      ? baselineGrid.polygonAreaM2 / baselineGrid.sitePixelCount
      : cellAreaM2;

  let siteCellsTotal = 0;
  let siteCellsCovered = 0;
  let excavatedToDateM3 = 0;
  let filledToDateM3 = 0;
  let remainingCutToDesignM3 = 0;
  let remainingFillToDesignM3 = 0;
  let plannedTotalWorkM3 = 0;
  let completedWorkM3 = 0;
  let stockpileVolumeM3 = 0;
  let maxExcavatedDepthM = 0;
  let maxStockpileHeightM = 0;

  for (let r = 0; r < baselineGrid.height; r++) {
    const ny = baselineGrid.originY - (r + 0.5) * baselineGrid.cellSizeY;
    const rowOff = r * baselineGrid.width;
    for (let c = 0; c < baselineGrid.width; c++) {
      const idx = rowOff + c;
      if (baselineGrid.siteMask[idx] !== 1) continue;
      const baseZ = baselineGrid.dtm[idx];
      if (!Number.isFinite(baseZ)) continue;
      siteCellsTotal++;

      const ex = baselineGrid.originX + (c + 0.5) * baselineGrid.cellSizeX;
      let sampleE = ex;
      let sampleN = ny;
      if (!sameEpsg) {
        const [lng, lat] = metricToWgs84(ex, ny, baselineGrid.epsg);
        const [e2, n2] = wgs84ToMetric(lng, lat, surveyBSource.epsg);
        sampleE = e2;
        sampleN = n2;
      }

      const bZ = sampleGridBilinear(surveyBSource, sampleE, sampleN);
      if (!Number.isFinite(bZ)) continue;

      resampledB[idx] = bZ;
      siteCellsCovered++;

      const diffFromBase = baseZ - bZ; // >0 = excavated, <0 = raised
      if (diffFromBase > 0.02) {
        excavatedToDateM3 += diffFromBase * effectiveCellArea;
        if (diffFromBase > maxExcavatedDepthM) maxExcavatedDepthM = diffFromBase;
      } else if (diffFromBase < -0.02) {
        filledToDateM3 += -diffFromBase * effectiveCellArea;
      }

      const propZ =
        proposedGrid && Number.isFinite(proposedGrid[idx]) ? proposedGrid[idx] : baseZ;

      const plannedCellDepth = Math.abs(baseZ - propZ);
      const remCellDepth = Math.abs(bZ - propZ);
      plannedTotalWorkM3 += plannedCellDepth * effectiveCellArea;
      // Per-cell QS progress toward design grade so temporary on-site stockpiles do not erase completed cut/fill
      if (plannedCellDepth > 0.02 && remCellDepth < plannedCellDepth) {
        completedWorkM3 += (plannedCellDepth - remCellDepth) * effectiveCellArea;
      }

      // Remaining earthworks from As-Built Survey B to final Proposed Design Grade
      const remDiff = bZ - propZ;
      if (remDiff > 0.02) {
        remainingCutToDesignM3 += remDiff * effectiveCellArea;
      } else if (remDiff < -0.02) {
        remainingFillToDesignM3 += -remDiff * effectiveCellArea;
      }

      // Stockpile detection: material mounded > 0.30 m above BOTH natural ground and design level
      const refCeiling = Math.max(baseZ, propZ);
      const stockpileH = bZ - refCeiling;
      if (stockpileH >= 0.3) {
        stockpileVolumeM3 += stockpileH * effectiveCellArea;
        if (stockpileH > maxStockpileHeightM) maxStockpileHeightM = stockpileH;
      }
    }
  }

  const overlapPct = siteCellsTotal > 0 ? (siteCellsCovered / siteCellsTotal) * 100 : 0;
  if (overlapPct < 5) {
    throw new Error(
      `Progress Survey B overlaps only ${overlapPct.toFixed(1)}% of the active site boundary. Confirm both surveys share the same MGA2020 zone and site location.`,
    );
  }

  const movedTotalM3 = excavatedToDateM3 + filledToDateM3;
  let earthworksCompletionPct = 0;
  if (plannedTotalWorkM3 > 1) {
    earthworksCompletionPct = Math.max(
      0,
      Math.min(100, (completedWorkM3 / plannedTotalWorkM3) * 100),
    );
  } else if (movedTotalM3 > 1) {
    earthworksCompletionPct = 100;
  }

  const diffHeatmapUrl = renderProgressDiffHeatmap(baselineGrid, proposedGrid, resampledB);

  return {
    surveyBName,
    surveyBPointCount,
    excavatedToDateM3,
    filledToDateM3,
    netMovedM3: excavatedToDateM3 - filledToDateM3,
    remainingCutToDesignM3,
    remainingFillToDesignM3,
    earthworksCompletionPct,
    stockpileVolumeM3,
    stockpileTonnes: stockpileVolumeM3 * density,
    bulkDensityTPerM3: density,
    overlapPct,
    maxExcavatedDepthM,
    maxStockpileHeightM,
    diffHeatmapUrl,
    surveyBGrid: resampledB,
  };
}
