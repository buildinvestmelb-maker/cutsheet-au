import { useEffect, useMemo, useRef, useState } from 'react';
import { Activity, Eye, X } from 'lucide-react';
import { computeProfileSightline } from '../engine/terrainMath';
import { useAppStore } from '../store/useAppStore';

const EYE_HEIGHT_OPTIONS = [1.8, 4.8, 8.5] as const;

export function ProfileDrawer() {
  const profileData = useAppStore((s) => s.profileData);
  const setProfileLine = useAppStore((s) => s.setProfileLine);
  const setProfileHoverPoint = useAppStore((s) => s.setProfileHoverPoint);
  const setProfileBlockerLngLat = useAppStore((s) => s.setProfileBlockerLngLat);
  const profileHoverPoint = useAppStore((s) => s.profileHoverPoint);
  const hasDsm = useAppStore((s) => s.demGrid?.hasDsm ?? false);

  const svgRef = useRef<SVGSVGElement>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [losEnabled, setLosEnabled] = useState(false);
  const [eyeHeightIdx, setEyeHeightIdx] = useState(0);
  const [losIncludeDsm, setLosIncludeDsm] = useState(false);

  const eyeHeightM = EYE_HEIGHT_OPTIONS[eyeHeightIdx];

  const sightline = useMemo(() => {
    if (!profileData || !losEnabled) return null;
    return computeProfileSightline(profileData, {
      observerEyeHeightM: eyeHeightM,
      targetHeightM: 1.8,
      surfaceMode: losIncludeDsm && hasDsm ? 'dsm' : 'dtm',
    });
  }, [profileData, losEnabled, eyeHeightM, losIncludeDsm, hasDsm]);

  // Sync first terrain obstruction marker onto 2D MapLibre map when LOS is active
  useEffect(() => {
    setProfileBlockerLngLat(sightline?.firstBlockerLngLat ?? null);
    return () => setProfileBlockerLngLat(null);
  }, [sightline, setProfileBlockerLngLat]);

  const chart = useMemo(() => {
    if (!profileData || profileData.points.length < 2) return null;

    const W = 760;
    const H = 112;
    const padL = 44;
    const padR = 14;
    const padT = 12;
    const padB = 20;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const p of profileData.points) {
      if (p.dtmM !== null) {
        if (p.dtmM < minZ) minZ = p.dtmM;
        if (p.dtmM > maxZ) maxZ = p.dtmM;
      }
      if (p.dsmM !== null) {
        if (p.dsmM < minZ) minZ = p.dsmM;
        if (p.dsmM > maxZ) maxZ = p.dsmM;
      }
      if (p.proposedM !== null) {
        if (p.proposedM < minZ) minZ = p.proposedM;
        if (p.proposedM > maxZ) maxZ = p.proposedM;
      }
    }
    if (sightline) {
      if (sightline.observerEyeRlM > maxZ) maxZ = sightline.observerEyeRlM;
      if (sightline.targetEndRlM > maxZ) maxZ = sightline.targetEndRlM;
    }

    if (!Number.isFinite(minZ) || !Number.isFinite(maxZ)) return null;
    const zRange = Math.max(2, maxZ - minZ);
    const zLow = minZ - zRange * 0.1;
    const zHigh = maxZ + zRange * 0.12;
    const zSpan = zHigh - zLow;
    const maxDist = Math.max(1, profileData.totalDistanceM);

    const toX = (dist: number) => padL + (dist / maxDist) * plotW;
    const toY = (z: number) => padT + (1 - (z - zLow) / zSpan) * plotH;

    const dtmCoords: [number, number][] = [];
    const dsmCoords: [number, number][] = [];
    const propCoords: [number, number][] = [];

    for (const p of profileData.points) {
      const x = toX(p.distanceM);
      if (p.dtmM !== null) dtmCoords.push([x, toY(p.dtmM)]);
      if (p.dsmM !== null) dsmCoords.push([x, toY(p.dsmM)]);
      if (p.proposedM !== null) propCoords.push([x, toY(p.proposedM)]);
    }

    const toLinePath = (pts: [number, number][]) =>
      pts.map((pt, idx) => `${idx === 0 ? 'M' : 'L'}${pt[0].toFixed(1)},${pt[1].toFixed(1)}`).join(' ');

    const dtmPath = toLinePath(dtmCoords);
    const dsmPath = toLinePath(dsmCoords);
    const propPath = toLinePath(propCoords);

    const bottomY = padT + plotH;
    const dtmArea =
      dtmCoords.length >= 2
        ? `${dtmPath} L${dtmCoords[dtmCoords.length - 1][0].toFixed(1)},${bottomY} L${dtmCoords[0][0].toFixed(1)},${bottomY} Z`
        : '';

    const canopyPoly =
      dsmCoords.length >= 2 && dtmCoords.length >= 2
        ? `${dsmPath} ${[...dtmCoords]
            .reverse()
            .map((pt) => `L${pt[0].toFixed(1)},${pt[1].toFixed(1)}`)
            .join(' ')} Z`
        : '';

    const yTicks = [zLow, (zLow + zHigh) / 2, zHigh];
    const xTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * maxDist);

    // Build visible (green) vs blocked (red) DTM line segments when LOS is enabled
    const losSegments: { x1: number; y1: number; x2: number; y2: number; visible: boolean }[] = [];
    if (sightline) {
      for (let i = 1; i < profileData.points.length; i++) {
        const p0 = profileData.points[i - 1];
        const p1 = profileData.points[i];
        if (p0.dtmM === null || p1.dtmM === null) continue;
        losSegments.push({
          x1: toX(p0.distanceM),
          y1: toY(p0.dtmM),
          x2: toX(p1.distanceM),
          y2: toY(p1.dtmM),
          visible: sightline.visibleFlags[i] ?? true,
        });
      }
    }

    return {
      W,
      H,
      padL,
      padR,
      padT,
      padB,
      plotW,
      plotH,
      zLow,
      zHigh,
      maxDist,
      toX,
      toY,
      dtmPath,
      dsmPath,
      propPath,
      dtmArea,
      canopyPoly,
      yTicks,
      xTicks,
      losSegments,
    };
  }, [profileData, sightline]);

  if (!profileData || !chart) return null;

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * chart.W;
    const frac = Math.max(0, Math.min(1, (relX - chart.padL) / chart.plotW));
    const idx = Math.round(frac * (profileData.points.length - 1));
    setHoverIdx(idx);
    setProfileHoverPoint(profileData.points[idx]);
  };

  const handleMouseLeave = () => {
    setHoverIdx(null);
    setProfileHoverPoint(null);
  };

  const activePt = hoverIdx !== null ? profileData.points[hoverIdx] : profileHoverPoint;
  const startPt = profileData.points[0];
  const endPt = profileData.points[profileData.points.length - 1];

  return (
    <section
      id="panel-elevation-profile"
      aria-label="Elevation cross-section profile"
      className="h-[172px] w-full bg-[#10161f] border-t border-[#25303f] flex flex-col shrink-0 z-20"
    >
      {/* Header Stats Strip */}
      <div className="h-[34px] px-2.5 border-b border-[#1f2937] flex items-center justify-between gap-2 text-[11px] bg-[#0d121a] overflow-hidden">
        <div className="flex items-center gap-2 min-w-0 whitespace-nowrap overflow-hidden">
          <span className="flex items-center gap-1.5 font-semibold text-[#e6edf3] shrink-0">
            <Activity className="w-3.5 h-3.5 text-amber-400" />
            <span className="hidden lg:inline">Elevation Cross-Section</span>
            <span className="lg:hidden">Profile</span>
          </span>
          <div className="flex items-center gap-2 font-mono-num text-[10.5px] text-[#94a3b8] truncate">
            <span>
              <strong className="text-[#e6edf3]">{profileData.totalDistanceM.toFixed(0)}m</strong>
            </span>
            <span>
              <strong className="text-[#e6edf3]">
                {profileData.minDtmM.toFixed(1)}–{profileData.maxDtmM.toFixed(1)}m
              </strong>
            </span>
            <span>
              Grade <strong className="text-[#38bdf8]">{profileData.avgGradePct.toFixed(2)}%</strong>
            </span>
            <span id="badge-profile-gain-loss" className="hidden md:inline">
              <strong className="text-emerald-400">+{profileData.cumulativeGainM.toFixed(1)}m</strong>
              {' / '}
              <strong className="text-rose-400">-{profileData.cumulativeLossM.toFixed(1)}m</strong>
            </span>
          </div>
        </div>

        {/* Sightline LOS Controls, Legend & Hover Readout */}
        <div className="flex items-center gap-1.5 shrink-0 whitespace-nowrap">
          <button
            id="btn-profile-los"
            type="button"
            onClick={() => setLosEnabled((v) => !v)}
            className={`h-[22px] px-2 rounded-[3px] border text-[10px] font-semibold flex items-center gap-1 transition-colors ${
              losEnabled
                ? 'bg-emerald-950/85 border-emerald-400 text-emerald-100'
                : 'bg-[#15202e] hover:bg-[#1e2e42] border-[#2a3b4e] text-[#cbd5e1]'
            }`}
            title="Toggle Point-to-Point Line-of-Sight (LOS) visibility ray and terrain blocker pin"
          >
            <Eye className="w-3 h-3" />
            <span>LOS</span>
            {sightline && (
              <span id="badge-profile-los-pct" className="font-mono-num">
                {sightline.visiblePct}%
              </span>
            )}
          </button>

          {losEnabled && (
            <>
              <button
                id="btn-profile-los-eye"
                type="button"
                onClick={() => setEyeHeightIdx((i) => (i + 1) % EYE_HEIGHT_OPTIONS.length)}
                className="h-[22px] px-1.5 rounded-[3px] bg-[#15202e] hover:bg-[#1e2e42] border border-[#2a3b4e] text-[10px] font-mono-num text-cyan-200"
                title="Cycle observer eye height (1.8 m Ground / 4.8 m 2nd Storey / 8.5 m 3rd Storey)"
              >
                Eye +{eyeHeightM}m
              </button>
              {hasDsm && (
                <button
                  id="btn-profile-los-dsm"
                  type="button"
                  onClick={() => setLosIncludeDsm((v) => !v)}
                  className={`h-[22px] px-1.5 rounded-[3px] border text-[10px] font-medium ${
                    losIncludeDsm
                      ? 'bg-emerald-950/75 border-emerald-500/70 text-emerald-200'
                      : 'bg-[#15202e] border-[#2a3b4e] text-[#8b9bb0]'
                  }`}
                  title="Include DSM canopy/structures in LOS obstruction test"
                >
                  +DSM
                </button>
              )}
              {sightline && (
                <span
                  id="badge-profile-los-blocker"
                  className={`hidden xl:inline text-[10px] font-mono-num px-1.5 py-0.5 rounded-[3px] border ${
                    sightline.firstBlockerIdx === -1
                      ? 'bg-emerald-950/60 border-emerald-500/40 text-emerald-300'
                      : 'bg-amber-950/70 border-amber-500/50 text-amber-200'
                  }`}
                >
                  {sightline.firstBlockerIdx === -1
                    ? 'Clear LOS'
                    : `Blocker @ ${sightline.firstBlockerDistanceM?.toFixed(0)}m`}
                </span>
              )}
            </>
          )}

          {activePt && activePt.dtmM !== null ? (
            <div className="flex items-center gap-2 font-mono-num text-[10px] bg-[#16202e] border border-[#2a384c] rounded-[3px] px-2 py-0.5">
              <span className="text-[#94a3b8]">{activePt.distanceM.toFixed(0)}m</span>
              <span className="text-[#38bdf8]">DTM {activePt.dtmM.toFixed(1)}m</span>
              {activePt.dsmM !== null && (
                <span className="text-emerald-400">DSM {activePt.dsmM.toFixed(1)}m</span>
              )}
              {activePt.proposedM !== null && (
                <span className="hidden xl:inline text-amber-300">
                  Prop {activePt.proposedM.toFixed(1)}m
                </span>
              )}
            </div>
          ) : !losEnabled ? (
            <div className="hidden lg:flex items-center gap-2.5 text-[10px] text-[#94a3b8]">
              <span className="flex items-center gap-1">
                <span className="w-2 h-[2px] bg-[#38bdf8]" /> DTM
              </span>
              <span className="flex items-center gap-1">
                <span className="w-2 h-[2px] bg-emerald-400" /> DSM
              </span>
              <span className="flex items-center gap-1">
                <span className="w-2 h-[2px] border-b border-dashed border-amber-400" /> Proposed
              </span>
            </div>
          ) : null}

          <button
            id="btn-close-profile"
            type="button"
            onClick={() => setProfileLine(null)}
            className="text-[#68788c] hover:text-[#e6edf3] p-0.5"
            aria-label="Close elevation profile"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* SVG Elevation Chart */}
      <div className="flex-1 px-2 py-1 min-h-0">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${chart.W} ${chart.H}`}
          preserveAspectRatio="none"
          className="w-full h-full cursor-crosshair"
          onMouseMove={handleMouseMove}
          onMouseLeave={handleMouseLeave}
        >
          <defs>
            <linearGradient id="dtmFillGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.28" />
              <stop offset="100%" stopColor="#38bdf8" stopOpacity="0.03" />
            </linearGradient>
          </defs>

          {/* Horizontal Elevation Grid Lines */}
          {chart.yTicks.map((zt, i) => {
            const y = chart.toY(zt);
            return (
              <g key={i}>
                <line
                  x1={chart.padL}
                  y1={y}
                  x2={chart.W - chart.padR}
                  y2={y}
                  stroke="#1f2a38"
                  strokeWidth="1"
                />
                <text
                  x={chart.padL - 5}
                  y={y + 3}
                  textAnchor="end"
                  fill="#68788c"
                  fontSize="9"
                  fontFamily="JetBrains Mono, monospace"
                >
                  {zt.toFixed(1)}m
                </text>
              </g>
            );
          })}

          {/* Distance X-Axis Ticks */}
          {chart.xTicks.map((d, i) => {
            const x = chart.toX(d);
            return (
              <g key={i}>
                <line
                  x1={x}
                  y1={chart.padT}
                  x2={x}
                  y2={chart.padT + chart.plotH}
                  stroke="#18212d"
                  strokeWidth="1"
                />
                <text
                  x={x}
                  y={chart.H - 5}
                  textAnchor="middle"
                  fill="#68788c"
                  fontSize="9"
                  fontFamily="JetBrains Mono, monospace"
                >
                  {d.toFixed(0)}m
                </text>
              </g>
            );
          })}

          {/* Bare-earth fill + Canopy DSM envelope */}
          {chart.dtmArea && <path d={chart.dtmArea} fill="url(#dtmFillGrad)" />}
          {chart.canopyPoly && <path d={chart.canopyPoly} fill="rgba(16, 185, 129, 0.22)" />}

          {/* DSM Surface Curve */}
          {chart.dsmPath && (
            <path d={chart.dsmPath} fill="none" stroke="#34d399" strokeWidth="1.2" opacity="0.85" />
          )}

          {/* Proposed Cut/Fill Grading Plane Line */}
          {chart.propPath && (
            <path
              d={chart.propPath}
              fill="none"
              stroke="#fbbf24"
              strokeWidth="1.4"
              strokeDasharray="4 3"
              opacity="0.9"
            />
          )}

          {/* DTM Bare-Earth Curve (color-coded green/red when LOS is active) */}
          {!sightline && chart.dtmPath && (
            <path d={chart.dtmPath} fill="none" stroke="#38bdf8" strokeWidth="2" />
          )}

          {sightline &&
            chart.losSegments.map((seg, idx) => (
              <line
                key={idx}
                x1={seg.x1}
                y1={seg.y1}
                x2={seg.x2}
                y2={seg.y2}
                stroke={seg.visible ? '#22c55e' : '#ef4444'}
                strokeWidth="2.4"
              />
            ))}

          {/* Sightline LOS Ray + Observer Pole + First Blocker Callout */}
          {sightline && startPt && endPt && (
            <g>
              {startPt.dtmM !== null && (
                <line
                  x1={chart.toX(startPt.distanceM)}
                  y1={chart.toY(startPt.dtmM)}
                  x2={chart.toX(startPt.distanceM)}
                  y2={chart.toY(sightline.observerEyeRlM)}
                  stroke="#e2e8f0"
                  strokeWidth="1.5"
                />
              )}
              <circle
                cx={chart.toX(startPt.distanceM)}
                cy={chart.toY(sightline.observerEyeRlM)}
                r="3.2"
                fill="#38bdf8"
              />
              {sightline.firstBlockerIdx === -1 ||
              sightline.firstBlockerDistanceM === null ||
              sightline.firstBlockerElevationM === null ? (
                <line
                  x1={chart.toX(startPt.distanceM)}
                  y1={chart.toY(sightline.observerEyeRlM)}
                  x2={chart.toX(endPt.distanceM)}
                  y2={chart.toY(sightline.targetEndRlM)}
                  stroke="#22c55e"
                  strokeWidth="1.6"
                  strokeDasharray="5 3"
                />
              ) : (
                <>
                  <line
                    x1={chart.toX(startPt.distanceM)}
                    y1={chart.toY(sightline.observerEyeRlM)}
                    x2={chart.toX(sightline.firstBlockerDistanceM)}
                    y2={chart.toY(sightline.firstBlockerElevationM)}
                    stroke="#22c55e"
                    strokeWidth="1.6"
                  />
                  <line
                    x1={chart.toX(sightline.firstBlockerDistanceM)}
                    y1={chart.toY(sightline.firstBlockerElevationM)}
                    x2={chart.toX(endPt.distanceM)}
                    y2={chart.toY(sightline.targetEndRlM)}
                    stroke="#ef4444"
                    strokeWidth="1.5"
                    strokeDasharray="4 3"
                  />
                  <circle
                    cx={chart.toX(sightline.firstBlockerDistanceM)}
                    cy={chart.toY(sightline.firstBlockerElevationM)}
                    r="4"
                    fill="#f59e0b"
                    stroke="#0f172a"
                    strokeWidth="1.2"
                  />
                </>
              )}
            </g>
          )}

          {/* Hover Scrub Crosshair */}
          {activePt && activePt.dtmM !== null && (
            <g>
              <line
                x1={chart.toX(activePt.distanceM)}
                y1={chart.padT}
                x2={chart.toX(activePt.distanceM)}
                y2={chart.padT + chart.plotH}
                stroke="#fbbf24"
                strokeWidth="1"
                strokeDasharray="2 2"
              />
              <circle
                cx={chart.toX(activePt.distanceM)}
                cy={chart.toY(activePt.dtmM)}
                r="3.5"
                fill="#38bdf8"
                stroke="#0f172a"
                strokeWidth="1.5"
              />
            </g>
          )}
        </svg>
      </div>
    </section>
  );
}
