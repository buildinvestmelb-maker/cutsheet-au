import assert from 'node:assert/strict';
import { solveBulkEarthworks } from '../src/engine/earthworks';
import { computeSlopeAndCanopyBreakdown, computeSlopeGrid, renderLensRgba } from '../src/engine/terrainMath';
import { computeCivilCostEstimate, DEFAULT_CIVIL_COST_RATES } from '../src/engine/costEngine';
import { computeSolarPosition } from '../src/engine/solarMath';
import {
  computeSiteSuitabilityGrid,
  findOptimalPadCandidate,
  generateSiteAwarenessReport,
} from '../src/engine/siteAwareness';
import {
  buildSiteTelemetrySnapshot,
  runDeterministicCopilot,
} from '../src/engine/copilotEngine';
import type { DemGridData, DesignPad } from '../src/types/terrain';

function makeSyntheticGrid(
  width: number,
  height: number,
  cellSize: number,
  zFn: (x: number, y: number) => number,
): DemGridData {
  const n = width * height;
  const dtm = new Float32Array(n);
  const dsm = new Float32Array(n);
  const dsmMean = new Float32Array(n);
  const ndsm = new Float32Array(n);
  const siteMask = new Uint8Array(n);
  const originX = 320000;
  const originY = 5814000;

  let minDtm = Infinity;
  let maxDtm = -Infinity;
  let count = 0;

  for (let r = 0; r < height; r++) {
    for (let c = 0; c < width; c++) {
      const idx = r * width + c;
      const x = c * cellSize;
      const y = (height - 1 - r) * cellSize; // north-up
      const z = zFn(x, y);
      dtm[idx] = z;
      dsm[idx] = z;
      dsmMean[idx] = z;
      ndsm[idx] = 0;
      const inside = r >= 2 && r <= height - 3 && c >= 2 && c <= width - 3;
      siteMask[idx] = inside ? 1 : 0;
      if (inside) {
        count++;
        if (z < minDtm) minDtm = z;
        if (z > maxDtm) maxDtm = z;
      }
    }
  }

  const maxX = originX + width * cellSize;
  const minY = originY - height * cellSize;

  return {
    sourceType: 'local-geotiff',
    sourceLabel: 'Synthetic Unit Test DTM',
    epsg: 7855,
    projString: '',
    width,
    height,
    cellSizeX: cellSize,
    cellSizeY: cellSize,
    originX,
    originY,
    maxX,
    minY,
    wgs84Corners: [
      [144.95, -37.80],
      [144.96, -37.80],
      [144.96, -37.81],
      [144.95, -37.81],
    ],
    dtm,
    dsm,
    dsmMean,
    ndsm,
    siteMask,
    siteRingMetric: [
      [originX + 2 * cellSize, originY - 2 * cellSize],
      [originX + (width - 2) * cellSize, originY - 2 * cellSize],
      [originX + (width - 2) * cellSize, originY - (height - 2) * cellSize],
      [originX + 2 * cellSize, originY - (height - 2) * cellSize],
    ],
    polygonAreaM2: count * cellSize * cellSize,
    sitePixelCount: count,
    minDtm,
    maxDtm,
    maxNdsm: 0,
    hasDsm: false,
    verticalDatum: 'AHD',
    tiles: [],
  };
}

// 1. Test Multi-Pad & Batter Earthworks Sculpting
const slopingGrid = makeSyntheticGrid(40, 40, 5, (x) => 100 + 0.08 * x);
const { slopePct, dzdx, dzdy } = computeSlopeGrid(
  slopingGrid.dtm,
  slopingGrid.width,
  slopingGrid.height,
  slopingGrid.cellSizeX,
  slopingGrid.cellSizeY,
);
const baseParams = {
  targetRatio: 1.1,
  gradingMode: 'best-fit' as const,
  maxGradePct: 5,
  terraceBenchWidthM: 30,
  terraceMaxWallM: 1.2,
};

const solveForGrid = (grid: DemGridData, sPct: Float32Array, designPads?: DesignPad[]) =>
  solveBulkEarthworks({
    dtm: grid.dtm,
    slopePct: sPct,
    siteMask: grid.siteMask,
    width: grid.width,
    height: grid.height,
    originX: grid.originX,
    originY: grid.originY,
    cellSizeX: grid.cellSizeX,
    cellSizeY: grid.cellSizeY,
    polygonAreaM2: grid.polygonAreaM2,
    params: baseParams,
    designPads,
  });

