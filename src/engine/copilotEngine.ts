import { computeCivilCostEstimate, formatAudCompact } from './costEngine';
import { solveBulkEarthworks } from './earthworks';
import { findOptimalPadCandidate } from './siteAwareness';
import type {
  CivilCostEstimate,
  CivilCostRates,
  CutFillParams,
  CutFillStats,
  DemGridData,
  DesignPad,
  ExternalCatchmentSummary,
  GeotechConfig,
  GradingMode,
  GradingSculptFeature,
  HydrologyResult,
  LensMode,
  PadSolarAudit,
  ProgressReconciliationResult,
  SiteAwarenessReport,
  SlopeBreakdown,
  StructuralRetainingSummary,
  SubsurfaceStrataSummary,
} from '../types/terrain';

export interface CopilotHistoryTurn {
  role: 'user' | 'assistant';
  text: string;
}

export type CopilotAction =
  | { type: 'auto_place_pad'; label: string; widthM?: number; depthM?: number; open3D?: boolean }
  | {
      type: 'update_pad';
      label: string;
      padId: string;
      patch: Partial<DesignPad>;
    }
  | { type: 'remove_pad'; label: string; padId: string }
  | { type: 'clear_pads'; label: string }
  | { type: 'toggle_spot_grid'; label: string; visible: boolean }
  | { type: 'run_stress_test'; label: string }
  | {
      type: 'run_pareto_optimize';
      label: string;
      padSpecs?: { name: string; widthM: number; depthM: number }[];
    }
  | { type: 'toggle_geotech_strata'; label: string; enabled: boolean }
  | { type: 'toggle_field_stakeout'; label: string; active: boolean }
  | { type: 'open_3d_storm'; label: string }
  | { type: 'open_3d_slice'; label: string }
  | { type: 'open_3d_pad'; label: string }
  | { type: 'set_lens'; label: string; lens: LensMode }
  | { type: 'set_grading_mode'; label: string; mode: GradingMode }
  | { type: 'export_pdf'; label: string };

export interface CopilotTurnResult {
  mode: 'deterministic' | 'gemini' | 'openai' | 'anthropic';
  visionUsed?: boolean;
  answer: string;
  actions: CopilotAction[];
  autoExecute?: CopilotAction;
  isStatutoryRefusal?: boolean;
  copyableMemo?: string;
  aiNotice?: string;
}

export interface SiteTelemetryPadSummary {
  id: string;
  name: string;
  rlM: number;
  widthM: number;
  depthM: number;
  rotationDeg: number;
  cutBatterRatio: number;
  fillBatterRatio: number;
  edgeBatters?: DesignPad['edgeBatters'];
  cutM3: number;
  fillM3: number;
}

export interface SiteTelemetrySnapshot {
  siteName: string;
  areaHa: number;
  reliefM: number;
  minDtmM: number;
  maxDtmM: number;
  sourceLabel: string;
  resolutionM: number;
  verticalDatum: string;
  epsg: number;
  avgSlopePct: number;
  maxSlopePct: number;
  usableUnder15Pct: number;
  steepOver15Ha: number;
  dominantAspect: string;
  canopyOver5mPct: number;
  streamReachCount: number;
  pondingBasinCount: number;
  totalPondingM3: number;
  maxBasinDepthM: number;
  externalCatchmentHa: number;
  externalInflowCount: number;
  minWinterSunHours: number | null;
  gradingMode: GradingMode;
  datumRlM: number;
  totalCutM3: number;
  totalFillM3: number;
  netSpoilM3: number;
  truckLoadsNet: number;
  estSiteworksAud: number;
  estCostPerHaAud: number;
  gradingScore: number;
  placedPadCount: number;
  pads: SiteTelemetryPadSummary[];
  committedHydraulicFeatures: number;
  benchedPitCount: number;
  retainingGt1mM: number;
  retainingGt2mM: number;
  retainingMaxHeightM: number;
  geotechEnabled: boolean;
  geotechHonestyLabel: string | null;
  weatheredRockCutM3: number;
  hardRockCutM3: number;
  rockExtraAud: number;
  progressCompletionPct: number | null;
  stockpileTonnes: number | null;
  suitabilityPeak: number;
  sweetSpotAreaHa: number;
  optimalPadSummary: string | null;
}

