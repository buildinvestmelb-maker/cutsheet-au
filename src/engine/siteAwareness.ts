import type {
  AwarenessCallout3D,
  AwarenessFlag,
  CivilCostEstimate,
  CutFillStats,
  DemGridData,
  HydrologyResult,
  OptimalPadCandidate,
  SiteAwarenessReport,
  SlopeBreakdown,
} from '../types/terrain';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function aspectSectorLabel(gx: number, gy: number, slopePct: number): string {
  if (!Number.isFinite(slopePct) || slopePct < 1.5) return 'Level (<1.5%)';
  const az = ((Math.atan2(-gx, -gy) * 180) / Math.PI + 360) % 360;
  const labels = ['North', 'North-East', 'East', 'South-East', 'South', 'South-West', 'West', 'North-West'];
  const bin = Math.floor(((az + 22.5) % 360) / 45);
  return `${labels[bin] ?? 'North'}-Facing`;
}

/**
 * Computes a deterministic 0–100 Physical Building Suitability ("Sweet-Spot") raster inside the site mask.
 * Pure physical engineering multi-objective score:
 * - 35% Slope flatness (low excavation/retaining cost)
 * - 25% Stormwater & flood clearance (away from D8 channels & enclosed ponding basins)
 * - 20% Australian Southern-Hemisphere solar orientation (North/NE/NW winter sun favored)
 * - 10% Bulk cut/fill earthworks balance proximity
 * - 10% Bare-earth canopy confidence (penalizes dense >5m nDSM cover)
 */
export function computeSiteSuitabilityGrid(options: {
  width: number;
  height: number;
  dtm: Float32Array;
  ndsm: Float32Array;
  slopePct: Float32Array;
  dzdx: Float32Array;
  dzdy: Float32Array;
  siteMask: Uint8Array;
  flowAccum?: Float32Array | null;
  depressionDepth?: Float32Array | null;
  maxAccum?: number;
  cutFillGrid?: Float32Array | null;
}): Float32Array {
  const {
    width,
    height,
    dtm,
    ndsm,
    slopePct,
    dzdx,
    dzdy,
    siteMask,
    flowAccum,
    depressionDepth,
    maxAccum = 1,
    cutFillGrid,
  } = options;

  const n = width * height;
  const out = new Float32Array(n);
  out.fill(Number.NaN);

  const logMaxAccum = Math.log1p(Math.max(10, maxAccum));

  for (let i = 0; i < n; i++) {
    if (siteMask[i] !== 1) continue;
    const z = dtm[i];
    const s = slopePct[i];
    if (!Number.isFinite(z) || !Number.isFinite(s)) continue;

    // 1. Slope score (0-5% => 100..78, 5-10% => 78..52, 10-15% => 52..26, >15% => <=26)
    const slopeScore = clamp(100 - s * 4.8, 4, 100);

    // 2. Stormwater & Depression clearance score
    let flowScore = 95;
    if (flowAccum && Number.isFinite(flowAccum[i])) {
      const accumNorm = Math.log1p(Math.max(0, flowAccum[i])) / logMaxAccum;
      flowScore = clamp(100 - accumNorm * 82, 8, 100);
    }
    if (depressionDepth && Number.isFinite(depressionDepth[i]) && depressionDepth[i] > 0.05) {
      const pondPenalty = clamp(depressionDepth[i] * 75, 0, 85);
      flowScore = clamp(flowScore - pondPenalty, 2, 100);
    }

    // 3. Southern-Hemisphere solar orientation score (North = 0° best winter sun)
    let solarScore = 90;
    if (s >= 1.5 && Number.isFinite(dzdx[i]) && Number.isFinite(dzdy[i])) {
      const azRad = Math.atan2(-dzdx[i], -dzdy[i]); // 0 = True North
      const northCos = Math.cos(azRad); // +1 North, 0 E/W, -1 South
      solarScore = clamp(68 + northCos * 32, 32, 100);
    }

    // 4. Bulk earthworks balance proximity
    let balanceScore = 82;
    if (cutFillGrid && Number.isFinite(cutFillGrid[i])) {
      balanceScore = clamp(100 - Math.abs(cutFillGrid[i]) * 18, 15, 100);
    }

    // 5. Bare-earth canopy clearance
    let canopyScore = 96;
    const ch = ndsm[i];
    if (Number.isFinite(ch) && ch > 2.0) {
      canopyScore = clamp(100 - (ch - 2.0) * 11, 20, 100);
    }

    out[i] = clamp(
      slopeScore * 0.35 +
        flowScore * 0.25 +
        solarScore * 0.2 +
        balanceScore * 0.1 +
        canopyScore * 0.1,
      0,
      100,
    );
  }

  return out;
}