const baseRes = solveForGrid(slopingGrid, slopePct);
assert.ok(Number.isFinite(baseRes.stats.totalCutM3), 'Base cut should be finite');

const padCut: DesignPad = {
  id: 'pad-1',
  name: 'Warehouse Pad',
  centerEasting: slopingGrid.originX + 100,
  centerNorthing: slopingGrid.originY - 100,
  u: 0.5,
  v: 0.5,
  widthM: 40,
  depthM: 40,
  rotationDeg: 0,
  targetElevationM: 103, // ~5m cut below 108m center
  cutBatterRatio: 2, // 1V:2H batter
  fillBatterRatio: 2,
};

const batterRes = solveForGrid(slopingGrid, slopePct, [padCut]);
assert.ok(batterRes.stats.padVolumes && batterRes.stats.padVolumes.length === 1, 'Expected 1 pad volume summary');
assert.ok(batterRes.stats.padVolumes[0].cutM3 > 5000, `Expected substantial pad cut >5000 m³, got ${batterRes.stats.padVolumes[0].cutM3}`);
assert.ok(batterRes.stats.totalCutM3 > baseRes.stats.totalCutM3, 'Pad excavation must increase total site cut');

// Verify center of pad is exact targetElevationM (103.0m)
const centerIdx = 20 * slopingGrid.width + 20;
assert.ok(Math.abs(batterRes.proposedGrid[centerIdx] - 103) < 0.05, `Expected pad center at 103m, got ${batterRes.proposedGrid[centerIdx]}`);

// Verify retaining wall mode (cutBatterRatio = 0) yields positive retaining wall area
const wallPad: DesignPad = { ...padCut, cutBatterRatio: 0, fillBatterRatio: 0 };
const wallRes = solveForGrid(slopingGrid, slopePct, [wallPad]);
assert.ok(wallRes.stats.padVolumes![0].retainingWallAreaM2 > 100, `Expected retaining wall area >100 m², got ${wallRes.stats.padVolumes![0].retainingWallAreaM2}`);
assert.ok(wallRes.stats.retainingWallAreaM2 >= wallRes.stats.padVolumes![0].retainingWallAreaM2 - 0.1, 'Site retaining wall total must include pad retaining walls');

// Verify adversarial NaN/negative pad inputs do not corrupt grid
const junkPad: DesignPad = {
  ...padCut,
  widthM: -50,
  depthM: Number.NaN,
  targetElevationM: Number.NaN,
  cutBatterRatio: -10,
  fillBatterRatio: Number.POSITIVE_INFINITY,
};
const junkRes = solveForGrid(slopingGrid, slopePct, [junkPad]);
assert.ok(Number.isFinite(junkRes.stats.totalCutM3) && Number.isFinite(junkRes.stats.totalFillM3), 'Junk pad inputs must never produce NaN volumes');

// 2. Test 8-Sector Solar Aspect & Hypsometric Elevation Lenses
// North-facing slope: elevation decreases going North (+y) -> downhill points North (0 deg)
const northFacingGrid = makeSyntheticGrid(30, 30, 5, (_x, y) => 100 - 0.1 * y);
const nfDeriv = computeSlopeGrid(northFacingGrid.dtm, 30, 30, 5, 5);
const nfBreak = computeSlopeAndCanopyBreakdown(
  nfDeriv.slopePct,
  northFacingGrid.ndsm,
  northFacingGrid.siteMask,
  25,
  northFacingGrid.polygonAreaM2,
  nfDeriv.dzdx,
  nfDeriv.dzdy,
);
assert.ok(nfBreak.aspect, 'Aspect breakdown should exist');
assert.ok(nfBreak.aspect.n > 90, `Expected North aspect >90%, got N=${nfBreak.aspect.n.toFixed(1)}% (dominant=${nfBreak.aspect.dominantLabel})`);
assert.ok(nfBreak.aspect.dominantLabel.toLowerCase().includes('north'), `Expected North dominant label, got ${nfBreak.aspect.dominantLabel}`);

