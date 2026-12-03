import { jsPDF } from 'jspdf';
import { formatAudCompact } from './costEngine';
import { formatEpsgName } from './crs';
import type {
  CivilCostEstimate,
  CutFillParams,
  CutFillStats,
  DemGridData,
  DesignPad,
  ExternalCatchmentSummary,
  HydrologyResult,
  PadSolarAudit,
  ProgressReconciliationResult,
  SiteAwarenessReport,
  SlopeBreakdown,
  StructuralRetainingSummary,
  SubsurfaceStrataSummary,
} from '../types/terrain';

function fmtNum(val: number, digits = 0): string {
  if (!Number.isFinite(val)) return '—';
  return val.toLocaleString('en-AU', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

/**
 * Exports an executive 2-Page Metric Site Awareness, Hydrology, Multi-Pad Earthworks & 3D Terrain Dossier PDF.
 */
export function exportEarthworksPdf(options: {
  siteName: string;
  grid: DemGridData;
  cutFillStats: CutFillStats;
  cutFillParams: CutFillParams;
  slopeBreakdown: SlopeBreakdown;
  hydrology: HydrologyResult | null;
  costEstimate?: CivilCostEstimate | null;
  designPads?: DesignPad[];
  siteAwareness?: SiteAwarenessReport | null;
  retainingSummary?: StructuralRetainingSummary | null;
  subsurfaceStrata?: SubsurfaceStrataSummary | null;
  externalCatchment?: ExternalCatchmentSummary | null;
  padSolarAudits?: PadSolarAudit[];
  progressReconciliation?: ProgressReconciliationResult | null;
  mapSnapshotDataUrl: string | null;
  studio3DSnapshotDataUrl?: string | null;
}): void {
  const {
    siteName,
    grid,
    cutFillStats,
    cutFillParams,
    slopeBreakdown,
    hydrology,
    costEstimate,
    designPads = [],
    siteAwareness = null,
    retainingSummary = null,
    subsurfaceStrata = null,
    externalCatchment = null,
    padSolarAudits = [],
    progressReconciliation = null,
    mapSnapshotDataUrl,
    studio3DSnapshotDataUrl = null,
  } = options;

  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  const pageW = 210;
  const pageH = 297;
  const margin = 12;
  const contentW = pageW - margin * 2;
  const nowStr = new Date().toLocaleDateString('en-AU', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });

  // =========================================================================
  // PAGE 1 — SITE TOPOGRAPHY, HYDROLOGY & BULK EARTHWORKS SUMMARY
  // =========================================================================
  doc.setFillColor(15, 23, 42);
  doc.rect(0, 0, pageW, 25, 'F');
  doc.setFillColor(56, 189, 248);
  doc.rect(0, 25, pageW, 1, 'F');

  doc.setTextColor(248, 250, 252);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13.5);
  doc.text('CutSheet AU — Site Awareness & Earthworks Engineering Dossier', margin, 11);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.2);
  doc.setTextColor(148, 163, 184);
  doc.text(`Site: ${siteName || 'Custom Site Polygon'}  |  Generated: ${nowStr}  |  Page 1 of 2`, margin, 17.2);
  doc.text(
    `Source: ${grid.sourceLabel}  |  CRS: ${formatEpsgName(grid.epsg)}  |  GSD: ${grid.cellSizeX.toFixed(1)}m (${grid.verticalDatum ?? 'EGM96'})`,
    margin,
    22,
  );

  let y = 30;

  // Map Snapshot Frame
  const mapH = 74;
  doc.setFillColor(17, 24, 39);
  doc.setDrawColor(51, 65, 85);
  doc.rect(margin, y, contentW, mapH, 'FD');

  if (mapSnapshotDataUrl) {
    try {
      doc.addImage(mapSnapshotDataUrl, 'PNG', margin + 0.5, y + 0.5, contentW - 1, mapH - 1, undefined, 'FAST');
    } catch {
      doc.setTextColor(148, 163, 184);
      doc.setFontSize(9);
      doc.text('Map snapshot unavailable (WebGL canvas export blocked)', margin + 45, y + mapH / 2);
    }
  } else {
    doc.setTextColor(148, 163, 184);
    doc.setFontSize(9);
    doc.text('Map preview snapshot not captured', margin + 62, y + mapH / 2);
  }

  y += mapH + 5;

  // Section 1: Bulk Cut & Fill & Civil Cost Summary
  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  const scoreBadge = costEstimate
    ? `   [Site Grading Score: ${costEstimate.developability.score}/100 — ${costEstimate.developability.rating}]`
    : '';
  doc.text(`1. Bulk Earthworks, Graded Pads & Civil Cost Summary${scoreBadge}`, margin, y);
  y += 2;
  doc.setDrawColor(203, 213, 225);
  doc.line(margin, y, pageW - margin, y);
  y += 3.5;

  const netLabel = cutFillStats.netSpoilM3 >= 0 ? 'Net Spoil Export' : 'Net Fill Import';

  const kpiCards: { label: string; value: string; sub: string; accent: [number, number, number] }[] = [
    {
      label: 'SITE AREA / <=15%',
      value: `${fmtNum(cutFillStats.siteAreaHa, 2)} ha`,
      sub: `${fmtNum(cutFillStats.siteAreaM2, 0)} m² · ${costEstimate ? `${costEstimate.usablePct.toFixed(0)}% <=15%` : ''}`,
      accent: [14, 165, 233],
    },
    {
      label: 'TOTAL CUT / FILL',
      value: `${fmtNum(cutFillStats.totalCutM3, 0)} m³`,
      sub: `Fill ${fmtNum(cutFillStats.totalFillM3, 0)} m³ · ${cutFillStats.actualRatio.toFixed(2)}:1`,
      accent: [220, 38, 38],
    },
    {
      label: netLabel.toUpperCase(),
      value: `${fmtNum(Math.abs(cutFillStats.netSpoilM3), 0)} m³`,
      sub: `~${fmtNum(cutFillStats.truckLoadsNet, 0)} truck & dog (@20m³)`,
      accent: [37, 99, 235],
    },
    {
      label: 'EST. EARTHWORKS (AUD)',
      value: costEstimate ? formatAudCompact(costEstimate.totalSiteworksAud) : '—',
      sub: costEstimate
        ? `${formatAudCompact(costEstimate.costPerHaAud)}/ha · ${designPads.length} custom pad${designPads.length === 1 ? '' : 's'}`
        : 'Rates not configured',
      accent: [16, 185, 129],
    },
  ];

  const cardGap = 3;
  const cardW = (contentW - cardGap * 3) / 4;
  const cardH = 21;

  kpiCards.forEach((card, i) => {
    const cx = margin + i * (cardW + cardGap);
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(203, 213, 225);
    doc.roundedRect(cx, y, cardW, cardH, 1.5, 1.5, 'FD');
    doc.setFillColor(card.accent[0], card.accent[1], card.accent[2]);
    doc.rect(cx, y, cardW, 1.4, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.6);
    doc.setTextColor(100, 116, 139);
    doc.text(card.label, cx + 2.2, y + 5.8);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(15, 23, 42);
    doc.text(card.value, cx + 2.2, y + 12.4);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.8);
    doc.setTextColor(71, 85, 105);
    doc.text(card.sub, cx + 2.2, y + 18);
  });

  y += cardH + 4.5;

  const modeLabel =
    cutFillParams.gradingMode === 'auto-terrace'
      ? `Auto-Terrace (${cutFillStats.terraceCount} benches @ ${cutFillParams.terraceBenchWidthM}m)`
      : cutFillParams.gradingMode === 'flat-pad'
        ? 'Flat Pad (0.0%)'
        : cutFillParams.gradingMode === 'max-grade'
          ? `Max Grade (${cutFillParams.maxGradePct.toFixed(1)}%)`
          : 'Least-Squares Best-Fit Plane';

  const padSummaryStr =
    designPads.length > 0
      ? `${designPads.length} pads (${designPads.map((p) => `${p.name} RL ${p.targetElevationM.toFixed(1)}m`).slice(0, 2).join(', ')})`
      : 'None (Bulk surface only)';

  const retainingAuditStr =
    retainingSummary && retainingSummary.gt1mLengthM > 0.5
      ? `${fmtNum(retainingSummary.gt1mLengthM, 1)}m >1m (${fmtNum(retainingSummary.gt2mLengthM, 1)}m >2m · max ${retainingSummary.maxHeightM.toFixed(1)}m)`
      : costEstimate
        ? `${fmtNum(costEstimate.retainingWallLengthEstM, 0)} lm (${formatAudCompact(costEstimate.retainingWallAud)})`
        : '—';

  const rockStr = subsurfaceStrata
    ? `Weathered ${fmtNum(subsurfaceStrata.weatheredRockCutM3, 0)}m³ · Hard ${fmtNum(subsurfaceStrata.hardRockCutM3, 0)}m³ (${formatAudCompact(subsurfaceStrata.rockExtraAud)})`
    : 'Flat % rock allowance';
  const extCatchStr = externalCatchment && externalCatchment.inflowCount > 0
    ? `${fmtNum(externalCatchment.externalCatchmentHa, 2)} ha (${externalCatchment.inflowCount} upslope entries)`
    : 'No major off-site inflow channels';
  const solarStr = padSolarAudits.length > 0
    ? `${Math.min(...padSolarAudits.map((s) => s.winterSunHours)).toFixed(1)}h / ${padSolarAudits[0].maxPossibleHours.toFixed(1)}h (21 Jun)`
    : slopeBreakdown.aspect?.dominantLabel ?? '—';
  const progressStr = progressReconciliation
    ? `${progressReconciliation.earthworksCompletionPct.toFixed(0)}% complete · Stockpile ${fmtNum(progressReconciliation.stockpileTonnes, 0)} t`
    : padSummaryStr;

  const leftRows: [string, string][] = [
    ['Grading Strategy', modeLabel],
    ['Max Cut / Max Fill Depth', `${fmtNum(cutFillStats.maxCutDepthM, 2)} m  /  ${fmtNum(cutFillStats.maxFillDepthM, 2)} m`],
    ['Design Grade / Relief', `${fmtNum(cutFillStats.designGradePct, 2)}%  (Relief ${fmtNum(grid.maxDtm - grid.minDtm, 1)} m)`],
    ['Retaining Audit (>1m / >2m)', retainingAuditStr],
    ['Subsurface Rock Cut', rockStr],
    ['Pads / As-Built Progress', progressStr],
  ];

  const rightRows: [string, string][] = [
    ['Avg / Max Site Slope', `${fmtNum(slopeBreakdown.avgSlopePct, 2)}%  /  ${fmtNum(slopeBreakdown.maxSlopePct, 1)}%`],
    ['Elevation Range', `${fmtNum(grid.minDtm, 1)} m  to  ${fmtNum(grid.maxDtm, 1)} m`],
    ['21 Jun Winter Sun / Aspect', `${solarStr} (${slopeBreakdown.aspect?.dominantLabel ?? '—'})`],
    ['Canopy >2m / Low DTM Conf.', `${fmtNum(slopeBreakdown.canopyCoverOver2mPct, 1)}%  (${fmtNum(slopeBreakdown.lowConfidenceHa, 2)} ha >5m)`],
    ['Natural Ponding Basins', hydrology ? `${hydrology.basins.length} basins (~${fmtNum(hydrology.totalDepressionVolumeM3, 0)} m³)` : 'Not computed'],
    ['Off-Site Upslope Inflow', extCatchStr],
  ];

  const colW = (contentW - 6) / 2;
  doc.setFontSize(7.6);

  for (let i = 0; i < leftRows.length; i++) {
    const ry = y + i * 6;
    if (i % 2 === 0) {
      doc.setFillColor(241, 245, 249);
      doc.rect(margin, ry - 3.8, contentW, 5.8, 'F');
    }
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(71, 85, 105);
    doc.text(leftRows[i][0], margin + 2, ry);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(15, 23, 42);
    doc.text(leftRows[i][1], margin + colW - 2, ry, { align: 'right' });

    const rx = margin + colW + 6;
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(71, 85, 105);
    doc.text(rightRows[i][0], rx + 2, ry);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(15, 23, 42);
    doc.text(rightRows[i][1], rx + colW - 2, ry, { align: 'right' });
  }

  y += leftRows.length * 6 + 5;

  // Section 2: Civil Slope Classification Breakdown
  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.text('2. Topographic Slope Classification Breakdown', margin, y);
  y += 2;
  doc.setDrawColor(203, 213, 225);
  doc.line(margin, y, pageW - margin, y);
  y += 5;

  const slopeBands: {
    label: string;
    pct: number;
    ha: number;
    color: [number, number, number];
  }[] = [
    { label: '0–5% (Flat — Easy Grading)', pct: slopeBreakdown.flatPct, ha: slopeBreakdown.flatHa, color: [34, 197, 94] },
    { label: '5–10% (Moderate — Minor Cut/Fill)', pct: slopeBreakdown.moderatePct, ha: slopeBreakdown.moderateHa, color: [234, 179, 8] },
    { label: '10–15% (Benching / Retaining Walls)', pct: slopeBreakdown.benchingPct, ha: slopeBreakdown.benchingHa, color: [249, 115, 22] },
    { label: '>15% (Steep — Heavy Earthworks)', pct: slopeBreakdown.steepPct, ha: slopeBreakdown.steepHa, color: [239, 68, 68] },
  ];

  const barH = 7;
  let bx = margin;
  for (const band of slopeBands) {
    const segW = (band.pct / 100) * contentW;
    if (segW > 0.2) {
      doc.setFillColor(band.color[0], band.color[1], band.color[2]);
      doc.rect(bx, y, segW, barH, 'F');
      bx += segW;
    }
  }
  doc.setDrawColor(148, 163, 184);
  doc.rect(margin, y, contentW, barH, 'S');
  y += barH + 5;

  doc.setFontSize(8);
  slopeBands.forEach((band, idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const lx = margin + col * (colW + 6);
    const ly = y + row * 6.5;
    doc.setFillColor(band.color[0], band.color[1], band.color[2]);
    doc.rect(lx, ly - 3, 3.5, 3.5, 'F');
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(30, 41, 59);
    doc.text(band.label, lx + 5.5, ly);
    doc.setFont('helvetica', 'bold');
    doc.text(`${band.pct.toFixed(1)}% (${band.ha.toFixed(2)} ha)`, lx + colW - 1, ly, {
      align: 'right',
    });
  });

  // Footer Attribution & Elevation Datum Honesty Notice (Reusable Helper)
  const renderAttributionFooter = () => {
    const footerY = pageH - 28;
    doc.setFillColor(241, 245, 249);
    doc.setDrawColor(148, 163, 184);
    doc.roundedRect(margin, footerY, contentW, 21, 1.5, 1.5, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.8);
    doc.setTextColor(15, 23, 42);
    doc.text('Elevation Source, Vertical Datum & Survey Verification Notice', margin + 3, footerY + 4.8);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.9);
    doc.setTextColor(71, 85, 105);
    if (grid.sourceType === 'qld-lidar' || grid.sourceType === 'nsw-lidar') {
      doc.text(
        grid.attribution ?? `Public Australian LiDAR DEM (${grid.cellSizeX.toFixed(1)}m GSD, AHD).`,
        margin + 3,
        footerY + 9.2,
      );
      doc.text(
        `Streamed at ${grid.cellSizeX.toFixed(1)}m GSD on Australian Height Datum (AHD). Verify kerb, invert & boundary levels with a licensed feature survey.`,
        margin + 3,
        footerY + 13.0,
      );
    } else if (grid.sourceType === 'local-geotiff') {
      doc.text(
        `Uploaded Survey GeoTIFF (${grid.sourceLabel}, ${grid.cellSizeX.toFixed(2)}m GSD).`,
        margin + 3,
        footerY + 9.2,
      );
      doc.text(
        'Verify vertical datum (AHD/local) and geodetic control against licensed surveyor certification prior to detailed civil design.',
        margin + 3,
        footerY + 13.0,
      );
    } else {
      doc.text(
        'Elevation data produced by Google (GEM-15, CC-BY 4.0) — 15 m native GSD on EGM96 vertical datum (uncalibrated to AHD).',
        margin + 3,
        footerY + 9.2,
      );
      doc.text(
        'Do not use 15 m GEM-15 for kerb grades, ramp tie-ins, or flood freeboard; upload licensed sub-metre LiDAR/survey GeoTIFF for detailed civil design.',
        margin + 3,
        footerY + 13.0,
      );
    }
    doc.text(
      'Preliminary site earthworks & topography analysis only — verify with licensed feature survey, DBYD underground asset check, and 12d / Civil 3D engineering.',
      margin + 3,
      footerY + 17.0,
      { maxWidth: contentW - 6 },
    );
  };

  renderAttributionFooter();

  // =========================================================================
  // PAGE 2 — DEVELOPMENT AWARENESS RISK RADAR, PAD SCHEDULE & 3D MODEL VIEW
  // =========================================================================
  doc.addPage('a4', 'portrait');

  doc.setFillColor(15, 23, 42);
  doc.rect(0, 0, pageW, 22, 'F');
  doc.setFillColor(20, 184, 166);
  doc.rect(0, 22, pageW, 1, 'F');

  doc.setTextColor(248, 250, 252);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12.5);
  doc.text('Development Awareness — Physical Risk Radar & Multi-Pad Schedule', margin, 10.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(148, 163, 184);
  doc.text(`Site: ${siteName || 'Custom Site Polygon'}  |  Generated: ${nowStr}  |  Page 2 of 2`, margin, 16.8);

  let y2 = 28;

  // Section 3: 3D Site Studio Render OR Solar Aspect / Suitability Summary
  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.text('3. Physical Site Intelligence & 3D Terrain Model', margin, y2);
  y2 += 2;
  doc.setDrawColor(203, 213, 225);
  doc.line(margin, y2, pageW - margin, y2);
  y2 += 3.5;

  if (studio3DSnapshotDataUrl) {
    const imgH = 72;
    doc.setFillColor(8, 12, 19);
    doc.setDrawColor(51, 65, 85);
    doc.rect(margin, y2, contentW, imgH, 'FD');
    try {
      const fmt = studio3DSnapshotDataUrl.startsWith('data:image/jpeg') ? 'JPEG' : 'PNG';
      doc.addImage(studio3DSnapshotDataUrl, fmt, margin + 0.5, y2 + 0.5, contentW - 1, imgH - 1, undefined, 'FAST');
    } catch {
      doc.setTextColor(148, 163, 184);
      doc.setFontSize(8.5);
      doc.text('3D Studio viewport preview could not be embedded.', margin + 52, y2 + imgH / 2);
    }
    y2 += imgH + 5;
  } else if (slopeBreakdown.aspect) {
    // Crisp 8-Sector Solar Aspect + Sweet-Spot Box when 3D Studio was not yet opened
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(203, 213, 225);
    doc.roundedRect(margin, y2, contentW, 28, 1.5, 1.5, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(15, 23, 42);
    doc.text(`8-Sector Southern Hemisphere Solar Aspect (${slopeBreakdown.aspect.dominantLabel})`, margin + 3, y2 + 6);

    const a = slopeBreakdown.aspect;
    const dirs: [string, number][] = [
      ['N', a.n], ['NE', a.ne], ['E', a.e], ['SE', a.se],
      ['S', a.s], ['SW', a.sw], ['W', a.w], ['NW', a.nw],
    ];
    const bw = (contentW - 10) / 8;
    dirs.forEach(([lbl, pct], idx) => {
      const x0 = margin + 5 + idx * bw;
      doc.setFillColor(idx === 0 || idx === 1 || idx === 7 ? 245 : 56, idx === 0 || idx === 1 || idx === 7 ? 158 : 189, idx === 0 || idx === 1 || idx === 7 ? 11 : 248);
      const hBar = Math.max(1.5, (pct / 60) * 10);
      doc.rect(x0 + 3, y2 + 20 - Math.min(10, hBar), bw - 6, Math.min(10, hBar), 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7);
      doc.setTextColor(51, 65, 85);
      doc.text(`${lbl} ${pct.toFixed(0)}%`, x0 + bw * 0.5, y2 + 24.5, { align: 'center' });
    });
    y2 += 33;
  }

  // Section 4: Development Awareness Physical Risk Radar
  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  const peakText = siteAwareness
    ? `   [Peak Suitability: ${siteAwareness.suitabilityPeak}/100 · Sweet-Spot Area: ${siteAwareness.sweetSpotAreaHa.toFixed(2)} ha]`
    : '';
  doc.text(`4. Development Awareness Physical Risk Radar${peakText}`, margin, y2);
  y2 += 2;
  doc.setDrawColor(203, 213, 225);
  doc.line(margin, y2, pageW - margin, y2);
  y2 += 4;

  const pdfSafe = (s: string) =>
    s
      .replace(/≤/g, '<=')
      .replace(/≥/g, '>=')
      .replace(/×/g, 'x')
      .replace(/[—–]/g, '-')
      .replace(/·/g, '|');

  if (siteAwareness) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(51, 65, 85);
    const headlineLines = doc.splitTextToSize(pdfSafe(siteAwareness.headline), contentW);
    doc.text(headlineLines, margin, y2);
    y2 += headlineLines.length * 4 + 3;

    const sevStyles: Record<string, { fill: [number, number, number]; stroke: [number, number, number]; tag: string }> = {
      risk: { fill: [254, 242, 242], stroke: [239, 68, 68], tag: 'RISK' },
      caution: { fill: [255, 251, 235], stroke: [245, 158, 11], tag: 'CAUTION' },
      optimal: { fill: [236, 253, 245], stroke: [16, 185, 129], tag: 'OPTIMAL' },
      info: { fill: [240, 249, 255], stroke: [14, 165, 233], tag: 'INFO' },
    };

    for (const flag of siteAwareness.flags.slice(0, 5)) {
      const st = sevStyles[flag.severity] ?? sevStyles.info;
      doc.setFillColor(st.fill[0], st.fill[1], st.fill[2]);
      doc.setDrawColor(st.stroke[0], st.stroke[1], st.stroke[2]);
      doc.roundedRect(margin, y2, contentW, 13.5, 1.2, 1.2, 'FD');

      doc.setFillColor(st.stroke[0], st.stroke[1], st.stroke[2]);
      doc.rect(margin, y2, 1.8, 13.5, 'F');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.8);
      doc.setTextColor(15, 23, 42);
      doc.text(pdfSafe(`[${st.tag}] ${flag.title}`), margin + 4, y2 + 4.8);

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.setTextColor(st.stroke[0], st.stroke[1], st.stroke[2]);
      doc.text(pdfSafe(flag.metric), pageW - margin - 3, y2 + 4.8, { align: 'right' });

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.2);
      doc.setTextColor(71, 85, 105);
      doc.text(pdfSafe(flag.detail), margin + 4, y2 + 9.8, { maxWidth: contentW - 8 });

      y2 += 15.5;
    }
  } else {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text('Physical site suitability awareness summary not computed for this grid.', margin, y2 + 4);
    y2 += 10;
  }

  y2 += 2;

  // Section 5: Multi-Pad & Batter Earthworks Schedule
  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.text(`5. Custom Graded Pads & Batter Schedule (${designPads.length} Placed)`, margin, y2);
  y2 += 2;
  doc.setDrawColor(203, 213, 225);
  doc.line(margin, y2, pageW - margin, y2);
  y2 += 4.5;

  if (designPads.length === 0) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    const optNote = siteAwareness?.optimalPad
      ? `No custom pads placed yet. Recommended zero-spoil envelope: ${siteAwareness.optimalPad.widthM}×${siteAwareness.optimalPad.depthM}m @ RL ${siteAwareness.optimalPad.targetElevationM.toFixed(1)}m (${siteAwareness.optimalPad.suitabilityScore}/100 Sweet-Spot).`
      : 'No custom graded pads placed — bulk surface grading only.';
    doc.text(optNote, margin, y2 + 2, { maxWidth: contentW });
  } else {
    // Table Header
    doc.setFillColor(15, 23, 42);
    doc.rect(margin, y2 - 3.2, contentW, 5.8, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.2);
    doc.setTextColor(248, 250, 252);
    const colsX = [margin + 2, margin + 40, margin + 68, margin + 90, margin + 114, margin + 138, margin + 162, margin + 184];
    doc.text('Pad Name', colsX[0], y2);
    doc.text('Footprint', colsX[1], y2);
    doc.text('RL (m)', colsX[2], y2);
    doc.text('Batter', colsX[3], y2);
    doc.text('Cut (m³)', colsX[4], y2);
    doc.text('Fill (m³)', colsX[5], y2);
    doc.text('Net (m³)', colsX[6], y2);
    doc.text('Wall', colsX[7], y2, { align: 'right' });
    y2 += 5.8;

    const volById = new Map((cutFillStats.padVolumes ?? []).map((pv) => [pv.padId, pv]));
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.3);

    for (let i = 0; i < Math.min(designPads.length, 8); i++) {
      const p = designPads[i];
      const pv = volById.get(p.id);
      if (i % 2 === 0) {
        doc.setFillColor(241, 245, 249);
        doc.rect(margin, y2 - 3.6, contentW, 5.5, 'F');
      }
      doc.setTextColor(15, 23, 42);
      doc.text(p.name.slice(0, 18), colsX[0], y2);
      doc.text(`${p.widthM}×${p.depthM}m`, colsX[1], y2);
      doc.text(`${p.targetElevationM.toFixed(1)}`, colsX[2], y2);
      doc.text(p.cutBatterRatio === 0 ? 'Wall' : `1:${p.cutBatterRatio}`, colsX[3], y2);
      doc.text(pv ? fmtNum(pv.cutM3, 0) : '—', colsX[4], y2);
      doc.text(pv ? fmtNum(pv.fillM3, 0) : '—', colsX[5], y2);
      doc.text(pv ? `${pv.netM3 >= 0 ? '+' : ''}${fmtNum(pv.netM3, 0)}` : '—', colsX[6], y2);
      doc.text(pv && pv.retainingWallAreaM2 > 0 ? `${fmtNum(pv.retainingWallAreaM2, 0)}m²` : '—', colsX[7], y2, {
        align: 'right',
      });
      y2 += 5.5;
    }
  }

  renderAttributionFooter();

  const slug = (siteName || 'site')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  doc.save(`cutsheet-au-${slug || 'report'}.pdf`);
}