export function buildSiteTelemetrySnapshot(options: {
  siteName: string;
  grid: DemGridData;
  slopeBreakdown: SlopeBreakdown;
  hydrology: HydrologyResult | null;
  cutFillParams: CutFillParams;
  cutFillStats: CutFillStats;
  costEstimate: CivilCostEstimate | null;
  designPads: DesignPad[];
  siteAwareness: SiteAwarenessReport | null;
  retainingSummary?: StructuralRetainingSummary | null;
  gradingFeatures?: GradingSculptFeature[];
  geotechConfig?: GeotechConfig | null;
  subsurfaceStrata?: SubsurfaceStrataSummary | null;
  externalCatchment?: ExternalCatchmentSummary | null;
  padSolarAudits?: PadSolarAudit[];
  progressReconciliation?: ProgressReconciliationResult | null;
}): SiteTelemetrySnapshot {
  const {
    siteName,
    grid,
    slopeBreakdown,
    hydrology,
    cutFillParams,
    cutFillStats,
    costEstimate,
    designPads,
    siteAwareness,
    retainingSummary,
    gradingFeatures = [],
    geotechConfig = null,
    subsurfaceStrata = null,
    externalCatchment = null,
    padSolarAudits = [],
    progressReconciliation = null,
  } = options;

  const padVolMap = new Map(
    (cutFillStats.padVolumes ?? []).map((pv) => [pv.padId, pv]),
  );

  const minWinterSunHours =
    padSolarAudits.length > 0
      ? Number(Math.min(...padSolarAudits.map((s) => s.winterSunHours)).toFixed(1))
      : null;

  return {
    siteName,
    areaHa: Number((grid.polygonAreaM2 / 10000).toFixed(2)),
    reliefM: Number((grid.maxDtm - grid.minDtm).toFixed(1)),
    minDtmM: Number(grid.minDtm.toFixed(1)),
    maxDtmM: Number(grid.maxDtm.toFixed(1)),
    sourceLabel: grid.sourceLabel,
    resolutionM: Number(grid.cellSizeX.toFixed(2)),
    verticalDatum: grid.verticalDatum ?? (grid.sourceType === 'gem15' ? 'EGM96' : 'LOCAL'),
    epsg: grid.epsg,
    avgSlopePct: Number(slopeBreakdown.avgSlopePct.toFixed(1)),
    maxSlopePct: Number(slopeBreakdown.maxSlopePct.toFixed(1)),
    usableUnder15Pct: Number(Math.max(0, 100 - slopeBreakdown.steepPct).toFixed(1)),
    steepOver15Ha: Number(slopeBreakdown.steepHa.toFixed(2)),
    dominantAspect: slopeBreakdown.aspect?.dominantLabel ?? 'Mixed',
    canopyOver5mPct: Number(slopeBreakdown.canopyCoverOver5mPct.toFixed(1)),
    streamReachCount: hydrology?.streamlinesGeoJson.features.length ?? 0,
    pondingBasinCount: hydrology?.basins.length ?? 0,
    totalPondingM3: Math.round(hydrology?.totalDepressionVolumeM3 ?? 0),
    maxBasinDepthM: Number((hydrology?.basins[0]?.maxDepthM ?? 0).toFixed(2)),
    externalCatchmentHa: Number((externalCatchment?.externalCatchmentHa ?? 0).toFixed(2)),
    externalInflowCount: externalCatchment?.inflowCount ?? 0,
    minWinterSunHours,
    gradingMode: cutFillParams.gradingMode,
    datumRlM: Number(cutFillStats.planeDatumM.toFixed(2)),
    totalCutM3: Math.round(cutFillStats.totalCutM3),
    totalFillM3: Math.round(cutFillStats.totalFillM3),
    netSpoilM3: Math.round(cutFillStats.netSpoilM3),
    truckLoadsNet: cutFillStats.truckLoadsNet,
    estSiteworksAud: Math.round(costEstimate?.totalSiteworksAud ?? 0),
    estCostPerHaAud: Math.round(costEstimate?.costPerHaAud ?? 0),
    gradingScore: costEstimate?.developability.score ?? 0,
    placedPadCount: designPads.length,
    pads: designPads.slice(0, 12).map((p) => {
      const vol = padVolMap.get(p.id);
      return {
        id: p.id,
        name: p.name,
        rlM: Number(p.targetElevationM.toFixed(2)),
        widthM: Math.round(p.widthM),
        depthM: Math.round(p.depthM),
        rotationDeg: Math.round(p.rotationDeg),
        cutBatterRatio: Number(p.cutBatterRatio.toFixed(1)),
        fillBatterRatio: Number(p.fillBatterRatio.toFixed(1)),
        edgeBatters: p.edgeBatters,
        cutM3: Math.round(vol?.cutM3 ?? 0),
        fillM3: Math.round(vol?.fillM3 ?? 0),
      };
    }),
    committedHydraulicFeatures: gradingFeatures.length,
    benchedPitCount: gradingFeatures.filter((f) => f.kind === 'benched-pit').length,
    retainingGt1mM: Number((retainingSummary?.gt1mLengthM ?? 0).toFixed(1)),
    retainingGt2mM: Number((retainingSummary?.gt2mLengthM ?? 0).toFixed(1)),
    retainingMaxHeightM: Number(
      Math.max(retainingSummary?.maxHeightM ?? 0, cutFillStats.retainingWallMaxHeightM).toFixed(1),
    ),
    geotechEnabled: Boolean(geotechConfig?.enabled),
    geotechHonestyLabel: subsurfaceStrata?.honestyLabel ?? null,
    weatheredRockCutM3: Math.round(subsurfaceStrata?.weatheredRockCutM3 ?? 0),
    hardRockCutM3: Math.round(subsurfaceStrata?.hardRockCutM3 ?? 0),
    rockExtraAud: Math.round(subsurfaceStrata?.rockExtraAud ?? 0),
    progressCompletionPct: progressReconciliation
      ? Number(progressReconciliation.earthworksCompletionPct.toFixed(1))
      : null,
    stockpileTonnes: progressReconciliation
      ? Math.round(progressReconciliation.stockpileTonnes)
      : null,
    suitabilityPeak: siteAwareness?.suitabilityPeak ?? 0,
    sweetSpotAreaHa: Number((siteAwareness?.sweetSpotAreaHa ?? 0).toFixed(2)),
    optimalPadSummary: siteAwareness?.optimalPad?.rationale ?? null,
  };
}

const STATUTORY_TRAP_REGEX =
  /\b(zoning|zone|rescode|rlv|residual land value|subdivid|subdivision|lot yield|lot count|how many lots|townhouse|apartment|density|council rule|rulepack|setback|nda|net developable|profit|pro[\s-]?forma|ic pack|grz|nrz|rgz|ugz)\b/i;

function parseRequestedPadDimensions(question: string): { widthM?: number; depthM?: number } {
  const m = question.match(/(\d{1,3})\s*(?:m\s*)?[x×*by]+\s*(\d{1,3})\s*m?/i);
  if (!m) return {};
  const w = Math.max(8, Math.min(200, Number(m[1])));
  const d = Math.max(8, Math.min(200, Number(m[2])));
  if (!Number.isFinite(w) || !Number.isFinite(d)) return {};
  return { widthM: w, depthM: d };
}