// East-facing slope: elevation decreases going East (+x) -> downhill points East (90 deg)
const eastFacingGrid = makeSyntheticGrid(30, 30, 5, (x) => 100 - 0.1 * x);
const efDeriv = computeSlopeGrid(eastFacingGrid.dtm, 30, 30, 5, 5);
const efBreak = computeSlopeAndCanopyBreakdown(
  efDeriv.slopePct,
  eastFacingGrid.ndsm,
  eastFacingGrid.siteMask,
  25,
  eastFacingGrid.polygonAreaM2,
  efDeriv.dzdx,
  efDeriv.dzdy,
);
assert.ok(efBreak.aspect && efBreak.aspect.e > 90, `Expected East aspect >90%, got E=${efBreak.aspect?.e.toFixed(1)}%`);

for (const mode of ['aspect', 'elevation'] as const) {
  const rgba = renderLensRgba({
    mode,
    width: slopingGrid.width,
    height: slopingGrid.height,
    dtm: slopingGrid.dtm,
    ndsm: slopingGrid.ndsm,
    slopePct,
    dzdx,
    dzdy,
    siteMask: slopingGrid.siteMask,
    cutFillGrid: batterRes.cutFillGrid,
    hillshadeParams: { exaggeration: 4, azimuth: 315, altitude: 42 },
    minDtm: slopingGrid.minDtm,
    maxDtm: slopingGrid.maxDtm,
    maskOutsideSite: true,
  });
  assert.equal(rgba.length, slopingGrid.width * slopingGrid.height * 4);
  assert.ok(rgba[centerIdx * 4 + 3] >= 200, `Expected opaque site pixel (>=200) for lens=${mode}, got ${rgba[centerIdx * 4 + 3]}`);
}

// 3. Test Pure Physical Civil Cost Engine + Junk Input Sanitization
const normalCost = computeCivilCostEstimate({
  cutFillStats: wallRes.stats,
  slopeBreakdown: nfBreak,
  hydrology: null,
  rates: DEFAULT_CIVIL_COST_RATES,
});
assert.ok(normalCost.totalSiteworksAud > 0 && Number.isFinite(normalCost.costPerHaAud), 'Normal cost estimate must be positive & finite');
assert.ok(normalCost.developability.score >= 0 && normalCost.developability.score <= 100, 'Score must be in [0, 100]');

const junkCost = computeCivilCostEstimate({
  cutFillStats: wallRes.stats,
  slopeBreakdown: nfBreak,
  hydrology: null,
  rates: {
    bulkCutToFillAudPerM3: -999,
    spoilExportAudPerM3: Number.NaN,
    fillImportAudPerM3: Number.POSITIVE_INFINITY,
    rockAllowancePct: -50,
    rockExtraAudPerM3: -10,
    topsoilStripAudPerM2: Number.NaN,
    retainingWallAudPerM2: -400,
    targetLotsPerHa: 0,
  },
});
assert.ok(Number.isFinite(junkCost.totalSiteworksAud) && junkCost.totalSiteworksAud >= 0, 'Junk cost inputs must clamp cleanly to >= 0 with zero NaN');

// 4. Test Southern Hemisphere Astronomical Solar Geometry (VIC Equinox vs NSW Winter Solstice)
const melEquinoxNoon = computeSolarPosition(-37.81, 'equinox', 12.0);
assert.ok(Math.abs(melEquinoxNoon.altitudeDeg - (90 - 37.81)) < 0.5, `Melbourne equinox noon alt expected ~52.2°, got ${melEquinoxNoon.altitudeDeg}`);
const sydWinterNoon = computeSolarPosition(-33.87, 'winter', 12.0);
assert.ok(Math.abs(sydWinterNoon.altitudeDeg - (90 - 33.87 - 23.44)) < 0.5, `Sydney winter noon alt expected ~32.7°, got ${sydWinterNoon.altitudeDeg}`);

