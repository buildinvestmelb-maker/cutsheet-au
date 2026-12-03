import type {
  CivilCostRates,
  CutFillParams,
  CutFillResult,
  DemGridData,
  DesignPad,
  DesignPadVolumeSummary,
  GradingSculptFeature,
  RlSensitivityCurve,
  RlSensitivityPoint,
} from '../types/terrain';

function solve3x3(A: number[][], b: number[]): [number, number, number] {
  const m = [
    [A[0][0], A[0][1], A[0][2], b[0]],
    [A[1][0], A[1][1], A[1][2], b[1]],
    [A[2][0], A[2][1], A[2][2], b[2]],
  ];

  for (let col = 0; col < 3; col++) {
    let pivot = col;
    for (let row = col + 1; row < 3; row++) {
      if (Math.abs(m[row][col]) > Math.abs(m[pivot][col])) pivot = row;
    }
    if (Math.abs(m[pivot][col]) < 1e-12) {
      return [0, 0, b[2] / Math.max(1, A[2][2])];
    }
    if (pivot !== col) {
      const tmp = m[col];
      m[col] = m[pivot];
      m[pivot] = tmp;
    }
    const div = m[col][col];
    for (let j = col; j < 4; j++) m[col][j] /= div;
    for (let row = 0; row < 3; row++) {
      if (row === col) continue;
      const factor = m[row][col];
      for (let j = col; j < 4; j++) m[row][j] -= factor * m[col][j];
    }
  }

  return [m[0][3], m[1][3], m[2][3]];
}

/**
 * Bulk Cut & Fill Earthworks Solver:
 * - `best-fit`: Least-squares best-fit grading plane
 * - `max-grade`: Best-fit plane clamped to maximum grade (%)
 * - `flat-pad`: Horizontal slab / industrial pad (0.0%)
 * - `auto-terrace`: 2D topographic residential lot-cluster benching following curved valleys/ridges,
 *   clamping inter-bench retaining wall steps to <= `terraceMaxWallM` and measuring retaining walls
 *   only where step height >= 0.55 m (realistic civil subdivision engineering).
 */