function resolveTargetPad(
  question: string,
  designPads: DesignPad[],
  selectedPadId?: string | null,
): DesignPad | null {
  if (designPads.length === 0) return null;
  const numMatch = question.match(/\bpad\s*#?\s*(\d{1,2})\b/i);
  if (numMatch) {
    const idx = Number.parseInt(numMatch[1], 10) - 1;
    if (idx >= 0 && idx < designPads.length) return designPads[idx];
  }
  if (selectedPadId) {
    const sel = designPads.find((p) => p.id === selectedPadId);
    if (sel) return sel;
  }
  return designPads[designPads.length - 1];
}

function computeBalancedPadRl(grid: DemGridData, pad: DesignPad): number {
  const rotRad = (pad.rotationDeg * Math.PI) / 180;
  const cosNeg = Math.cos(-rotRad);
  const sinNeg = Math.sin(-rotRad);
  const hw = pad.widthM * 0.5;
  const hd = pad.depthM * 0.5;
  const reach = Math.hypot(hw, hd) + Math.max(grid.cellSizeX, grid.cellSizeY);
  const cMin = Math.max(0, Math.floor((pad.centerEasting - reach - grid.originX) / grid.cellSizeX));
  const cMax = Math.min(grid.width - 1, Math.ceil((pad.centerEasting + reach - grid.originX) / grid.cellSizeX));
  const rMin = Math.max(0, Math.floor((grid.originY - (pad.centerNorthing + reach)) / grid.cellSizeY));
  const rMax = Math.min(grid.height - 1, Math.ceil((grid.originY - (pad.centerNorthing - reach)) / grid.cellSizeY));

  let sumZ = 0;
  let cnt = 0;
  for (let r = rMin; r <= rMax; r++) {
    const ny = grid.originY - (r + 0.5) * grid.cellSizeY;
    const dy = ny - pad.centerNorthing;
    for (let c = cMin; c <= cMax; c++) {
      const ex = grid.originX + (c + 0.5) * grid.cellSizeX;
      const dx = ex - pad.centerEasting;
      const lx = dx * cosNeg - dy * sinNeg;
      const ly = dx * sinNeg + dy * cosNeg;
      if (Math.abs(lx) <= hw && Math.abs(ly) <= hd) {
        const z = grid.dtm[r * grid.width + c];
        if (Number.isFinite(z)) {
          sumZ += z;
          cnt++;
        }
      }
    }
  }
  return cnt > 0 ? Number((sumZ / cnt).toFixed(2)) : pad.targetElevationM;
}

/**
 * Computes a live exact grading mode comparison (Best-Fit vs Auto-Terrace vs Flat Pad) in < 12 ms.
 */
function compareGradingStrategies(options: {
  grid: DemGridData;
  slopePct: Float32Array;
  slopeBreakdown: SlopeBreakdown;
  hydrology: HydrologyResult | null;
  cutFillParams: CutFillParams;
  costRates: CivilCostRates;
  designPads: DesignPad[];
}): { mode: GradingMode; label: string; cutM3: number; costAud: number }[] {
  const modes: { mode: GradingMode; label: string }[] = [
    { mode: 'best-fit', label: 'Best-Fit Plane' },
    { mode: 'auto-terrace', label: 'Auto-Terrace' },
    { mode: 'flat-pad', label: 'Flat Pad (0%)' },
  ];

  return modes.map(({ mode, label }) => {
    const res = solveBulkEarthworks({
      dtm: options.grid.dtm,
      slopePct: options.slopePct,
      siteMask: options.grid.siteMask,
      width: options.grid.width,
      height: options.grid.height,
      originX: options.grid.originX,
      originY: options.grid.originY,
      cellSizeX: options.grid.cellSizeX,
      cellSizeY: options.grid.cellSizeY,
      polygonAreaM2: options.grid.polygonAreaM2,
      params: { ...options.cutFillParams, gradingMode: mode },
      designPads: options.designPads,
    });
    const est = computeCivilCostEstimate({
      cutFillStats: res.stats,
      slopeBreakdown: options.slopeBreakdown,
      hydrology: options.hydrology,
      rates: options.costRates,
    });
    return {
      mode,
      label,
      cutM3: Math.round(res.stats.totalCutM3),
      costAud: Math.round(est.totalSiteworksAud),
    };
  });
}

/**
 * Parses direct natural-language edits targeting an existing DesignPad (e.g.
 * "drop Pad 1 RL by 0.8m", "raise it 1.2m", "set RL to 71.5m", "switch to retaining wall",
 * "set batter to 1V:1H", "rotate 20 deg", "resize pad to 35x25m", "balance pad 1", "delete pad 1").
 */
function tryParseDirectPadEdit(options: {
  q: string;
  ql: string;
  designPads: DesignPad[];
  selectedPadId?: string | null;
  grid: DemGridData;
  slopePct: Float32Array;
  slopeBreakdown: SlopeBreakdown;
  hydrology: HydrologyResult | null;
  cutFillParams: CutFillParams;
  costRates: CivilCostRates;
  datumDisclaimer: string;
}): CopilotTurnResult | null {
  const { q, ql, designPads, selectedPadId, grid, datumDisclaimer } = options;
  if (designPads.length === 0) return null;

  // A. Clear all pads
  if (/\b(clear|remove|delete)\s+(all\s+)?pads\b/i.test(ql)) {
    return {
      mode: 'deterministic',
      answer: `Cleared all **${designPads.length}** graded building pad(s) and restored bulk earthworks to base **${options.cutFillParams.gradingMode}** grading.\n• ${datumDisclaimer}`,
      autoExecute: { type: 'clear_pads', label: 'Clear All Pads' },
      actions: [{ type: 'auto_place_pad', label: 'Place Optimal Pad' }],
    };
  }

  const target = resolveTargetPad(q, designPads, selectedPadId);
  if (!target) return null;

  // B. Delete a single pad
  if (/\b(delete|remove)\b.*\b(pad|it|that)\b/i.test(ql)) {
    return {
      mode: 'deterministic',
      answer: `Removed **${target.name}** (${Math.round(target.widthM)}×${Math.round(target.depthM)} m, RL ${target.targetElevationM.toFixed(1)} m) and recalculated bulk cut/fill volumes.\n• ${datumDisclaimer}`,
      autoExecute: { type: 'remove_pad', label: `Remove ${target.name}`, padId: target.id },
      actions: [{ type: 'auto_place_pad', label: 'Place Optimal Pad' }],
    };
  }

  // C. Edit existing pad properties (can combine multiple edits in one sentence!)
  const patch: Partial<DesignPad> = {};
  const changes: string[] = [];

  // 1. Relative RL change: "drop/lower [pad/it/rl] by 0.8m" or "raise/lift by 1.2m"
  const dropMatch = ql.match(/\b(drop|lower|cut\s+down|reduce)\b[^0-9-]{0,28}(?:by\s+)?(\d+(?:\.\d+)?)\s*m\b/i);
  const raiseMatch = ql.match(/\b(raise|lift|increase|bump\s+up)\b[^0-9-]{0,28}(?:by\s+)?(\d+(?:\.\d+)?)\s*m\b/i);
  const setRlMatch = ql.match(/\b(?:set\s+(?:its\s+|pad\s*\d*\s*)?)?(?:rl|elevation|level)\s*(?:to|=|at)\s*(-?\d+(?:\.\d+)?)\s*m?\b/i);

  if (dropMatch) {
    const delta = Math.min(25, Math.max(0.05, Number(dropMatch[2])));
    const nextRl = Number((target.targetElevationM - delta).toFixed(2));
    patch.targetElevationM = nextRl;
    changes.push(`dropped RL by ${delta.toFixed(1)} m to **RL ${nextRl.toFixed(1)} m**`);
  } else if (raiseMatch) {
    const delta = Math.min(25, Math.max(0.05, Number(raiseMatch[2])));
    const nextRl = Number((target.targetElevationM + delta).toFixed(2));
    patch.targetElevationM = nextRl;
    changes.push(`raised RL by ${delta.toFixed(1)} m to **RL ${nextRl.toFixed(1)} m**`);
  } else if (setRlMatch) {
    const nextRl = Number(setRlMatch[1]);
    if (Number.isFinite(nextRl) && nextRl >= grid.minDtm - 25 && nextRl <= grid.maxDtm + 25) {
      patch.targetElevationM = Number(nextRl.toFixed(2));
      changes.push(`set elevation to **RL ${nextRl.toFixed(1)} m**`);
    }
  } else if (/\b(re-?balance|balance)\b.*\b(pad|it|rl|spoil)\b/i.test(ql) && !/\b(place|find|new|create|add)\b/i.test(ql)) {
    const balRl = computeBalancedPadRl(grid, target);
    patch.targetElevationM = balRl;
    changes.push(`re-balanced elevation to **RL ${balRl.toFixed(1)} m**`);
  }

  // 2. Batter / Retaining Wall change (supports per-edge N/E/S/W overrides!)
  const wantsRetaining = /\b(retaining\s*wall|vertical\s*wall|vertical\s*edge|retaining\s*batter|retaining)\b/i.test(ql) &&
    /\b(switch|set|make|change|convert|use|add|to)\b/i.test(ql);
  const batterMatch = ql.match(/\b1\s*v?\s*[:/]\s*(\d+(?:\.\d+)?)\s*h?\b/i);
  const dirMatch = ql.match(/\b(north|south|east|west)\s*(?:edge|side|wall|face|batter)\b/i);

  if (dirMatch && (wantsRetaining || batterMatch)) {
    const dirWord = dirMatch[1].toLowerCase();
    const dirKey = dirWord[0] as 'n' | 'e' | 's' | 'w';
    const nextEdgeVal = wantsRetaining ? 0 : Math.max(0.5, Math.min(6, Number(batterMatch![1])));
    patch.edgeBatters = {
      ...(target.edgeBatters ?? {}),
      [dirKey]: nextEdgeVal,
    };
    changes.push(
      nextEdgeVal === 0
        ? `set **${dirWord.toUpperCase()} edge** to **Vertical Retaining Wall (0H)**`
        : `set **${dirWord.toUpperCase()} edge** batter to **1V:${nextEdgeVal}H**`,
    );
  } else if (wantsRetaining) {
    const cutOnly = /\bcut\b/i.test(ql) && !/\bfill\b/i.test(ql);
    const fillOnly = /\bfill\b/i.test(ql) && !/\bcut\b/i.test(ql);
    if (cutOnly) {
      patch.cutBatterRatio = 0;
      changes.push('switched cut edge to **Vertical Retaining Wall (0H)**');
    } else if (fillOnly) {
      patch.fillBatterRatio = 0;
      changes.push('switched fill edge to **Vertical Retaining Wall (0H)**');
    } else {
      patch.cutBatterRatio = 0;
      patch.fillBatterRatio = 0;
      changes.push('switched cut & fill edges to **Vertical Retaining Walls (0H)**');
    }
  } else if (batterMatch) {
    const ratio = Math.max(0.5, Math.min(6, Number(batterMatch[1])));
    const cutOnly = /\bcut\b/i.test(ql) && !/\bfill\b/i.test(ql);
    const fillOnly = /\bfill\b/i.test(ql) && !/\bcut\b/i.test(ql);
    if (cutOnly) {
      patch.cutBatterRatio = ratio;
      changes.push(`set cut batter to **1V:${ratio}H**`);
    } else if (fillOnly) {
      patch.fillBatterRatio = ratio;
      changes.push(`set fill batter to **1V:${ratio}H**`);
    } else {
      patch.cutBatterRatio = ratio;
      patch.fillBatterRatio = ratio;
      changes.push(`set cut & fill batters to **1V:${ratio}H**`);
    }
  }

  // 3. Rotation edit: "rotate [pad/it] 15 deg" or "rotate to 45 deg"
  const rotToMatch = ql.match(/\brotate\b[^0-9-]{0,20}\bto\s+(-?\d{1,3})\s*(?:deg|°)?\b/i);
  const rotByMatch = ql.match(/\brotate\b[^0-9-]{0,20}(?:by\s+)?(-?\d{1,3})\s*(?:deg|°)\b/i);
  if (rotToMatch) {
    const deg = Math.max(-180, Math.min(180, Number(rotToMatch[1])));
    patch.rotationDeg = deg;
    changes.push(`rotated to **${deg}°**`);
  } else if (rotByMatch) {
    const delta = Number(rotByMatch[1]);
    let nextDeg = Math.round(target.rotationDeg + delta);
    while (nextDeg > 180) nextDeg -= 360;
    while (nextDeg < -180) nextDeg += 360;
    patch.rotationDeg = nextDeg;
    changes.push(`rotated by ${delta > 0 ? `+${delta}` : delta}° to **${nextDeg}°**`);
  }

  // 4. Resize existing pad (only when explicitly resizing/changing existing pad, NOT placing a new one)
  const wantsResize = /\b(resize|expand|shrink|widen|change|make)\b/i.test(ql) && !/\b(place|find|new|add|create)\b/i.test(ql);
  if (wantsResize) {
    const dims = parseRequestedPadDimensions(q);
    if (dims.widthM && dims.depthM) {
      patch.widthM = dims.widthM;
      patch.depthM = dims.depthM;
      changes.push(`resized footprint to **${dims.widthM}×${dims.depthM} m**`);
    }
  }

  if (changes.length === 0) return null;

  // Preview exact updated cut/fill & cost deterministically so Gemini reports live post-edit volumes!
  const updatedPad: DesignPad = { ...target, ...patch };
  const nextPads = designPads.map((p) => (p.id === target.id ? updatedPad : p));
  const nextSolve = solveBulkEarthworks({
    dtm: grid.dtm,
    slopePct: options.slopePct,
    siteMask: grid.siteMask,
    width: grid.width,
    height: grid.height,
    originX: grid.originX,
    originY: grid.originY,
    cellSizeX: grid.cellSizeX,
    cellSizeY: grid.cellSizeY,
    polygonAreaM2: grid.polygonAreaM2,
    params: options.cutFillParams,
    designPads: nextPads,
  });
  const nextCost = computeCivilCostEstimate({
    cutFillStats: nextSolve.stats,
    slopeBreakdown: options.slopeBreakdown,
    hydrology: options.hydrology,
    rates: options.costRates,
  });
  const padVol = nextSolve.stats.padVolumes?.find((v) => v.padId === target.id);

  const answer = [
    `**Updated ${target.name}:** ${changes.join(', ')}.`,
    `• **Updated Pad Earthworks:** ${Math.round(padVol?.cutM3 ?? 0).toLocaleString('en-AU')} m³ cut / ${Math.round(padVol?.fillM3 ?? 0).toLocaleString('en-AU')} m³ fill at **RL ${updatedPad.targetElevationM.toFixed(1)} m** (${Math.round(updatedPad.widthM)}×${Math.round(updatedPad.depthM)} m, rot ${Math.round(updatedPad.rotationDeg)}°).`,
    `• **Site Totals & Retaining:** Bulk cut ${Math.round(nextSolve.stats.totalCutM3).toLocaleString('en-AU')} m³ · fill ${Math.round(nextSolve.stats.totalFillM3).toLocaleString('en-AU')} m³ · retaining wall max ${nextSolve.stats.retainingWallMaxHeightM.toFixed(1)} m · Est. **${formatAudCompact(nextCost.totalSiteworksAud)}**.`,
    `• ${datumDisclaimer}`,
  ].join('\n');

  return {
    mode: 'deterministic',
    answer,
    autoExecute: {
      type: 'update_pad',
      label: `Apply edit to ${target.name}`,
      padId: target.id,
      patch,
    },
    actions: [
      { type: 'open_3d_pad', label: 'Inspect Updated Pad in 3D' },
      { type: 'toggle_spot_grid', label: 'Show Cut/Fill Spot Depths', visible: true },
    ],
  };
}

/**
 * 100% Deterministic Physical Site Intelligence Copilot (runs locally in < 12 ms with zero API key)
 * and builds executable workspace/3D actions for natural-language commands.
 */
export function runDeterministicCopilot(options: {
  question: string;
  telemetry: SiteTelemetrySnapshot;
  grid: DemGridData;
  slopePct: Float32Array;
  suitabilityGrid?: Float32Array | null;
  slopeBreakdown: SlopeBreakdown;
  hydrology: HydrologyResult | null;
  cutFillParams: CutFillParams;
  costRates: CivilCostRates;
  designPads: DesignPad[];
  selectedPadId?: string | null;
  siteAwareness: SiteAwarenessReport | null;
  retainingSummary?: StructuralRetainingSummary | null;
}): CopilotTurnResult {
  const { question, telemetry, siteAwareness, retainingSummary } = options;
  const q = question.trim();
  const ql = q.toLowerCase();

  const datumDisclaimer =
    options.grid.sourceType === 'gem15'
      ? `Datum note: ${telemetry.resolutionM}m Google GEM-15 (${telemetry.verticalDatum}) is pre-feasibility screening only — verify kerb, invert, and flood freeboard levels via licensed sub-metre AHD survey.`
      : `Datum note: ${telemetry.sourceLabel} (${telemetry.resolutionM}m · ${telemetry.verticalDatum}) bare-earth surface.`;

  // 1. Strict Anti-Hallucination Statutory Planning / RLV Guardrail
  if (STATUTORY_TRAP_REGEX.test(q)) {
    const answer = [
      `CutSheet AU is strictly a physical topography, hydrology, solar, and earthworks engineering studio — it does not speculate on statutory council planning zones, setbacks, subdivision lot yields, or RLV development profit.`,
      ``,
      `**Measured Physical Facts (${telemetry.siteName}):**`,
      `• **Terrain & Slope:** ${telemetry.areaHa} ha, ${telemetry.reliefM} m relief (${telemetry.minDtmM}–${telemetry.maxDtmM} m), avg ${telemetry.avgSlopePct}% slope, **${telemetry.usableUnder15Pct}%** ≤15% grade (${telemetry.sweetSpotAreaHa} ha Sweet-Spot ≥70/100).`,
      `• **Solar & Drainage:** ${telemetry.dominantAspect} dominant aspect; ${telemetry.streamReachCount} D8 flow reaches and ${telemetry.totalPondingM3.toLocaleString('en-AU')} m³ natural ponding storage (${telemetry.pondingBasinCount} basins).`,
      `• **Bulk Earthworks (${telemetry.gradingMode}):** ${telemetry.totalCutM3.toLocaleString('en-AU')} m³ cut / ${telemetry.totalFillM3.toLocaleString('en-AU')} m³ fill (est. ${formatAudCompact(telemetry.estSiteworksAud)} or ${formatAudCompact(telemetry.estCostPerHaAud)}/ha).`,
      `• ${datumDisclaimer}`,
    ].join('\n');

    return {
      mode: 'deterministic',
      isStatutoryRefusal: true,
      answer,
      actions: [
        { type: 'set_lens', label: 'View Sweet-Spot Map', lens: 'sweetspot' },
        { type: 'auto_place_pad', label: 'Place Optimal Pad' },
      ],
    };
  }

  // 2. Direct Pad-Editing Command (multi-turn follow-up on active pad!)
  const directPadEdit = tryParseDirectPadEdit({
    q,
    ql,
    designPads: options.designPads,
    selectedPadId: options.selectedPadId,
    grid: options.grid,
    slopePct: options.slopePct,
    slopeBreakdown: options.slopeBreakdown,
    hydrology: options.hydrology,
    cutFillParams: options.cutFillParams,
    costRates: options.costRates,
    datumDisclaimer,
  });
  if (directPadEdit) {
    return directPadEdit;
  }

  // 2b. Full Physical Stress-Test Command
  if (/\b(stress[\s-]?test|full\s+audit|audit\s+everything|run\s+all\s+checks)\b/i.test(ql)) {
    return {
      mode: 'deterministic',
      answer: [
        `**Running Autonomous Full Physical Stress-Test (${telemetry.siteName}):**`,
        `• Benchmarking all 4 grading strategies (Best-Fit, Max-Grade, Flat Slab, Auto-Terrace), 1% AEP Storm Flood Mitigation Proof (Natural vs Proposed), 21 Jun Winter Solstice sun hours, Geotech Rock strata, >1m/>2m retaining walls, and off-site upslope catchment inflows.`,
        `• ${datumDisclaimer}`,
      ].join('\n'),
      autoExecute: { type: 'run_stress_test', label: 'Run Full Physical Stress-Test' },
      actions: [
        { type: 'open_3d_storm', label: 'Inspect 3D Flood Proof' },
        { type: 'export_pdf', label: 'Export Engineering PDF' },
      ],
    };
  }

  // 2c. Multi-Pad Zero-Spoil Pareto Optimizer Command
  if (/\b(pareto|multi[\s-]?pad|two\s+pads|2\s+pads|three\s+pads|3\s+pads|optimi[sz]e\s+pads)\b/i.test(ql)) {
    const dimMatches = [...q.matchAll(/(\d{1,3})\s*(?:m\s*)?[x×*]\s*(\d{1,3})\s*m?/gi)];
    const padSpecs =
      dimMatches.length >= 2
        ? dimMatches.slice(0, 3).map((m, i) => ({
            name: i === 0 ? 'Pad 1 (Main)' : `Pad ${i + 1}`,
            widthM: Math.max(8, Math.min(180, Number(m[1]))),
            depthM: Math.max(8, Math.min(180, Number(m[2]))),
          }))
        : [
            { name: 'Pad 1 (Main)', widthM: 28, depthM: 18 },
            { name: 'Pad 2 (Secondary)', widthM: 16, depthM: 12 },
          ];

    return {
      mode: 'deterministic',
      answer: [
        `**Multi-Pad Zero-Spoil Pareto Optimizer (${padSpecs.map((s) => `${s.widthM}×${s.depthM}m`).join(' + ')}):**`,
        `• Generating 3 non-overlapping physical layout presets (**Min Earthworks**, **Balanced Zero-Spoil**, and **Max Solar & Dry**) across ${telemetry.areaHa} ha in < 65 ms.`,
        `• Review and switch between Pareto presets in the **Earthworks** inspector tab.`,
        `• ${datumDisclaimer}`,
      ].join('\n'),
      autoExecute: {
        type: 'run_pareto_optimize',
        label: `Optimize ${padSpecs.length} Pads (Pareto)`,
        padSpecs,
      },
      actions: [{ type: 'open_3d_pad', label: 'Inspect Multi-Pad 3D' }],
    };
  }

  // 2d. Geotech Rock Strata & Borehole Cost Audit
  if (/\b(rock|basalt|shale|geotech|borehole|strata|subsurface|hammer|rippable)\b/i.test(ql)) {
    const enableRock = /\b(enable|turn\s+on|show|activate|model)\b/i.test(ql);
    const answer = telemetry.geotechEnabled
      ? [
          `**Subsurface Geotech & Rock Excavation Audit (${telemetry.siteName}):**`,
          `• **Model Basis:** ${telemetry.geotechHonestyLabel ?? 'Parametric Assumption'} (always verify depths with licensed geotechnical logs).`,
          `• **Rock Cut Volumes:** **${telemetry.weatheredRockCutM3.toLocaleString('en-AU')} m³** weathered rock · **${telemetry.hardRockCutM3.toLocaleString('en-AU')} m³** hard rock hammer excavation.`,
          `• **Estimated Rock Cost Extra:** **${formatAudCompact(telemetry.rockExtraAud)}** embedded in total earthworks (**${formatAudCompact(telemetry.estSiteworksAud)}**).`,
          `• ${datumDisclaimer}`,
        ].join('\n')
      : [
          `**Subsurface Geotech & Rock Strata Model (${telemetry.siteName}):**`,
          `• Subsurface 4-layer strata modeling (Topsoil / Soil-Clay / Weathered Rock / Hard Rock Hammer) is ready in the **Earthworks** tab and **3D Studio** cutaway.`,
          `• Enable it below to split your **${telemetry.totalCutM3.toLocaleString('en-AU')} m³** gross cut into exact rock horizons and place borehole pins (\`BH-1\`, \`BH-2\`).`,
          `• ${datumDisclaimer}`,
        ].join('\n');

    return {
      mode: 'deterministic',
      answer,
      autoExecute: enableRock ? { type: 'toggle_geotech_strata', label: 'Enable Geotech Strata', enabled: true } : undefined,
      actions: [
        { type: 'toggle_geotech_strata', label: telemetry.geotechEnabled ? 'View Strata in 3D' : 'Enable Geotech Rock Strata', enabled: true },
        { type: 'open_3d_slice', label: 'Inspect 3D Subsurface Cutaway' },
      ],
    };
  }

  // 2e. 21 Jun Winter Solstice Sun Hours & Off-Site Catchment Inflows
  if (/\b(winter\s*sun|solstice|sun\s*hours|overshadow|ridge\s*shadow|upslope|external\s*catchment|off[\s-]?site\s*(flow|catchment|inflow))\b/i.test(ql)) {
    const solarLine =
      telemetry.minWinterSunHours !== null
        ? `• **21 Jun Winter Solstice Solar Access:** **${telemetry.minWinterSunHours.toFixed(1)} hrs** direct winter sun (08:00–16:00 raymarched across full surrounding terrain & canopy buffer).`
        : `• **Solar Orientation:** Dominant **${telemetry.dominantAspect}** aspect across ${telemetry.areaHa} ha.`;
    const extLine =
      telemetry.externalInflowCount > 0
        ? `• **Off-Site Upslope Catchment Inflow:** **${telemetry.externalCatchmentHa.toFixed(2)} ha** draining into the site across **${telemetry.externalInflowCount}** boundary entry portal(s).`
        : `• **Off-Site Upslope Catchment:** No concentrated external D8 creek channels crossing the site perimeter within the surrounding terrain buffer.`;
    return {
      mode: 'deterministic',
      answer: [
        `**Surrounding Context Hydrology & Winter Solar Audit (${telemetry.siteName}):**`,
        solarLine,
        extLine,
        `• **On-Site Ponding:** ${telemetry.pondingBasinCount} basins (~${telemetry.totalPondingM3.toLocaleString('en-AU')} m³).`,
        `• ${datumDisclaimer}`,
      ].join('\n'),
      actions: [
        { type: 'open_3d_storm', label: 'Open 3D Context & Storm Sim' },
        { type: 'set_lens', label: 'View Solar Aspect Lens', lens: 'aspect' },
      ],
    };
  }

  // 2f. Field GPS Stakeout Mode
  if (/\b(gps|stakeout|field\s*mode|walk\s*site|on[\s-]?site\s*walk)\b/i.test(ql)) {
    return {
      mode: 'deterministic',
      answer: `Activated **Field GPS Cut/Fill Stakeout HUD** for ${telemetry.siteName} — displays real-time standing elevation vs Design Grade (\`CUT\` / \`FILL\` in metres), local slope %, and rock depth margin (includes Simulate Walk mode for desktop verification; consumer phone GPS is ±3–8 m horizontal accuracy).\n• ${datumDisclaimer}`,
      autoExecute: { type: 'toggle_field_stakeout', label: 'Launch Field GPS Stakeout', active: true },
      actions: [{ type: 'toggle_spot_grid', label: 'Show Cut/Fill Spot Grid', visible: true }],
    };
  }

  // 3. Cut/Fill Spot-Depth Grid Toggle Command
  if (/\b(spot\s*depth|spot\s*grid|depth\s*grid|cut\s*\/?\s*fill\s*grid|spot\s*label)\b/i.test(ql)) {
    const hide = /\b(hide|off|disable|clear)\b/i.test(ql);
    return {
      mode: 'deterministic',
      answer: `${hide ? 'Hidden' : 'Enabled'} the **Cut/Fill Spot-Depth Grid** overlay across ${telemetry.siteName} (showing exact Cut \`C\` / Fill \`F\` depths in metres across the active **${telemetry.gradingMode}** grade).\n• ${datumDisclaimer}`,
      autoExecute: {
        type: 'toggle_spot_grid',
        label: hide ? 'Hide Spot-Depth Grid' : 'Show Spot-Depth Grid',
        visible: !hide,
      },
      actions: [{ type: 'set_lens', label: 'Switch to Cut/Fill Heatmap', lens: 'cutfill' }],
    };
  }

  // 4. Structural Retaining Wall (>1.0m / >2.0m) Audit Command
  if (/\b(retaining|wall\s*height|structural\s*wall|over\s*1\s*m|>\s*1\s*m|>\s*2\s*m)\b/i.test(ql) && !/\bcompare\b/i.test(ql)) {
    const gt1 = retainingSummary?.gt1mLengthM ?? 0;
    const band12 = retainingSummary?.band1to2mLengthM ?? 0;
    const gt2 = retainingSummary?.gt2mLengthM ?? 0;
    const maxH = Math.max(retainingSummary?.maxHeightM ?? 0, telemetry.retainingMaxHeightM);
    const answer =
      gt1 > 0.5
        ? [
            `**Structural Retaining Wall Audit (${telemetry.siteName}):**`,
            `• **>1.0 m Certification Threshold:** **${gt1.toFixed(1)} linear m** total edge height >1.0 m (**${band12.toFixed(1)} m** in 1.0–2.0 m amber band · **${gt2.toFixed(1)} m** heavy >2.0 m crimson band).`,
            `• **Peak Wall Height:** **${maxH.toFixed(1)} m** maximum differential (${Math.round(retainingSummary?.totalFaceAreaM2 ?? 0)} m² exposed face area).`,
            `• **Highlight Layers:** Highlighted directly on the 2D map, 3D Studio mesh, and exported to DXF layers \`RETAINING_WALL_GT1M\` / \`RETAINING_WALL_GT2M\`.`,
            `• ${datumDisclaimer}`,
          ].join('\n')
        : [
            `**Structural Retaining Wall Audit (${telemetry.siteName}):**`,
            `• Currently **0.0 linear m** of explicit pad/terrace edges exceed the **1.0 m** structural retaining threshold under **${telemetry.gradingMode}** mode.`,
            `• Place a graded building pad or switch to **Auto-Terrace** to inspect live >1.0 m (Amber) and >2.0 m (Crimson) structural retaining segments.`,
            `• ${datumDisclaimer}`,
          ].join('\n');

    return {
      mode: 'deterministic',
      answer,
      actions: [
        { type: 'set_grading_mode', label: 'Test Auto-Terrace', mode: 'auto-terrace' },
        { type: 'open_3d_pad', label: 'Inspect Walls in 3D' },
      ],
    };
  }

  // 5. Compare Grading Strategies (Best-Fit vs Auto-Terrace vs Flat Pad)
  if (/(compare|terrace|flat[\s-]?pad|best[\s-]?fit|cheapest|save|saving|grading\s*(mode|strateg)|retaining\s*cost|earthworks\s*cost)/i.test(ql)) {
    const cmp = compareGradingStrategies(options);
    const sorted = [...cmp].sort((a, b) => a.costAud - b.costAud);
    const cheapest = sorted[0];
    const priciest = sorted[sorted.length - 1];
    const savingsAud = Math.max(0, priciest.costAud - cheapest.costAud);

    const answer = [
      `**Live Grading Strategy Comparison (${telemetry.areaHa} ha):**`,
      ...cmp.map(
        (c) =>
          `• **${c.label}:** ${c.cutM3.toLocaleString('en-AU')} m³ cut · Est. **${formatAudCompact(c.costAud)}**`,
      ),
      `• **Lowest-Cost Strategy:** **${cheapest.label}** saves est. **${formatAudCompact(savingsAud)}** vs ${priciest.label} on bulk earthworks and retaining walls.`,
      `• ${datumDisclaimer}`,
    ].join('\n');

    return {
      mode: 'deterministic',
      answer,
      actions: [
        { type: 'set_grading_mode', label: `Switch to ${cheapest.label}`, mode: cheapest.mode },
        { type: 'open_3d_slice', label: 'Inspect 3D Cross-Section' },
      ],
    };
  }

  // 6. Optimal Building Pad & Zero-Spoil RL Command
  if (/(pad|sweet.?spot|flattest|driest|best spot|where.*build|building envelope|balance.*rl|zero.*spoil|optimi[sz]e)/i.test(ql)) {
    const dims = parseRequestedPadDimensions(q);
    const opt =
      (dims.widthM !== undefined || dims.depthM !== undefined) && options.suitabilityGrid
        ? findOptimalPadCandidate({
            grid: options.grid,
            slopePct: options.slopePct,
            suitabilityGrid: options.suitabilityGrid,
            hydrology: options.hydrology,
            requestedWidthM: dims.widthM,
            requestedDepthM: dims.depthM,
          }) ?? siteAwareness?.optimalPad
        : siteAwareness?.optimalPad;

    const action: CopilotAction = {
      type: 'auto_place_pad',
      label: dims.widthM ? `Place Optimal ${dims.widthM}×${dims.depthM}m Pad` : 'Place Optimal Balanced Pad',
      widthM: dims.widthM,
      depthM: dims.depthM,
    };

    const answer = opt
      ? [
          `**Optimal Physical Envelope Located (${opt.suitabilityScore}/100 Sweet-Spot):**`,
          `• **Footprint & Balanced RL:** ${opt.widthM}×${opt.depthM} m pad balanced to **RL ${opt.targetElevationM.toFixed(1)} m** for near-zero spoil haulage.`,
          `• **Site Conditions:** ${opt.meanSlopePct.toFixed(1)}% local slope · ${opt.dominantAspect} solar orientation · ${opt.flowClearanceScore}% stormwater channel clearance.`,
          `• **Earthworks Impact:** ~${Math.round(opt.estCutM3).toLocaleString('en-AU')} m³ pad cut vs ~${Math.round(opt.estFillM3).toLocaleString('en-AU')} m³ pad fill. Placing pad now and updating 2D/3D volumes.`,
          `• ${datumDisclaimer}`,
        ].join('\n')
      : `Calculated physical suitability across ${telemetry.areaHa} ha (${telemetry.sweetSpotAreaHa} ha rated Sweet-Spot ≥70/100). ${datumDisclaimer}`;

    return {
      mode: 'deterministic',
      answer,
      autoExecute: action,
      actions: [
        { type: 'open_3d_pad', label: 'Inspect Pad in 3D (100% Morph)' },
        { type: 'set_lens', label: 'Show Sweet-Spot Heatmap', lens: 'sweetspot' },
      ],
    };
  }

  // 7. Storm Flood / Overland Drainage Command
  if (/(storm|flood|rain|aep|ponding|drainage|water|swale|bund|basin|overland|hydrology)/i.test(ql)) {
    const openStorm: CopilotAction = { type: 'open_3d_storm', label: 'Launch 3D Storm Sim' };
    const wantsImmediateLaunch = /\b(launch|open|run|start)\b.*\b(3d|sim|storm)\b/i.test(ql);
    const answer = [
      `**Overland Hydrology & Storm Readiness (${telemetry.siteName}):**`,
      `• **D8 Catchment Network:** ${telemetry.streamReachCount} concentrated flow channels traced across ${telemetry.areaHa} ha (${telemetry.externalCatchmentHa.toFixed(2)} ha upslope off-site catchment across ${telemetry.externalInflowCount} entry portal${telemetry.externalInflowCount === 1 ? '' : 's'}).`,
      `• **Natural Ponding Pockets:** ${telemetry.pondingBasinCount} enclosed depressions storing **${telemetry.totalPondingM3.toLocaleString('en-AU')} m³** (max natural depth ${telemetry.maxBasinDepthM.toFixed(2)} m).`,
      `• **Next Step:** Launch the **3D Shallow-Water Storm Simulator** below to paint \`+Bund (1.5m)\` diversion ridges and **Commit to Design Grade** with live Before/After flood mitigation proof.`,
      `• ${datumDisclaimer}`,
    ].join('\n');

    return {
      mode: 'deterministic',
      answer,
      autoExecute: wantsImmediateLaunch ? openStorm : undefined,
      actions: [openStorm, { type: 'set_lens', label: 'Show Elevation Ramp', lens: 'elevation' }],
    };
  }

  // 8. Cross-Section / Slice Command
  if (/(slice|section|profile|cutaway)/i.test(ql)) {
    const openSlice: CopilotAction = { type: 'open_3d_slice', label: 'Open 3D Section Slicer' };
    const wantsImmediateLaunch = /\b(launch|open|show|run)\b.*\b(3d|slice|section)\b/i.test(ql);
    return {
      mode: 'deterministic',
      answer: `Ready to inspect the live GPU **3D Cross-Section Slicer** across ${telemetry.siteName} (${telemetry.reliefM} m total relief, ${telemetry.minDtmM}–${telemetry.maxDtmM} m). Scrub bearing and position to compare Existing DTM vs Proposed / Pad levels and subsurface rock strata in real time.\n\n${datumDisclaimer}`,
      autoExecute: wantsImmediateLaunch ? openSlice : undefined,
      actions: [openSlice],
    };
  }

  // 9. Executive Physical Site Awareness & Risk Memo (or General Site Brief)
  const flagsLines = (siteAwareness?.flags ?? []).map(
    (f) => `• **${f.title} (${f.metric}):** ${f.detail}`,
  );
  const memo = [
    `CUTSHEET AU — PHYSICAL SITE AWARENESS BRIEF`,
    `Site: ${telemetry.siteName} | Area: ${telemetry.areaHa} ha | CRS: EPSG:${telemetry.epsg}`,
    `Elevation: ${telemetry.minDtmM}–${telemetry.maxDtmM} m (${telemetry.reliefM} m relief) | Source: ${telemetry.sourceLabel} (${telemetry.resolutionM}m · ${telemetry.verticalDatum})`,
    `Topography: Avg slope ${telemetry.avgSlopePct}% (max ${telemetry.maxSlopePct}%), ${telemetry.usableUnder15Pct}% ≤15% grade, ${telemetry.dominantAspect} solar aspect, ${telemetry.minWinterSunHours !== null ? `${telemetry.minWinterSunHours}h 21 Jun winter sun, ` : ''}${telemetry.sweetSpotAreaHa} ha Sweet-Spot (peak ${telemetry.suitabilityPeak}/100).`,
    `Hydrology: ${telemetry.streamReachCount} D8 overland reaches, ${telemetry.externalCatchmentHa} ha off-site upslope inflow (${telemetry.externalInflowCount} portals), ${telemetry.pondingBasinCount} ponding basins (${telemetry.totalPondingM3.toLocaleString('en-AU')} m³, max depth ${telemetry.maxBasinDepthM} m).`,
    `Bulk Earthworks (${telemetry.gradingMode}): Cut ${telemetry.totalCutM3.toLocaleString('en-AU')} m³ / Fill ${telemetry.totalFillM3.toLocaleString('en-AU')} m³ / Net ${telemetry.netSpoilM3 >= 0 ? '+' : ''}${telemetry.netSpoilM3.toLocaleString('en-AU')} m³ (~${telemetry.truckLoadsNet} loads) | Retaining >1m: ${telemetry.retainingGt1mM}m (max ${telemetry.retainingMaxHeightM}m) | Est. ${formatAudCompact(telemetry.estSiteworksAud)} (${formatAudCompact(telemetry.estCostPerHaAud)}/ha) | Grading Score ${telemetry.gradingScore}/100.`,
    ...(siteAwareness?.flags ?? []).map((f) => `- [${f.severity.toUpperCase()}] ${f.title} (${f.metric}): ${f.detail}`),
    datumDisclaimer,
  ].join('\n');

  const answer = [
    `**Physical Site Awareness Brief — ${telemetry.siteName}:**`,
    `• **Topography & Solar:** ${telemetry.areaHa} ha · ${telemetry.reliefM} m relief · ${telemetry.avgSlopePct}% avg slope (${telemetry.usableUnder15Pct}% ≤15%) · **${telemetry.dominantAspect}** aspect${telemetry.minWinterSunHours !== null ? ` (${telemetry.minWinterSunHours.toFixed(1)}h winter sun)` : ''}.`,
    ...flagsLines.slice(0, 3),
    `• **Earthworks Estimate:** ${formatAudCompact(telemetry.estSiteworksAud)} (${formatAudCompact(telemetry.estCostPerHaAud)}/ha, Grading Score ${telemetry.gradingScore}/100).`,
    `• ${datumDisclaimer}`,
  ].join('\n');

  return {
    mode: 'deterministic',
    answer,
    copyableMemo: memo,
    actions: [
      { type: 'run_stress_test', label: 'Run Full Stress-Test' },
      { type: 'auto_place_pad', label: 'Auto-Place Optimal Pad' },
      { type: 'open_3d_storm', label: 'Run 3D Storm Sim' },
      { type: 'export_pdf', label: 'Export Engineering PDF' },
    ],
  };
}

/**
 * Hybrid Multimodal Multi-Turn Query Runner:
 * 1. Computes exact deterministic actions, direct pad edits, & anti-hallucination check in < 12 ms.
 * 2. Sends multi-turn `history`, fresh `telemetry`, optional compressed canvas `visionImageBase64`,
 *    and `deterministicContext` to `/api/site-awareness` (12s cold-start-safe timeout) so live
 *    Gemini 3.5 Flash-Lite Vision grounds its engineering response visually & numerically.
 */
export async function askSiteAwarenessCopilot(options: {
  question: string;
  history?: CopilotHistoryTurn[];
  visionImageBase64?: string | null;
  telemetry: SiteTelemetrySnapshot;
  grid: DemGridData;
  slopePct: Float32Array;
  suitabilityGrid?: Float32Array | null;
  slopeBreakdown: SlopeBreakdown;
  hydrology: HydrologyResult | null;
  cutFillParams: CutFillParams;
  costRates: CivilCostRates;
  designPads: DesignPad[];
  selectedPadId?: string | null;
  siteAwareness: SiteAwarenessReport | null;
  retainingSummary?: StructuralRetainingSummary | null;
  signal?: AbortSignal;
}): Promise<CopilotTurnResult> {
  const local = runDeterministicCopilot(options);
  if (local.isStatutoryRefusal) {
    return local;
  }

  try {
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), 12_000);
    const onParentAbort = () => ctrl.abort();
    options.signal?.addEventListener('abort', onParentAbort);

    const res = await fetch('/api/site-awareness', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: ctrl.signal,
      body: JSON.stringify({
        question: options.question,
        history: (options.history ?? []).slice(-8),
        telemetry: options.telemetry,
        deterministicContext: local.answer,
        visionImageBase64: options.visionImageBase64 || undefined,
      }),
    });

    window.clearTimeout(timer);
    options.signal?.removeEventListener('abort', onParentAbort);

    if (res.ok) {
      const data = (await res.json()) as {
        mode?: 'deterministic' | 'gemini' | 'openai' | 'anthropic';
        visionUsed?: boolean;
        answer?: string | null;
      };
      if (data.answer && data.mode && data.mode !== 'deterministic') {
        return {
          ...local,
          mode: data.mode,
          visionUsed: Boolean(data.visionUsed),
          answer: data.answer,
        };
      }
    } else {
      const errBody = (await res.json().catch(() => null)) as { error?: string } | null;
      if (typeof errBody?.error === 'string' && errBody.error.trim()) {
        return {
          ...local,
          aiNotice: errBody.error.trim(),
        };
      }
    }
  } catch {
    // Graceful fallback to instant local deterministic physical reasoning engine
  }

  return local;
}