/**
 * Deterministically searches inside the site polygon for the highest-suitability rectangular building pad
 * envelope and bisects its finished RL so Cut / Fill ≈ 1.05:1 (minimal net spoil haulage).
 */
export function findOptimalPadCandidate(options: {
  grid: DemGridData;
  slopePct: Float32Array;
  suitabilityGrid: Float32Array;
  hydrology?: HydrologyResult | null;
  requestedWidthM?: number;
  requestedDepthM?: number;
}): OptimalPadCandidate | null {
  const { grid, slopePct, suitabilityGrid, hydrology } = options;
  const { width, height, cellSizeX, cellSizeY, dtm, siteMask, originX, originY } = grid;

  const autoSpan = clamp(Math.sqrt(Math.max(250, grid.polygonAreaM2)) * 0.24, 14, 54);
  const widthM = Math.round(clamp(options.requestedWidthM ?? autoSpan, 8, 200) / 2) * 2;
  const depthM = Math.round(clamp(options.requestedDepthM ?? autoSpan * 0.72, 8, 200) / 2) * 2;

  const radC = Math.max(0, Math.round((widthM * 0.5) / Math.max(0.25, cellSizeX)));
  const radR = Math.max(0, Math.round((depthM * 0.5) / Math.max(0.25, cellSizeY)));

  // Adaptive stride so even 400x400 LiDAR grids scan in < 8 ms
  const strideR = Math.max(1, Math.floor(height / 48));
  const strideC = Math.max(1, Math.floor(width / 48));

  let bestScore = -1;
  let bestR = -1;
  let bestC = -1;

  for (let r = 0; r < height; r += strideR) {
    for (let c = 0; c < width; c += strideC) {
      const centerIdx = r * width + c;
      if (siteMask[centerIdx] !== 1) continue;
      const cs = suitabilityGrid[centerIdx];
      if (!Number.isFinite(cs)) continue;

      let sumSuit = 0;
      let totalCells = 0;
      let insideCells = 0;
      const r0 = Math.max(0, r - radR);
      const r1 = Math.min(height - 1, r + radR);
      const c0 = Math.max(0, c - radC);
      const c1 = Math.min(width - 1, c + radC);
      const stepWinR = Math.max(1, Math.floor((r1 - r0 + 1) / 7));
      const stepWinC = Math.max(1, Math.floor((c1 - c0 + 1) / 7));

      for (let rr = r0; rr <= r1; rr += stepWinR) {
        for (let cc = c0; cc <= c1; cc += stepWinC) {
          totalCells++;
          const idx = rr * width + cc;
          if (siteMask[idx] === 1 && Number.isFinite(suitabilityGrid[idx])) {
            insideCells++;
            sumSuit += suitabilityGrid[idx];
          }
        }
      }

      if (totalCells === 0 || insideCells === 0) continue;
      const coverage = insideCells / totalCells;
      if (coverage < 0.6) continue;
      // Favor footprints fully inside the boundary with highest average physical suitability
      const score = (sumSuit / insideCells) * (0.72 + 0.28 * coverage);
      if (score > bestScore) {
        bestScore = score;
        bestR = r;
        bestC = c;
      }
    }
  }

  // Fallback for ultra-small polygons where footprint exceeds polygon width
  if (bestR < 0 || bestC < 0) {
    for (let r = 0; r < height; r++) {
      for (let c = 0; c < width; c++) {
        const idx = r * width + c;
        if (siteMask[idx] !== 1 || !Number.isFinite(suitabilityGrid[idx])) continue;
        if (suitabilityGrid[idx] > bestScore) {
          bestScore = suitabilityGrid[idx];
          bestR = r;
          bestC = c;
        }
      }
    }
  }

  if (bestR < 0 || bestC < 0) return null;

  // Gather footprint elevations and solve exact zero-spoil balanced RL (target Cut:Fill = 1.05:1)
  const r0 = Math.max(0, bestR - radR);
  const r1 = Math.min(height - 1, bestR + radR);
  const c0 = Math.max(0, bestC - radC);
  const c1 = Math.min(width - 1, bestC + radC);
  const elevs: number[] = [];
  let slopeSum = 0;
  let slopeCnt = 0;
  let minZ = Infinity;
  let maxZ = -Infinity;
  let sumGx = 0;
  let sumGy = 0;
  let pondHits = 0;
  let flowNormSum = 0;
  const logMaxAccum = Math.log1p(Math.max(10, hydrology?.maxAccum ?? 10));

  for (let rr = r0; rr <= r1; rr++) {
    for (let cc = c0; cc <= c1; cc++) {
      const idx = rr * width + cc;
      if (siteMask[idx] !== 1) continue;
      const z = dtm[idx];
      if (!Number.isFinite(z)) continue;
      elevs.push(z);
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
      if (Number.isFinite(slopePct[idx])) {
        slopeSum += slopePct[idx];
        slopeCnt++;
      }
      if (hydrology) {
        if (hydrology.depressionDepth[idx] > 0.1) pondHits++;
        flowNormSum += Math.log1p(Math.max(0, hydrology.flowAccum[idx])) / logMaxAccum;
      }
      // Local central difference for dominant pad aspect
      const zL = dtm[rr * width + Math.max(0, cc - 1)];
      const zR = dtm[rr * width + Math.min(width - 1, cc + 1)];
      const zU = dtm[Math.max(0, rr - 1) * width + cc];
      const zD = dtm[Math.min(height - 1, rr + 1) * width + cc];
      if (Number.isFinite(zL) && Number.isFinite(zR)) sumGx += (zR - zL) / (2 * cellSizeX);
      if (Number.isFinite(zU) && Number.isFinite(zD)) sumGy += (zU - zD) / (2 * cellSizeY);
    }
  }

  if (elevs.length === 0) return null;

  let lo = minZ;
  let hi = maxZ;
  let balancedRl = (minZ + maxZ) * 0.5;
  const targetRatio = 1.05;
  for (let iter = 0; iter < 32; iter++) {
    const mid = (lo + hi) * 0.5;
    let cutS = 0;
    let fillS = 0;
    for (let i = 0; i < elevs.length; i++) {
      const d = elevs[i] - mid;
      if (d > 0) cutS += d;
      else fillS -= d;
    }
    if (cutS - targetRatio * fillS > 0) lo = mid;
    else hi = mid;
    balancedRl = mid;
  }

  const roundedRl = Math.round(balancedRl * 10) / 10;
  const cellArea = cellSizeX * cellSizeY;
  let estCutM3 = 0;
  let estFillM3 = 0;
  for (let i = 0; i < elevs.length; i++) {
    const d = elevs[i] - roundedRl;
    if (d > 0) estCutM3 += d * cellArea;
    else estFillM3 += -d * cellArea;
  }

  const u = clamp((bestC + 0.5) / Math.max(1, width), 0.02, 0.98);
  const v = clamp(1 - (bestR + 0.5) / Math.max(1, height), 0.02, 0.98);
  const easting = originX + (bestC + 0.5) * cellSizeX;
  const northing = originY - (bestR + 0.5) * cellSizeY;
  const meanSlopePct = slopeCnt > 0 ? slopeSum / slopeCnt : 0;
  const dominantAspect = aspectSectorLabel(
    sumGx / Math.max(1, elevs.length),
    sumGy / Math.max(1, elevs.length),
    meanSlopePct,
  );
  const meanFlowNorm = elevs.length > 0 ? flowNormSum / elevs.length : 0;
  const flowClearanceScore = Math.round(
    clamp(100 - meanFlowNorm * 75 - (pondHits > 0 ? 35 : 0), 10, 100),
  );
  const suitabilityScore = Math.round(clamp(bestScore, 0, 100));

  const rationale = `Peak suitability ${suitabilityScore}/100 · ${meanSlopePct.toFixed(1)}% avg slope · ${dominantAspect} · ${flowClearanceScore}% drainage clearance · Balanced RL ${roundedRl.toFixed(1)}m (~${Math.round(estCutM3).toLocaleString('en-AU')} m³ cut / ~${Math.round(estFillM3).toLocaleString('en-AU')} m³ fill)`;

  return {
    u,
    v,
    easting,
    northing,
    widthM,
    depthM,
    targetElevationM: roundedRl,
    suitabilityScore,
    estCutM3,
    estFillM3,
    estNetM3: estCutM3 - estFillM3,
    meanSlopePct,
    dominantAspect,
    flowClearanceScore,
    rationale,
  };
}