/**
 * Exports the metric XYZ grid CSV for all valid cells inside the site polygon.
 * Header: easting,northing,dtm_m,dsm_m,ndsm_m,proposed_grade_m,cut_fill_m
 */
export function exportMetricCsv(options: {
  siteName: string;
  grid: DemGridData;
  proposedGrid: Float32Array | null;
  cutFillGrid: Float32Array | null;
}): void {
  const { siteName, grid, proposedGrid, cutFillGrid } = options;
  const csvAttr =
    grid.sourceType === 'qld-lidar' || grid.sourceType === 'nsw-lidar'
      ? (grid.attribution ?? `Public Australian LiDAR DEM (${grid.cellSizeX.toFixed(1)}m GSD, Vertical Datum: AHD)`)
      : grid.sourceType === 'local-geotiff'
        ? `User-supplied Survey GeoTIFF (${grid.sourceLabel}, ${grid.cellSizeX.toFixed(2)}m GSD) — verify vertical datum against licensed feature survey`
        : 'Elevation data produced by Google (GEM-15, CC-BY 4.0) — 15m GSD on EGM96 vertical datum (uncalibrated to AHD), pre-feasibility screening only';
  const lines: string[] = [
    `# CutSheet AU Metric XYZ Export | CRS: EPSG:${grid.epsg} | Vertical Datum: ${grid.verticalDatum ?? (grid.sourceType === 'local-geotiff' ? 'LocalSurvey' : 'EGM96')} | Source: ${grid.sourceLabel}`,
    `# Attribution: ${csvAttr}`,
    'easting,northing,dtm_m,dsm_m,ndsm_m,proposed_grade_m,cut_fill_m',
  ];

  for (let r = 0; r < grid.height; r++) {
    const northing = grid.originY - (r + 0.5) * grid.cellSizeY;
    for (let c = 0; c < grid.width; c++) {
      const idx = r * grid.width + c;
      if (grid.siteMask[idx] !== 1) continue;
      const dtmV = grid.dtm[idx];
      if (!Number.isFinite(dtmV)) continue;

      const easting = grid.originX + (c + 0.5) * grid.cellSizeX;
      const dsmV = Number.isFinite(grid.dsm[idx]) ? grid.dsm[idx] : dtmV;
      const ndsmV = Number.isFinite(grid.ndsm[idx]) ? grid.ndsm[idx] : 0;
      const propV = proposedGrid && Number.isFinite(proposedGrid[idx]) ? proposedGrid[idx] : Number.NaN;
      const cfV = cutFillGrid && Number.isFinite(cutFillGrid[idx]) ? cutFillGrid[idx] : Number.NaN;

      lines.push(
        [
          easting.toFixed(2),
          northing.toFixed(2),
          dtmV.toFixed(3),
          dsmV.toFixed(3),
          ndsmV.toFixed(3),
          Number.isFinite(propV) ? propV.toFixed(3) : '',
          Number.isFinite(cfV) ? cfV.toFixed(3) : '',
        ].join(','),
      );
    }
  }

  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const slug = (siteName || 'site')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  a.href = url;
  a.download = `cutsheet-au-${slug || 'grid'}-epsg${grid.epsg}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