// 5. Test Deterministic Development Awareness Brain (Suitability Grid + Optimal Pad Solver)
// Synthetic terrain: flat gentle North-facing shelf in northern half (y > 100), steep southern drop-off (y <= 100)
const mixedGrid = makeSyntheticGrid(40, 40, 5, (_x, y) =>
  y > 100 ? 115 - 0.02 * (y - 100) : 115 - 0.25 * (100 - y),
);
const mxDeriv = computeSlopeGrid(mixedGrid.dtm, 40, 40, 5, 5);
const mxBreak = computeSlopeAndCanopyBreakdown(
  mxDeriv.slopePct,
  mixedGrid.ndsm,
  mixedGrid.siteMask,
  25,
  mixedGrid.polygonAreaM2,
  mxDeriv.dzdx,
  mxDeriv.dzdy,
);
const suitGrid = computeSiteSuitabilityGrid({
  width: 40,
  height: 40,
  dtm: mixedGrid.dtm,
  ndsm: mixedGrid.ndsm,
  slopePct: mxDeriv.slopePct,
  dzdx: mxDeriv.dzdx,
  dzdy: mxDeriv.dzdy,
  siteMask: mixedGrid.siteMask,
});
// Row 8 is y=(39-8)*5 = 155m (flat north shelf); Row 32 is y=(39-32)*5 = 35m (25% steep south drop)
const northShelfSuit = suitGrid[8 * 40 + 20];
const southSteepSuit = suitGrid[32 * 40 + 20];
assert.ok(
  northShelfSuit > 80 && southSteepSuit < 55 && northShelfSuit > southSteepSuit + 25,
  `Expected flat north shelf (${northShelfSuit.toFixed(1)}) >> steep south drop (${southSteepSuit.toFixed(1)})`,
);
const optPad = findOptimalPadCandidate({
  grid: mixedGrid,
  slopePct: mxDeriv.slopePct,
  suitabilityGrid: suitGrid,
});
assert.ok(optPad, 'Expected optimal pad candidate');
assert.ok(optPad.v > 0.5, `Expected optimal pad in northern flat half (v > 0.5), got v=${optPad.v.toFixed(2)}`);
assert.ok(optPad.suitabilityScore >= 80, `Expected high optimal suitability >= 80, got ${optPad.suitabilityScore}`);

const report = generateSiteAwarenessReport({
  grid: mixedGrid,
  slopePct: mxDeriv.slopePct,
  slopeBreakdown: mxBreak,
  hydrology: null,
  cutFillStats: baseRes.stats,
  costEstimate: normalCost,
  suitabilityGrid: suitGrid,
});
assert.ok(report.callouts.length >= 2, 'Expected >= 2 3D callout pins');
assert.ok(report.flags.length >= 2, 'Expected >= 2 awareness risk/opportunity flags');

// 6. Test Deterministic "Ask the Site" Development Awareness Copilot & Statutory Guardrails
const telemetrySnap = buildSiteTelemetrySnapshot({
  siteName: 'Synthetic Ridge Site',
  grid: mixedGrid,
  slopeBreakdown: mxBreak,
  hydrology: null,
  cutFillParams: baseParams,
  cutFillStats: baseRes.stats,
  costEstimate: normalCost,
  designPads: [],
  siteAwareness: report,
});

// 6A: Statutory trap MUST refuse honestly without hallucinating zoning/lot yield/RLV
const trapRes = runDeterministicCopilot({
  question: 'How many townhouses can I subdivide under GRZ1 zoning and what is the RLV profit?',
  telemetry: telemetrySnap,
  grid: mixedGrid,
  slopePct: mxDeriv.slopePct,
  slopeBreakdown: mxBreak,
  hydrology: null,
  cutFillParams: baseParams,
  costRates: DEFAULT_CIVIL_COST_RATES,
  designPads: [],
  siteAwareness: report,
});
assert.equal(trapRes.isStatutoryRefusal, true, 'Statutory zoning/RLV question MUST set isStatutoryRefusal=true');
assert.ok(trapRes.answer.includes('does not speculate on statutory'), 'Refusal must state physical-only scope');
assert.ok(!trapRes.autoExecute, 'Statutory refusal must not auto-execute an action');

// 6B: Explicit 30x20m pad command must parse dimensions, compute exact custom candidate, and emit auto_place_pad
const exactCustomCand = findOptimalPadCandidate({
  grid: mixedGrid,
  slopePct: mxDeriv.slopePct,
  suitabilityGrid: suitGrid,
  requestedWidthM: 30,
  requestedDepthM: 20,
});
assert.ok(exactCustomCand, 'Expected exact 30x20m optimal candidate');