/**
 * Generates the complete deterministic Physical Development Awareness Report:
 * executive summary, risk/opportunity radar flags, optimal pad candidate, and 3D spatial callout pins.
 */
export function generateSiteAwarenessReport(options: {
  grid: DemGridData;
  slopePct: Float32Array;
  slopeBreakdown: SlopeBreakdown;
  hydrology: HydrologyResult | null;
  cutFillStats: CutFillStats | null;
  costEstimate: CivilCostEstimate | null;
  suitabilityGrid: Float32Array;
}): SiteAwarenessReport {
  const {
    grid,
    slopePct,
    slopeBreakdown,
    hydrology,
    cutFillStats,
    costEstimate,
    suitabilityGrid,
  } = options;

  const { width, height, siteMask, dtm, originX, originY, cellSizeX, cellSizeY } = grid;

  let suitSum = 0;
  let suitCnt = 0;
  let suitPeak = 0;
  let sweetCells = 0;

  let peakElev = -Infinity;
  let peakR = -1;
  let peakC = -1;

  let steepVal = -Infinity;
  let steepR = -1;
  let steepC = -1;

  for (let r = 0; r < height; r++) {
    for (let c = 0; c < width; c++) {
      const idx = r * width + c;
      if (siteMask[idx] !== 1) continue;
      const sc = suitabilityGrid[idx];
      if (Number.isFinite(sc)) {
        suitSum += sc;
        suitCnt++;
        if (sc > suitPeak) suitPeak = sc;
        if (sc >= 70) sweetCells++;
      }
      const z = dtm[idx];
      if (Number.isFinite(z) && z > peakElev) {
        peakElev = z;
        peakR = r;
        peakC = c;
      }
      const sp = slopePct[idx];
      if (Number.isFinite(sp) && sp > steepVal) {
        steepVal = sp;
        steepR = r;
        steepC = c;
      }
    }
  }

  const totalHa = grid.polygonAreaM2 / 10000;
  const suitabilityMean = suitCnt > 0 ? Math.round(suitSum / suitCnt) : 0;
  const suitabilityPeak = Math.round(suitPeak);
  const sweetSpotAreaHa = suitCnt > 0 ? (sweetCells / suitCnt) * totalHa : 0;

  const optimalPad = findOptimalPadCandidate({
    grid,
    slopePct,
    suitabilityGrid,
    hydrology,
  });

  const reliefM = Math.max(0, grid.maxDtm - grid.minDtm);
  const usablePct = clamp(100 - slopeBreakdown.steepPct, 0, 100);
  const domAspect = slopeBreakdown.aspect?.dominantLabel ?? 'Mixed Aspect';

  const datumNote =
    grid.sourceType === 'qld-lidar'
      ? `QLD Public LiDAR (${grid.cellSizeX.toFixed(1)}m · AHD bare-earth DTM)`
      : grid.sourceType === 'nsw-lidar'
        ? `NSW Spatial LiDAR (${grid.cellSizeX.toFixed(1)}m · AHD bare-earth DTM)`
        : grid.sourceType === 'local-geotiff'
          ? `Uploaded Survey GeoTIFF (${grid.cellSizeX.toFixed(1)}m · ${grid.verticalDatum ?? 'LOCAL'})`
          : `Google GEM-15 (15m · EGM96 pre-feasibility screening — verify kerb/invert levels with sub-metre AHD survey)`;

  const headline = `${totalHa.toFixed(2)} ha ${domAspect.toLowerCase()} terrain (${reliefM.toFixed(1)}m relief, ${slopeBreakdown.avgSlopePct.toFixed(1)}% avg grade, ${usablePct.toFixed(0)}% ≤15% slope). ${sweetSpotAreaHa.toFixed(2)} ha rated Sweet-Spot (≥70/100) for low-earthworks building placement.`;

  const flags: AwarenessFlag[] = [];

  // 1. Optimal Building Envelope / Suitability
  if (optimalPad) {
    flags.push({
      id: 'flag-sweetspot',
      severity: optimalPad.suitabilityScore >= 72 ? 'positive' : 'info',
      title: 'Optimal Building Envelope Identified',
      metric: `${optimalPad.suitabilityScore}/100 · RL ${optimalPad.targetElevationM.toFixed(1)}m`,
      detail: `${optimalPad.widthM}×${optimalPad.depthM}m pad (${optimalPad.meanSlopePct.toFixed(1)}% slope, ${optimalPad.dominantAspect}) achieves balanced cut/fill (~${Math.round(optimalPad.estCutM3).toLocaleString('en-AU')} m³ cut).`,
    });
  }

  // 2. Solar Orientation Insight
  if (slopeBreakdown.aspect) {
    const northSunPct =
      slopeBreakdown.aspect.n + slopeBreakdown.aspect.ne + slopeBreakdown.aspect.nw;
    const southShadePct =
      slopeBreakdown.aspect.s + slopeBreakdown.aspect.se + slopeBreakdown.aspect.sw;
    if (northSunPct >= 40) {
      flags.push({
        id: 'flag-solar-north',
        severity: 'positive',
        title: 'Strong Southern-Hemisphere Winter Solar Access',
        metric: `${northSunPct.toFixed(0)}% N/NE/NW`,
        detail: `${domAspect} orientation captures natural winter sun and reduces afternoon/south overshadowing exposure.`,
      });
    } else if (southShadePct >= 45 && slopeBreakdown.avgSlopePct >= 6) {
      flags.push({
        id: 'flag-solar-south',
        severity: 'caution',
        title: 'South-Facing Winter Shadow Exposure',
        metric: `${southShadePct.toFixed(0)}% S/SE/SW`,
        detail: `Sloping south at ${slopeBreakdown.avgSlopePct.toFixed(1)}% avg grade — check 21 Jun winter shadows in 3D Solar Physics.`,
      });
    }
  }

  // 3. Overland Drainage & Ponding Risk
  const pondVol = hydrology?.totalDepressionVolumeM3 ?? 0;
  const basinCount = hydrology?.basins.length ?? 0;
  if (pondVol >= 150 && hydrology?.basins[0]) {
    flags.push({
      id: 'flag-ponding',
      severity: pondVol >= 800 || hydrology.basins[0].maxDepthM >= 0.6 ? 'hazard' : 'caution',
      title: 'Overland Stormwater Ponding Pockets',
      metric: `${Math.round(pondVol).toLocaleString('en-AU')} m³ (${basinCount} basins)`,
      detail: `Deepest natural depression reaches ${hydrology.basins[0].maxDepthM.toFixed(2)}m. Test diversion bunds & ARR H1–H6 depth in 3D Storm Sim.`,
    });
  } else {
    flags.push({
      id: 'flag-freedrain',
      severity: 'positive',
      title: 'Free-Draining Natural Surface',
      metric: `${hydrology?.streamlinesGeoJson.features.length ?? 0} flow paths`,
      detail: 'Minimal enclosed ponding depressions detected across the site boundary.',
    });
  }

  // 4. Steep Slope / Earthworks Cost Driver
  if (slopeBreakdown.steepPct >= 15) {
    flags.push({
      id: 'flag-steep',
      severity: 'hazard',
      title: 'Steep Terrain Requiring Retaining / Benching',
      metric: `${slopeBreakdown.steepPct.toFixed(0)}% >15% grade`,
      detail: `${slopeBreakdown.steepHa.toFixed(2)} ha exceeds 15% slope (max ${slopeBreakdown.maxSlopePct.toFixed(0)}%). Compare Auto-Terrace vs Best-Fit in Earthworks.`,
    });
  } else if (cutFillStats && costEstimate) {
    flags.push({
      id: 'flag-earthworks',
      severity: 'info',
      title: 'Bulk Earthworks & Haulage Balance',
      metric: `${Math.round(cutFillStats.totalCutM3).toLocaleString('en-AU')} m³ cut`,
      detail: `Net ${cutFillStats.netSpoilM3 >= 0 ? 'spoil export' : 'fill import'} of ${Math.abs(Math.round(cutFillStats.netSpoilM3)).toLocaleString('en-AU')} m³ (~${cutFillStats.truckLoadsNet.toLocaleString('en-AU')} truckloads) · Est. $${Math.round(costEstimate.costPerHaAud).toLocaleString('en-AU')}/ha.`,
    });
  }

  // 5. Bare-Earth Confidence / Datum Honesty Flag
  if (slopeBreakdown.canopyCoverOver5mPct >= 12) {
    flags.push({
      id: 'flag-canopy',
      severity: 'caution',
      title: 'Dense Canopy Lowers Bare-Earth Confidence',
      metric: `${slopeBreakdown.canopyCoverOver5mPct.toFixed(0)}% >5m cover`,
      detail: `${slopeBreakdown.lowConfidenceHa.toFixed(2)} ha of >5m vegetation/structures — drop 0.5–1m ELVIS LiDAR to verify bare-earth levels.`,
    });
  } else if (grid.sourceType === 'gem15' && grid.sitePixelCount < 25) {
    flags.push({
      id: 'flag-lowres',
      severity: 'caution',
      title: 'Screening-Grade GEM-15 Pixel Density',
      metric: `${grid.sitePixelCount} px @ 15m`,
      detail: 'Drop a local 0.5–1m LiDAR or drone GeoTIFF (.tif) before detailed civil pad or kerb design.',
    });
  }

  // 3D Holographic Awareness Callout Pins
  const callouts: AwarenessCallout3D[] = [];

  if (optimalPad) {
    callouts.push({
      id: 'pin-sweetspot',
      kind: 'sweetspot',
      label: 'Sweet-Spot Pad',
      metric: `${optimalPad.suitabilityScore}/100 · RL ${optimalPad.targetElevationM.toFixed(1)}m`,
      u: optimalPad.u,
      v: optimalPad.v,
      easting: optimalPad.easting,
      northing: optimalPad.northing,
      elevM: optimalPad.targetElevationM,
    });
  }

  if (peakR >= 0 && peakC >= 0) {
    callouts.push({
      id: 'pin-crest',
      kind: 'crest',
      label: 'Peak Crest',
      metric: `RL ${peakElev.toFixed(1)}m`,
      u: clamp((peakC + 0.5) / Math.max(1, width), 0.02, 0.98),
      v: clamp(1 - (peakR + 0.5) / Math.max(1, height), 0.02, 0.98),
      easting: originX + (peakC + 0.5) * cellSizeX,
      northing: originY - (peakR + 0.5) * cellSizeY,
      elevM: peakElev,
    });
  }

  if (hydrology && hydrology.basins.length > 0) {
    const b0 = hydrology.basins[0];
    const bu = clamp((b0.easting - originX) / Math.max(1, width * cellSizeX), 0.02, 0.98);
    const bv = clamp(1 - (originY - b0.northing) / Math.max(1, height * cellSizeY), 0.02, 0.98);
    const br = clamp(Math.floor((originY - b0.northing) / cellSizeY), 0, height - 1);
    const bc = clamp(Math.floor((b0.easting - originX) / cellSizeX), 0, width - 1);
    const bz = Number.isFinite(dtm[br * width + bc]) ? dtm[br * width + bc] : grid.minDtm;
    callouts.push({
      id: 'pin-ponding',
      kind: 'ponding',
      label: 'Ponding Basin',
      metric: `${Math.round(b0.volumeM3).toLocaleString('en-AU')} m³ · ${b0.maxDepthM.toFixed(2)}m`,
      u: bu,
      v: bv,
      easting: b0.easting,
      northing: b0.northing,
      elevM: bz,
    });
  }

  if (steepR >= 0 && steepC >= 0 && steepVal >= 14) {
    const sz = Number.isFinite(dtm[steepR * width + steepC])
      ? dtm[steepR * width + steepC]
      : grid.minDtm;
    callouts.push({
      id: 'pin-steep',
      kind: 'steep',
      label: 'Steepest Grade',
      metric: `${steepVal.toFixed(0)}% slope`,
      u: clamp((steepC + 0.5) / Math.max(1, width), 0.02, 0.98),
      v: clamp(1 - (steepR + 0.5) / Math.max(1, height), 0.02, 0.98),
      easting: originX + (steepC + 0.5) * cellSizeX,
      northing: originY - (steepR + 0.5) * cellSizeY,
      elevM: sz,
    });
  }

  return {
    headline,
    suitabilityMean,
    suitabilityPeak,
    sweetSpotAreaHa,
    datumNote,
    flags: flags.slice(0, 5),
    callouts,
    optimalPad,
  };
}
