import { useEffect, useMemo, useState } from 'react';
import { Footprints, Navigation, ShieldAlert, X } from 'lucide-react';
import { metricToWgs84, wgs84ToMetric } from '../engine/crs';
import { sampleHorizonsAtMetric } from '../engine/geotechStrata';
import { useAppStore } from '../store/useAppStore';

interface StakeoutMetrics {
  insideSite: boolean;
  standingRlM: number | null;
  designRlM: number | null;
  cutFillM: number | null; // >0 = CUT (ground above design), <0 = FILL (ground below design)
  slopePct: number | null;
  hardRockMarginM: number | null; // >0 = design stays above rock, <0 = design cuts into hard rock
  nearestChannelM: number | null;
}

/**
 * High-contrast, sunlight-readable Field GPS Cut/Fill Stakeout HUD for mobile site walks
 * and desktop verification ("Simulate Walk" mode).
 */
export function FieldStakeoutHud() {
  const active = useAppStore((s) => s.fieldStakeoutActive);
  const setActive = useAppStore((s) => s.setFieldStakeoutActive);
  const simulateWalk = useAppStore((s) => s.fieldSimulateWalk);
  const setSimulateWalk = useAppStore((s) => s.setFieldSimulateWalk);
  const gpsFix = useAppStore((s) => s.fieldGpsFix);
  const setGpsFix = useAppStore((s) => s.setFieldGpsFix);

  const demGrid = useAppStore((s) => s.demGrid);
  const proposedGrid = useAppStore((s) => s.proposedGrid);
  const slopePct = useAppStore((s) => s.slopePct);
  const hydrology = useAppStore((s) => s.hydrology);
  const geotechConfig = useAppStore((s) => s.geotechConfig);
  const inspectorOpen = useAppStore((s) => s.inspectorOpen);

  const [geoStatus, setGeoStatus] = useState<'watching' | 'denied' | 'unsupported' | 'simulated'>('watching');

  // Watch live device GPS or run smooth deterministic site-walk simulation when toggled
  useEffect(() => {
    if (!active || !demGrid) return;

    if (simulateWalk) {
      setGeoStatus('simulated');
      // Compute site metric centroid and walk an oval traverse across the site
      let sumE = 0;
      let sumN = 0;
      let cnt = 0;
      let minE = Infinity;
      let maxE = -Infinity;
      let minN = Infinity;
      let maxN = -Infinity;

      for (let r = 0; r < demGrid.height; r++) {
        const ny = demGrid.originY - (r + 0.5) * demGrid.cellSizeY;
        for (let c = 0; c < demGrid.width; c++) {
          if (demGrid.siteMask[r * demGrid.width + c] !== 1) continue;
          const ex = demGrid.originX + (c + 0.5) * demGrid.cellSizeX;
          sumE += ex;
          sumN += ny;
          cnt++;
          if (ex < minE) minE = ex;
          if (ex > maxE) maxE = ex;
          if (ny < minN) minN = ny;
          if (ny > maxN) maxN = ny;
        }
      }
      const cE = cnt > 0 ? sumE / cnt : (demGrid.originX + demGrid.maxX) * 0.5;
      const cN = cnt > 0 ? sumN / cnt : (demGrid.originY + demGrid.minY) * 0.5;
      const rx = Math.max(8, (maxE - minE) * 0.28);
      const ry = Math.max(8, (maxN - minN) * 0.28);

      let angle = 0;
      const emitStep = () => {
        const ex = cE + Math.cos(angle) * rx;
        const ny = cN + Math.sin(angle) * ry;
        const [lng, lat] = metricToWgs84(ex, ny, demGrid.epsg);
        const headingDeg = (((angle * 180) / Math.PI + 90) % 360 + 360) % 360;
        setGpsFix({
          lng,
          lat,
          accuracyM: 3.5,
          headingDeg,
          simulated: true,
          timestampMs: Date.now(),
        });
        angle += 0.14;
      };

      emitStep();
      const timer = window.setInterval(emitStep, 900);
      return () => window.clearInterval(timer);
    }

    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      setGeoStatus('unsupported');
      return;
    }

    setGeoStatus('watching');
    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        setGeoStatus('watching');
        setGpsFix({
          lng: pos.coords.longitude,
          lat: pos.coords.latitude,
          accuracyM: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : 6,
          headingDeg: Number.isFinite(pos.coords.heading ?? NaN) ? pos.coords.heading : null,
          simulated: false,
          timestampMs: pos.timestamp || Date.now(),
        });
      },
      () => {
        setGeoStatus('denied');
      },
      { enableHighAccuracy: true, maximumAge: 1500, timeout: 10_000 },
    );

    return () => {
      navigator.geolocation.clearWatch(watchId);
    };
  }, [active, simulateWalk, demGrid, setGpsFix]);

  const metrics = useMemo<StakeoutMetrics | null>(() => {
    if (!demGrid || !gpsFix) return null;
    const [ex, ny] = wgs84ToMetric(gpsFix.lng, gpsFix.lat, demGrid.epsg);
    const col = Math.floor((ex - demGrid.originX) / demGrid.cellSizeX);
    const row = Math.floor((demGrid.originY - ny) / demGrid.cellSizeY);
    if (col < 0 || col >= demGrid.width || row < 0 || row >= demGrid.height) {
      return {
        insideSite: false,
        standingRlM: null,
        designRlM: null,
        cutFillM: null,
        slopePct: null,
        hardRockMarginM: null,
        nearestChannelM: null,
      };
    }

    const idx = row * demGrid.width + col;
    const insideSite = demGrid.siteMask[idx] === 1;
    const dtmZ = demGrid.dtm[idx];
    const standingRlM = Number.isFinite(dtmZ) ? dtmZ : null;
    const propZ = proposedGrid && Number.isFinite(proposedGrid[idx]) ? proposedGrid[idx] : standingRlM;
    const designRlM = propZ;
    const cutFillM =
      standingRlM !== null && designRlM !== null ? standingRlM - designRlM : null;
    const locSlope = slopePct && Number.isFinite(slopePct[idx]) ? slopePct[idx] : null;

    let hardRockMarginM: number | null = null;
    if (standingRlM !== null && designRlM !== null) {
      const horiz = sampleHorizonsAtMetric(ex, ny, geotechConfig);
      const rockRl = standingRlM - horiz.hardM;
      hardRockMarginM = designRlM - rockRl; // >0 = above rock; <0 = cuts into hard rock
    }

    // Distance to nearest concentrated D8 flow channel pixel
    let nearestChannelM: number | null = null;
    if (hydrology && hydrology.maxAccum > 0) {
      const thresh = Math.max(8, hydrology.maxAccum * 0.08);
      let bestDist2 = Infinity;
      const searchRad = Math.min(25, Math.max(8, Math.ceil(60 / Math.max(1, demGrid.cellSizeX))));
      const rMin = Math.max(0, row - searchRad);
      const rMax = Math.min(demGrid.height - 1, row + searchRad);
      const cMin = Math.max(0, col - searchRad);
      const cMax = Math.min(demGrid.width - 1, col + searchRad);
      for (let r = rMin; r <= rMax; r++) {
        for (let c = cMin; c <= cMax; c++) {
          if (hydrology.flowAccum[r * demGrid.width + c] >= thresh) {
            const dx = (c - col) * demGrid.cellSizeX;
            const dy = (r - row) * demGrid.cellSizeY;
            const d2 = dx * dx + dy * dy;
            if (d2 < bestDist2) bestDist2 = d2;
          }
        }
      }
      if (Number.isFinite(bestDist2)) {
        nearestChannelM = Math.sqrt(bestDist2);
      }
    }

    return {
      insideSite,
      standingRlM,
      designRlM,
      cutFillM,
      slopePct: locSlope,
      hardRockMarginM,
      nearestChannelM,
    };
  }, [demGrid, gpsFix, proposedGrid, slopePct, hydrology, geotechConfig]);

  if (!active || !demGrid) return null;

  const isCut = metrics?.cutFillM !== null && metrics !== null && metrics.cutFillM > 0.05;
  const isFill = metrics?.cutFillM !== null && metrics !== null && metrics.cutFillM < -0.05;
  const actionLabel =
    metrics?.cutFillM === null || !metrics
      ? 'OUT OF SITE EXTENT'
      : isCut
        ? `CUT ${metrics.cutFillM.toFixed(2)} m`
        : isFill
          ? `FILL ${Math.abs(metrics.cutFillM).toFixed(2)} m`
          : 'ON GRADE (±0.05 m)';

  const badgeClass =
    !metrics || metrics.cutFillM === null
      ? 'bg-[#1a2433] border-[#334155] text-[#cbd5e1]'
      : isCut
        ? 'bg-red-950/90 border-red-400 text-red-100'
        : isFill
          ? 'bg-sky-950/90 border-sky-400 text-sky-100'
          : 'bg-emerald-950/90 border-emerald-400 text-emerald-100';

  return (
    <section
      id="hud-field-stakeout"
      aria-label="Field GPS Cut/Fill Stakeout HUD"
      className={`fixed top-[52px] left-[54px] sm:left-[56px] z-30 w-[calc(100vw-66px)] sm:w-[330px] rounded-[6px] bg-[#0b1018]/96 border border-cyan-500/70 shadow-2xl overflow-hidden ${
        inspectorOpen ? 'lg:max-w-[330px]' : ''
      }`}
    >
      {/* Header */}
      <div className="px-2.5 py-1.5 bg-[#0e1b29] border-b border-[#21384e] flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <Navigation className="w-3.5 h-3.5 text-cyan-300 shrink-0" />
          <span className="text-[11px] font-bold uppercase tracking-wider text-cyan-100 truncate">
            Field GPS Stakeout
          </span>
          {gpsFix && (
            <span className="text-[9px] font-mono-num px-1.5 py-0.2 rounded-[2px] bg-cyan-950 border border-cyan-500/60 text-cyan-200 shrink-0">
              {gpsFix.simulated ? 'SIM' : `±${Math.round(gpsFix.accuracyM)}m`}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            id="btn-field-simulate-walk"
            type="button"
            onClick={() => setSimulateWalk(!simulateWalk)}
            className={`px-2 py-0.5 rounded-[3px] border text-[9.5px] font-semibold flex items-center gap-1 transition-colors ${
              simulateWalk
                ? 'bg-emerald-950/85 border-emerald-400 text-emerald-200'
                : 'bg-[#152232] hover:bg-[#1d3046] border-[#2c435c] text-[#cbd5e1]'
            }`}
            title="Simulate walking across the site polygon for desktop testing"
          >
            <Footprints className="w-3 h-3" />
            {simulateWalk ? 'Walking' : 'Sim Walk'}
          </button>
          <button
            id="btn-close-field-stakeout"
            type="button"
            onClick={() => setActive(false)}
            className="w-5 h-5 rounded-[3px] bg-[#16212e] hover:bg-[#223449] border border-[#2c4054] flex items-center justify-center text-[#94a3b8] hover:text-white"
            aria-label="Close Field GPS Stakeout"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="p-2.5 space-y-2">
        {!gpsFix ? (
          <div className="space-y-2 text-[10.5px] text-[#cbd5e1]">
            <p className="leading-snug">
              {geoStatus === 'denied'
                ? 'Browser location permission denied or unavailable on desktop.'
                : geoStatus === 'unsupported'
                  ? 'Geolocation API not supported in this browser.'
                  : 'Waiting for device GPS fix…'}
            </p>
            <button
              type="button"
              onClick={() => setSimulateWalk(true)}
              className="w-full py-1.5 rounded-[4px] bg-cyan-950/80 hover:bg-cyan-900/80 border border-cyan-400/70 text-cyan-100 text-[11px] font-semibold flex items-center justify-center gap-1.5"
            >
              <Footprints className="w-3.5 h-3.5" />
              Start Simulated Site Walk
            </button>
          </div>
        ) : (
          <>
            {/* Giant Sunlight-Readable Cut/Fill Readout */}
            <div className={`px-2.5 py-2 rounded-[4px] border text-center ${badgeClass}`}>
              <div className="text-[9.5px] font-mono-num uppercase tracking-wider opacity-85">
                {metrics?.insideSite
                  ? `Standing RL ${metrics.standingRlM?.toFixed(2) ?? '—'} m → Design RL ${metrics.designRlM?.toFixed(2) ?? '—'} m`
                  : 'GPS fix is outside active site boundary'}
              </div>
              <div id="field-stakeout-readout" className="text-[19px] font-extrabold font-mono-num tracking-tight mt-0.5">
                {actionLabel}
              </div>
            </div>

            {/* Secondary Engineering Metrics */}
            <div className="grid grid-cols-3 gap-1.5 text-center">
              <div className="bg-[#111926] border border-[#243246] rounded-[4px] p-1.5">
                <div className="text-[8.5px] uppercase text-[#8b9bb0]">Local Slope</div>
                <div className="text-[11.5px] font-mono-num font-bold text-[#f8fafc]">
                  {metrics?.slopePct !== null && metrics ? `${metrics.slopePct.toFixed(1)}%` : '—'}
                </div>
              </div>
              <div className="bg-[#111926] border border-[#243246] rounded-[4px] p-1.5">
                <div className="text-[8.5px] uppercase text-[#8b9bb0]">Rock Margin</div>
                <div
                  className={`text-[11.5px] font-mono-num font-bold ${
                    metrics?.hardRockMarginM !== null && metrics && metrics.hardRockMarginM < 0
                      ? 'text-rose-300'
                      : 'text-emerald-300'
                  }`}
                >
                  {metrics?.hardRockMarginM !== null && metrics
                    ? `${metrics.hardRockMarginM >= 0 ? '+' : ''}${metrics.hardRockMarginM.toFixed(1)}m`
                    : '—'}
                </div>
              </div>
              <div className="bg-[#111926] border border-[#243246] rounded-[4px] p-1.5">
                <div className="text-[8.5px] uppercase text-[#8b9bb0]">Flow Channel</div>
                <div className="text-[11.5px] font-mono-num font-bold text-sky-300">
                  {metrics?.nearestChannelM !== null && metrics
                    ? `${Math.round(metrics.nearestChannelM)}m`
                    : '>60m'}
                </div>
              </div>
            </div>
          </>
        )}

        {/* Honest Horizontal Accuracy Disclaimer */}
        <div className="flex items-start gap-1.5 text-[9px] text-amber-200/85 bg-amber-950/35 border border-amber-500/35 rounded-[3px] px-2 py-1 leading-snug">
          <ShieldAlert className="w-3 h-3 text-amber-400 shrink-0 mt-0.5" />
          <span>
            Screening stakeout only: consumer phone GPS horizontal accuracy is ±3–8 m ({demGrid.verticalDatum ?? 'EGM96'} datum). Use RTK/Total Station for construction set-out.
          </span>
        </div>
      </div>
    </section>
  );
}