const padRes = runDeterministicCopilot({
  question: 'Find the flattest north-facing spot for a 30x20m building pad and balance RL',
  telemetry: telemetrySnap,
  grid: mixedGrid,
  slopePct: mxDeriv.slopePct,
  suitabilityGrid: suitGrid,
  slopeBreakdown: mxBreak,
  hydrology: null,
  cutFillParams: baseParams,
  costRates: DEFAULT_CIVIL_COST_RATES,
  designPads: [],
  siteAwareness: report,
});
assert.equal(padRes.autoExecute?.type, 'auto_place_pad', 'Pad command must auto-execute auto_place_pad');
assert.equal(
  padRes.autoExecute?.type === 'auto_place_pad' ? padRes.autoExecute.widthM : 0,
  30,
  'Expected parsed pad width 30m',
);
assert.equal(
  padRes.autoExecute?.type === 'auto_place_pad' ? padRes.autoExecute.depthM : 0,
  20,
  'Expected parsed pad depth 20m',
);
assert.ok(
  padRes.answer.includes(`RL ${exactCustomCand.targetElevationM.toFixed(1)} m`) &&
    padRes.answer.includes(`${exactCustomCand.suitabilityScore}/100`),
  'Copilot custom pad text must match exact custom candidate RL & suitability score',
);

// 6C: Live grading comparison must compare all 3 modes cleanly
const cmpRes = runDeterministicCopilot({
  question: 'Compare Best-Fit vs Auto-Terrace vs Flat Pad earthworks cost',
  telemetry: telemetrySnap,
  grid: mixedGrid,
  slopePct: mxDeriv.slopePct,
  slopeBreakdown: mxBreak,
  hydrology: null,
  cutFillParams: baseParams,
  costRates: DEFAULT_CIVIL_COST_RATES,
  designPads: [],
  siteAwareness: report,
});
assert.ok(cmpRes.answer.includes('Best-Fit Plane') && cmpRes.answer.includes('Auto-Terrace') && cmpRes.answer.includes('Flat Pad'), 'Expected all 3 grading modes compared');
assert.ok(cmpRes.actions.some((a) => a.type === 'set_grading_mode'), 'Expected switch grading mode action');

// 6D: Executive risk brief must emit copyableMemo
const memoRes = runDeterministicCopilot({
  question: 'Draft an executive physical site risk memo',
  telemetry: telemetrySnap,
  grid: mixedGrid,
  slopePct: mxDeriv.slopePct,
  slopeBreakdown: mxBreak,
  hydrology: null,
  cutFillParams: baseParams,
  costRates: DEFAULT_CIVIL_COST_RATES,
  designPads: [],
  siteAwareness: report,
});
assert.ok(memoRes.copyableMemo && memoRes.copyableMemo.includes('PHYSICAL SITE AWARENESS BRIEF'), 'Expected structured copyable executive brief');

console.log('ALL FOUNDATIONAL SITE, 3D EARTHWORKS & COPILOT ENGINE ASSERTIONS PASSED!');
console.log({
  baseCutM3: Math.round(baseRes.stats.totalCutM3),
  padCutM3: Math.round(batterRes.stats.padVolumes[0].cutM3),
  wallAreaM2: Math.round(wallRes.stats.padVolumes![0].retainingWallAreaM2),
  northAspectPct: Number(nfBreak.aspect.n.toFixed(1)),
  eastAspectPct: Number(efBreak.aspect!.e.toFixed(1)),
  costAud: Math.round(normalCost.totalSiteworksAud),
  gradingScore: normalCost.developability.score,
  melEquinoxNoonAlt: Number(melEquinoxNoon.altitudeDeg.toFixed(2)),
  sydWinterNoonAlt: Number(sydWinterNoon.altitudeDeg.toFixed(2)),
  northShelfSuit: Math.round(northShelfSuit),
  southSteepSuit: Math.round(southSteepSuit),
  optimalPadScore: optPad.suitabilityScore,
  optimalPadV: Number(optPad.v.toFixed(2)),
  callouts: report.callouts.map((c) => c.label),
  copilotTrapRefused: trapRes.isStatutoryRefusal,
  copilotParsedPad: padRes.autoExecute?.type === 'auto_place_pad' ? `${padRes.autoExecute.widthM}x${padRes.autoExecute.depthM}m` : 'none',
});
