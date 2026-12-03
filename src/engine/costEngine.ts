import type {
  CivilCostEstimate,
  CivilCostRates,
  CutFillStats,
  DevelopabilityScore,
  HydrologyResult,
  SlopeBreakdown,
  SubsurfaceStrataSummary,
} from '../types/terrain';

export const DEFAULT_CIVIL_COST_RATES: CivilCostRates = {
  bulkCutToFillAudPerM3: 14,
  spoilExportAudPerM3: 42,
  fillImportAudPerM3: 38,
  rockAllowancePct: 10,
  rockExtraAudPerM3: 65,
  topsoilStripAudPerM2: 3.2,
  retainingWallAudPerM2: 520,
  targetLotsPerHa: 15,
};

function safeRate(v: number, fallback: number, maxVal = 10000): number {
  if (!Number.isFinite(v)) return fallback;
  return Math.max(0, Math.min(maxVal, v));
}

/**
 * Computes pure physical civil earthworks & retaining wall cost estimate ($ AUD)
 * plus a transparent 0–100 Physical Terrain Grading Score based solely on topography,
 * cut/fill depth, natural ponding volume, and canopy bare-earth confidence.
 */
export function computeCivilCostEstimate(options: {
  cutFillStats: CutFillStats;
  slopeBreakdown: SlopeBreakdown;
  hydrology?: HydrologyResult | null;
  rates: CivilCostRates;
  subsurfaceStrata?: SubsurfaceStrataSummary | null;
}): CivilCostEstimate {
  const { cutFillStats, slopeBreakdown, hydrology, rates, subsurfaceStrata } = options;

  const rCutFill = safeRate(rates.bulkCutToFillAudPerM3, DEFAULT_CIVIL_COST_RATES.bulkCutToFillAudPerM3);
  const rExport = safeRate(rates.spoilExportAudPerM3, DEFAULT_CIVIL_COST_RATES.spoilExportAudPerM3);
  const rImport = safeRate(rates.fillImportAudPerM3, DEFAULT_CIVIL_COST_RATES.fillImportAudPerM3);
  const rRockPct = safeRate(rates.rockAllowancePct, DEFAULT_CIVIL_COST_RATES.rockAllowancePct, 100);
  const rRockExtra = safeRate(rates.rockExtraAudPerM3, DEFAULT_CIVIL_COST_RATES.rockExtraAudPerM3);
  const rTopsoil = safeRate(rates.topsoilStripAudPerM2, DEFAULT_CIVIL_COST_RATES.topsoilStripAudPerM2);
  const rRetaining = safeRate(rates.retainingWallAudPerM2, DEFAULT_CIVIL_COST_RATES.retainingWallAudPerM2);

  const grossHa = Math.max(0.01, cutFillStats.siteAreaHa);
  const usablePct = Math.max(0, Math.min(100, 100 - slopeBreakdown.steepPct));
  const usableHa = grossHa * (usablePct / 100);

  // 1. Bulk cut-to-fill moved on site (minimum of cut and fill)
  const balancedM3 = Math.min(cutFillStats.totalCutM3, cutFillStats.totalFillM3);
  const bulkEarthworksAud = balancedM3 * rCutFill;

  // 2. Net spoil export (with tip fee) OR engineered fill import
  const netSpoilAud =
    cutFillStats.netSpoilM3 >= 0
      ? cutFillStats.netSpoilM3 * rExport
      : Math.abs(cutFillStats.netSpoilM3) * rImport;

  // 3. Rock / basalt excavation: use 4-layer subsurface strata model when enabled, else flat % allowance
  const rockContingencyAud =
    subsurfaceStrata && Number.isFinite(subsurfaceStrata.rockExtraAud)
      ? subsurfaceStrata.rockExtraAud
      : cutFillStats.totalCutM3 * (rRockPct / 100) * rRockExtra;

  // 4. Topsoil strip (150mm) & respread
  const topsoilStripAud = cutFillStats.siteAreaM2 * rTopsoil;

  // 5. Retaining Walls: use exact terraced/pad geometry when present, else slope-band heuristic
  let retainingWallLengthEstM = cutFillStats.retainingWallLengthM;
  let retainingWallAreaEstM2 = cutFillStats.retainingWallAreaM2;

  if (cutFillStats.terraceCount === 0 && retainingWallAreaEstM2 <= 0) {
    const benchWallLm = slopeBreakdown.benchingHa * 155;
    const steepWallLm = slopeBreakdown.steepHa * 260;
    retainingWallLengthEstM = benchWallLm + steepWallLm;
    retainingWallAreaEstM2 = benchWallLm * 1.1 + steepWallLm * 1.7;
  }
  const retainingWallAud = retainingWallAreaEstM2 * rRetaining;

  const totalSiteworksAud =
    bulkEarthworksAud +
    netSpoilAud +
    rockContingencyAud +
    topsoilStripAud +
    retainingWallAud;

  const costPerHaAud = totalSiteworksAud / grossHa;

  // 6. Compute 0–100 Physical Terrain Grading Score
  // Slope ease (40 pts) + Earthworks intensity (35 pts) + Usable grade share (15 pts) + Ponding/Canopy (10 pts)
  const easySlopeShare = (slopeBreakdown.flatPct + slopeBreakdown.moderatePct * 0.65) / 100;
  const slopeScore = Math.max(0, Math.min(40, easySlopeShare * 40));

  const earthworksDepthM =
    (cutFillStats.totalCutM3 + cutFillStats.totalFillM3) /
    Math.max(1, cutFillStats.siteAreaM2 * 2);
  const earthworksScore = Math.max(0, Math.min(35, 35 * (1 - Math.min(1, earthworksDepthM / 2.6))));

  const usableScore = Math.max(0, Math.min(15, (usablePct / 100) * 15));

  const pondingM3PerHa = (hydrology?.totalDepressionVolumeM3 ?? 0) / grossHa;
  let constraintPenalty = 0;
  if (pondingM3PerHa > 400) constraintPenalty += 5.0;
  else if (pondingM3PerHa > 120) constraintPenalty += 2.5;
  if (slopeBreakdown.canopyCoverOver5mPct > 25) constraintPenalty += 3.0;
  const constraintScore = Math.max(0, 10 - constraintPenalty);

  const score = Math.round(
    Math.max(5, Math.min(99, slopeScore + earthworksScore + usableScore + constraintScore)),
  );

  let rating: DevelopabilityScore['rating'] = 'Optimal';
  let tone: DevelopabilityScore['tone'] = 'emerald';
  if (score < 45) {
    rating = 'High Risk';
    tone = 'red';
  } else if (score < 64) {
    rating = 'Constrained';
    tone = 'orange';
  } else if (score < 80) {
    rating = 'Moderate';
    tone = 'amber';
  }

  const drivers: string[] = [];
  if (slopeBreakdown.steepPct >= 10) {
    drivers.push(`${slopeBreakdown.steepPct.toFixed(0)}% steep (>15%)`);
  } else {
    drivers.push(`Avg slope ${slopeBreakdown.avgSlopePct.toFixed(1)}%`);
  }
  drivers.push(`${usablePct.toFixed(0)}% <=15% grade`);
  if (pondingM3PerHa > 400) drivers.push('Significant natural ponding');
  else if (earthworksDepthM > 1.4) drivers.push('Heavy bulk earthworks');
  else drivers.push('Efficient grading profile');

  return {
    bulkEarthworksAud,
    netSpoilAud,
    rockContingencyAud,
    topsoilStripAud,
    retainingWallAud,
    retainingWallLengthEstM,
    retainingWallAreaEstM2,
    totalSiteworksAud,
    costPerHaAud,
    usableHa,
    usablePct,
    developability: {
      score,
      rating,
      tone,
      summary: drivers.join(' · '),
    },
  };
}

export function formatAudCompact(amount: number): string {
  if (!Number.isFinite(amount)) return '—';
  const abs = Math.abs(amount);
  const sign = amount < 0 ? '-' : '';
  if (abs >= 1_000_000_000) return `${sign}$${(abs / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${sign}$${Math.round(abs / 1_000).toLocaleString('en-AU')}k`;
  return `${sign}$${Math.round(abs).toLocaleString('en-AU')}`;
}

export function formatAudExact(amount: number): string {
  if (!Number.isFinite(amount)) return '—';
  return `$${Math.round(amount).toLocaleString('en-AU')}`;
}