export function solveBulkEarthworks(options: {
  dtm: Float32Array;
  slopePct: Float32Array;
  siteMask: Uint8Array;
  width: number;
  height: number;
  originX: number;
  originY: number;
  cellSizeX: number;
  cellSizeY: number;
  polygonAreaM2: number;
  params: CutFillParams;
  designPads?: DesignPad[];
  gradingFeatures?: GradingSculptFeature[];
}): CutFillResult {
  const {
    dtm,
    slopePct,
    siteMask,
    width,
    height,
    originX,
    originY,
    cellSizeX,
    cellSizeY,
    polygonAreaM2,
    params,
    designPads = [],
    gradingFeatures = [],
  } = options;

  const n = width * height;
  const cellAreaM2 = cellSizeX * cellSizeY;

  const siteIndices: number[] = [];
  let sumX = 0;
  let sumY = 0;
  let sumZ = 0;
  let sumSlope = 0;
  let slopeCount = 0;

  for (let r = 0; r < height; r++) {
    const ny = originY - (r + 0.5) * cellSizeY;
    for (let c = 0; c < width; c++) {
      const idx = r * width + c;
      if (siteMask[idx] !== 1) continue;
      const z = dtm[idx];
      if (!Number.isFinite(z)) continue;
      const ex = originX + (c + 0.5) * cellSizeX;
      siteIndices.push(idx);
      sumX += ex;
      sumY += ny;
      sumZ += z;
      if (Number.isFinite(slopePct[idx])) {
        sumSlope += slopePct[idx];
        slopeCount++;
      }
    }
  }

  const proposedGrid = new Float32Array(n);
  const cutFillGrid = new Float32Array(n);
  proposedGrid.fill(Number.NaN);
  cutFillGrid.fill(Number.NaN);

  const count = siteIndices.length;
  if (count === 0) {
    return {
      proposedGrid,
      cutFillGrid,
      stats: {
        siteAreaM2: polygonAreaM2,
        siteAreaHa: polygonAreaM2 / 10000,
        totalCutM3: 0,
        totalFillM3: 0,
        netSpoilM3: 0,
        actualRatio: params.targetRatio,
        truckLoadsNet: 0,
        truckLoadsCut: 0,
        maxCutDepthM: 0,
        maxFillDepthM: 0,
        avgExistingSlopePct: 0,
        designGradePct: 0,
        planeDatumM: 0,
        planeSlopeX: 0,
        planeSlopeY: 0,
        planeOriginX: originX,
        planeOriginY: originY,
        terraceCount: 0,
        retainingWallLengthM: 0,
        retainingWallAreaM2: 0,
        retainingWallMaxHeightM: 0,
      },
    };
  }

  const cx = sumX / count;
  const cy = sumY / count;
  const meanZ = sumZ / count;

  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  let sxz = 0;
  let syz = 0;

  const relX = new Float64Array(count);
  const relY = new Float64Array(count);
  const elevZ = new Float64Array(count);

  let minDx = Infinity;
  let maxDx = -Infinity;
  let minDy = Infinity;
  let maxDy = -Infinity;

  for (let k = 0; k < count; k++) {
    const idx = siteIndices[k];
    const r = (idx / width) | 0;
    const c = idx - r * width;
    const dx = originX + (c + 0.5) * cellSizeX - cx;
    const dy = originY - (r + 0.5) * cellSizeY - cy;
    const dz = dtm[idx] - meanZ;
    relX[k] = dx;
    relY[k] = dy;
    elevZ[k] = dtm[idx];
    if (dx < minDx) minDx = dx;
    if (dx > maxDx) maxDx = dx;
    if (dy < minDy) minDy = dy;
    if (dy > maxDy) maxDy = dy;
    sxx += dx * dx;
    sxy += dx * dy;
    syy += dy * dy;
    sxz += dx * dz;
    syz += dy * dz;
  }

  let fitA = 0;
  let fitB = 0;
  let baseC = meanZ;
  if (count >= 3) {
    const [sa, sb, sc] = solve3x3(
      [
        [sxx, sxy, 0],
        [sxy, syy, 0],
        [0, 0, count],
      ],
      [sxz, syz, 0],
    );
    fitA = sa;
    fitB = sb;
    baseC = meanZ + sc;
  }

  let a = fitA;
  let b = fitB;
  const unshiftedBase = new Float64Array(count);

  let terraceCount = 0;
  let retainingWallLengthM = 0;
  let retainingWallAreaM2 = 0;
  let retainingWallMaxHeightM = 0;

  // 2D tilted lot-cluster benching state for Auto-Terrace mode
  const blockSizeM = Math.max(18, Math.min(80, params.terraceBenchWidthM || 32));
  const MAX_PAD_GRADE = 0.04; // 4.0% buildable AU residential lot/street grade (0-5% Flat band needs zero walls)
  let blkCols = 1;
  let blkRows = 1;
  let blkZ: Float64Array | null = null;
  let blkGx: Float64Array | null = null;
  let blkGy: Float64Array | null = null;
  let blkActive: Uint8Array | null = null;
  let blkOriginX = minDx;
  let blkOriginY = minDy;
  let terraceDesignGradePct = 0;

  if (params.gradingMode === 'flat-pad') {
    a = 0;
    b = 0;
    for (let k = 0; k < count; k++) unshiftedBase[k] = baseC;
  } else if (params.gradingMode === 'max-grade') {
    const grad = Math.hypot(a, b);
    const maxGrad = Math.max(0.001, params.maxGradePct / 100);
    if (grad > maxGrad) {
      const scale = maxGrad / grad;
      a *= scale;
      b *= scale;
    }
    for (let k = 0; k < count; k++) {
      unshiftedBase[k] = a * relX[k] + b * relY[k] + baseC;
    }
  } else if (params.gradingMode === 'auto-terrace') {
    // 2D Topographic Lot-Cluster Benching:
    // Each bench carries up to 4.0% buildable subdivision grade so flat land stays seamless,
    // while steeper slopes step cleanly by <= terraceMaxWallM with contour-parallel retaining walls.
    const maxWallM = Math.max(0.5, Math.min(4.0, params.terraceMaxWallM || 1.2));
    const maxCenterDiff = maxWallM + blockSizeM * MAX_PAD_GRADE;
    blkOriginX = minDx;
    blkOriginY = minDy;
    blkCols = Math.max(1, Math.ceil((maxDx - minDx + 1) / blockSizeM));
    blkRows = Math.max(1, Math.ceil((maxDy - minDy + 1) / blockSizeM));
    const totalBlks = blkCols * blkRows;

    const sumBlk = new Float64Array(totalBlks);
    const cntBlk = new Int32Array(totalBlks);
    const active = new Uint8Array(totalBlks);

    for (let k = 0; k < count; k++) {
      const bc = Math.min(blkCols - 1, Math.max(0, Math.floor((relX[k] - blkOriginX) / blockSizeM)));
      const br = Math.min(blkRows - 1, Math.max(0, Math.floor((relY[k] - blkOriginY) / blockSizeM)));
      const bi = br * blkCols + bc;
      sumBlk[bi] += elevZ[k];
      cntBlk[bi]++;
    }

    const zGrid = new Float64Array(totalBlks);
    for (let bi = 0; bi < totalBlks; bi++) {
      if (cntBlk[bi] > 0) {
        zGrid[bi] = sumBlk[bi] / cntBlk[bi];
        active[bi] = 1;
        terraceCount++;
      } else {
        zGrid[bi] = meanZ;
      }
    }

    // Relax adjacent active blocks so center-to-center drops never exceed maxWallM + 4.0% pad fall
    for (let pass = 0; pass < 16; pass++) {
      for (let br = 0; br < blkRows; br++) {
        for (let bc = 0; bc < blkCols; bc++) {
          const bi = br * blkCols + bc;
          if (!active[bi]) continue;

          if (bc + 1 < blkCols && active[bi + 1]) {
            const diff = zGrid[bi + 1] - zGrid[bi];
            if (Math.abs(diff) > maxCenterDiff) {
              const excess = (Math.abs(diff) - maxCenterDiff) * 0.5;
              const sign = diff > 0 ? 1 : -1;
              zGrid[bi + 1] -= sign * excess;
              zGrid[bi] += sign * excess;
            }
          }
          if (br + 1 < blkRows && active[bi + blkCols]) {
            const diff = zGrid[bi + blkCols] - zGrid[bi];
            if (Math.abs(diff) > maxCenterDiff) {
              const excess = (Math.abs(diff) - maxCenterDiff) * 0.5;
              const sign = diff > 0 ? 1 : -1;
              zGrid[bi + blkCols] -= sign * excess;
              zGrid[bi] += sign * excess;
            }
          }
        }
      }
    }

    // Fill inactive outer blocks from nearest active neighbors for clean edge evaluation
    for (let pass = 0; pass < 4; pass++) {
      for (let br = 0; br < blkRows; br++) {
        for (let bc = 0; bc < blkCols; bc++) {
          const bi = br * blkCols + bc;
          if (active[bi]) continue;
          let s = 0;
          let cnt = 0;
          if (bc > 0 && active[bi - 1]) { s += zGrid[bi - 1]; cnt++; }
          if (bc + 1 < blkCols && active[bi + 1]) { s += zGrid[bi + 1]; cnt++; }
          if (br > 0 && active[bi - blkCols]) { s += zGrid[bi - blkCols]; cnt++; }
          if (br + 1 < blkRows && active[bi + blkCols]) { s += zGrid[bi + blkCols]; cnt++; }
          if (cnt > 0) zGrid[bi] = s / cnt;
        }
      }
    }

    // Compute per-block clamped internal fall (<= 4.0%) matching local topography
    const gxArr = new Float64Array(totalBlks);
    const gyArr = new Float64Array(totalBlks);
    let gradeSum = 0;
    let gradeCnt = 0;

    for (let br = 0; br < blkRows; br++) {
      for (let bc = 0; bc < blkCols; bc++) {
        const bi = br * blkCols + bc;
        if (!active[bi]) continue;

        let gx = 0;
        const hasL = bc > 0 && active[bi - 1];
        const hasR = bc + 1 < blkCols && active[bi + 1];
        if (hasL && hasR) gx = (zGrid[bi + 1] - zGrid[bi - 1]) / (2 * blockSizeM);
        else if (hasR) gx = (zGrid[bi + 1] - zGrid[bi]) / blockSizeM;
        else if (hasL) gx = (zGrid[bi] - zGrid[bi - 1]) / blockSizeM;
        else gx = fitA;

        let gy = 0;
        const hasD = br > 0 && active[bi - blkCols];
        const hasU = br + 1 < blkRows && active[bi + blkCols];
        if (hasD && hasU) gy = (zGrid[bi + blkCols] - zGrid[bi - blkCols]) / (2 * blockSizeM);
        else if (hasU) gy = (zGrid[bi + blkCols] - zGrid[bi]) / blockSizeM;
        else if (hasD) gy = (zGrid[bi] - zGrid[bi - blkCols]) / blockSizeM;
        else gy = fitB;

        const mag = Math.hypot(gx, gy);
        if (mag > MAX_PAD_GRADE) {
          const s = MAX_PAD_GRADE / mag;
          gx *= s;
          gy *= s;
        }
        gxArr[bi] = gx;
        gyArr[bi] = gy;
        gradeSum += Math.hypot(gx, gy) * 100;
        gradeCnt++;
      }
    }

    blkZ = zGrid;
    blkGx = gxArr;
    blkGy = gyArr;
    blkActive = active;
    terraceDesignGradePct = gradeCnt > 0 ? gradeSum / gradeCnt : 0;

    for (let k = 0; k < count; k++) {
      const bc = Math.min(blkCols - 1, Math.max(0, Math.floor((relX[k] - blkOriginX) / blockSizeM)));
      const br = Math.min(blkRows - 1, Math.max(0, Math.floor((relY[k] - blkOriginY) / blockSizeM)));
      const bi = br * blkCols + bc;
      const lx = relX[k] - (blkOriginX + (bc + 0.5) * blockSizeM);
      const ly = relY[k] - (blkOriginY + (br + 0.5) * blockSizeM);
      unshiftedBase[k] = zGrid[bi] + gxArr[bi] * lx + gyArr[bi] * ly;
    }

    // Measure contour-parallel retaining walls per bench (vector step eliminates Manhattan double-counting).
    // Steps < 0.60 m are absorbed by standard battered lot verges without engineered retaining walls.
    const MIN_WALL_STEP_M = 0.6;
    const halfBlk = blockSizeM * 0.5;
    for (let br = 0; br < blkRows; br++) {
      for (let bc = 0; bc < blkCols; bc++) {
        const bi = br * blkCols + bc;
        if (!active[bi]) continue;

        let stepX = 0;
        if (bc + 1 < blkCols && active[bi + 1]) {
          const zLeftEdge = zGrid[bi] + gxArr[bi] * halfBlk;
          const zRightEdge = zGrid[bi + 1] - gxArr[bi + 1] * halfBlk;
          stepX = Math.abs(zRightEdge - zLeftEdge);
        }
        let stepY = 0;
        if (br + 1 < blkRows && active[bi + blkCols]) {
          const zBotEdge = zGrid[bi] + gyArr[bi] * halfBlk;
          const zTopEdge = zGrid[bi + blkCols] - gyArr[bi + blkCols] * halfBlk;
          stepY = Math.abs(zTopEdge - zBotEdge);
        }

        const stepH = Math.min(maxWallM, Math.hypot(stepX, stepY));
        if (stepH >= MIN_WALL_STEP_M) {
          retainingWallLengthM += blockSizeM;
          retainingWallAreaM2 += blockSizeM * stepH;
          if (stepH > retainingWallMaxHeightM) retainingWallMaxHeightM = stepH;
        }
      }
    }
  } else {
    for (let k = 0; k < count; k++) {
      unshiftedBase[k] = a * relX[k] + b * relY[k] + baseC;
    }
  }

  // Residual array: existing minus unshifted design surface
  const residuals = new Float64Array(count);
  let minRes = Infinity;
  let maxRes = -Infinity;
  for (let k = 0; k < count; k++) {
    const res = elevZ[k] - unshiftedBase[k];
    residuals[k] = res;
    if (res < minRes) minRes = res;
    if (res > maxRes) maxRes = res;
  }

  // Scale volumes cleanly to true UTM polygon area so small & large sites remain 100% consistent
  const rasterAreaM2 = count * cellAreaM2;
  const effectiveCellArea = polygonAreaM2 > 0 ? polygonAreaM2 / count : cellAreaM2;

  // Bisection solver for elevation shift dz so Cut / Fill === targetRatio
  const targetRatio = Math.max(0.5, Math.min(2.0, params.targetRatio));
  let lo = minRes - 0.5;
  let hi = maxRes + 0.5;
  let dz = 0;

  if (maxRes - minRes > 1e-6) {
    for (let iter = 0; iter < 48; iter++) {
      const mid = (lo + hi) * 0.5;
      let cutSum = 0;
      let fillSum = 0;
      for (let k = 0; k < count; k++) {
        const diff = residuals[k] - mid;
        if (diff > 0) cutSum += diff;
        else fillSum -= diff;
      }
      const f = cutSum - targetRatio * fillSum;
      if (f > 0) lo = mid;
      else hi = mid;
      dz = mid;
    }
  }

  if (Number.isFinite(params.fixedDatumRlM ?? NaN)) {
    dz = (params.fixedDatumRlM as number) - baseC;
  }

  const finalC = baseC + dz;

  // Populate full proposed design surface grid (used in unison by 2D Heatmap, Live 3D Map, 3D Studio, Cross-Section & CAD)
  for (let r = 0; r < height; r++) {
    const dy = originY - (r + 0.5) * cellSizeY - cy;
    for (let c = 0; c < width; c++) {
      const idx = r * width + c;
      const dx = originX + (c + 0.5) * cellSizeX - cx;
      if (params.gradingMode === 'auto-terrace' && blkZ && blkGx && blkGy && blkActive) {
        const bc = Math.min(blkCols - 1, Math.max(0, Math.floor((dx - blkOriginX) / blockSizeM)));
        const br = Math.min(blkRows - 1, Math.max(0, Math.floor((dy - blkOriginY) / blockSizeM)));
        const bi = br * blkCols + bc;
        const lx = dx - (blkOriginX + (bc + 0.5) * blockSizeM);
        const ly = dy - (blkOriginY + (br + 0.5) * blockSizeM);
        proposedGrid[idx] = blkZ[bi] + blkGx[bi] * lx + blkGy[bi] * ly + dz;
      } else {
        proposedGrid[idx] = a * dx + b * dy + finalC;
      }
    }
  }

  // Apply custom interactive Graded Building Pads with exact Cut/Fill Batters or Vertical Retaining Walls
  const padVolumes: DesignPadVolumeSummary[] = [];
  if (designPads.length > 0) {
    const sampleGridZ = (arr: Float32Array, ex: number, ny: number): number => {
      const col = Math.max(0, Math.min(width - 1, Math.round((ex - originX) / cellSizeX - 0.5)));
      const row = Math.max(0, Math.min(height - 1, Math.round((originY - ny) / cellSizeY - 0.5)));
      return arr[row * width + col];
    };

    for (const rawPad of designPads) {
      const padW = Math.max(4, Math.min(500, Number.isFinite(rawPad.widthM) ? rawPad.widthM : 24));
      const padD = Math.max(4, Math.min(500, Number.isFinite(rawPad.depthM) ? rawPad.depthM : 18));
      const padZ = Number.isFinite(rawPad.targetElevationM) ? rawPad.targetElevationM : finalC;
      const cutBatter = Math.max(0, Math.min(10, Number.isFinite(rawPad.cutBatterRatio) ? rawPad.cutBatterRatio : 2));
      const fillBatter = Math.max(0, Math.min(10, Number.isFinite(rawPad.fillBatterRatio) ? rawPad.fillBatterRatio : 2));
      const eb = rawPad.edgeBatters;
      const resolveEdgeBatter = (side: 'n' | 'e' | 's' | 'w', isCut: boolean): number => {
        const override = eb?.[side];
        if (override !== undefined && Number.isFinite(override)) {
          return Math.max(0, Math.min(10, override));
        }
        return isCut ? cutBatter : fillBatter;
      };
      const maxEdgeBatter = Math.max(
        cutBatter,
        fillBatter,
        eb?.n ?? 0,
        eb?.e ?? 0,
        eb?.s ?? 0,
        eb?.w ?? 0,
      );
      const hasAnyRetainingEdge =
        cutBatter <= 0.05 ||
        fillBatter <= 0.05 ||
        (eb?.n !== undefined && eb.n <= 0.05) ||
        (eb?.e !== undefined && eb.e <= 0.05) ||
        (eb?.s !== undefined && eb.s <= 0.05) ||
        (eb?.w !== undefined && eb.w <= 0.05);

      const rotRad = ((Number.isFinite(rawPad.rotationDeg) ? rawPad.rotationDeg : 0) * Math.PI) / 180;
      const cosNeg = Math.cos(-rotRad);
      const sinNeg = Math.sin(-rotRad);
      const cosPos = Math.cos(rotRad);
      const sinPos = Math.sin(rotRad);
      const hw = padW * 0.5;
      const hd = padD * 0.5;

      // Bounding cell window covering pad + maximum possible batter daylight reach
      const maxReach = Math.hypot(hw, hd) + maxEdgeBatter * 35 + Math.max(cellSizeX, cellSizeY) * 2;
      const cMin = Math.max(0, Math.floor((rawPad.centerEasting - maxReach - originX) / cellSizeX));
      const cMax = Math.min(width - 1, Math.ceil((rawPad.centerEasting + maxReach - originX) / cellSizeX));
      const rMin = Math.max(0, Math.floor((originY - (rawPad.centerNorthing + maxReach)) / cellSizeY));
      const rMax = Math.min(height - 1, Math.ceil((originY - (rawPad.centerNorthing - maxReach)) / cellSizeY));

      let padCutM3 = 0;
      let padFillM3 = 0;

      for (let r = rMin; r <= rMax; r++) {
        const ny = originY - (r + 0.5) * cellSizeY;
        const dyPad = ny - rawPad.centerNorthing;
        for (let c = cMin; c <= cMax; c++) {
          const ex = originX + (c + 0.5) * cellSizeX;
          const dxPad = ex - rawPad.centerEasting;
          const lx = dxPad * cosNeg - dyPad * sinNeg;
          const ly = dxPad * sinNeg + dyPad * cosNeg;
          const ox = Math.max(0, Math.abs(lx) - hw);
          const oy = Math.max(0, Math.abs(ly) - hd);
          const dist = Math.hypot(ox, oy);

          const idx = r * width + c;
          const prevZ = Number.isFinite(proposedGrid[idx]) ? proposedGrid[idx] : dtm[idx];
          if (!Number.isFinite(prevZ)) continue;

          let nextZ = prevZ;
          let affected = false;

          if (dist <= 1e-4) {
            nextZ = padZ;
            affected = true;
          } else {
            // Determine nearest pad edge (N/E/S/W) for per-edge batter/retaining control
            let nearestSide: 'n' | 'e' | 's' | 'w';
            if (oy >= ox) {
              nearestSide = ly >= 0 ? 'n' : 's';
            } else {
              nearestSide = lx >= 0 ? 'e' : 'w';
            }

            if (prevZ > padZ) {
              const effBatter = resolveEdgeBatter(nearestSide, true);
              if (effBatter > 0.05) {
                const zBatter = padZ + dist / effBatter;
                if (zBatter < prevZ) {
                  nextZ = zBatter;
                  affected = true;
                }
              }
            } else if (prevZ < padZ) {
              const effBatter = resolveEdgeBatter(nearestSide, false);
              if (effBatter > 0.05) {
                const zBatter = padZ - dist / effBatter;
                if (zBatter > prevZ) {
                  nextZ = zBatter;
                  affected = true;
                }
              }
            }
          }

          if (affected) {
            proposedGrid[idx] = nextZ;
            if (siteMask[idx] === 1 && Number.isFinite(dtm[idx])) {
              const diff = dtm[idx] - nextZ;
              if (diff > 0) padCutM3 += diff * effectiveCellArea;
              else padFillM3 += -diff * effectiveCellArea;
            }
          }
        }
      }

      // Measure vertical retaining wall face along pad perimeter when edge or pad batter ratio === 0
      let padWallAreaM2 = 0;
      if (hasAnyRetainingEdge) {
        const edges: [number, number, number, number, number, 's' | 'e' | 'n' | 'w'][] = [
          [-hw, -hd, hw, -hd, padW, 's'],
          [hw, -hd, hw, hd, padD, 'e'],
          [hw, hd, -hw, hd, padW, 'n'],
          [-hw, hd, -hw, -hd, padD, 'w'],
        ];
        const segsPerEdge = 8;
        for (const [x0, y0, x1, y1, edgeLen, side] of edges) {
          const edgeCutBatter = resolveEdgeBatter(side, true);
          const edgeFillBatter = resolveEdgeBatter(side, false);
          if (edgeCutBatter > 0.05 && edgeFillBatter > 0.05) continue;

          const segLen = edgeLen / segsPerEdge;
          // Outward unit normal in local pad frame
          const nxL = (y1 - y0) / Math.max(1e-6, edgeLen);
          const nyL = -(x1 - x0) / Math.max(1e-6, edgeLen);
          for (let s = 0; s < segsPerEdge; s++) {
            const t = (s + 0.5) / segsPerEdge;
            const lx = x0 + (x1 - x0) * t + nxL * Math.max(0.8, cellSizeX * 0.6);
            const ly = y0 + (y1 - y0) * t + nyL * Math.max(0.8, cellSizeY * 0.6);
            const ex = rawPad.centerEasting + lx * cosPos - ly * sinPos;
            const ny = rawPad.centerNorthing + lx * sinPos + ly * cosPos;
            const outerZ = sampleGridZ(dtm, ex, ny);
            if (!Number.isFinite(outerZ)) continue;
            const diff = outerZ - padZ;
            const needsWall =
              (diff >= 0.45 && edgeCutBatter <= 0.05) || (diff <= -0.45 && edgeFillBatter <= 0.05);
            if (needsWall) {
              const wallH = Math.abs(diff);
              padWallAreaM2 += segLen * wallH;
              retainingWallLengthM += segLen;
              retainingWallAreaM2 += segLen * wallH;
              if (wallH > retainingWallMaxHeightM) retainingWallMaxHeightM = wallH;
            }
          }
        }
      }

      padVolumes.push({
        padId: rawPad.id,
        cutM3: padCutM3,
        fillM3: padFillM3,
        netM3: padCutM3 - padFillM3,
        retainingWallAreaM2: padWallAreaM2,
      });
    }
  }

  // Apply committed 3D civil & hydraulic sculpt features (diversion bunds with 34° repose,
  // swales, basins, stepped benched pits, flatten, and 3×3 smooth) directly into proposedGrid
  // so Cut/Fill m³, Net Spoil, 3D Morph, GeoTIFF, DXF & LandXML stay 100% unified.
  if (gradingFeatures.length > 0) {
    for (const feat of gradingFeatures) {
      const rad = Math.max(3, Math.min(300, Number.isFinite(feat.radiusM) ? feat.radiusM : 25));
      const delta = Number.isFinite(feat.heightDeltaM)
        ? Math.max(-12, Math.min(12, feat.heightDeltaM))
        : 0;
      const cMin = Math.max(0, Math.floor((feat.centerEasting - rad - originX) / cellSizeX));
      const cMax = Math.min(width - 1, Math.ceil((feat.centerEasting + rad - originX) / cellSizeX));
      const rMin = Math.max(0, Math.floor((originY - (feat.centerNorthing + rad)) / cellSizeY));
      const rMax = Math.min(height - 1, Math.ceil((originY - (feat.centerNorthing - rad)) / cellSizeY));

      if (feat.kind === 'smooth') {
        const snapshot = new Float32Array(proposedGrid);
        for (let iter = 0; iter < 2; iter++) {
          for (let r = Math.max(1, rMin); r <= Math.min(height - 2, rMax); r++) {
            const ny = originY - (r + 0.5) * cellSizeY;
            const dyF = ny - feat.centerNorthing;
            for (let c = Math.max(1, cMin); c <= Math.min(width - 2, cMax); c++) {
              const ex = originX + (c + 0.5) * cellSizeX;
              const dxF = ex - feat.centerEasting;
              const distRatio = Math.hypot(dxF, dyF) / rad;
              if (distRatio >= 1) continue;
              const w = 0.5 * (1 + Math.cos(Math.PI * distRatio));
              const idx = r * width + c;
              if (!Number.isFinite(snapshot[idx])) continue;
              let sum = 0;
              let cnt = 0;
              for (let dr = -1; dr <= 1; dr++) {
                for (let dc = -1; dc <= 1; dc++) {
                  const v = snapshot[(r + dr) * width + (c + dc)];
                  if (Number.isFinite(v)) {
                    sum += v;
                    cnt++;
                  }
                }
              }
              if (cnt > 0) {
                proposedGrid[idx] = snapshot[idx] * (1 - w * 0.75) + (sum / cnt) * (w * 0.75);
              }
            }
          }
          snapshot.set(proposedGrid);
        }
        continue;
      }

      if (feat.kind === 'flatten') {
        const centerCol = Math.max(0, Math.min(width - 1, Math.round((feat.centerEasting - originX) / cellSizeX - 0.5)));
        const centerRow = Math.max(0, Math.min(height - 1, Math.round((originY - feat.centerNorthing) / cellSizeY - 0.5)));
        const centerZ = proposedGrid[centerRow * width + centerCol];
        const targetZ = Number.isFinite(feat.targetRlM ?? NaN)
          ? (feat.targetRlM as number)
          : Number.isFinite(centerZ)
            ? centerZ
            : finalC;
        for (let r = rMin; r <= rMax; r++) {
          const ny = originY - (r + 0.5) * cellSizeY;
          const dyF = ny - feat.centerNorthing;
          for (let c = cMin; c <= cMax; c++) {
            const ex = originX + (c + 0.5) * cellSizeX;
            const dxF = ex - feat.centerEasting;
            const distRatio = Math.hypot(dxF, dyF) / rad;
            if (distRatio >= 1) continue;
            const w = Math.min(1, 0.5 * (1 + Math.cos(Math.PI * distRatio)) * 1.15);
            const idx = r * width + c;
            if (Number.isFinite(proposedGrid[idx])) {
              proposedGrid[idx] = proposedGrid[idx] + (targetZ - proposedGrid[idx]) * w;
            }
          }
        }
        continue;
      }

      if (Math.abs(delta) < 0.01) continue;
      const stepH =
        feat.kind === 'benched-pit'
          ? Math.max(0.25, Math.min(6, feat.stepHeightM ?? 1.5))
          : Math.max(0, feat.stepHeightM ?? 0);

      for (let r = rMin; r <= rMax; r++) {
        const ny = originY - (r + 0.5) * cellSizeY;
        const dyF = ny - feat.centerNorthing;
        for (let c = cMin; c <= cMax; c++) {
          const ex = originX + (c + 0.5) * cellSizeX;
          const dxF = ex - feat.centerEasting;
          const distRatio = Math.hypot(dxF, dyF) / rad;
          if (distRatio >= 1) continue;
          const falloff = 0.5 * (1 + Math.cos(Math.PI * distRatio));
          const idx = r * width + c;
          if (Number.isFinite(proposedGrid[idx])) {
            let localDelta = delta * falloff;
            if (stepH > 0.05) {
              localDelta = Math.round(localDelta / stepH) * stepH;
            }
            proposedGrid[idx] += localDelta;
          }
        }
      }

      // Apply natural 34° angle-of-repose relaxation on raised fill mounds/bunds
      if (feat.kind === 'bund' && delta > 0) {
        const reposeDeg = Math.max(15, Math.min(60, feat.reposeAngleDeg ?? 34));
        const cellM = Math.max(0.5, (cellSizeX + cellSizeY) * 0.5);
        const maxDrop = Math.max(0.1, cellM * Math.tan((reposeDeg * Math.PI) / 180));
        const rPadMin = Math.max(1, rMin - 3);
        const rPadMax = Math.min(height - 2, rMax + 3);
        const cPadMin = Math.max(1, cMin - 3);
        const cPadMax = Math.min(width - 2, cMax + 3);
        for (let iter = 0; iter < 6; iter++) {
          for (let r = rPadMin; r <= rPadMax; r++) {
            for (let c = cPadMin; c <= cPadMax; c++) {
              const idx = r * width + c;
              const hC = proposedGrid[idx];
              const baseC = dtm[idx];
              if (!Number.isFinite(hC) || !Number.isFinite(baseC) || hC <= baseC + 0.05) continue;
              const neighbors = [idx - 1, idx + 1, idx - width, idx + width];
              for (let ni = 0; ni < 4; ni++) {
                const nIdx = neighbors[ni];
                const hN = proposedGrid[nIdx];
                if (!Number.isFinite(hN)) continue;
                const excess = hC - hN - maxDrop;
                if (excess > 0.02) {
                  const transfer = excess * 0.25;
                  proposedGrid[idx] -= transfer;
                  proposedGrid[nIdx] += transfer * 0.7;
                }
              }
            }
          }
        }
      }
    }
  }

  let totalCutM3 = 0;
  let totalFillM3 = 0;
  let maxCutDepthM = 0;
  let maxFillDepthM = 0;

  for (let k = 0; k < count; k++) {
    const idx = siteIndices[k];
    const diff = elevZ[k] - proposedGrid[idx];
    cutFillGrid[idx] = diff;
    if (diff > 0) {
      totalCutM3 += diff * effectiveCellArea;
      if (diff > maxCutDepthM) maxCutDepthM = diff;
    } else if (diff < 0) {
      const fillDepth = -diff;
      totalFillM3 += fillDepth * effectiveCellArea;
      if (fillDepth > maxFillDepthM) maxFillDepthM = fillDepth;
    }
  }

  const netSpoilM3 = totalCutM3 - totalFillM3;
  const siteAreaM2 = polygonAreaM2 > 0 ? polygonAreaM2 : rasterAreaM2;
  const TRUCK_DOG_CAPACITY_M3 = 20;

  return {
    proposedGrid,
    cutFillGrid,
    stats: {
      siteAreaM2,
      siteAreaHa: siteAreaM2 / 10000,
      totalCutM3,
      totalFillM3,
      netSpoilM3,
      actualRatio: totalFillM3 > 1e-3 ? totalCutM3 / totalFillM3 : totalCutM3 > 0 ? 99 : 1,
      truckLoadsNet: Math.ceil(Math.abs(netSpoilM3) / TRUCK_DOG_CAPACITY_M3),
      truckLoadsCut: Math.ceil(totalCutM3 / TRUCK_DOG_CAPACITY_M3),
      maxCutDepthM,
      maxFillDepthM,
      avgExistingSlopePct: slopeCount > 0 ? sumSlope / slopeCount : 0,
      designGradePct:
        params.gradingMode === 'auto-terrace' ? terraceDesignGradePct : Math.hypot(a, b) * 100,
      planeDatumM: finalC,
      planeSlopeX: a,
      planeSlopeY: b,
      planeOriginX: cx,
      planeOriginY: cy,
      terraceCount,
      retainingWallLengthM,
      retainingWallAreaM2,
      retainingWallMaxHeightM,
      padVolumes,
    },
  };
}

/**
 * Pure deterministic Multi-RL Cut/Fill Sensitivity Sweep (< 10 ms).
 * Adapted from `cesium_dev_kit`'s `computeVolumeCompare` & `buildVolumeCompareChartData`,
 * sweeping `steps` target datum elevations across `±spanM` around `centerRlM` to reveal
 * Cut/Fill volume trade-offs, exact Zero-Spoil RL crossover, and estimated earthworks AUD cost.
 */
export function computeRlSensitivityCurve(options: {
  grid: DemGridData;
  centerRlM: number;
  spanM?: number;
  steps?: number;
  bulkingFactor: number;
  shrinkageFactor: number;
  costRates: CivilCostRates;
}): RlSensitivityCurve {
  const {
    grid,
    centerRlM,
    spanM = 2.0,
    steps = 9,
    bulkingFactor,
    shrinkageFactor,
    costRates,
  } = options;

  const { dtm, siteMask, width, height, cellSizeX, cellSizeY, polygonAreaM2, sitePixelCount } = grid;
  const effectiveCellArea =
    polygonAreaM2 > 0 && sitePixelCount > 0 ? polygonAreaM2 / sitePixelCount : cellSizeX * cellSizeY;

  const elevs: number[] = [];
  let sumZ = 0;
  for (let i = 0; i < width * height; i++) {
    if (siteMask[i] !== 1) continue;
    const z = dtm[i];
    if (Number.isFinite(z)) {
      elevs.push(z);
      sumZ += z;
    }
  }

  const bulk = Math.max(0.8, Math.min(1.6, Number.isFinite(bulkingFactor) ? bulkingFactor : 1.2));
  const shrink = Math.max(0.7, Math.min(1.2, Number.isFinite(shrinkageFactor) ? shrinkageFactor : 0.9));
  const count = elevs.length;
  const meanZ = count > 0 ? sumZ / count : centerRlM;
  const baseCenter = Number.isFinite(centerRlM) ? centerRlM : meanZ;

  // Bisection solve for exact zero-spoil RL (where cut * shrink == fill)
  let lo = meanZ - 25;
  let hi = meanZ + 25;
  for (let iter = 0; iter < 24; iter++) {
    const mid = 0.5 * (lo + hi);
    let cut = 0;
    let fill = 0;
    for (let k = 0; k < count; k++) {
      const diff = elevs[k] - mid;
      if (diff > 0) cut += diff * effectiveCellArea;
      else fill += -diff * effectiveCellArea;
    }
    if (cut * shrink > fill) lo = mid;
    else hi = mid;
  }
  const zeroSpoilRlM = 0.5 * (lo + hi);

  const safeSteps = Math.max(5, Math.min(15, steps | 1));
  const points: RlSensitivityPoint[] = [];

  for (let s = 0; s < safeSteps; s++) {
    const frac = s / (safeSteps - 1);
    const offset = -spanM + frac * (spanM * 2);
    const rlM = baseCenter + offset;

    let cutM3 = 0;
    let fillM3 = 0;
    for (let k = 0; k < count; k++) {
      const diff = elevs[k] - rlM;
      if (diff > 0) cutM3 += diff * effectiveCellArea;
      else fillM3 += -diff * effectiveCellArea;
    }

    const netM3 = cutM3 - fillM3;
    const usableCutCompacted = cutM3 * shrink;
    const reusedFill = Math.min(usableCutCompacted, fillM3);
    const exportLooseM3 = Math.max(0, cutM3 - reusedFill / shrink) * bulk;
    const importM3 = Math.max(0, fillM3 - usableCutCompacted);

    const cutCost = cutM3 * Math.max(0, costRates.bulkCutToFillAudPerM3);
    const haulCost = exportLooseM3 * Math.max(0, costRates.spoilExportAudPerM3);
    const importCost = importM3 * Math.max(0, costRates.fillImportAudPerM3);
    const estEarthworksAud = cutCost + haulCost + importCost;

    points.push({
      rlM,
      offsetFromCurrentM: offset,
      cutM3,
      fillM3,
      netM3,
      estEarthworksAud,
    });
  }

  return {
    points,
    zeroSpoilRlM,
    currentRlM: baseCenter,
  };
}
