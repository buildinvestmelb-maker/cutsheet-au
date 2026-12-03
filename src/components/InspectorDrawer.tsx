import { useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  Bookmark,
  Box,
  ChevronDown,
  ChevronUp,
  Combine,
  Compass,
  Crosshair,
  DollarSign,
  Droplets,
  ExternalLink,
  Eye,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Layers,
  Lock,
  Mountain,
  Move,
  Pentagon,
  Play,
  Plus,
  Send,
  ShieldAlert,
  Sliders,
  Sparkles,
  Square,
  Sun,
  Target,
  Trash2,
  Trees,
  Unlock,
  Upload,
  Waves,
  X,
} from 'lucide-react';
import { getPublicLidarProviderForState } from '../engine/auLidarClient';
import { exportSiteDxf, exportSiteLandXml } from '../engine/cadExporters';
import { formatAudCompact } from '../engine/costEngine';
import { computeWgs84PolygonAreaM2, formatEpsgName } from '../engine/crs';
import { computeRlSensitivityCurve } from '../engine/earthworks';
import { exportEarthworksPdf, exportMetricCsv } from '../engine/exporters';
import {
  diffGradingPatch,
  downloadAsciiGrid,
  downloadGradingPatchJson,
  downloadMetricXyz,
  downloadProjectedGeoTiff,
} from '../engine/rasterInterchange';
import { buildElvisPortalUrl } from '../engine/shareLink';
import { detectStateForPolygon } from '../engine/stateOverlayRegistry';
import type { MapLabSyncPreview } from '../bridge/types';
import { useAppStore } from '../store/useAppStore';
import type {
  AspectBreakdown,
  ContourInterval,
  GradingMode,
  InspectorTab,
  LensMode,
} from '../types/terrain';

interface InspectorDrawerProps {
  onTriggerFileUpload: () => void;
  onCaptureMapSnapshot: () => string | null;
  onSendToFeasibility: () => Promise<void>;
  onSnapProjectParcel?: () => Promise<void>;
  syncPreview?: MapLabSyncPreview | null;
  isPatchInFlight?: boolean;
  isCurrentPreviewSynced?: boolean;
  lastSyncedRevision?: number | null;
  lastSyncNotice?: string | null;
  bridgeErrorMessage?: string | null;
}

const CONTOUR_INTERVALS: ContourInterval[] = [0.5, 1, 2, 5];

const BATTER_OPTIONS: { value: number; label: string }[] = [
  { value: 0, label: 'Retaining Wall' },
  { value: 1, label: '1V : 1H' },
  { value: 2, label: '1V : 2H' },
  { value: 3, label: '1V : 3H' },
  { value: 4, label: '1V : 4H' },
];

function fmt(val: number, digits = 0): string {
  if (!Number.isFinite(val)) return '—';
  return val.toLocaleString('en-AU', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

function scoreBadgeStyle(tone: 'emerald' | 'amber' | 'orange' | 'red'): string {
  switch (tone) {
    case 'emerald':
      return 'bg-emerald-950/60 border-emerald-500/60 text-emerald-300';
    case 'amber':
      return 'bg-amber-950/60 border-amber-500/60 text-amber-300';
    case 'orange':
      return 'bg-orange-950/60 border-orange-500/60 text-orange-300';
    case 'red':
      return 'bg-red-950/60 border-red-500/60 text-red-300';
  }
}

/**
 * 8-Sector Polar Solar Aspect Rose (Australian Southern Hemisphere solar convention:
 * North-facing slopes receive maximum winter sun [warm gold], South-facing slopes are shaded [cool cyan/blue]).
 */
function SolarAspectRose({ aspect }: { aspect: AspectBreakdown }) {
  const sectors: {
    key: keyof Omit<AspectBreakdown, 'flat' | 'dominantLabel'>;
    label: string;
    angleDeg: number;
    pct: number;
    color: string;
  }[] = [
    { key: 'n', label: 'N', angleDeg: 0, pct: aspect.n, color: '#f5be2a' },
    { key: 'ne', label: 'NE', angleDeg: 45, pct: aspect.ne, color: '#a3d944' },
    { key: 'e', label: 'E', angleDeg: 90, pct: aspect.e, color: '#2dc8b2' },
    { key: 'se', label: 'SE', angleDeg: 135, pct: aspect.se, color: '#3898e8' },
    { key: 's', label: 'S', angleDeg: 180, pct: aspect.s, color: '#4f62d6' },
    { key: 'sw', label: 'SW', angleDeg: 225, pct: aspect.sw, color: '#965ce0' },
    { key: 'w', label: 'W', angleDeg: 270, pct: aspect.w, color: '#ef6c48' },
    { key: 'nw', label: 'NW', angleDeg: 315, pct: aspect.nw, color: '#f99b34' },
  ];

  const maxPct = Math.max(12, ...sectors.map((s) => s.pct));
  const cx = 62;
  const cy = 62;
  const maxR = 44;

  const wedgePath = (angleDeg: number, r: number) => {
    const startRad = ((angleDeg - 21 - 90) * Math.PI) / 180;
    const endRad = ((angleDeg + 21 - 90) * Math.PI) / 180;
    const x1 = cx + Math.cos(startRad) * r;
    const y1 = cy + Math.sin(startRad) * r;
    const x2 = cx + Math.cos(endRad) * r;
    const y2 = cy + Math.sin(endRad) * r;
    return `M ${cx} ${cy} L ${x1.toFixed(1)} ${y1.toFixed(1)} A ${r.toFixed(1)} ${r.toFixed(1)} 0 0 1 ${x2.toFixed(1)} ${y2.toFixed(1)} Z`;
  };

  return (
    <div className="flex items-center gap-3">
      <svg
        viewBox="0 0 124 124"
        className="w-[104px] h-[104px] shrink-0"
        aria-label="8-sector solar aspect compass rose"
      >
        <circle cx={cx} cy={cy} r={maxR} fill="#0b1018" stroke="#223042" strokeWidth="1" />
        <circle
          cx={cx}
          cy={cy}
          r={maxR * 0.66}
          fill="none"
          stroke="#1b2636"
          strokeWidth="0.8"
          strokeDasharray="2 2"
        />
        <circle
          cx={cx}
          cy={cy}
          r={maxR * 0.33}
          fill="none"
          stroke="#1b2636"
          strokeWidth="0.8"
          strokeDasharray="2 2"
        />
        <line x1={cx} y1={cy - maxR} x2={cx} y2={cy + maxR} stroke="#1b2636" strokeWidth="0.8" />
        <line x1={cx - maxR} y1={cy} x2={cx + maxR} y2={cy} stroke="#1b2636" strokeWidth="0.8" />

        {sectors.map((sec) => {
          const r = Math.max(4, (sec.pct / maxPct) * maxR);
          return (
            <path
              key={sec.key}
              d={wedgePath(sec.angleDeg, r)}
              fill={sec.color}
              fillOpacity={0.78}
              stroke="#0c1016"
              strokeWidth="0.8"
            >
              <title>{`${sec.label}: ${sec.pct.toFixed(1)}%`}</title>
            </path>
          );
        })}

        <circle cx={cx} cy={cy} r={4.5} fill="#0e141d" stroke="#38bdf8" strokeWidth="1" />

        <text
          x={cx}
          y={11}
          textAnchor="middle"
          fill="#fde047"
          fontSize="9"
          fontWeight="700"
          fontFamily="JetBrains Mono, monospace"
        >
          N
        </text>
        <text
          x={cx}
          y={120}
          textAnchor="middle"
          fill="#60a5fa"
          fontSize="8.5"
          fontWeight="600"
          fontFamily="JetBrains Mono, monospace"
        >
          S
        </text>
        <text
          x={116}
          y={cy + 3}
          textAnchor="middle"
          fill="#94a3b8"
          fontSize="8.5"
          fontFamily="JetBrains Mono, monospace"
        >
          E
        </text>
        <text
          x={8}
          y={cy + 3}
          textAnchor="middle"
          fill="#94a3b8"
          fontSize="8.5"
          fontFamily="JetBrains Mono, monospace"
        >
          W
        </text>
      </svg>

      <div className="flex-1 min-w-0 space-y-1">
        <div className="text-[11px] font-semibold text-[#f8fafc] leading-tight">
          {aspect.dominantLabel}
        </div>
        <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 text-[10px] font-mono-num">
          {sectors.map((sec) => (
            <div key={sec.key} className="flex items-center justify-between text-[#94a3b8]">
              <span className="flex items-center gap-1">
                <span
                  className="w-1.5 h-1.5 rounded-full shrink-0"
                  style={{ backgroundColor: sec.color }}
                />
                <span>{sec.label}</span>
              </span>
              <span className="text-[#e2e8f0]">{sec.pct.toFixed(0)}%</span>
            </div>
          ))}
        </div>
        <div className="text-[9.5px] font-mono-num text-[#68788c] pt-0.5 border-t border-[#1e2a3a] flex justify-between">
          <span>Level (&lt;1.5%)</span>
          <span>{aspect.flat.toFixed(1)}%</span>
        </div>
      </div>
    </div>
  );
}

export function InspectorDrawer({
  onTriggerFileUpload,
  onCaptureMapSnapshot,
  onSendToFeasibility,
  onSnapProjectParcel,
  syncPreview = null,
  isPatchInFlight = false,
  isCurrentPreviewSynced = false,
  lastSyncedRevision = null,
  lastSyncNotice = null,
  bridgeErrorMessage = null,
}: InspectorDrawerProps) {
  const inspectorOpen = useAppStore((s) => s.inspectorOpen);
  const inspectorTab = useAppStore((s) => s.inspectorTab);
  const setInspectorTab = useAppStore((s) => s.setInspectorTab);
  const setInspectorOpen = useAppStore((s) => s.setInspectorOpen);
  const setToolMode = useAppStore((s) => s.setToolMode);
  const setModal3DOpen = useAppStore((s) => s.setModal3DOpen);
  const sitePolygon = useAppStore((s) => s.sitePolygon);
  const demGrid = useAppStore((s) => s.demGrid);
  const autoStreamPublicLidar = useAppStore((s) => s.autoStreamPublicLidar);
  const setAutoStreamPublicLidar = useAppStore((s) => s.setAutoStreamPublicLidar);
  const preferredSurveyMgaEpsg = useAppStore((s) => s.preferredSurveyMgaEpsg);
  const setPreferredSurveyMgaEpsg = useAppStore((s) => s.setPreferredSurveyMgaEpsg);
  const isAnalysing = useAppStore((s) => s.isAnalysing);
  const isSnappingParcel = useAppStore((s) => s.isSnappingParcel);
  const analyseSite = useAppStore((s) => s.analyseSite);
  const requestFlyTo = useAppStore((s) => s.requestFlyTo);
  const isEmbeddedOS = useAppStore((s) => s.isEmbeddedOS);
  const osSiteMeta = useAppStore((s) => s.osSiteMeta);
  const showToast = useAppStore((s) => s.showToast);
  const savedSitesCount = useAppStore((s) => s.savedSites.length);
  const saveCurrentSite = useAppStore((s) => s.saveCurrentSite);
  const setSavedSitesOpen = useAppStore((s) => s.setSavedSitesOpen);

  // Terrain Controls & Deterministic Development Awareness Brain
  const lensMode = useAppStore((s) => s.lensMode);
  const setLensMode = useAppStore((s) => s.setLensMode);
  const lensOpacity = useAppStore((s) => s.lensOpacity);
  const setLensOpacity = useAppStore((s) => s.setLensOpacity);
  const hillshadeParams = useAppStore((s) => s.hillshadeParams);
  const setHillshadeParams = useAppStore((s) => s.setHillshadeParams);
  const showContours = useAppStore((s) => s.showContours);
  const setShowContours = useAppStore((s) => s.setShowContours);
  const contourInterval = useAppStore((s) => s.contourInterval);
  const setContourInterval = useAppStore((s) => s.setContourInterval);
  const contoursGeoJson = useAppStore((s) => s.contoursGeoJson);
  const slopeBreakdown = useAppStore((s) => s.slopeBreakdown);
  const siteAwareness = useAppStore((s) => s.siteAwareness);
  const last3DSnapshotUrl = useAppStore((s) => s.last3DSnapshotUrl);

  // Drainage Controls
  const hydrology = useAppStore((s) => s.hydrology);
  const showStreamlines = useAppStore((s) => s.showStreamlines);
  const setShowStreamlines = useAppStore((s) => s.setShowStreamlines);
  const showBasins = useAppStore((s) => s.showBasins);
  const setShowBasins = useAppStore((s) => s.setShowBasins);
  const flowThresholdCells = useAppStore((s) => s.flowThresholdCells);
  const setFlowThresholdCells = useAppStore((s) => s.setFlowThresholdCells);

  // Bulk Earthworks, Interactive Design Pads, Retaining Walls & Civil Cost Engine
  const cutFillParams = useAppStore((s) => s.cutFillParams);
  const setCutFillParams = useAppStore((s) => s.setCutFillParams);
  const cutFillStats = useAppStore((s) => s.cutFillStats);
  const retainingSummary = useAppStore((s) => s.retainingSummary);
  const spotDepthGridGeoJson = useAppStore((s) => s.spotDepthGridGeoJson);
  const showRetainingWalls = useAppStore((s) => s.showRetainingWalls);
  const setShowRetainingWalls = useAppStore((s) => s.setShowRetainingWalls);
  const showSpotDepthGrid = useAppStore((s) => s.showSpotDepthGrid);
  const setShowSpotDepthGrid = useAppStore((s) => s.setShowSpotDepthGrid);
  const convertHighEdgesToRetaining = useAppStore((s) => s.convertHighEdgesToRetaining);
  const proposedGrid = useAppStore((s) => s.proposedGrid);
  const cutFillGrid = useAppStore((s) => s.cutFillGrid);
  const designPads = useAppStore((s) => s.designPads);
  const gradingFeatures = useAppStore((s) => s.gradingFeatures);
  const clearGradingFeatures = useAppStore((s) => s.clearGradingFeatures);
  const selectedPadId = useAppStore((s) => s.selectedPadId);
  const addDesignPadAtUv = useAppStore((s) => s.addDesignPadAtUv);
  const autoPlaceOptimalPad = useAppStore((s) => s.autoPlaceOptimalPad);
  const updateDesignPad = useAppStore((s) => s.updateDesignPad);
  const removeDesignPad = useAppStore((s) => s.removeDesignPad);
  const clearDesignPads = useAppStore((s) => s.clearDesignPads);
  const setSelectedPadId = useAppStore((s) => s.setSelectedPadId);
  const costRates = useAppStore((s) => s.costRates);
  const setCostRates = useAppStore((s) => s.setCostRates);
  const costEstimate = useAppStore((s) => s.costEstimate);
  const geotechConfig = useAppStore((s) => s.geotechConfig);
  const subsurfaceStrata = useAppStore((s) => s.subsurfaceStrata);
  const setGeotechConfig = useAppStore((s) => s.setGeotechConfig);
  const addGeotechBoreholeAtLngLat = useAppStore((s) => s.addGeotechBoreholeAtLngLat);
  const updateGeotechBorehole = useAppStore((s) => s.updateGeotechBorehole);
  const removeGeotechBorehole = useAppStore((s) => s.removeGeotechBorehole);
  const progressReconciliation = useAppStore((s) => s.progressReconciliation);
  const showProgressDiff = useAppStore((s) => s.showProgressDiff);
  const loadProgressSurveyFile = useAppStore((s) => s.loadProgressSurveyFile);
  const setProgressBulkDensity = useAppStore((s) => s.setProgressBulkDensity);
  const setShowProgressDiff = useAppStore((s) => s.setShowProgressDiff);
  const clearProgressReconciliation = useAppStore((s) => s.clearProgressReconciliation);
  const externalCatchment = useAppStore((s) => s.externalCatchment);
  const padSolarAudits = useAppStore((s) => s.padSolarAudits);
  const paretoOptions = useAppStore((s) => s.paretoOptions);
  const runMultiPadOptimizer = useAppStore((s) => s.runMultiPadOptimizer);
  const applyParetoOption = useAppStore((s) => s.applyParetoOption);
  const stressTestReport = useAppStore((s) => s.stressTestReport);
  const runSiteStressTest = useAppStore((s) => s.runSiteStressTest);
  const pinnedScenario = useAppStore((s) => s.pinnedScenario);
  const pinCurrentScenario = useAppStore((s) => s.pinCurrentScenario);
  const clearPinnedScenario = useAppStore((s) => s.clearPinnedScenario);

  // Pure Site Geometry Tools: Amalgamation & Plan Overlay
  const amalgamationLots = useAppStore((s) => s.amalgamationLots);
  const amalgamationSummary = useAppStore((s) => s.amalgamationSummary);
  const startAmalgamationFromCurrentSite = useAppStore((s) => s.startAmalgamationFromCurrentSite);
  const removeAmalgamationLot = useAppStore((s) => s.removeAmalgamationLot);
  const applyAmalgamatedSite = useAppStore((s) => s.applyAmalgamatedSite);
  const clearAmalgamation = useAppStore((s) => s.clearAmalgamation);

  const sandboxPlan = useAppStore((s) => s.sandboxPlan);
  const uploadSandboxPlanFile = useAppStore((s) => s.uploadSandboxPlanFile);
  const updateSandboxPlan = useAppStore((s) => s.updateSandboxPlan);
  const clearSandboxPlan = useAppStore((s) => s.clearSandboxPlan);

  const [ratesExpanded, setRatesExpanded] = useState(false);
  const [amalgExpanded, setAmalgExpanded] = useState(false);
  const [overlayExpanded, setOverlayExpanded] = useState(false);
  const planFileInputRef = useRef<HTMLInputElement>(null);
  const progressFileInputRef = useRef<HTMLInputElement>(null);

  const rlSensitivity = useMemo(() => {
    if (!demGrid || !cutFillStats) return null;
    return computeRlSensitivityCurve({
      grid: demGrid,
      centerRlM: cutFillStats.planeDatumM,
      spanM: 2.0,
      steps: 9,
      bulkingFactor: 1.2,
      shrinkageFactor: 0.9,
      costRates,
    });
  }, [demGrid, cutFillStats, costRates]);

  if (!inspectorOpen) return null;

  const handlePlanFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      void uploadSandboxPlanFile(file);
      setOverlayExpanded(true);
    }
    e.target.value = '';
  };

  const handleProgressFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      void loadProgressSurveyFile(file);
    }
    e.target.value = '';
  };

  const handleExportPdf = () => {
    if (!demGrid || !cutFillStats || !slopeBreakdown) return;
    const snapshot = onCaptureMapSnapshot();
    exportEarthworksPdf({
      siteName: sitePolygon?.name || 'Australian Site Analysis',
      grid: demGrid,
      cutFillStats,
      cutFillParams,
      slopeBreakdown,
      hydrology,
      costEstimate,
      designPads,
      siteAwareness,
      retainingSummary,
      subsurfaceStrata,
      externalCatchment,
      padSolarAudits,
      progressReconciliation,
      mapSnapshotDataUrl: snapshot,
      studio3DSnapshotDataUrl: last3DSnapshotUrl,
    });
    showToast('Exported 2-Page Site Awareness Engineering Dossier (.PDF)', 'success');
  };

  const handleExportCsv = () => {
    if (!demGrid) return;
    exportMetricCsv({
      siteName: sitePolygon?.name || 'site',
      grid: demGrid,
      proposedGrid,
      cutFillGrid,
    });
    showToast(`Exported Metric XYZ CSV (EPSG:${demGrid.epsg})`, 'success');
  };

  const handleExportDxf = () => {
    if (!demGrid) return;
    exportSiteDxf({
      siteName: sitePolygon?.name || 'site',
      grid: demGrid,
      contoursGeoJson,
      hydrology,
      proposedGrid,
      designPads,
      amalgamation: amalgamationSummary,
      retainingSummary,
      spotDepthGridGeoJson,
      geotechBoreholes: geotechConfig.boreholes,
      externalCatchment,
    });
    showToast(`Exported 3D CAD .DXF with Retaining Walls, Boreholes & Spot Depths (EPSG:${demGrid.epsg})`, 'success');
  };

  const handleExportLandXml = () => {
    if (!demGrid) return;
    exportSiteLandXml({
      siteName: sitePolygon?.name || 'site',
      grid: demGrid,
      proposedGrid,
    });
    showToast('Exported 12d / Civil 3D .LandXML (Dual Existing + Proposed TIN)', 'success');
  };

  const handleExportGeoTiff = (band: 'proposed' | 'cutfill') => {
    if (!demGrid) return;
    const arr = band === 'cutfill' ? cutFillGrid : proposedGrid ?? demGrid.dtm;
    if (!arr) {
      showToast('Run earthworks analysis before exporting raster surface.', 'error');
      return;
    }
    downloadProjectedGeoTiff({
      grid: demGrid,
      values: arr,
      siteName: sitePolygon?.name || 'site',
      bandLabel: band,
    });
    showToast(
      `Exported projected MGA2020 Float32 GeoTIFF (${band === 'cutfill' ? 'Cut/Fill Delta' : 'Proposed Grade'} · EPSG:${demGrid.epsg})`,
      'success',
    );
  };

  const handleExportAscii = () => {
    if (!demGrid) return;
    const arr = proposedGrid ?? demGrid.dtm;
    downloadAsciiGrid({
      grid: demGrid,
      values: arr,
      siteName: sitePolygon?.name || 'site',
      bandLabel: 'proposed',
    });
    showToast(`Exported ESRI ASCII Grid .ASC (EPSG:${demGrid.epsg})`, 'success');
  };

  const handleExportMetricXyz = () => {
    if (!demGrid) return;
    const arr = proposedGrid ?? demGrid.dtm;
    downloadMetricXyz({
      grid: demGrid,
      values: arr,
      siteName: sitePolygon?.name || 'site',
      bandLabel: 'proposed',
    });
    showToast(`Exported Metric .XYZ Grid (EPSG:${demGrid.epsg})`, 'success');
  };

  const handleExportPatchJson = () => {
    if (!demGrid || !proposedGrid) return;
    const patch = diffGradingPatch({
      grid: demGrid,
      proposedGrid,
      siteName: sitePolygon?.name || 'site',
      gradingFeatures,
      toleranceM: 0.01,
    });
    downloadGradingPatchJson(patch);
    showToast(
      `Exported compact Int16 Terrain Patch (${patch.indices.length.toLocaleString()} modified cells)`,
      'success',
    );
  };

  const cellAreaHa = demGrid ? (demGrid.cellSizeX * demGrid.cellSizeY) / 10000 : 0.0225;
  const maxSliderCells = hydrology
    ? Math.max(40, Math.min(600, Math.round(hydrology.maxAccum * 0.45)))
    : 200;

  const detectedState = sitePolygon ? detectStateForPolygon(sitePolygon.ring) : null;
  const publicLidarProvider = getPublicLidarProviderForState(detectedState);
  const outlinedAreaM2 = sitePolygon ? computeWgs84PolygonAreaM2(sitePolygon.ring) : 0;
  const estimatedGem15Px = Math.round(outlinedAreaM2 / 225);
  const isLowGem15Post = Boolean(
    demGrid && demGrid.sourceType === 'gem15' && demGrid.sitePixelCount < 25,
  );
  const isLowGem15Pre = Boolean(
    sitePolygon &&
      !demGrid &&
      estimatedGem15Px < 25 &&
      !(autoStreamPublicLidar && publicLidarProvider),
  );

  const showAmalgPanel = amalgExpanded || amalgamationLots.length > 0;
  const showOverlayPanel = overlayExpanded || Boolean(sandboxPlan);

  const padVolumeById = new Map((cutFillStats?.padVolumes ?? []).map((pv) => [pv.padId, pv]));

  const renderSiteGeometryTools = () => (
    <div className="space-y-2">
      {/* Collapsible Site Amalgamation (Pure Cadastral Boundary Fusion) */}
      <div className="gis-well rounded-[4px] overflow-hidden">
        <button
          id="btn-toggle-amalg-card"
          type="button"
          onClick={() => setAmalgExpanded((v) => !v)}
          className="w-full px-2.5 py-2 flex items-center justify-between text-left hover:bg-[#16202c] transition-colors"
        >
          <span className="text-[10.5px] font-semibold uppercase tracking-wider text-[#94a3b8] flex items-center gap-1.5">
            <Combine className="w-3.5 h-3.5 text-amber-400" />
            Combine Adjacent Parcels
            {amalgamationLots.length > 0 && (
              <span className="font-mono-num text-[9.5px] px-1.5 py-[1px] rounded bg-amber-950/70 border border-amber-500/50 text-amber-300">
                {amalgamationLots.length} lots
              </span>
            )}
          </span>
          {showAmalgPanel ? (
            <ChevronUp className="w-3.5 h-3.5 text-[#68788c]" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5 text-[#68788c]" />
          )}
        </button>

        {showAmalgPanel && (
          <div className="px-2.5 pb-2.5 pt-1 border-t border-[#1e2937] space-y-2">
            <p className="text-[10.5px] text-[#8b9bb0] leading-snug">
              Click multiple adjacent parcels on the map to fuse them into one seamless super-lot
              boundary for terrain, hydrology, and 3D modeling.
            </p>

            <div className="grid grid-cols-2 gap-1.5">
              <button
                id="btn-start-amalgamation"
                type="button"
                onClick={startAmalgamationFromCurrentSite}
                className="h-[26px] rounded-[3px] bg-amber-950/60 hover:bg-amber-900/60 border border-amber-500/60 text-[10.5px] font-semibold text-amber-200 flex items-center justify-center gap-1 transition-colors"
              >
                <Combine className="w-3 h-3" />
                Pick Parcels
              </button>
              <button
                type="button"
                disabled={amalgamationLots.length === 0}
                onClick={clearAmalgamation}
                className="h-[26px] rounded-[3px] bg-[#151d28] hover:bg-[#1e2a3a] border border-[#25303f] text-[10.5px] text-[#94a3b8] disabled:opacity-40 transition-colors"
              >
                Reset List
              </button>
            </div>

            {amalgamationSummary && (
              <div className="bg-[#0e1520] border border-[#223247] rounded-[3px] p-2 space-y-1.5">
                <div className="grid grid-cols-2 gap-1.5 font-mono-num text-[10.5px]">
                  <div>
                    <div className="text-[9px] text-[#68788c] uppercase">Merged Area</div>
                    <div className="text-amber-300 font-semibold">
                      {amalgamationSummary.totalAreaHa.toFixed(2)} ha
                    </div>
                  </div>
                  <div>
                    <div className="text-[9px] text-[#68788c] uppercase">Approx Envelope</div>
                    <div className="text-[#e2e8f0] font-semibold">
                      {amalgamationSummary.frontageM.toFixed(0)}m ×{' '}
                      {amalgamationSummary.depthM.toFixed(0)}m
                    </div>
                  </div>
                </div>

                {amalgamationSummary.warning && (
                  <div className="text-[10px] text-amber-300/90 bg-amber-950/35 border border-amber-600/40 rounded px-1.5 py-1">
                    {amalgamationSummary.warning}
                  </div>
                )}

                <div className="space-y-1 max-h-[120px] overflow-y-auto gis-scroll">
                  {amalgamationLots.map((lot) => (
                    <div
                      key={lot.id}
                      className="flex items-center justify-between gap-1.5 text-[10px] bg-[#141d29] border border-[#243245] rounded px-1.5 py-1"
                    >
                      <div className="min-w-0">
                        <div className="text-[#e2e8f0] truncate">{lot.name}</div>
                        <div className="font-mono-num text-[9.5px] text-[#68788c]">
                          {fmt(lot.areaM2, 0)} m² · {lot.parcel.spi}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => removeAmalgamationLot(lot.id)}
                        className="text-[#68788c] hover:text-red-400 p-0.5 shrink-0"
                        aria-label={`Remove ${lot.name}`}
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>

                <button
                  id="btn-apply-amalgamation"
                  type="button"
                  disabled={isAnalysing || amalgamationLots.length === 0}
                  onClick={() => void applyAmalgamatedSite()}
                  className="w-full h-[28px] rounded-[3px] bg-[#0284c7] hover:bg-[#0369a1] text-white text-[11px] font-semibold flex items-center justify-center gap-1.5 transition-colors disabled:opacity-45"
                >
                  <Play className="w-3 h-3 fill-current" />
                  Analyse Combined Super-Lot
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Collapsible Plan / CAD Reference Overlay */}
      <div className="gis-well rounded-[4px] overflow-hidden">
        <button
          id="btn-toggle-overlay-card"
          type="button"
          onClick={() => setOverlayExpanded((v) => !v)}
          className="w-full px-2.5 py-2 flex items-center justify-between text-left hover:bg-[#16202c] transition-colors"
        >
          <span className="text-[10.5px] font-semibold uppercase tracking-wider text-[#94a3b8] flex items-center gap-1.5">
            <ImageIcon className="w-3.5 h-3.5 text-[#38bdf8]" />
            Plan / CAD Reference Overlay
            {sandboxPlan && (
              <span className="font-mono-num text-[9.5px] px-1.5 py-[1px] rounded bg-sky-950/70 border border-sky-500/50 text-sky-300">
                Active
              </span>
            )}
          </span>
          {showOverlayPanel ? (
            <ChevronUp className="w-3.5 h-3.5 text-[#68788c]" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5 text-[#68788c]" />
          )}
        </button>

        {showOverlayPanel && (
          <div className="px-2.5 pb-2.5 pt-1 border-t border-[#1e2937] space-y-2">
            <input
              ref={planFileInputRef}
              id="input-plan-overlay"
              type="file"
              accept=".png,.jpg,.jpeg,.webp,.dxf,.geojson,.json"
              onChange={handlePlanFileChange}
              className="hidden"
            />
            <p className="text-[10.5px] text-[#8b9bb0] leading-snug">
              Drape a concept site plan image (PNG/JPG) or vector survey (DXF/GeoJSON) directly over
              your topography for visual reference.
            </p>

            {!sandboxPlan ? (
              <button
                id="btn-upload-plan-overlay"
                type="button"
                onClick={() => planFileInputRef.current?.click()}
                className="w-full h-[28px] rounded-[3px] bg-[#152230] hover:bg-[#1c2e42] border border-dashed border-[#36506b] text-[10.5px] font-medium text-[#cbd5e1] flex items-center justify-center gap-1.5 transition-colors"
              >
                <Upload className="w-3 h-3 text-[#38bdf8]" />
                Upload PNG / JPG / DXF / GeoJSON
              </button>
            ) : (
              <div className="bg-[#0e1520] border border-[#223247] rounded-[3px] p-2 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10.5px] font-medium text-[#e2e8f0] truncate">
                    {sandboxPlan.fileName}
                  </span>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => updateSandboxPlan({ visible: !sandboxPlan.visible })}
                      className={`p-1 rounded border text-[10px] ${
                        sandboxPlan.visible
                          ? 'bg-[#12334d] border-[#38bdf8] text-[#7dd3fc]'
                          : 'bg-[#151d28] border-[#25303f] text-[#68788c]'
                      }`}
                      title="Toggle overlay visibility"
                    >
                      <Eye className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => updateSandboxPlan({ locked: !sandboxPlan.locked })}
                      className={`p-1 rounded border text-[10px] ${
                        sandboxPlan.locked
                          ? 'bg-amber-950/60 border-amber-500/60 text-amber-300'
                          : 'bg-[#151d28] border-[#25303f] text-[#94a3b8]'
                      }`}
                      title={sandboxPlan.locked ? 'Unlock overlay' : 'Lock overlay position'}
                    >
                      {sandboxPlan.locked ? (
                        <Lock className="w-3 h-3" />
                      ) : (
                        <Unlock className="w-3 h-3" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={clearSandboxPlan}
                      className="p-1 rounded bg-[#151d28] hover:bg-red-950/60 border border-[#25303f] text-[#94a3b8] hover:text-red-300"
                      title="Remove overlay"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="flex justify-between text-[10px]">
                    <span className="text-[#94a3b8]">Opacity</span>
                    <span className="font-mono-num text-[#cbd5e1]">
                      {Math.round(sandboxPlan.opacity * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.1}
                    max={1}
                    step={0.05}
                    value={sandboxPlan.opacity}
                    onChange={(e) => updateSandboxPlan({ opacity: Number(e.target.value) })}
                    className="gis-slider"
                  />
                </div>

                {sandboxPlan.kind === 'raster' && (
                  <>
                    <div className="space-y-1">
                      <div className="flex justify-between text-[10px]">
                        <span className="text-[#94a3b8]">Rotation</span>
                        <span className="font-mono-num text-[#cbd5e1]">
                          {sandboxPlan.rotationDeg}°
                        </span>
                      </div>
                      <input
                        type="range"
                        min={-180}
                        max={180}
                        step={1}
                        disabled={sandboxPlan.locked}
                        value={sandboxPlan.rotationDeg}
                        onChange={(e) =>
                          updateSandboxPlan({ rotationDeg: Number(e.target.value) })
                        }
                        className="gis-slider"
                      />
                    </div>

                    <div className="space-y-1">
                      <div className="flex justify-between text-[10px]">
                        <span className="text-[#94a3b8]">Scale</span>
                        <span className="font-mono-num text-[#cbd5e1]">
                          {sandboxPlan.scalePct}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={25}
                        max={250}
                        step={5}
                        disabled={sandboxPlan.locked}
                        value={sandboxPlan.scalePct}
                        onChange={(e) => updateSandboxPlan({ scalePct: Number(e.target.value) })}
                        className="gis-slider"
                      />
                    </div>

                    <button
                      type="button"
                      disabled={sandboxPlan.locked}
                      onClick={() => updateSandboxPlan({ editPins: !sandboxPlan.editPins })}
                      className={`w-full h-[24px] rounded-[3px] border text-[10px] font-medium flex items-center justify-center gap-1 transition-colors disabled:opacity-40 ${
                        sandboxPlan.editPins
                          ? 'bg-[#12334d] border-[#38bdf8] text-[#7dd3fc]'
                          : 'bg-[#151d28] border-[#25303f] text-[#94a3b8]'
                      }`}
                    >
                      <Move className="w-3 h-3" />
                      {sandboxPlan.editPins ? 'Dragging 4 Corner Pins (On)' : 'Adjust 4 Corner Pins'}
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );

  return (
    <aside
      aria-label="Site topography, hydrology and earthworks inspector"
      className="fixed sm:static right-0 top-[42px] bottom-[26px] sm:top-auto sm:bottom-auto w-[min(calc(100vw-46px),352px)] sm:w-[344px] xl:w-[368px] h-[calc(100vh-68px)] sm:h-full bg-[#11161f] border-l border-[#25303f] flex flex-col z-30 sm:z-20 shrink-0 overflow-hidden shadow-2xl sm:shadow-none"
    >
      {/* Inspector Header & 3 Focused Engineering Tabs */}
      <div className="border-b border-[#25303f] px-2.5 pt-2 pb-1.5 bg-[#0f141c]">
        <div className="flex items-center justify-between gap-2 mb-2">
          <div className="min-w-0">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[#cbd5e1] truncate block">
              {sitePolygon?.name ||
                (isEmbeddedOS && osSiteMeta?.name && osSiteMeta?.state
                  ? `${osSiteMeta.name} (${osSiteMeta.state})`
                  : 'Site Analysis Studio')}
            </span>
            {sitePolygon?.parcel?.spi && (
              <span className="text-[9.5px] font-mono-num text-[#38bdf8] block truncate">
                {sitePolygon.parcel.identifierLabel ?? 'Parcel ID'}: {sitePolygon.parcel.spi}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {demGrid && (
              <span className="text-[10px] font-mono-num text-[#38bdf8] bg-[#12263a] border border-[#1f4263] px-1.5 py-[1px] rounded-[2px]">
                {demGrid.width}×{demGrid.height}
              </span>
            )}
            <button
              type="button"
              onClick={() => setInspectorOpen(false)}
              className="sm:hidden p-1 rounded text-[#94a3b8] hover:text-white"
              aria-label="Close Inspector"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-1 bg-[#0b0f15] p-0.5 rounded-[4px] border border-[#222d3c]">
          {(
            [
              { id: 'terrain', label: 'Terrain', icon: Mountain },
              { id: 'drainage', label: 'Flow', icon: Droplets },
              { id: 'earthworks', label: 'Earthworks', icon: Sliders },
            ] as { id: InspectorTab; label: string; icon: typeof Mountain }[]
          ).map((tab) => {
            const Icon = tab.icon;
            const active = inspectorTab === tab.id;
            return (
              <button
                key={tab.id}
                id={`tab-${tab.id}`}
                type="button"
                onClick={() => setInspectorTab(tab.id)}
                className={`h-[27px] rounded-[3px] text-[11px] font-medium flex items-center justify-center gap-1.5 transition-colors ${
                  active
                    ? 'bg-[#1b2737] text-[#f8fafc] border border-[#31445c]'
                    : 'text-[#8b9bb0] hover:text-[#cbd5e1] border border-transparent'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{tab.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Scrollable Inspector Content */}
      <div className="flex-1 overflow-y-auto gis-scroll p-2.5 space-y-2.5">
        {isEmbeddedOS && osSiteMeta?.name && osSiteMeta?.state && (
          <div
            id="os-project-context"
            className="rounded-[4px] bg-[#0e1b29] border border-[#224466] px-2.5 py-2 space-y-1.5"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[9.5px] font-mono-num uppercase tracking-wider text-[#7dd3fc]">
                Lab Project
              </span>
              <span className="text-[9.5px] font-mono-num text-[#94a3b8]">
                {osSiteMeta.state}
                {typeof osSiteMeta.revision === 'number' ? ` · rev ${osSiteMeta.revision}` : ''}
              </span>
            </div>
            <div className="text-[11.5px] font-semibold text-[#f8fafc] leading-snug">
              {osSiteMeta.name} ({osSiteMeta.state})
            </div>
            {(osSiteMeta.address || osSiteMeta.lga) && (
              <div className="text-[10px] text-[#94a3b8] truncate">
                {[osSiteMeta.address, osSiteMeta.lga].filter(Boolean).join(' · ')}
              </div>
            )}
            {osSiteMeta.hasFallbackCoordinates && (
              <div
                id="os-fallback-location-notice"
                role="alert"
                className="mt-1 rounded-[3px] bg-amber-950/55 border border-amber-500/60 px-2 py-1.5 flex items-start gap-1.5 text-[10.5px] text-amber-200 leading-snug"
              >
                <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                <span>
                  <strong>Set the site location first.</strong> This Lab project omits real site
                  coordinates. Snap a real parcel or draw a boundary inside Australia, then confirm
                  the site location before sending solar hours or terrain.
                </span>
              </div>
            )}
            {onSnapProjectParcel && (osSiteMeta.coordinates || osSiteMeta.address) && (
              <button
                id="btn-snap-project-parcel"
                type="button"
                disabled={isSnappingParcel || isAnalysing}
                onClick={() => void onSnapProjectParcel()}
                className="w-full min-h-[30px] px-2.5 py-1 rounded-[4px] bg-[#13324d] hover:bg-[#194366] border border-[#2c7bb6] text-[11px] font-semibold text-[#e0f2fe] flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50"
              >
                <Crosshair className="w-3.5 h-3.5 text-[#38bdf8] shrink-0" />
                <span>
                  {isSnappingParcel
                    ? 'Snapping project parcel...'
                    : isAnalysing
                      ? 'Analysing site...'
                      : 'Snap Project Parcel & Analyse'}
                </span>
              </button>
            )}
          </div>
        )}

        {/* Explicit "Send to Lab project" review panel (DA-19 Decision 3: zero automatic patches) */}
        {isEmbeddedOS && syncPreview && (
          <div
            id="os-send-lab-panel"
            className="rounded-[4px] bg-[#0f1924] border border-[#2b4d6e] px-2.5 py-2 space-y-2"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-mono-num uppercase tracking-wider text-[#7dd3fc] font-semibold">
                Send to Lab project
              </span>
              {syncPreview.mode === 'site-only-unlock' ? (
                <span className="text-[9.5px] font-mono-num px-1.5 py-[1px] rounded-[2px] bg-amber-950/70 border border-amber-500/60 text-amber-200">
                  Step 1 of 2 · Site only
                </span>
              ) : isCurrentPreviewSynced && lastSyncedRevision !== null ? (
                <span className="text-[9.5px] font-mono-num px-1.5 py-[1px] rounded-[2px] bg-emerald-950/70 border border-emerald-500/60 text-emerald-300">
                  Sent · rev {lastSyncedRevision}
                </span>
              ) : (
                <span className="text-[9.5px] font-mono-num text-[#94a3b8]">
                  Manual review
                </span>
              )}
            </div>

            {/* Exact fields that will be written */}
            <div className="space-y-1.5 text-[10.5px] leading-snug">
              <div className="rounded-[3px] bg-[#0b121b] border border-[#1d2e42] px-2 py-1.5 space-y-0.5">
                <div className="text-[9.5px] font-mono-num uppercase tracking-wider text-[#7dd3fc]">
                  Site
                </div>
                {syncPreview.site.address && (
                  <div className="text-[#e2e8f0] truncate" title={syncPreview.site.address}>
                    Address: <span className="text-[#f8fafc]">{syncPreview.site.address}</span>
                  </div>
                )}
                <div className="flex items-center justify-between gap-2 text-[#cbd5e1]">
                  <span>Lot / Plan</span>
                  <span className="font-mono-num text-[#f8fafc] truncate">
                    {syncPreview.site.lotPlan ?? 'User boundary'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 text-[#cbd5e1]">
                  <span>Gross Area</span>
                  <span className="font-mono-num text-[#f8fafc]">
                    {fmt(syncPreview.site.grossAreaSqm, 1)} m²
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 text-[#94a3b8] text-[9.5px]">
                  <span>Coords ({syncPreview.site.state})</span>
                  <span className="font-mono-num">
                    {syncPreview.site.coordinates.lat.toFixed(5)}, {syncPreview.site.coordinates.lng.toFixed(5)} · Z{syncPreview.site.mgaZone}
                  </span>
                </div>
                {syncPreview.site.clearsNetAreaSqm ? (
                  <div
                    id="os-net-area-clear-note"
                    className="mt-1 rounded-[2px] bg-amber-950/50 border border-amber-600/50 px-1.5 py-1 text-[9.5px] text-amber-200"
                  >
                    Existing net area ({fmt(syncPreview.site.priorNetAreaSqm ?? 0, 0)} m²) exceeds
                    the new gross area ({fmt(syncPreview.site.grossAreaSqm, 1)} m²), so{' '}
                    <code>site.netAreaSqm</code> will be cleared to <code>null</code> (Feaso.lab
                    keeps its own NDA).
                  </div>
                ) : (
                  <div className="text-[9.5px] text-[#68788c]">
                    Net developable area left untouched.
                  </div>
                )}
              </div>

              {syncPreview.mode === 'site-only-unlock' ? (
                <div className="rounded-[3px] bg-amber-950/40 border border-amber-500/50 px-2 py-1.5 text-[10px] text-amber-200">
                  Confirming sets real <code>site</code> coordinates first. Solar hours and terrain
                  volumes unlock once Lab Computer acknowledges the site location.
                </div>
              ) : (
                <>
                  {syncPreview.environment && (
                    <div className="rounded-[3px] bg-[#0b121b] border border-[#1d2e42] px-2 py-1.5 space-y-0.5">
                      <div className="text-[9.5px] font-mono-num uppercase tracking-wider text-amber-300">
                        Environment
                      </div>
                      <div className="flex items-center justify-between gap-2 text-[#cbd5e1]">
                        <span>Winter Solar (21 Jun)</span>
                        <span className="font-mono-num text-[#f8fafc]">
                          {syncPreview.environment.solarHours.toFixed(1)} h
                        </span>
                      </div>
                      <div className="text-[9.5px] text-[#68788c]">
                        Statutory BAL, flood overlay, wind &amp; climate left untouched (D8 ponding
                        stays screening-only).
                      </div>
                    </div>
                  )}

                  {syncPreview.terrain && (
                    <div className="rounded-[3px] bg-[#0b121b] border border-[#1d2e42] px-2 py-1.5 space-y-0.5">
                      <div className="text-[9.5px] font-mono-num uppercase tracking-wider text-emerald-300">
                        Terrain
                      </div>
                      <div className="grid grid-cols-3 gap-1 font-mono-num text-[10px] pt-0.5">
                        <div>
                          <div className="text-[9px] text-[#68788c]">Cut</div>
                          <div className="text-red-300">{fmt(syncPreview.terrain.cutM3)} m³</div>
                        </div>
                        <div>
                          <div className="text-[9px] text-[#68788c]">Fill</div>
                          <div className="text-sky-300">{fmt(syncPreview.terrain.fillM3)} m³</div>
                        </div>
                        <div>
                          <div className="text-[9px] text-[#68788c]">Net</div>
                          <div className="text-[#f8fafc]">
                            {syncPreview.terrain.netBalanceM3 >= 0 ? '+' : ''}
                            {fmt(syncPreview.terrain.netBalanceM3)} m³
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center justify-between gap-2 text-[9.5px] text-[#94a3b8] pt-0.5 border-t border-[#182534]">
                        <span>FFL (AHD)</span>
                        <span className="font-mono-num text-[#cbd5e1]">
                          {syncPreview.terrain.isAhd && syncPreview.terrain.fflAhdM !== null
                            ? `${syncPreview.terrain.fflAhdM.toFixed(2)} m AHD`
                            : 'null (GEM-15 / EGM96 — not AHD)'}
                        </span>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>

            {(bridgeErrorMessage || lastSyncNotice) && (
              <div
                id="os-send-lab-status"
                className={`text-[10px] rounded-[3px] px-2 py-1 border ${
                  bridgeErrorMessage
                    ? 'bg-red-950/50 border-red-500/50 text-red-200'
                    : 'bg-emerald-950/45 border-emerald-500/45 text-emerald-200'
                }`}
              >
                {bridgeErrorMessage || lastSyncNotice}
              </div>
            )}

            <button
              id="btn-send-to-lab-project"
              type="button"
              disabled={isPatchInFlight || isCurrentPreviewSynced}
              onClick={() => void onSendToFeasibility()}
              className={`w-full min-h-[30px] px-2.5 py-1 rounded-[4px] text-[11px] font-semibold flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50 ${
                syncPreview.mode === 'site-only-unlock'
                  ? 'bg-amber-600 hover:bg-amber-500 text-slate-950'
                  : isCurrentPreviewSynced
                    ? 'bg-emerald-900/60 border border-emerald-500/50 text-emerald-200'
                    : 'bg-[#0284c7] hover:bg-[#0369a1] text-white'
              }`}
            >
              <Send className="w-3 h-3 shrink-0" />
              <span>
                {isPatchInFlight
                  ? 'Sending to Lab project...'
                  : syncPreview.mode === 'site-only-unlock'
                    ? 'Confirm & Set Site Location'
                    : isCurrentPreviewSynced
                      ? `Sent to Lab project${lastSyncedRevision !== null ? ` (rev ${lastSyncedRevision})` : ''}`
                      : 'Send to Lab project'}
              </span>
            </button>
          </div>
        )}

        {!demGrid ? (
          <div className="space-y-2.5">
            <div className="gis-well rounded-[4px] p-3 space-y-2.5">
              <div className="text-[12px] font-semibold text-[#e6edf3]">
                1. Define Site Boundary
              </div>
              <p className="text-[11px] text-[#94a3b8] leading-relaxed">
                Search any address, suburb, or coordinates across Australia above, snap a parcel, or
                draw a site boundary to stream{' '}
                <span className="text-emerald-300 font-medium">QLD 0.5m / NSW 5m AHD LiDAR</span> or
                15 m <span className="text-[#cbd5e1] font-medium">Google GEM-15</span> DEMs.
              </p>

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  id="btn-inspector-draw-poly"
                  type="button"
                  onClick={() => setToolMode('draw-polygon')}
                  className="h-[32px] rounded-[4px] bg-[#0f2e47] hover:bg-[#143d5e] border border-[#2c7bb6] text-[11px] font-semibold text-[#bae6fd] flex items-center justify-center gap-1.5 transition-colors"
                >
                  <Pentagon className="w-3.5 h-3.5 text-[#38bdf8]" />
                  Draw Polygon
                </button>
                <button
                  id="btn-inspector-draw-rect"
                  type="button"
                  onClick={() => setToolMode('draw-rect')}
                  className="h-[32px] rounded-[4px] bg-[#17202c] hover:bg-[#1f2c3d] border border-[#2c3b4f] text-[11px] font-medium text-[#e2e8f0] flex items-center justify-center gap-1.5 transition-colors"
                >
                  <Square className="w-3.5 h-3.5 text-[#38bdf8]" />
                  Rectangle
                </button>
              </div>

              <div className="space-y-1">
                <button
                  id="btn-inspector-snap-parcel"
                  type="button"
                  onClick={() => setToolMode('snap-parcel')}
                  className="w-full h-[30px] rounded-[4px] bg-[#152230] hover:bg-[#1c2e42] border border-[#2a3f57] text-[#cbd5e1] hover:text-[#f8fafc] text-[11px] font-medium flex items-center justify-center gap-1.5 transition-colors"
                >
                  <Crosshair className="w-3.5 h-3.5 text-[#38bdf8]" />
                  1-Click Parcel Snap (Australia-Wide)
                </button>
                <div className="text-[9.5px] text-[#68788c] text-center">
                  1-click snap: VIC · NSW · QLD · WA · TAS · ACT · NT · SA cadastre lines
                </div>
              </div>

              {savedSitesCount > 0 && (
                <button
                  type="button"
                  onClick={() => setSavedSitesOpen(true)}
                  className="w-full h-[28px] rounded-[4px] bg-[#102030] hover:bg-[#162d42] border border-[#254768] text-[10.5px] font-semibold text-[#7dd3fc] flex items-center justify-center gap-1.5 transition-colors"
                >
                  <Bookmark className="w-3 h-3" />
                  Open Saved Sites &amp; Compare ({savedSitesCount})
                </button>
              )}

              {/* Public Sub-Metre LiDAR Auto-Stream Toggle */}
              <label className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-[3px] bg-[#0d1520] border border-[#223247] text-[10.5px] cursor-pointer">
                <span className="text-[#cbd5e1]">
                  Auto-stream Public LiDAR{' '}
                  <span className="text-emerald-300 font-mono-num">(QLD 0.5m / NSW 5m AHD)</span>
                </span>
                <input
                  id="chk-auto-lidar-pre"
                  type="checkbox"
                  checked={autoStreamPublicLidar}
                  onChange={(e) => setAutoStreamPublicLidar(e.target.checked)}
                  className="accent-emerald-400"
                />
              </label>

              {sitePolygon && (
                <div className="pt-1 border-t border-[#222d3c] space-y-2">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-[#94a3b8]">Outlined Area</span>
                    <span className="font-mono-num text-[#7dd3fc] font-semibold">
                      {(outlinedAreaM2 / 10000).toFixed(2)} ha{' '}
                      {autoStreamPublicLidar && publicLidarProvider
                        ? `(${publicLidarProvider.shortBadge})`
                        : `(~${estimatedGem15Px} GEM-15 px)`}
                    </span>
                  </div>

                  {isLowGem15Pre && (
                    <div
                      id="guardrail-low-res-pre"
                      className="rounded-[3px] bg-amber-950/40 border border-amber-600/50 p-2 space-y-1.5"
                    >
                      <div className="flex items-start gap-1.5 text-[10.5px] text-amber-200 leading-snug">
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                        <span>
                          <strong>&lt;25 GEM-15 pixels (~{estimatedGem15Px} px):</strong> Import a
                          local surveyor GeoTIFF (<code>.tif</code>), spot-level <code>.csv</code>,
                          or 3D contour <code>.dxf</code> for lot-level accuracy.
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={onTriggerFileUpload}
                        className="w-full h-[24px] rounded-[3px] bg-amber-900/50 hover:bg-amber-800/60 border border-amber-500/60 text-[10.5px] font-semibold text-amber-100 flex items-center justify-center gap-1 transition-colors"
                      >
                        <Upload className="w-3 h-3" />
                        Import Survey (.tif, .csv, .dxf)
                      </button>
                    </div>
                  )}

                  <button
                    id="btn-analyse-site"
                    type="button"
                    disabled={isAnalysing}
                    onClick={() => void analyseSite()}
                    className="w-full h-[32px] rounded-[4px] bg-[#0284c7] hover:bg-[#0369a1] text-white text-[12px] font-semibold flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    {autoStreamPublicLidar && publicLidarProvider
                      ? `Analyse Site (${publicLidarProvider.shortBadge})`
                      : 'Analyse Site (GEM-15)'}
                  </button>
                </div>
              )}
            </div>

            {/* Tier 2 BYO Local Survey Surface Import (GeoTIFF, Surveyor CSV/XYZ, 3D DXF) */}
            <div className="gis-well rounded-[4px] p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11.5px] font-semibold text-[#e6edf3]">
                  2. Import Local Survey Surface
                </span>
                <span className="text-[9.5px] font-mono-num uppercase px-1.5 py-0.5 rounded-[2px] bg-emerald-950/60 border border-emerald-500/40 text-emerald-300">
                  Sub-Metre
                </span>
              </div>
              <p className="text-[11px] text-[#94a3b8] leading-relaxed">
                Drop a drone point cloud (<code className="text-[#cbd5e1]">.las</code> Class 2
                bare-earth), surveyor <code className="text-[#cbd5e1]">.csv / .xyz</code>, 3D
                contour <code className="text-[#cbd5e1]">.dxf</code>, or GeoTIFF (
                <code className="text-[#cbd5e1]">.tif</code>) — gridded 100% locally in browser.
              </p>

              <div className="flex items-center justify-between gap-2 text-[10px]">
                <label htmlFor="sel-survey-mga-zone" className="text-[#8b9bb0]">
                  Default MGA2020 Zone (LAS/CSV/DXF)
                </label>
                <select
                  id="sel-survey-mga-zone"
                  value={preferredSurveyMgaEpsg}
                  onChange={(e) => setPreferredSurveyMgaEpsg(Number(e.target.value))}
                  className="bg-[#0b1017] border border-[#2a384a] rounded-[3px] px-1.5 py-0.5 font-mono-num text-[10px] text-[#e2e8f0] outline-none focus:border-[#38bdf8]"
                >
                  <option value={7850}>Z50 · WA (Perth)</option>
                  <option value={7853}>Z53 · SA/NT</option>
                  <option value={7854}>Z54 · SA (Adelaide)</option>
                  <option value={7855}>Z55 · VIC/TAS/ACT</option>
                  <option value={7856}>Z56 · NSW/QLD (Syd/Bne)</option>
                </select>
              </div>

              <button
                id="btn-import-survey-surface"
                type="button"
                onClick={onTriggerFileUpload}
                className="w-full h-[30px] rounded-[4px] bg-[#161f2b] hover:bg-[#1d2938] border border-dashed border-[#38495e] text-[11px] font-medium text-[#cbd5e1] flex items-center justify-center gap-1.5 transition-colors"
              >
                <Upload className="w-3.5 h-3.5 text-[#38bdf8]" />
                Import Survey (.TIF / .ASC / .LAS / .CSV / .DXF)
              </button>
            </div>

            {renderSiteGeometryTools()}
          </div>
        ) : (
          <>
            {/* Active Elevation Source & Datum Honesty Card */}
            <div
              id="elevation-source-card"
              className={`rounded-[4px] border p-2 space-y-1.5 ${
                demGrid.sourceType === 'qld-lidar' ||
                demGrid.sourceType === 'nsw-lidar' ||
                demGrid.sourceType === 'local-geotiff' ||
                demGrid.sourceType === 'local-survey'
                  ? 'bg-emerald-950/35 border-emerald-500/50'
                  : 'bg-[#121a25] border-[#253244]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-[#94a3b8]">
                  Elevation Source &amp; Datum
                </span>
                <div className="flex items-center gap-1">
                  <button
                    id="btn-inspector-save-snapshot"
                    type="button"
                    onClick={() => saveCurrentSite()}
                    className="h-[19px] px-1.5 rounded-[2px] bg-[#10273b] hover:bg-[#163652] border border-[#285a82] text-[9px] font-semibold text-[#7dd3fc] flex items-center gap-1"
                    title="Save current site & earthworks scenario for side-by-side comparison"
                  >
                    <Bookmark className="w-2.5 h-2.5" />
                    Save
                  </button>
                  <span
                    className={`text-[9.5px] font-mono-num px-1.5 py-[1px] rounded-[2px] border ${
                      demGrid.sourceType === 'qld-lidar' ||
                      demGrid.sourceType === 'nsw-lidar' ||
                      demGrid.sourceType === 'local-geotiff' ||
                      demGrid.sourceType === 'local-survey'
                        ? 'bg-emerald-950/70 border-emerald-500/60 text-emerald-300'
                        : 'bg-[#172232] border-[#2a3b52] text-[#7dd3fc]'
                    }`}
                  >
                    {demGrid.cellSizeX.toFixed(demGrid.cellSizeX < 5 ? 1 : 0)}m ·{' '}
                    {demGrid.verticalDatum ?? (demGrid.sourceType === 'gem15' ? 'EGM96' : 'LOCAL')}
                  </span>
                </div>
              </div>
              <div className="text-[10.5px] text-[#e2e8f0] font-medium truncate">
                {demGrid.sourceLabel}
              </div>
              <div className="flex items-center justify-between gap-2 text-[10px] text-[#8b9bb0]">
                <span>{demGrid.sitePixelCount.toLocaleString('en-AU')} site pixels</span>
                {demGrid.sourceType !== 'local-geotiff' && demGrid.sourceType !== 'local-survey' && (
                  <label className="flex items-center gap-1.5 text-[#cbd5e1] cursor-pointer">
                    <input
                      id="chk-auto-lidar-post"
                      type="checkbox"
                      checked={autoStreamPublicLidar}
                      disabled={isAnalysing}
                      onChange={(e) => setAutoStreamPublicLidar(e.target.checked)}
                      className="accent-emerald-400"
                    />
                    <span>Auto QLD/NSW LiDAR</span>
                  </label>
                )}
              </div>
            </div>

            {/* Resolution Guardrail when polygon covers < 25 GEM-15 pixels */}
            {isLowGem15Post && (
              <div
                id="guardrail-low-res-gem15"
                className="rounded-[4px] bg-amber-950/45 border border-amber-500/60 p-2.5 space-y-2"
              >
                <div className="flex items-start gap-2 text-[10.5px] text-amber-200 leading-snug">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-semibold text-amber-100">
                      Low GEM-15 Resolution ({demGrid.sitePixelCount} px @ 15 m)
                    </div>
                    <p className="text-amber-200/85 mt-0.5">
                      Site covers fewer than 25 GEM-15 pixels. Drop a local state LiDAR or drone
                      GeoTIFF (<code>.tif</code>) for lot-level accuracy.
                    </p>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    id="btn-guardrail-drop-tif"
                    type="button"
                    onClick={onTriggerFileUpload}
                    className="h-[26px] rounded-[3px] bg-amber-900/55 hover:bg-amber-800/65 border border-amber-500/65 text-[10.5px] font-semibold text-amber-100 flex items-center justify-center gap-1 transition-colors"
                  >
                    <Upload className="w-3 h-3" />
                    Drop Local .TIF
                  </button>
                  <a
                    href={buildElvisPortalUrl(sitePolygon?.ring ?? null)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="h-[26px] rounded-[3px] bg-[#16202c] hover:bg-[#1e2c3d] border border-[#2a394d] text-[10.5px] font-medium text-[#cbd5e1] flex items-center justify-center gap-1 transition-colors"
                  >
                    <ExternalLink className="w-3 h-3 text-[#38bdf8]" />
                    ELVIS LiDAR
                  </a>
                </div>
              </div>
            )}

            {/* ============ TAB 1: FOUNDATIONAL TERRAIN ANALYSIS ============ */}
            {inspectorTab === 'terrain' && (
              <div className="space-y-2.5">
                {/* Site Topography KPI Strip */}
                <div className="grid grid-cols-2 gap-1.5 font-mono-num">
                  <div className="gis-well rounded-[4px] px-2.5 py-1.5">
                    <div className="text-[9.5px] uppercase text-[#68788c]">Site Area</div>
                    <div className="text-[13px] font-bold text-[#f8fafc]">
                      {(demGrid.polygonAreaM2 / 10000).toFixed(2)} ha
                    </div>
                    <div className="text-[9.5px] text-[#8b9bb0]">
                      {fmt(demGrid.polygonAreaM2, 0)} m²
                    </div>
                  </div>
                  <div className="gis-well rounded-[4px] px-2.5 py-1.5">
                    <div className="text-[9.5px] uppercase text-[#68788c]">Vertical Relief</div>
                    <div className="text-[13px] font-bold text-[#7dd3fc]">
                      {(demGrid.maxDtm - demGrid.minDtm).toFixed(1)} m
                    </div>
                    <div className="text-[9.5px] text-[#8b9bb0]">
                      {demGrid.minDtm.toFixed(1)}–{demGrid.maxDtm.toFixed(1)} m
                    </div>
                  </div>
                </div>

                {/* Development Awareness Risk Radar & Sweet-Spot Optimizer */}
                {siteAwareness && (
                  <div
                    id="card-site-awareness"
                    className="rounded-[4px] bg-[#0d1926] border border-[#1f4968] p-2.5 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10.5px] font-semibold uppercase tracking-wider text-[#7dd3fc] flex items-center gap-1">
                        <Sparkles className="w-3 h-3 text-teal-300" />
                        Development Awareness
                      </span>
                      <span className="text-[9.5px] font-mono-num px-1.5 py-[1px] rounded-[2px] bg-teal-950/75 border border-teal-500/50 text-teal-200 font-semibold">
                        Peak {siteAwareness.suitabilityPeak}/100
                      </span>
                    </div>

                    <p className="text-[10.5px] text-[#cbd5e1] leading-snug">
                      {siteAwareness.headline}
                    </p>

                    <div className="space-y-1">
                      {siteAwareness.flags.slice(0, 4).map((flag) => (
                        <div
                          key={flag.id}
                          className={`rounded-[3px] border px-2 py-1 text-[10px] ${
                            flag.severity === 'positive'
                              ? 'bg-emerald-950/35 border-emerald-700/45 text-emerald-200'
                              : flag.severity === 'hazard'
                                ? 'bg-rose-950/40 border-rose-700/50 text-rose-200'
                                : flag.severity === 'caution'
                                  ? 'bg-amber-950/35 border-amber-700/45 text-amber-200'
                                  : 'bg-[#121e2c] border-[#25364a] text-[#cbd5e1]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1.5 font-semibold">
                            <span className="truncate">{flag.title}</span>
                            <span className="font-mono-num text-[9.5px] shrink-0 opacity-90">
                              {flag.metric}
                            </span>
                          </div>
                          <div className="text-[9.5px] opacity-85 leading-snug mt-0.5">
                            {flag.detail}
                          </div>
                        </div>
                      ))}
                    </div>

                    {siteAwareness.optimalPad && (
                      <div className="grid grid-cols-2 gap-1.5 pt-0.5">
                        <button
                          id="btn-awareness-optimal-pad"
                          type="button"
                          onClick={() => {
                            const placed = autoPlaceOptimalPad();
                            if (placed) setInspectorTab('earthworks');
                          }}
                          className="h-[27px] rounded-[3px] bg-teal-950/75 hover:bg-teal-900/80 border border-teal-400/70 text-[10px] font-semibold text-teal-100 flex items-center justify-center gap-1 transition-colors"
                          title={siteAwareness.optimalPad.rationale}
                        >
                          <Target className="w-3 h-3 text-teal-300" />
                          Auto-Place Pad
                        </button>
                        <button
                          type="button"
                          onClick={() => setLensMode(lensMode === 'sweetspot' ? 'hillshade' : 'sweetspot')}
                          className={`h-[27px] rounded-[3px] border text-[10px] font-medium flex items-center justify-center gap-1 transition-colors ${
                            lensMode === 'sweetspot'
                              ? 'bg-[#12334d] border-[#38bdf8] text-[#e0f2fe]'
                              : 'bg-[#14202e] hover:bg-[#1a2b3e] border-[#26394e] text-[#cbd5e1]'
                          }`}
                        >
                          <Sparkles className="w-3 h-3 text-teal-300" />
                          {lensMode === 'sweetspot' ? 'Sweet-Spot On' : 'Sweet-Spot Map'}
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {/* Surrounding Context (Off-Site Inflows + 21 Jun Winter Sun) & Autonomous Physical Stress-Test */}
                <div
                  id="card-context-stress"
                  className="gis-well rounded-[4px] p-2.5 space-y-2 border-[#233a50]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10.5px] font-semibold uppercase tracking-wider text-[#cbd5e1] flex items-center gap-1">
                      <Sun className="w-3 h-3 text-amber-300" />
                      Context Solar, Inflows &amp; Stress-Test
                    </span>
                    <button
                      id="btn-run-stress-test"
                      type="button"
                      onClick={() => runSiteStressTest()}
                      className="h-[22px] px-2 rounded-[3px] bg-[#0f2f46] hover:bg-[#154160] border border-[#38bdf8]/75 text-[9.5px] font-semibold text-[#bae6fd] flex items-center gap-1 transition-colors shrink-0"
                    >
                      <Play className="w-2.5 h-2.5 fill-current" />
                      Run Stress-Test
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5 font-mono-num">
                    <div className="bg-[#0f1722] border border-[#223246] rounded-[3px] p-1.5">
                      <div className="text-[9px] text-amber-300/90 uppercase">21 Jun Winter Sun</div>
                      <div className="text-[12px] font-bold text-[#f8fafc]">
                        {padSolarAudits.length > 0
                          ? `${Math.min(...padSolarAudits.map((a) => a.winterSunHours)).toFixed(1)}h / ${padSolarAudits[0].maxPossibleHours.toFixed(1)}h`
                          : '—'}
                      </div>
                      <div className="text-[9px] text-[#8b9bb0] truncate">
                        {padSolarAudits[0]?.surroundingTerrainShaded
                          ? 'Off-site ridge shade'
                          : padSolarAudits[0]?.canopyShaded
                            ? 'Canopy shade'
                            : 'Full winter clearance'}
                      </div>
                    </div>
                    <div className="bg-[#0f1722] border border-[#223246] rounded-[3px] p-1.5">
                      <div className="text-[9px] text-cyan-300/90 uppercase">Off-Site Inflow</div>
                      <div className="text-[12px] font-bold text-cyan-200">
                        {externalCatchment
                          ? `${externalCatchment.externalCatchmentHa.toFixed(2)} ha`
                          : '0.00 ha'}
                      </div>
                      <div className="text-[9px] text-[#8b9bb0] truncate">
                        {externalCatchment && externalCatchment.inflowCount > 0
                          ? `${externalCatchment.inflowCount} upslope entry portal${externalCatchment.inflowCount > 1 ? 's' : ''}`
                          : `Buffer ±${externalCatchment?.contextBufferM ?? 0}m clear`}
                      </div>
                    </div>
                  </div>

                  {stressTestReport && (
                    <div
                      id="card-stress-test-results"
                      className="rounded-[3px] bg-[#0b141f] border border-teal-500/45 p-2 space-y-1.5 text-[10px]"
                    >
                      <div className="flex items-center justify-between text-teal-200 font-semibold">
                        <span>Autonomous 4-Pass Stress-Test</span>
                        <span className="font-mono-num text-[9px] text-teal-300/80">
                          {stressTestReport.durationMs} ms
                        </span>
                      </div>
                      <div className="text-[#cbd5e1] leading-snug">{stressTestReport.headline}</div>
                      <div className="grid grid-cols-2 gap-1 font-mono-num text-[9.5px]">
                        <div className="bg-[#111c2b] border border-[#223449] rounded px-1.5 py-1">
                          <div className="text-[#68788c]">1% AEP Pad Depth</div>
                          <div className="text-cyan-200 font-semibold">
                            {stressTestReport.floodProof.naturalPadMaxDepthM.toFixed(2)}m →{' '}
                            {stressTestReport.floodProof.proposedPadMaxDepthM.toFixed(2)}m (
                            {stressTestReport.floodProof.proposedArrClass})
                          </div>
                        </div>
                        <div className="bg-[#111c2b] border border-[#223449] rounded px-1.5 py-1">
                          <div className="text-[#68788c]">Best Grading Mode</div>
                          <div className="text-emerald-300 font-semibold">
                            {stressTestReport.bestGradingMode} (
                            {formatAudCompact(stressTestReport.bestGradingCostAud)})
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                {/* 7 Analytical 2D Terrain Lenses */}
                <div className="gis-well rounded-[4px] p-2.5 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[10.5px] font-semibold uppercase tracking-wider text-[#8b9bb0]">
                      Analytical Surface Lenses
                    </span>
                    <span className="text-[10px] font-mono-num text-[#68788c]">
                      {Math.round(lensOpacity * 100)}% opacity
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-1">
                    {(
                      [
                        { id: 'hillshade', label: 'Hillshade', icon: Mountain },
                        { id: 'slope', label: 'Slope', icon: Layers },
                        { id: 'aspect', label: 'Aspect', icon: Compass },
                        { id: 'elevation', label: 'Elevation', icon: Activity },
                        { id: 'sweetspot', label: 'Sweet-Spot', icon: Sparkles },
                        { id: 'cutfill', label: 'Cut / Fill', icon: Sliders },
                        { id: 'canopy', label: 'Canopy', icon: Trees },
                      ] as { id: LensMode; label: string; icon: typeof Mountain }[]
                    ).map((m) => {
                      const Icon = m.icon;
                      const active = lensMode === m.id;
                      return (
                        <button
                          key={m.id}
                          id={`btn-lens-${m.id}`}
                          type="button"
                          onClick={() => setLensMode(m.id)}
                          className={`h-[28px] px-1.5 rounded-[3px] text-[10.5px] font-medium flex items-center justify-center gap-1 border transition-colors ${
                            m.id === 'sweetspot' ? 'col-span-2' : ''
                          } ${
                            active
                              ? m.id === 'sweetspot'
                                ? 'bg-teal-950/75 border-teal-400 text-teal-100'
                                : 'bg-[#12334d] border-[#38bdf8] text-[#e0f2fe]'
                              : 'bg-[#151d28] border-[#25303f] text-[#94a3b8] hover:text-[#e2e8f0]'
                          }`}
                        >
                          <Icon className="w-3 h-3 shrink-0" />
                          <span className="truncate">{m.label}</span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Active Lens Color Ramp Legend */}
                  {lensMode === 'sweetspot' && (
                    <div className="space-y-0.5 pt-0.5">
                      <div
                        className="h-2 w-full rounded-[2px] border border-[#25303f]"
                        style={{
                          background:
                            'linear-gradient(90deg, #d73a49 0%, #f59e0b 30%, #ead44a 55%, #22c55e 80%, #14e8c6 100%)',
                        }}
                      />
                      <div className="flex justify-between text-[9.5px] font-mono-num text-[#8b9bb0]">
                        <span className="text-rose-400">Constrained</span>
                        <span>Physical Suitability</span>
                        <span className="text-teal-300">Sweet-Spot</span>
                      </div>
                    </div>
                  )}

                  {lensMode === 'elevation' && (
                    <div className="space-y-0.5 pt-0.5">
                      <div
                        className="h-2 w-full rounded-[2px] border border-[#25303f]"
                        style={{
                          background:
                            'linear-gradient(90deg, #167276 0%, #48a86c 25%, #d6c660 50%, #d88042 75%, #f0e8da 100%)',
                        }}
                      />
                      <div className="flex justify-between text-[9.5px] font-mono-num text-[#8b9bb0]">
                        <span>{demGrid.minDtm.toFixed(1)} m</span>
                        <span>Hypsometric DTM</span>
                        <span>{demGrid.maxDtm.toFixed(1)} m</span>
                      </div>
                    </div>
                  )}

                  {lensMode === 'aspect' && (
                    <div className="space-y-0.5 pt-0.5">
                      <div
                        className="h-2 w-full rounded-[2px] border border-[#25303f]"
                        style={{
                          background:
                            'linear-gradient(90deg, #f5be2a 0%, #a3d944 12.5%, #2dc8b2 25%, #3898e8 37.5%, #4f62d6 50%, #965ce0 62.5%, #ef6c48 75%, #f99b34 87.5%, #f5be2a 100%)',
                        }}
                      />
                      <div className="flex justify-between text-[9.5px] font-mono-num text-[#8b9bb0]">
                        <span className="text-yellow-300">N (Sun)</span>
                        <span>E</span>
                        <span className="text-blue-400">S (Shade)</span>
                        <span>W</span>
                        <span className="text-yellow-300">N</span>
                      </div>
                    </div>
                  )}

                  <div className="pt-0.5">
                    <input
                      type="range"
                      min={0.2}
                      max={1}
                      step={0.02}
                      value={lensOpacity}
                      onChange={(e) => setLensOpacity(Number(e.target.value))}
                      className="gis-slider"
                      aria-label="Terrain overlay opacity"
                    />
                  </div>
                </div>

                {/* Relief & Sun Illumination Controls */}
                <div className="gis-well rounded-[4px] p-2.5 space-y-2">
                  <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[#8b9bb0]">
                    Relief &amp; Sun Illumination
                  </div>

                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px]">
                      <span className="text-[#94a3b8]">Vertical Exaggeration</span>
                      <span className="font-mono-num text-[#e2e8f0]">
                        {hillshadeParams.exaggeration.toFixed(1)}×
                      </span>
                    </div>
                    <input
                      id="slider-hillshade-exag"
                      type="range"
                      min={1}
                      max={15}
                      step={0.5}
                      value={hillshadeParams.exaggeration}
                      onChange={(e) => setHillshadeParams({ exaggeration: Number(e.target.value) })}
                      className="gis-slider"
                    />
                  </div>

                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px]">
                      <span className="text-[#94a3b8]">Sun Azimuth</span>
                      <span className="font-mono-num text-[#e2e8f0]">
                        {hillshadeParams.azimuth}°
                      </span>
                    </div>
                    <input
                      id="slider-hillshade-azimuth"
                      type="range"
                      min={0}
                      max={360}
                      step={5}
                      value={hillshadeParams.azimuth}
                      onChange={(e) => setHillshadeParams({ azimuth: Number(e.target.value) })}
                      className="gis-slider"
                    />
                  </div>

                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px]">
                      <span className="text-[#94a3b8]">Sun Altitude</span>
                      <span className="font-mono-num text-[#e2e8f0]">
                        {hillshadeParams.altitude}°
                      </span>
                    </div>
                    <input
                      id="slider-hillshade-altitude"
                      type="range"
                      min={5}
                      max={85}
                      step={1}
                      value={hillshadeParams.altitude}
                      onChange={(e) => setHillshadeParams({ altitude: Number(e.target.value) })}
                      className="gis-slider"
                    />
                  </div>
                </div>

                {/* Marching-Squares Contours */}
                <div className="gis-well rounded-[4px] p-2.5 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[10.5px] font-semibold uppercase tracking-wider text-[#8b9bb0]">
                      Elevation Contours
                    </span>
                    <label className="inline-flex items-center gap-1.5 text-[11px] text-[#cbd5e1] cursor-pointer">
                      <input
                        id="chk-show-contours"
                        type="checkbox"
                        checked={showContours}
                        onChange={(e) => setShowContours(e.target.checked)}
                        className="accent-[#38bdf8]"
                      />
                      Visible
                    </label>
                  </div>

                  <div className="grid grid-cols-4 gap-1">
                    {CONTOUR_INTERVALS.map((iv) => (
                      <button
                        key={iv}
                        id={`btn-contour-${iv}`}
                        type="button"
                        onClick={() => setContourInterval(iv)}
                        className={`h-[24px] rounded-[3px] font-mono-num text-[11px] border transition-colors ${
                          contourInterval === iv
                            ? 'bg-[#12334d] border-[#38bdf8] text-[#7dd3fc]'
                            : 'bg-[#151d28] border-[#25303f] text-[#94a3b8] hover:text-[#e2e8f0]'
                        }`}
                      >
                        {iv}m
                      </button>
                    ))}
                  </div>
                </div>

                {/* Civil Slope Classification Breakdown */}
                {slopeBreakdown && (
                  <div className="gis-well rounded-[4px] p-2.5 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[10.5px] font-semibold uppercase tracking-wider text-[#8b9bb0]">
                        Civil Slope Breakdown
                      </span>
                      <span className="font-mono-num text-[10.5px] text-[#cbd5e1]">
                        Avg {slopeBreakdown.avgSlopePct.toFixed(1)}% · Max{' '}
                        {slopeBreakdown.maxSlopePct.toFixed(0)}%
                      </span>
                    </div>

                    <div className="h-2.5 w-full rounded-[2px] overflow-hidden flex bg-[#0a0e14] border border-[#25303f]">
                      <div
                        style={{ width: `${slopeBreakdown.flatPct}%` }}
                        className="bg-emerald-500 h-full"
                      />
                      <div
                        style={{ width: `${slopeBreakdown.moderatePct}%` }}
                        className="bg-yellow-500 h-full"
                      />
                      <div
                        style={{ width: `${slopeBreakdown.benchingPct}%` }}
                        className="bg-orange-500 h-full"
                      />
                      <div
                        style={{ width: `${slopeBreakdown.steepPct}%` }}
                        className="bg-red-500 h-full"
                      />
                    </div>

                    <div className="space-y-1 text-[11px]">
                      {[
                        {
                          label: '0–5% Flat',
                          pct: slopeBreakdown.flatPct,
                          ha: slopeBreakdown.flatHa,
                          dot: 'bg-emerald-500',
                        },
                        {
                          label: '5–10% Moderate',
                          pct: slopeBreakdown.moderatePct,
                          ha: slopeBreakdown.moderateHa,
                          dot: 'bg-yellow-500',
                        },
                        {
                          label: '10–15% Benching',
                          pct: slopeBreakdown.benchingPct,
                          ha: slopeBreakdown.benchingHa,
                          dot: 'bg-orange-500',
                        },
                        {
                          label: '>15% Steep',
                          pct: slopeBreakdown.steepPct,
                          ha: slopeBreakdown.steepHa,
                          dot: 'bg-red-500',
                        },
                      ].map((row) => (
                        <div key={row.label} className="flex items-center justify-between">
                          <span className="flex items-center gap-1.5 text-[#cbd5e1]">
                            <span className={`w-2 h-2 rounded-[1px] ${row.dot}`} />
                            {row.label}
                          </span>
                          <span className="font-mono-num text-[#94a3b8]">
                            <span className="text-[#e6edf3]">{row.pct.toFixed(1)}%</span> ·{' '}
                            {row.ha.toFixed(2)} ha
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* 8-Sector Solar Aspect Compass Rose */}
                {slopeBreakdown?.aspect && (
                  <div id="card-solar-aspect" className="gis-well rounded-[4px] p-2.5 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[10.5px] font-semibold uppercase tracking-wider text-[#8b9bb0] flex items-center gap-1">
                        <Sun className="w-3 h-3 text-yellow-400" />
                        Solar Aspect Rose
                      </span>
                      <button
                        type="button"
                        onClick={() => setLensMode(lensMode === 'aspect' ? 'hillshade' : 'aspect')}
                        className="text-[9.5px] text-[#38bdf8] hover:text-[#7dd3fc]"
                      >
                        {lensMode === 'aspect' ? 'Hide Map Lens' : 'Show on Map'}
                      </button>
                    </div>
                    <SolarAspectRose aspect={slopeBreakdown.aspect} />
                  </div>
                )}

                {/* Canopy / nDSM Confidence Card */}
                {slopeBreakdown && (
                  <div className="gis-well rounded-[4px] p-2.5 space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[10.5px] font-semibold uppercase tracking-wider text-[#8b9bb0]">
                        Canopy &amp; Structures (nDSM)
                      </span>
                      <span className="font-mono-num text-[10.5px] text-amber-300">
                        Max {demGrid.maxNdsm.toFixed(1)}m
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                      <div className="bg-[#151d28] border border-[#232f40] rounded-[3px] px-2 py-1.5">
                        <div className="text-[10px] text-[#68788c]">Cover &gt; 2m</div>
                        <div className="font-mono-num text-[12px] font-semibold text-[#e6edf3]">
                          {slopeBreakdown.canopyCoverOver2mPct.toFixed(1)}%
                        </div>
                      </div>
                      <div className="bg-[#151d28] border border-[#232f40] rounded-[3px] px-2 py-1.5">
                        <div className="text-[10px] text-[#68788c]">Dense &gt; 5m</div>
                        <div className="font-mono-num text-[12px] font-semibold text-amber-300">
                          {slopeBreakdown.lowConfidenceHa.toFixed(2)} ha
                        </div>
                      </div>
                    </div>
                    {slopeBreakdown.canopyCoverOver5mPct > 10 && (
                      <div className="flex items-start gap-1.5 text-[10.5px] text-amber-300/90 bg-amber-950/30 border border-amber-800/40 rounded-[3px] px-2 py-1.5">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                        <span>
                          High canopy (&gt;5m) lowers bare-earth DTM confidence; drop 1m ELVIS LiDAR
                          to verify.
                        </span>
                      </div>
                    )}
                  </div>
                )}

                {/* Quick Cross-Section, 3D Studio & ELVIS 1m LiDAR */}
                <button
                  id="btn-open-3d-from-terrain"
                  type="button"
                  onClick={() => setModal3DOpen(true)}
                  className="w-full h-[32px] rounded-[4px] bg-[#0f2940] hover:bg-[#133654] border border-[#225a85] text-[11.5px] font-semibold text-[#7dd3fc] flex items-center justify-center gap-1.5 transition-colors"
                >
                  <Box className="w-3.5 h-3.5" />
                  Open GPU 3D Terrain &amp; Slicer Studio
                </button>

                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    id="btn-draw-profile-inspector"
                    type="button"
                    onClick={() => setToolMode('draw-profile')}
                    className="h-[28px] rounded-[4px] bg-[#16202c] hover:bg-[#1e2c3d] border border-[#2a394d] text-[11px] font-medium text-[#e2e8f0] flex items-center justify-center gap-1.5"
                  >
                    <Activity className="w-3.5 h-3.5 text-amber-400" />
                    Cross-Section
                  </button>
                  <a
                    id="link-elvis-lidar"
                    href={buildElvisPortalUrl(sitePolygon?.ring ?? null)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="h-[28px] rounded-[4px] bg-[#141d29] hover:bg-[#1b2738] border border-[#263447] text-[10.5px] font-medium text-[#94a3b8] hover:text-[#e2e8f0] flex items-center justify-center gap-1.5 transition-colors"
                    title="Open Geoscience Australia ELVIS portal to download free 0.5m-1m LiDAR GeoTIFF and drag-drop here"
                  >
                    <ExternalLink className="w-3 h-3 text-[#38bdf8]" />
                    ELVIS 1m LiDAR
                  </a>
                </div>

                {renderSiteGeometryTools()}

                {/* Data Provenance */}
                <div className="gis-well rounded-[4px] p-2 text-[10.5px] text-[#8b9bb0] space-y-0.5">
                  <div className="flex justify-between">
                    <span>Source</span>
                    <span className="font-mono-num text-[#cbd5e1] truncate max-w-[195px]">
                      {demGrid.sourceLabel}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>Metric CRS</span>
                    <span className="font-mono-num text-[#cbd5e1]">
                      {formatEpsgName(demGrid.epsg)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>DTM Range</span>
                    <span className="font-mono-num text-[#cbd5e1]">
                      {demGrid.minDtm.toFixed(1)}m – {demGrid.maxDtm.toFixed(1)}m
                    </span>
                  </div>
                </div>
              </div>
            )}

            {/* ============ TAB 2: HYDROLOGY & OVERLAND FLOW ============ */}
            {inspectorTab === 'drainage' && (
              <div className="space-y-2.5">
                {/* 1-Click 3D Storm Flood Simulator CTA */}
                <div className="rounded-[4px] bg-[#0d1f30] border border-[#1f567d] p-2.5 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-[#e0f2fe] flex items-center gap-1.5">
                      <Waves className="w-3.5 h-3.5 text-[#38bdf8]" />
                      3D Shallow-Water Storm Simulator
                    </span>
                    <span className="text-[9.5px] font-mono-num text-cyan-300 bg-cyan-950/70 border border-cyan-500/40 px-1.5 py-[1px] rounded">
                      Live Physics
                    </span>
                  </div>
                  <p className="text-[10.5px] text-[#94a3b8] leading-snug">
                    Simulate 1% AEP cloudburst runoff and ARR H1–H6 flood hazard depth directly over
                    existing or proposed graded terrain in 3D.
                  </p>
                  <button
                    id="btn-open-3d-storm"
                    type="button"
                    onClick={() => setModal3DOpen(true, 'storm')}
                    className="w-full h-[28px] rounded-[3px] bg-[#0284c7] hover:bg-[#0369a1] text-white text-[11px] font-semibold flex items-center justify-center gap-1.5 transition-colors"
                  >
                    <Box className="w-3.5 h-3.5" />
                    Launch 3D Storm Simulator
                  </button>
                </div>

                {/* D8 Overland Flow Engine */}
                <div className="gis-well rounded-[4px] p-2.5 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[10.5px] font-semibold uppercase tracking-wider text-[#8b9bb0]">
                      D8 Overland Flow Engine
                    </span>
                    <label className="inline-flex items-center gap-1.5 text-[11px] text-[#cbd5e1] cursor-pointer">
                      <input
                        id="chk-show-streamlines"
                        type="checkbox"
                        checked={showStreamlines}
                        onChange={(e) => setShowStreamlines(e.target.checked)}
                        className="accent-[#22d3ee]"
                      />
                      Flow Lines
                    </label>
                  </div>

                  <p className="text-[10px] text-[#94a3b8] leading-snug bg-[#0d141e] border border-[#1e2c3d] rounded-[3px] px-2 py-1.5">
                    <span className="text-[#22d3ee] font-semibold">Cyan flow lines ▸</span> trace
                    concentrated downhill stormwater runoff (wider = larger upstream catchment) into{' '}
                    <span className="text-amber-300 font-semibold">amber low-point basins</span>.
                  </p>

                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px]">
                      <span className="text-[#94a3b8]">Catchment Threshold</span>
                      <span className="font-mono-num text-[#22d3ee]">
                        {(flowThresholdCells * cellAreaHa).toFixed(2)} ha ({flowThresholdCells} px)
                      </span>
                    </div>
                    <input
                      id="slider-flow-threshold"
                      type="range"
                      min={4}
                      max={maxSliderCells}
                      step={2}
                      value={Math.min(flowThresholdCells, maxSliderCells)}
                      onChange={(e) => setFlowThresholdCells(Number(e.target.value))}
                      className="gis-slider"
                    />
                    <div className="flex justify-between text-[9.5px] text-[#64748b] font-mono-num">
                      <span>Dense swales</span>
                      <span>Major channels</span>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5 pt-1 border-t border-[#222d3c]">
                    <div className="bg-[#151d28] border border-[#232f40] rounded-[3px] px-2 py-1.5">
                      <div className="text-[10px] text-[#68788c]">Active Reaches</div>
                      <div className="font-mono-num text-[13px] font-semibold text-[#22d3ee]">
                        {hydrology?.streamlinesGeoJson.features.length ?? 0}
                      </div>
                    </div>
                    <div className="bg-[#151d28] border border-[#232f40] rounded-[3px] px-2 py-1.5">
                      <div className="text-[10px] text-[#68788c]">Peak Catchment</div>
                      <div className="font-mono-num text-[13px] font-semibold text-[#e6edf3]">
                        {hydrology ? (hydrology.maxAccum * cellAreaHa).toFixed(1) : '0.0'} ha
                      </div>
                    </div>
                  </div>
                </div>

                {/* Natural Depressions / Potential Retarding Basins (D8 Screening Only) */}
                <div className="gis-well rounded-[4px] p-2.5 space-y-2">
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="text-[10.5px] font-semibold uppercase tracking-wider text-[#8b9bb0]">
                      Low-Point Ponding (D8 Screening)
                    </span>
                    <label className="inline-flex items-center gap-1.5 text-[11px] text-[#cbd5e1] cursor-pointer shrink-0">
                      <input
                        id="chk-show-basins"
                        type="checkbox"
                        checked={showBasins}
                        onChange={(e) => setShowBasins(e.target.checked)}
                        className="accent-amber-400"
                      />
                      Highlight
                    </label>
                  </div>
                  <div className="text-[9.5px] text-[#68788c] leading-snug">
                    Local DTM overland ponding screening only — not a statutory flood/LSIO overlay
                    and not written to the Lab project.
                  </div>

                  <div className="flex items-center justify-between text-[11px] bg-[#151d28] border border-[#232f40] rounded-[3px] px-2 py-1.5">
                    <span className="text-[#94a3b8]">Natural Storage Potential</span>
                    <span className="font-mono-num text-amber-300 font-semibold">
                      {fmt(hydrology?.totalDepressionVolumeM3 ?? 0, 0)} m³
                    </span>
                  </div>

                  {hydrology && hydrology.basins.length > 0 ? (
                    <div className="space-y-1 max-h-[240px] overflow-y-auto gis-scroll pr-0.5">
                      {hydrology.basins.slice(0, 10).map((b) => (
                        <button
                          key={b.id}
                          type="button"
                          onClick={() => requestFlyTo({ center: [b.lng, b.lat], zoom: 16 })}
                          className="w-full text-left bg-[#141c27] hover:bg-[#1c2737] border border-[#243142] rounded-[3px] px-2 py-1.5 transition-colors"
                        >
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="font-semibold text-amber-300">
                              Ponding Basin #{b.id}
                            </span>
                            <span className="font-mono-num text-[#e6edf3]">
                              {fmt(b.volumeM3, 0)} m³
                            </span>
                          </div>
                          <div className="flex items-center justify-between text-[10px] font-mono-num text-[#8b9bb0] mt-0.5">
                            <span>Max Depth {b.maxDepthM.toFixed(2)} m</span>
                            <span>Area {fmt(b.areaM2, 0)} m²</span>
                          </div>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[11px] text-[#68788c] leading-snug">
                      No enclosed depressions deeper than 0.15 m detected inside the site polygon
                      (free-draining surface).
                    </p>
                  )}
                </div>
              </div>
            )}

            {/* ============ TAB 3: BULK EARTHWORKS, CUSTOM PADS & COST ENGINE ============ */}
            {inspectorTab === 'earthworks' && cutFillStats && (
              <div className="space-y-2.5">
                {/* Physical Terrain Grading Score */}
                {costEstimate && (
                  <div
                    id="card-developability-score"
                    className="gis-well rounded-[4px] p-2.5 space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10.5px] font-semibold uppercase tracking-wider text-[#8b9bb0] flex items-center gap-1">
                        <ShieldAlert className="w-3 h-3 text-[#38bdf8]" />
                        Terrain Grading Score
                      </span>
                      <span
                        className={`text-[10.5px] font-mono-num font-bold px-2 py-0.5 rounded-[3px] border ${scoreBadgeStyle(costEstimate.developability.tone)}`}
                      >
                        {costEstimate.developability.score}/100 · {costEstimate.developability.rating}
                      </span>
                    </div>
                    <p className="text-[10.5px] text-[#94a3b8] leading-snug">
                      {costEstimate.developability.summary}
                    </p>
                  </div>
                )}

                {/* Bulk Grading Strategy & Auto-Terrace Controls */}
                <div className="gis-well rounded-[4px] p-2.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="text-[10.5px] font-semibold uppercase tracking-wider text-[#8b9bb0]">
                      Bulk Grading Strategy
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        id="btn-toggle-cutfill-overlay"
                        type="button"
                        onClick={() => setLensMode(lensMode === 'cutfill' ? 'hillshade' : 'cutfill')}
                        className={`text-[10px] px-1.5 py-0.5 rounded-[2px] border flex items-center gap-1 transition-colors ${
                          lensMode === 'cutfill'
                            ? 'bg-[#12334d] border-[#38bdf8] text-[#e0f2fe]'
                            : 'bg-[#151d28] hover:bg-[#1e2c3d] border-[#293748] text-[#94a3b8]'
                        }`}
                        title="Toggle Red/Blue Cut & Fill heatmap on the map"
                      >
                        <Eye className="w-2.5 h-2.5" />
                        Heatmap
                      </button>
                      <button
                        id="btn-pin-scenario"
                        type="button"
                        onClick={pinCurrentScenario}
                        className="text-[10px] px-1.5 py-0.5 rounded-[2px] bg-[#162230] hover:bg-[#1e3145] border border-[#2b4259] text-[#7dd3fc] flex items-center gap-1"
                        title="Pin current grading option as Scenario A to compare cost & volume deltas"
                      >
                        <Bookmark className="w-2.5 h-2.5" />
                        Pin A
                      </button>
                    </div>
                  </div>

                  {/* 4 Grading Modes */}
                  <div className="grid grid-cols-2 gap-1">
                    {(
                      [
                        { id: 'best-fit', label: 'Best-Fit Plane' },
                        { id: 'auto-terrace', label: 'Auto-Terrace' },
                        { id: 'max-grade', label: 'Max Grade %' },
                        { id: 'flat-pad', label: 'Flat Pad (0%)' },
                      ] as { id: GradingMode; label: string }[]
                    ).map((gm) => (
                      <button
                        key={gm.id}
                        id={`btn-grade-${gm.id}`}
                        type="button"
                        onClick={() => setCutFillParams({ gradingMode: gm.id })}
                        className={`h-[26px] rounded-[3px] text-[11px] font-medium border transition-colors ${
                          cutFillParams.gradingMode === gm.id
                            ? 'bg-[#12334d] border-[#38bdf8] text-[#e0f2fe]'
                            : 'bg-[#151d28] border-[#25303f] text-[#94a3b8] hover:text-[#e2e8f0]'
                        }`}
                      >
                        {gm.label}
                      </button>
                    ))}
                  </div>

                  {/* Target Cut:Fill Ratio Slider */}
                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px]">
                      <span className="text-[#94a3b8]">Target Cut:Fill Ratio</span>
                      <span className="font-mono-num text-[#7dd3fc] font-semibold">
                        {cutFillParams.targetRatio.toFixed(2)} : 1
                      </span>
                    </div>
                    <input
                      id="slider-cutfill-ratio"
                      type="range"
                      min={0.8}
                      max={1.4}
                      step={0.02}
                      value={cutFillParams.targetRatio}
                      onChange={(e) => setCutFillParams({ targetRatio: Number(e.target.value) })}
                      className="gis-slider"
                    />
                    <div className="flex justify-between text-[9.5px] font-mono-num text-[#68788c]">
                      <button
                        type="button"
                        onClick={() => setCutFillParams({ targetRatio: 1.0 })}
                        className="hover:text-[#cbd5e1]"
                      >
                        1.00 balanced
                      </button>
                      <button
                        type="button"
                        onClick={() => setCutFillParams({ targetRatio: 1.1 })}
                        className="hover:text-[#cbd5e1]"
                      >
                        1.10 compaction
                      </button>
                      <button
                        type="button"
                        onClick={() => setCutFillParams({ targetRatio: 1.25 })}
                        className="hover:text-[#cbd5e1]"
                      >
                        1.25 bulking
                      </button>
                    </div>
                  </div>

                  {/* Max Grade Limit Slider */}
                  {cutFillParams.gradingMode === 'max-grade' && (
                    <div className="space-y-1 pt-1.5 border-t border-[#222d3c]">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-[#94a3b8]">Max Grade Limit</span>
                        <span className="font-mono-num text-[#e6edf3]">
                          {cutFillParams.maxGradePct.toFixed(1)}%
                        </span>
                      </div>
                      <input
                        id="slider-max-grade"
                        type="range"
                        min={0.5}
                        max={12}
                        step={0.5}
                        value={cutFillParams.maxGradePct}
                        onChange={(e) =>
                          setCutFillParams({ maxGradePct: Number(e.target.value) })
                        }
                        className="gis-slider"
                      />
                    </div>
                  )}

                  {/* Auto-Terrace Benching Sliders */}
                  {cutFillParams.gradingMode === 'auto-terrace' && (
                    <div className="space-y-2 pt-1.5 border-t border-[#222d3c]">
                      <div className="space-y-1">
                        <div className="flex justify-between text-[11px]">
                          <span className="text-[#94a3b8]">Bench Depth</span>
                          <span className="font-mono-num text-[#e6edf3]">
                            {cutFillParams.terraceBenchWidthM} m
                          </span>
                        </div>
                        <input
                          id="slider-terrace-width"
                          type="range"
                          min={18}
                          max={60}
                          step={2}
                          value={cutFillParams.terraceBenchWidthM}
                          onChange={(e) =>
                            setCutFillParams({ terraceBenchWidthM: Number(e.target.value) })
                          }
                          className="gis-slider"
                        />
                      </div>

                      <div className="space-y-1">
                        <div className="flex justify-between text-[11px]">
                          <span className="text-[#94a3b8]">Max Retaining Step</span>
                          <span className="font-mono-num text-amber-300">
                            {cutFillParams.terraceMaxWallM.toFixed(1)} m
                          </span>
                        </div>
                        <input
                          id="slider-terrace-wall"
                          type="range"
                          min={0.6}
                          max={3.0}
                          step={0.1}
                          value={cutFillParams.terraceMaxWallM}
                          onChange={(e) =>
                            setCutFillParams({ terraceMaxWallM: Number(e.target.value) })
                          }
                          className="gis-slider"
                        />
                      </div>

                      <div className="grid grid-cols-3 gap-1 text-[10px] font-mono-num">
                        <div className="bg-[#151d28] border border-[#243142] rounded-[2px] px-1.5 py-1">
                          <div className="text-[#68788c]">Benches</div>
                          <div className="text-[#7dd3fc] font-semibold">
                            {cutFillStats.terraceCount}
                          </div>
                        </div>
                        <div className="bg-[#151d28] border border-[#243142] rounded-[2px] px-1.5 py-1">
                          <div className="text-[#68788c]">Wall Length</div>
                          <div className="text-amber-300 font-semibold">
                            {fmt(cutFillStats.retainingWallLengthM, 0)} lm
                          </div>
                        </div>
                        <div className="bg-[#151d28] border border-[#243142] rounded-[2px] px-1.5 py-1">
                          <div className="text-[#68788c]">Max Wall</div>
                          <div className="text-[#e6edf3] font-semibold">
                            {cutFillStats.retainingWallMaxHeightM.toFixed(1)} m
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                {/* Multi-RL Cut/Fill Sensitivity Sweep Curve (Click to snap Datum RL) */}
                {rlSensitivity && rlSensitivity.points.length >= 3 && (() => {
                  const pts = rlSensitivity.points;
                  const W = 280;
                  const H = 86;
                  const padL = 26;
                  const padR = 10;
                  const padT = 10;
                  const padB = 18;
                  const plotW = W - padL - padR;
                  const plotH = H - padT - padB;
                  const maxVol = Math.max(
                    100,
                    ...pts.map((p) => Math.max(p.cutM3, p.fillM3)),
                  );
                  const minRl = pts[0].rlM;
                  const maxRl = pts[pts.length - 1].rlM;
                  const rlSpan = Math.max(0.1, maxRl - minRl);
                  const xOfRl = (rl: number) => padL + ((rl - minRl) / rlSpan) * plotW;
                  const yOfVol = (v: number) => padT + (1 - v / maxVol) * plotH;

                  const cutPath = pts
                    .map((p, i) => `${i === 0 ? 'M' : 'L'}${xOfRl(p.rlM).toFixed(1)},${yOfVol(p.cutM3).toFixed(1)}`)
                    .join(' ');
                  const fillPath = pts
                    .map((p, i) => `${i === 0 ? 'M' : 'L'}${xOfRl(p.rlM).toFixed(1)},${yOfVol(p.fillM3).toFixed(1)}`)
                    .join(' ');
                  const zeroX = Math.max(padL, Math.min(W - padR, xOfRl(rlSensitivity.zeroSpoilRlM)));
                  const curX = Math.max(padL, Math.min(W - padR, xOfRl(rlSensitivity.currentRlM)));

                  return (
                    <div id="card-rl-sensitivity" className="gis-well rounded-[4px] p-2.5 space-y-1.5">
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-[#8b9bb0]">
                          RL Sensitivity Curve (±2m)
                        </span>
                        <div className="flex items-center gap-1.5 font-mono-num text-[9.5px]">
                          <span className="text-emerald-300">
                            0-Spoil {rlSensitivity.zeroSpoilRlM.toFixed(2)}m
                          </span>
                          {Number.isFinite(cutFillParams.fixedDatumRlM ?? NaN) && (
                            <button
                              id="btn-reset-fixed-rl"
                              type="button"
                              onClick={() => setCutFillParams({ fixedDatumRlM: null })}
                              className="px-1.5 py-0.5 rounded-[2px] bg-[#142231] hover:bg-[#1b2e42] border border-cyan-500/50 text-cyan-200 text-[9px]"
                            >
                              Auto Ratio
                            </button>
                          )}
                        </div>
                      </div>

                      <svg
                        id="svg-rl-sensitivity"
                        viewBox={`0 0 ${W} ${H}`}
                        className="w-full h-[86px] bg-[#0a0f17] rounded-[3px] border border-[#1f2c3d] block"
                      >
                        {/* Horizontal grid lines */}
                        {[0, 0.5, 1].map((frac, i) => {
                          const y = padT + (1 - frac) * plotH;
                          const v = maxVol * frac;
                          return (
                            <g key={i}>
                              <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="#192434" strokeWidth="1" />
                              <text
                                x={padL - 3}
                                y={y + 3}
                                textAnchor="end"
                                fill="#64748b"
                                fontSize="7.5"
                                fontFamily="JetBrains Mono, monospace"
                              >
                                {v >= 1000 ? `${(v / 1000).toFixed(0)}k` : `${Math.round(v)}`}
                              </text>
                            </g>
                          );
                        })}

                        {/* Zero-Spoil RL vertical marker */}
                        <line
                          x1={zeroX}
                          y1={padT}
                          x2={zeroX}
                          y2={H - padB}
                          stroke="#10b981"
                          strokeDasharray="3 2"
                          strokeWidth="1.2"
                        />

                        {/* Active datum RL indicator */}
                        <line
                          x1={curX}
                          y1={padT}
                          x2={curX}
                          y2={H - padB}
                          stroke="#fbbf24"
                          strokeOpacity="0.6"
                          strokeWidth="1"
                        />

                        {/* Cut & Fill curves */}
                        <path d={cutPath} fill="none" stroke="#ef4444" strokeWidth="1.8" />
                        <path d={fillPath} fill="none" stroke="#38bdf8" strokeWidth="1.8" />

                        {/* Clickable RL nodes */}
                        {pts.map((pt, idx) => {
                          const x = xOfRl(pt.rlM);
                          const isCenter = Math.abs(pt.rlM - rlSensitivity.currentRlM) < 0.05;
                          return (
                            <g
                              key={idx}
                              className="cursor-pointer"
                              onClick={() => {
                                setCutFillParams({ fixedDatumRlM: Number(pt.rlM.toFixed(2)) });
                              }}
                            >
                              <title>
                                {`Snap Datum RL → ${pt.rlM.toFixed(2)}m | Cut ${Math.round(pt.cutM3)}m³ · Fill ${Math.round(pt.fillM3)}m³ · Est. ${formatAudCompact(pt.estEarthworksAud)}`}
                              </title>
                              <rect
                                x={x - 10}
                                y={padT}
                                width={20}
                                height={plotH}
                                fill="transparent"
                              />
                              <circle
                                cx={x}
                                cy={yOfVol(pt.cutM3)}
                                r={isCenter ? 3.5 : 2.3}
                                fill="#ef4444"
                                stroke="#0a0f17"
                                strokeWidth="1"
                              />
                              <circle
                                cx={x}
                                cy={yOfVol(pt.fillM3)}
                                r={isCenter ? 3.5 : 2.3}
                                fill="#38bdf8"
                                stroke="#0a0f17"
                                strokeWidth="1"
                              />
                              {(idx === 0 || idx === 4 || idx === pts.length - 1) && (
                                <text
                                  x={x}
                                  y={H - 4}
                                  textAnchor="middle"
                                  fill={isCenter ? '#fde68a' : '#64748b'}
                                  fontSize="7.5"
                                  fontFamily="JetBrains Mono, monospace"
                                >
                                  {pt.rlM.toFixed(1)}m
                                </text>
                              )}
                            </g>
                          );
                        })}
                      </svg>

                      <div className="flex items-center justify-between text-[9px] text-[#8b9bb0]">
                        <span className="flex items-center gap-2">
                          <span className="text-red-400">● Cut</span>
                          <span className="text-sky-400">● Fill</span>
                          <span className="text-emerald-400">┆ 0-Spoil</span>
                        </span>
                        <span className="font-mono-num text-[#cbd5e1]">
                          Click curve to lock Datum RL
                        </span>
                      </div>
                    </div>
                  );
                })()}

                {/* Custom Graded Building Pads & Batters Studio */}
                <div id="card-design-pads" className="gis-well rounded-[4px] p-2.5 space-y-2">
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="text-[10.5px] font-semibold uppercase tracking-wider text-[#8b9bb0]">
                      Graded Pads &amp; Batters ({designPads.length})
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        id="btn-auto-optimal-pad"
                        type="button"
                        onClick={() => autoPlaceOptimalPad()}
                        className="text-[10px] px-1.5 py-0.5 rounded-[2px] bg-teal-950/75 hover:bg-teal-900/80 border border-teal-400/70 text-teal-100 font-semibold flex items-center gap-0.5"
                        title="Find highest physical suitability zone (flat, dry, north sun) and place balanced zero-spoil pad"
                      >
                        <Target className="w-2.5 h-2.5 text-teal-300" />
                        Auto-Pad
                      </button>
                      <button
                        id="btn-add-design-pad"
                        type="button"
                        onClick={() => addDesignPadAtUv()}
                        className="text-[10px] px-1.5 py-0.5 rounded-[2px] bg-[#0f2e47] hover:bg-[#143d5e] border border-[#2c7bb6] text-[#bae6fd] font-semibold flex items-center gap-0.5"
                      >
                        <Plus className="w-2.5 h-2.5" />
                        Add Pad
                      </button>
                      {designPads.length > 0 && (
                        <button
                          id="btn-clear-design-pads"
                          type="button"
                          onClick={clearDesignPads}
                          className="text-[10px] px-1.5 py-0.5 rounded-[2px] bg-[#1a1519] hover:bg-red-950/60 border border-[#3a2630] text-[#94a3b8] hover:text-red-300"
                          title="Clear all custom graded pads"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                  </div>

                  {designPads.length === 0 ? (
                    <div className="text-[10.5px] text-[#8b9bb0] leading-snug bg-[#0d141e] border border-[#1e2c3d] rounded-[3px] px-2 py-1.5">
                      Add custom building pads with target RL and cut/fill batters (1:1–1:4 or
                      vertical retaining walls) to sculpt exact proposed earthworks in 2D &amp; 3D.
                    </div>
                  ) : (
                    <div className="space-y-1.5 max-h-[260px] overflow-y-auto gis-scroll pr-0.5">
                      {designPads.map((pad) => {
                        const isSelected = selectedPadId === pad.id;
                        const vol = padVolumeById.get(pad.id);
                        return (
                          <div
                            key={pad.id}
                            onClick={() => setSelectedPadId(pad.id)}
                            className={`rounded-[3px] border p-2 space-y-1.5 transition-colors cursor-pointer ${
                              isSelected
                                ? 'bg-[#132234] border-[#38bdf8]/80'
                                : 'bg-[#141c27] border-[#253244] hover:border-[#364860]'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-1.5">
                              <input
                                type="text"
                                value={pad.name}
                                onClick={(e) => e.stopPropagation()}
                                onChange={(e) =>
                                  updateDesignPad(pad.id, { name: e.target.value })
                                }
                                aria-label="Pad name"
                                className="flex-1 min-w-0 bg-transparent text-[11px] font-semibold text-[#f8fafc] outline-none border-b border-transparent focus:border-[#38bdf8]"
                              />
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  removeDesignPad(pad.id);
                                }}
                                className="text-[#68788c] hover:text-red-400 p-0.5 shrink-0"
                                aria-label={`Delete ${pad.name}`}
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            </div>

                            <div
                              className="grid grid-cols-4 gap-1 text-[9.5px]"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <label className="flex flex-col gap-0.5">
                                <span className="text-[#68788c]">RL (m)</span>
                                <input
                                  type="number"
                                  step={0.2}
                                  value={Number(pad.targetElevationM.toFixed(2))}
                                  onChange={(e) =>
                                    updateDesignPad(pad.id, {
                                      targetElevationM: Number(e.target.value),
                                    })
                                  }
                                  className="w-full bg-[#0b1017] border border-[#2a384a] rounded px-1 py-0.5 font-mono-num text-[10.5px] text-amber-300 outline-none focus:border-[#38bdf8]"
                                />
                              </label>
                              <label className="flex flex-col gap-0.5">
                                <span className="text-[#68788c]">W (m)</span>
                                <input
                                  type="number"
                                  step={2}
                                  min={4}
                                  max={500}
                                  value={Math.round(pad.widthM)}
                                  onChange={(e) =>
                                    updateDesignPad(pad.id, { widthM: Number(e.target.value) })
                                  }
                                  className="w-full bg-[#0b1017] border border-[#2a384a] rounded px-1 py-0.5 font-mono-num text-[10.5px] text-[#e2e8f0] outline-none focus:border-[#38bdf8]"
                                />
                              </label>
                              <label className="flex flex-col gap-0.5">
                                <span className="text-[#68788c]">D (m)</span>
                                <input
                                  type="number"
                                  step={2}
                                  min={4}
                                  max={500}
                                  value={Math.round(pad.depthM)}
                                  onChange={(e) =>
                                    updateDesignPad(pad.id, { depthM: Number(e.target.value) })
                                  }
                                  className="w-full bg-[#0b1017] border border-[#2a384a] rounded px-1 py-0.5 font-mono-num text-[10.5px] text-[#e2e8f0] outline-none focus:border-[#38bdf8]"
                                />
                              </label>
                              <label className="flex flex-col gap-0.5">
                                <span className="text-[#68788c]">Rot °</span>
                                <input
                                  type="number"
                                  step={5}
                                  min={-180}
                                  max={180}
                                  value={Math.round(pad.rotationDeg)}
                                  onChange={(e) =>
                                    updateDesignPad(pad.id, {
                                      rotationDeg: Number(e.target.value),
                                    })
                                  }
                                  className="w-full bg-[#0b1017] border border-[#2a384a] rounded px-1 py-0.5 font-mono-num text-[10.5px] text-[#e2e8f0] outline-none focus:border-[#38bdf8]"
                                />
                              </label>
                            </div>

                            <div
                              className="grid grid-cols-2 gap-1 text-[9.5px]"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <label className="flex flex-col gap-0.5">
                                <span className="text-[#68788c]">Cut Batter</span>
                                <select
                                  value={pad.cutBatterRatio}
                                  onChange={(e) =>
                                    updateDesignPad(pad.id, {
                                      cutBatterRatio: Number(e.target.value),
                                    })
                                  }
                                  className="w-full bg-[#0b1017] border border-[#2a384a] rounded px-1 py-0.5 font-mono-num text-[10px] text-[#e2e8f0] outline-none focus:border-[#38bdf8]"
                                >
                                  {BATTER_OPTIONS.map((opt) => (
                                    <option key={opt.value} value={opt.value}>
                                      {opt.label}
                                    </option>
                                  ))}
                                </select>
                              </label>
                              <label className="flex flex-col gap-0.5">
                                <span className="text-[#68788c]">Fill Batter</span>
                                <select
                                  value={pad.fillBatterRatio}
                                  onChange={(e) =>
                                    updateDesignPad(pad.id, {
                                      fillBatterRatio: Number(e.target.value),
                                    })
                                  }
                                  className="w-full bg-[#0b1017] border border-[#2a384a] rounded px-1 py-0.5 font-mono-num text-[10px] text-[#e2e8f0] outline-none focus:border-[#38bdf8]"
                                >
                                  {BATTER_OPTIONS.map((opt) => (
                                    <option key={opt.value} value={opt.value}>
                                      {opt.label}
                                    </option>
                                  ))}
                                </select>
                              </label>
                            </div>

                            {/* Per-Edge Retaining / Batter Override Chips (N / E / S / W) */}
                            <div
                              className="flex items-center justify-between gap-1 pt-0.5"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <span className="text-[9px] text-[#68788c] uppercase shrink-0">Edges</span>
                              <div className="grid grid-cols-4 gap-1 flex-1">
                                {(['n', 'e', 's', 'w'] as const).map((side) => {
                                  const val = pad.edgeBatters?.[side];
                                  const isWall = val === 0;
                                  const label =
                                    val === undefined
                                      ? `${side.toUpperCase()}:Auto`
                                      : val === 0
                                        ? `${side.toUpperCase()}:Wall`
                                        : `${side.toUpperCase()}:1:${val}`;
                                  const cycleNext = () => {
                                    const nextVal =
                                      val === undefined ? 0 : val === 0 ? 2 : val === 2 ? 3 : undefined;
                                    const nextEdges = { ...(pad.edgeBatters ?? {}) };
                                    if (nextVal === undefined) {
                                      delete nextEdges[side];
                                    } else {
                                      nextEdges[side] = nextVal;
                                    }
                                    updateDesignPad(pad.id, {
                                      edgeBatters:
                                        Object.keys(nextEdges).length > 0 ? nextEdges : undefined,
                                    });
                                    if (nextVal === 0) setShowRetainingWalls(true);
                                  };
                                  return (
                                    <button
                                      key={side}
                                      id={`btn-pad-edge-${side}`}
                                      type="button"
                                      onClick={cycleNext}
                                      title={`Cycle ${side.toUpperCase()} edge: Auto → Retaining Wall (0H) → 1V:2H → 1V:3H`}
                                      className={`h-[18px] rounded-[2px] border text-[8.5px] font-mono-num font-semibold transition-colors ${
                                        isWall
                                          ? 'bg-amber-950/80 border-amber-400/80 text-amber-200'
                                          : val !== undefined
                                            ? 'bg-sky-950/75 border-sky-400/70 text-sky-200'
                                            : 'bg-[#0e1520] border-[#243245] text-[#8b9bb0] hover:text-[#e2e8f0]'
                                      }`}
                                    >
                                      {label}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>

                            {vol && (
                              <div className="flex items-center justify-between text-[9.5px] font-mono-num pt-1 border-t border-[#1e2c3d]">
                                <span className="text-red-400">Cut {fmt(vol.cutM3, 0)} m³</span>
                                <span className="text-blue-400">Fill {fmt(vol.fillM3, 0)} m³</span>
                                {vol.retainingWallAreaM2 > 1 && (
                                  <span className="text-amber-300">
                                    Wall {fmt(vol.retainingWallAreaM2, 0)} m²
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {gradingFeatures.length > 0 && (
                    <div className="flex items-center justify-between gap-2 px-2 py-1 rounded-[3px] bg-cyan-950/45 border border-cyan-500/45 text-[9.5px]">
                      <span className="text-cyan-200 font-medium truncate">
                        +{gradingFeatures.length} Committed 3D Hydraulic Bund/Swale
                        {gradingFeatures.length > 1 ? 's' : ''} in Grade
                      </span>
                      <button
                        type="button"
                        onClick={clearGradingFeatures}
                        className="text-cyan-300 hover:text-white font-semibold shrink-0"
                      >
                        Clear
                      </button>
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      id="btn-sculpt-pads-3d"
                      type="button"
                      onClick={() => setModal3DOpen(true, 'pad')}
                      className="h-[26px] rounded-[3px] bg-[#142334] hover:bg-[#1a2f46] border border-[#264768] text-[10px] font-medium text-[#7dd3fc] flex items-center justify-center gap-1 transition-colors"
                    >
                      <Box className="w-3 h-3" />
                      3D Gizmos
                    </button>
                    <button
                      id="btn-run-pareto-optimizer"
                      type="button"
                      onClick={() => runMultiPadOptimizer()}
                      className="h-[26px] rounded-[3px] bg-teal-950/75 hover:bg-teal-900/80 border border-teal-400/70 text-[10px] font-semibold text-teal-100 flex items-center justify-center gap-1 transition-colors"
                      title="Jointly place 2 non-overlapping pads and generate 3 Pareto Frontier presets"
                    >
                      <Sparkles className="w-3 h-3 text-teal-300" />
                      Pareto 2-Pad
                    </button>
                  </div>

                  {paretoOptions.length > 0 && (
                    <div id="card-pareto-options" className="space-y-1 pt-1 border-t border-[#1e2c3d]">
                      <div className="text-[9.5px] font-semibold uppercase tracking-wider text-teal-300">
                        Multi-Pad Pareto Frontier (Click to Apply)
                      </div>
                      <div className="grid grid-cols-1 gap-1">
                        {paretoOptions.map((opt) => (
                          <button
                            key={opt.id}
                            id={`btn-${opt.id}`}
                            type="button"
                            onClick={() => applyParetoOption(opt.id)}
                            className="w-full text-left px-2 py-1.5 rounded-[3px] bg-[#0e1824] hover:bg-[#152638] border border-[#243b52] hover:border-teal-400/70 transition-colors"
                          >
                            <div className="flex items-center justify-between text-[10px]">
                              <span className="font-semibold text-[#f8fafc]">{opt.label}</span>
                              <span className="font-mono-num text-emerald-300 font-bold">
                                {formatAudCompact(opt.estSiteworksAud)}
                              </span>
                            </div>
                            <div className="flex items-center justify-between text-[9px] font-mono-num text-[#8b9bb0] mt-0.5">
                              <span>
                                Net {opt.netSpoilM3 >= 0 ? '+' : ''}
                                {fmt(opt.netSpoilM3, 0)} m³
                              </span>
                              <span>Wall &gt;1m: {opt.retainingGt1mM.toFixed(0)}m</span>
                              <span className="text-amber-300">
                                ☀ {opt.avgWinterSunHours.toFixed(1)}h
                              </span>
                            </div>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {/* Structural Retaining Wall Audit (>1.0m / >2.0m) & Cut/Fill Spot-Depth Grid */}
                <div
                  id="card-retaining-audit"
                  className="gis-well rounded-[4px] p-2.5 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10.5px] font-semibold uppercase tracking-wider text-[#cbd5e1]">
                      Retaining Audit &amp; Spot Depths
                    </span>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        id="btn-toggle-retaining-overlay"
                        type="button"
                        onClick={() => setShowRetainingWalls(!showRetainingWalls)}
                        className={`h-[20px] px-1.5 rounded-[2px] border text-[9.5px] font-semibold whitespace-nowrap shrink-0 transition-colors ${
                          showRetainingWalls
                            ? 'bg-amber-950/70 border-amber-500/70 text-amber-200'
                            : 'bg-[#141d29] border-[#253345] text-[#8b9bb0]'
                        }`}
                        title="Highlight >1.0m (Amber) & >2.0m (Crimson) structural wall edges on 2D map"
                      >
                        Walls &gt;1m
                      </button>
                      <button
                        id="btn-toggle-spot-grid"
                        type="button"
                        onClick={() => {
                          const next = !showSpotDepthGrid;
                          setShowSpotDepthGrid(next);
                          if (next && lensMode !== 'cutfill') setLensMode('cutfill');
                        }}
                        className={`h-[20px] px-1.5 rounded-[2px] border text-[9.5px] font-semibold whitespace-nowrap shrink-0 transition-colors ${
                          showSpotDepthGrid
                            ? 'bg-sky-950/75 border-sky-400/75 text-sky-200'
                            : 'bg-[#141d29] border-[#253345] text-[#8b9bb0]'
                        }`}
                        title="Toggle regular Cut/Fill spot-depth grid annotations (C/F metres) on 2D map"
                      >
                        Spot Grid
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-1.5 font-mono-num">
                    <div className="bg-[#121923] border border-amber-500/35 rounded-[3px] p-1.5">
                      <div className="text-[9px] text-amber-300/90 uppercase">1.0–2.0 m</div>
                      <div className="text-[12px] font-semibold text-amber-200">
                        {(retainingSummary?.band1to2mLengthM ?? 0).toFixed(1)} m
                      </div>
                    </div>
                    <div className="bg-[#181216] border border-red-500/40 rounded-[3px] p-1.5">
                      <div className="text-[9px] text-red-300/90 uppercase">&gt;2.0 m Heavy</div>
                      <div className="text-[12px] font-semibold text-red-300">
                        {(retainingSummary?.gt2mLengthM ?? 0).toFixed(1)} m
                      </div>
                    </div>
                    <div className="bg-[#111822] border border-[#243244] rounded-[3px] p-1.5">
                      <div className="text-[9px] text-[#8b9bb0] uppercase">Max Height</div>
                      <div className="text-[12px] font-semibold text-[#f8fafc]">
                        {(retainingSummary?.maxHeightM ?? 0).toFixed(1)} m
                      </div>
                    </div>
                  </div>

                  {designPads.length > 0 &&
                    designPads.some((p) => p.cutBatterRatio > 0 || p.fillBatterRatio > 0) && (
                      <button
                        id="btn-convert-edges-retaining"
                        type="button"
                        onClick={convertHighEdgesToRetaining}
                        className="w-full h-[24px] rounded-[3px] bg-amber-950/50 hover:bg-amber-950/80 border border-amber-500/50 text-[10px] font-semibold text-amber-200 transition-colors"
                      >
                        Convert Pad Edges to Vertical Retaining Walls (0H)
                      </button>
                    )}

                  <div className="text-[9.5px] text-[#8b9bb0] leading-snug">
                    Amber (&gt;1.0 m) = structural engineer certification band · Crimson (&gt;2.0 m) = heavy engineered wall · Exported to DXF &amp; PDF.
                  </div>
                </div>

                {/* Geotech Subsurface Borehole Strata & Rock Excavation Engine */}
                <div
                  id="card-geotech-strata"
                  className="gis-well rounded-[4px] p-2.5 space-y-2 border-[#312545]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10.5px] font-semibold uppercase tracking-wider text-fuchsia-200">
                      Geotech Rock Strata
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        id="btn-toggle-geotech"
                        type="button"
                        onClick={() => setGeotechConfig({ enabled: !geotechConfig.enabled })}
                        className={`h-[20px] px-2 rounded-[2px] border text-[9.5px] font-semibold transition-colors ${
                          geotechConfig.enabled
                            ? 'bg-fuchsia-950/85 border-fuchsia-400 text-fuchsia-100'
                            : 'bg-[#141d29] border-[#253345] text-[#8b9bb0]'
                        }`}
                      >
                        {geotechConfig.enabled ? 'Active' : 'Enable'}
                      </button>
                    </div>
                  </div>

                  {geotechConfig.enabled && (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-1 text-[9px] font-mono-num">
                        <span className="px-1.5 py-0.5 rounded bg-fuchsia-950/60 border border-fuchsia-500/45 text-fuchsia-200 truncate">
                          {subsurfaceStrata?.honestyLabel ?? 'Parametric Assumption'}
                        </span>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            id="btn-drop-borehole-tool"
                            type="button"
                            onClick={() => setToolMode('add-borehole')}
                            className="px-1.5 py-0.5 rounded bg-[#182233] hover:bg-[#233248] border border-fuchsia-500/50 text-fuchsia-200 font-semibold"
                            title="Click anywhere on map to place a borehole pin"
                          >
                            Map Pin
                          </button>
                          <button
                            id="btn-add-center-borehole"
                            type="button"
                            onClick={() => {
                              const cLng =
                                (demGrid.wgs84Corners[0][0] + demGrid.wgs84Corners[2][0]) * 0.5;
                              const cLat =
                                (demGrid.wgs84Corners[0][1] + demGrid.wgs84Corners[2][1]) * 0.5;
                              addGeotechBoreholeAtLngLat(cLng, cLat);
                            }}
                            className="px-1.5 py-0.5 rounded bg-fuchsia-950/75 hover:bg-fuchsia-900/80 border border-fuchsia-400/70 text-fuchsia-100 font-semibold"
                          >
                            + BH
                          </button>
                        </div>
                      </div>

                      <div className="grid grid-cols-3 gap-1 text-[9.5px]">
                        <label className="flex flex-col gap-0.5">
                          <span className="text-[#8b9bb0]">Topsoil (m)</span>
                          <input
                            type="number"
                            step={0.1}
                            min={0}
                            max={3}
                            value={geotechConfig.topsoilDepthM}
                            onChange={(e) =>
                              setGeotechConfig({ topsoilDepthM: Number(e.target.value) })
                            }
                            className="w-full bg-[#0b1017] border border-[#2a384a] rounded px-1 py-0.5 font-mono-num text-[10px] text-[#e2e8f0]"
                          />
                        </label>
                        <label className="flex flex-col gap-0.5">
                          <span className="text-amber-300/90">Weath. Rock</span>
                          <input
                            id="input-geotech-weathered"
                            type="number"
                            step={0.2}
                            min={0.1}
                            max={15}
                            value={geotechConfig.weatheredRockDepthM}
                            onChange={(e) =>
                              setGeotechConfig({ weatheredRockDepthM: Number(e.target.value) })
                            }
                            className="w-full bg-[#0b1017] border border-[#2a384a] rounded px-1 py-0.5 font-mono-num text-[10px] text-amber-200"
                          />
                        </label>
                        <label className="flex flex-col gap-0.5">
                          <span className="text-rose-300/90">Hard Rock</span>
                          <input
                            id="input-geotech-hard"
                            type="number"
                            step={0.2}
                            min={0.2}
                            max={25}
                            value={geotechConfig.hardRockDepthM}
                            onChange={(e) =>
                              setGeotechConfig({ hardRockDepthM: Number(e.target.value) })
                            }
                            className="w-full bg-[#0b1017] border border-[#2a384a] rounded px-1 py-0.5 font-mono-num text-[10px] text-rose-200"
                          />
                        </label>
                      </div>

                      {geotechConfig.boreholes.length > 0 && (
                        <div className="space-y-1 max-h-[96px] overflow-y-auto gis-scroll">
                          {geotechConfig.boreholes.map((bh) => (
                            <div
                              key={bh.id}
                              className="flex items-center justify-between gap-1 bg-[#121826] border border-fuchsia-500/35 rounded px-1.5 py-1 text-[9.5px] font-mono-num"
                            >
                              <span className="text-fuchsia-200 font-bold">{bh.label}</span>
                              <div className="flex items-center gap-1">
                                <span className="text-[#8b9bb0]">WR</span>
                                <input
                                  type="number"
                                  step={0.2}
                                  min={0.1}
                                  max={15}
                                  value={bh.weatheredRockDepthM}
                                  onChange={(e) =>
                                    updateGeotechBorehole(bh.id, {
                                      weatheredRockDepthM: Number(e.target.value),
                                    })
                                  }
                                  className="w-12 bg-[#0b1017] border border-[#2a384a] rounded px-1 text-center text-[9.5px] text-amber-200 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                                />
                                <span className="text-[#8b9bb0]">HR</span>
                                <input
                                  type="number"
                                  step={0.2}
                                  min={0.2}
                                  max={25}
                                  value={bh.hardRockDepthM}
                                  onChange={(e) =>
                                    updateGeotechBorehole(bh.id, {
                                      hardRockDepthM: Number(e.target.value),
                                    })
                                  }
                                  className="w-12 bg-[#0b1017] border border-[#2a384a] rounded px-1 text-center text-[9.5px] text-rose-200 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                                />
                                <button
                                  type="button"
                                  onClick={() => removeGeotechBorehole(bh.id)}
                                  className="text-[#68788c] hover:text-red-400"
                                  aria-label={`Remove ${bh.label}`}
                                >
                                  <X className="w-3 h-3" />
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}

                      {subsurfaceStrata && (
                        <div className="space-y-1.5 pt-1 border-t border-[#261f38]">
                          <div className="grid grid-cols-2 gap-1 font-mono-num text-[9.5px]">
                            <div className="bg-[#121923] border border-[#243244] rounded px-1.5 py-1">
                              <div className="text-[#8b9bb0]">Topsoil / Soil</div>
                              <div className="text-[#e2e8f0] font-semibold">
                                {fmt(subsurfaceStrata.topsoilCutM3, 0)} /{' '}
                                {fmt(subsurfaceStrata.soilClayCutM3, 0)} m³
                              </div>
                            </div>
                            <div className="bg-[#1b121c] border border-fuchsia-500/40 rounded px-1.5 py-1">
                              <div className="text-fuchsia-200">Weath. / Hard Rock</div>
                              <div className="text-rose-300 font-bold">
                                {fmt(subsurfaceStrata.weatheredRockCutM3, 0)} /{' '}
                                {fmt(subsurfaceStrata.hardRockCutM3, 0)} m³
                              </div>
                            </div>
                          </div>
                          <div className="flex items-center justify-between text-[10px] font-mono-num bg-[#161022] border border-fuchsia-500/45 rounded px-2 py-1">
                            <span className="text-fuchsia-200">Strata Rock Excavation Extra</span>
                            <span className="text-rose-300 font-bold">
                              {formatAudCompact(subsurfaceStrata.rockExtraAud)}
                            </span>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Two-Survey As-Built / Progress & Stockpile Reconciliation */}
                <div
                  id="card-progress-reconciliation"
                  className="gis-well rounded-[4px] p-2.5 space-y-2 border-[#233b42]"
                >
                  <input
                    ref={progressFileInputRef}
                    id="input-progress-survey"
                    type="file"
                    accept=".tif,.tiff,.las,.csv,.txt,.xyz,.dxf"
                    onChange={handleProgressFileChange}
                    className="hidden"
                  />
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10.5px] font-semibold uppercase tracking-wider text-emerald-200">
                      As-Built Progress &amp; Stockpiles
                    </span>
                    {progressReconciliation && (
                      <div className="flex items-center gap-1">
                        <button
                          id="btn-toggle-progress-diff"
                          type="button"
                          onClick={() => setShowProgressDiff(!showProgressDiff)}
                          className={`h-[20px] px-1.5 rounded-[2px] border text-[9px] font-semibold ${
                            showProgressDiff
                              ? 'bg-emerald-950/80 border-emerald-400 text-emerald-100'
                              : 'bg-[#141d29] border-[#253345] text-[#8b9bb0]'
                          }`}
                        >
                          Diff Map
                        </button>
                        <button
                          type="button"
                          onClick={clearProgressReconciliation}
                          className="text-[#68788c] hover:text-red-400 p-0.5"
                          aria-label="Clear progress survey"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    )}
                  </div>

                  {!progressReconciliation ? (
                    <div className="space-y-1.5">
                      <p className="text-[10px] text-[#8b9bb0] leading-snug">
                        Upload a second drone/surveyor surface (<strong>Survey B</strong>) to
                        reconcile Excavated-to-Date m³, Remaining Cut/Fill, % Complete, and
                        Stockpile Tonnes against Baseline A &amp; Design Grade.
                      </p>
                      <button
                        id="btn-upload-progress-survey"
                        type="button"
                        onClick={() => progressFileInputRef.current?.click()}
                        className="w-full h-[26px] rounded-[3px] bg-[#102521] hover:bg-[#15332d] border border-emerald-500/55 text-[10px] font-semibold text-emerald-200 flex items-center justify-center gap-1.5 transition-colors"
                      >
                        <Upload className="w-3 h-3" />
                        Upload Progress Survey B (.LAS/.CSV/.TIF/.DXF)
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[9.5px] font-mono-num">
                        <span className="text-[#cbd5e1] truncate">
                          {progressReconciliation.surveyBName}
                        </span>
                        <span className="text-emerald-300 font-bold shrink-0">
                          {progressReconciliation.earthworksCompletionPct.toFixed(0)}% Complete
                        </span>
                      </div>
                      <div className="h-1.5 w-full rounded-full bg-[#0c131d] overflow-hidden border border-[#223244]">
                        <div
                          className="h-full bg-gradient-to-r from-emerald-500 to-cyan-400"
                          style={{
                            width: `${Math.min(100, Math.max(2, progressReconciliation.earthworksCompletionPct))}%`,
                          }}
                        />
                      </div>

                      <div className="grid grid-cols-2 gap-1 font-mono-num text-[9.5px]">
                        <div className="bg-[#181216] border border-red-500/35 rounded px-1.5 py-1">
                          <div className="text-red-300/85">Excavated / Filled</div>
                          <div className="text-[#f8fafc] font-semibold">
                            {fmt(progressReconciliation.excavatedToDateM3, 0)} /{' '}
                            {fmt(progressReconciliation.filledToDateM3, 0)} m³
                          </div>
                        </div>
                        <div className="bg-[#111924] border border-sky-500/35 rounded px-1.5 py-1">
                          <div className="text-sky-300/85">Rem. Cut / Fill</div>
                          <div className="text-[#f8fafc] font-semibold">
                            {fmt(progressReconciliation.remainingCutToDesignM3, 0)} /{' '}
                            {fmt(progressReconciliation.remainingFillToDesignM3, 0)} m³
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-2 bg-[#1c180c] border border-amber-500/45 rounded px-2 py-1 text-[9.5px] font-mono-num">
                        <div>
                          <div className="text-amber-300 font-bold">
                            Stockpile: {fmt(progressReconciliation.stockpileVolumeM3, 0)} m³ (
                            {fmt(progressReconciliation.stockpileTonnes, 0)} t)
                          </div>
                          <div className="text-[8.5px] text-amber-200/75">
                            Overlap {progressReconciliation.overlapPct.toFixed(0)}% · Max mound{' '}
                            {progressReconciliation.maxStockpileHeightM.toFixed(1)}m
                          </div>
                        </div>
                        <select
                          aria-label="Stockpile bulk density"
                          value={progressReconciliation.bulkDensityTPerM3}
                          onChange={(e) => setProgressBulkDensity(Number(e.target.value))}
                          className="bg-[#0b1017] border border-amber-500/50 rounded px-1 py-0.5 text-[9px] text-amber-200"
                        >
                          <option value={1.45}>1.45 t/m³</option>
                          <option value={1.65}>1.65 t/m³</option>
                          <option value={1.85}>1.85 t/m³</option>
                          <option value={2.1}>2.10 t/m³</option>
                        </select>
                      </div>
                    </div>
                  )}
                </div>

                {/* Scenario A vs Live (B) Side-by-Side Comparison */}
                {pinnedScenario && costEstimate && (
                  <div
                    id="card-scenario-compare"
                    className="bg-[#111c29] border border-[#284b6b] rounded-[4px] p-2.5 space-y-1.5"
                  >
                    <div className="flex items-center justify-between text-[10.5px]">
                      <span className="font-semibold text-[#7dd3fc]">
                        Scenario Compare: A vs Live
                      </span>
                      <button
                        type="button"
                        onClick={clearPinnedScenario}
                        className="text-[#68788c] hover:text-white"
                        aria-label="Clear pinned scenario"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="text-[10px] text-[#94a3b8]">
                      A: <span className="text-[#e2e8f0]">{pinnedScenario.label}</span>
                    </div>

                    {(() => {
                      const costDiff =
                        costEstimate.totalSiteworksAud - pinnedScenario.totalSiteworksAud;
                      const netDiffM3 = cutFillStats.netSpoilM3 - pinnedScenario.netSpoilM3;
                      const cutDiffPct =
                        pinnedScenario.totalCutM3 > 0
                          ? ((cutFillStats.totalCutM3 - pinnedScenario.totalCutM3) /
                              pinnedScenario.totalCutM3) *
                            100
                          : 0;
                      const isSaving = costDiff <= 0;
                      return (
                        <div className="grid grid-cols-3 gap-1 font-mono-num text-[10.5px]">
                          <div className="bg-[#0d1520] border border-[#1f3448] rounded-[2px] p-1.5">
                            <div className="text-[9px] text-[#68788c]">Siteworks Δ</div>
                            <div
                              className={`font-bold ${isSaving ? 'text-emerald-400' : 'text-red-400'}`}
                            >
                              {costDiff > 0 ? '+' : ''}
                              {formatAudCompact(costDiff)}
                            </div>
                          </div>
                          <div className="bg-[#0d1520] border border-[#1f3448] rounded-[2px] p-1.5">
                            <div className="text-[9px] text-[#68788c]">Net Spoil Δ</div>
                            <div className="font-bold text-amber-300">
                              {netDiffM3 > 0 ? '+' : ''}
                              {fmt(netDiffM3, 0)} m³
                            </div>
                          </div>
                          <div className="bg-[#0d1520] border border-[#1f3448] rounded-[2px] p-1.5">
                            <div className="text-[9px] text-[#68788c]">Cut Vol Δ</div>
                            <div
                              className={`font-bold ${cutDiffPct <= 0 ? 'text-emerald-400' : 'text-red-400'}`}
                            >
                              {cutDiffPct > 0 ? '+' : ''}
                              {cutDiffPct.toFixed(0)}%
                            </div>
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                )}

                {/* Live Civil Volumes Card */}
                <div id="card-civil-summary" className="gis-well rounded-[4px] p-2.5 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[10.5px] font-semibold uppercase tracking-wider text-[#8b9bb0]">
                      Earthworks Volumes
                    </span>
                    <span className="font-mono-num text-[10px] text-[#68788c]">
                      Ratio {cutFillStats.actualRatio.toFixed(2)}:1
                    </span>
                  </div>

                  <div className="bg-[#151d28] border border-[#232f40] rounded-[3px] px-2.5 py-1.5 flex items-baseline justify-between">
                    <span className="text-[11px] text-[#94a3b8]">Gross / ≤15% Grade</span>
                    <div className="text-right font-mono-num">
                      <span className="text-[12.5px] font-semibold text-[#f8fafc]">
                        {fmt(cutFillStats.siteAreaHa, 2)} ha
                      </span>
                      {costEstimate && (
                        <span className="text-[10px] text-emerald-400 ml-1.5">
                          ({costEstimate.usableHa.toFixed(2)} ha)
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5">
                    <div className="bg-[#1c1317] border border-red-900/50 rounded-[3px] p-2">
                      <div className="flex items-center justify-between text-[10px] text-red-300/90 font-semibold uppercase">
                        <span>Total Cut</span>
                        <ArrowUpFromLine className="w-3 h-3" />
                      </div>
                      <div className="font-mono-num text-[13.5px] font-bold text-red-400 mt-0.5">
                        {fmt(cutFillStats.totalCutM3, 0)}{' '}
                        <span className="text-[10px] font-normal">m³</span>
                      </div>
                      <div className="font-mono-num text-[10px] text-[#94a3b8] mt-0.5">
                        Max {cutFillStats.maxCutDepthM.toFixed(2)} m
                      </div>
                    </div>

                    <div className="bg-[#121a29] border border-blue-900/50 rounded-[3px] p-2">
                      <div className="flex items-center justify-between text-[10px] text-blue-300/90 font-semibold uppercase">
                        <span>Total Fill</span>
                        <ArrowDownToLine className="w-3 h-3" />
                      </div>
                      <div className="font-mono-num text-[13.5px] font-bold text-blue-400 mt-0.5">
                        {fmt(cutFillStats.totalFillM3, 0)}{' '}
                        <span className="text-[10px] font-normal">m³</span>
                      </div>
                      <div className="font-mono-num text-[10px] text-[#94a3b8] mt-0.5">
                        Max {cutFillStats.maxFillDepthM.toFixed(2)} m
                      </div>
                    </div>
                  </div>

                  <div className="bg-[#151d28] border border-[#243142] rounded-[3px] p-2 space-y-1 text-[11px]">
                    <div className="flex items-center justify-between">
                      <span className="text-[#94a3b8]">
                        {cutFillStats.netSpoilM3 >= 0 ? 'Net Spoil Export' : 'Net Fill Import'}
                      </span>
                      <span className="font-mono-num font-semibold text-amber-300">
                        {cutFillStats.netSpoilM3 >= 0 ? '+' : ''}
                        {fmt(cutFillStats.netSpoilM3, 0)} m³
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-[#94a3b8]">Est. Truck &amp; Dog (~20 m³)</span>
                      <span className="font-mono-num text-[#e6edf3] font-semibold">
                        ~{fmt(cutFillStats.truckLoadsNet, 0)} loads
                      </span>
                    </div>
                    <div className="flex items-center justify-between pt-1 border-t border-[#222d3c]">
                      <span className="text-[#94a3b8]">Avg Existing / Design Grade</span>
                      <span className="font-mono-num text-[#cbd5e1]">
                        {cutFillStats.avgExistingSlopePct.toFixed(1)}% →{' '}
                        {cutFillStats.designGradePct.toFixed(1)}%
                      </span>
                    </div>
                  </div>
                </div>

                {/* Australian Civil Earthworks Cost Engine (AUD) */}
                {costEstimate && (
                  <div id="card-civil-cost" className="gis-well rounded-[4px] p-2.5 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[10.5px] font-semibold uppercase tracking-wider text-[#8b9bb0] flex items-center gap-1">
                        <DollarSign className="w-3 h-3 text-emerald-400" />
                        Est. Earthworks Cost (AUD)
                      </span>
                      <button
                        id="btn-toggle-rates"
                        type="button"
                        onClick={() => setRatesExpanded((v) => !v)}
                        className="text-[10px] text-[#38bdf8] hover:text-[#7dd3fc] flex items-center gap-0.5"
                      >
                        Edit Rates
                        {ratesExpanded ? (
                          <ChevronUp className="w-3 h-3" />
                        ) : (
                          <ChevronDown className="w-3 h-3" />
                        )}
                      </button>
                    </div>

                    {/* Headline Cost KPI Row */}
                    <div className="grid grid-cols-2 gap-1.5 font-mono-num">
                      <div className="bg-[#10211c] border border-emerald-800/50 rounded-[3px] p-2">
                        <div className="text-[9px] text-emerald-300/80 uppercase">
                          Total Bulk Earthworks
                        </div>
                        <div className="text-[14px] font-bold text-emerald-300">
                          {formatAudCompact(costEstimate.totalSiteworksAud)}
                        </div>
                      </div>
                      <div className="bg-[#151d28] border border-[#243142] rounded-[3px] p-2">
                        <div className="text-[9px] text-[#68788c] uppercase">Cost Per Hectare</div>
                        <div className="text-[14px] font-bold text-[#f8fafc]">
                          {formatAudCompact(costEstimate.costPerHaAud)}
                        </div>
                      </div>
                    </div>

                    {/* Itemized AU Civil Cost Lines */}
                    <div className="space-y-1 text-[10.5px]">
                      <div className="flex justify-between">
                        <span className="text-[#94a3b8]">
                          Bulk Cut-to-Fill (${costRates.bulkCutToFillAudPerM3}/m³)
                        </span>
                        <span className="font-mono-num text-[#e2e8f0]">
                          {formatAudCompact(costEstimate.bulkEarthworksAud)}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-[#94a3b8]">
                          {cutFillStats.netSpoilM3 >= 0
                            ? 'Spoil Export & Tip'
                            : 'Engineered Fill Import'}
                        </span>
                        <span className="font-mono-num text-[#e2e8f0]">
                          {formatAudCompact(costEstimate.netSpoilAud)}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-[#94a3b8]">
                          Rock Breakout Allowance ({costRates.rockAllowancePct}%)
                        </span>
                        <span className="font-mono-num text-[#e2e8f0]">
                          {formatAudCompact(costEstimate.rockContingencyAud)}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-[#94a3b8]">
                          Retaining Walls ({fmt(costEstimate.retainingWallLengthEstM, 0)} lm)
                        </span>
                        <span className="font-mono-num text-amber-300">
                          {formatAudCompact(costEstimate.retainingWallAud)}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-[#94a3b8]">Topsoil Strip &amp; Respread</span>
                        <span className="font-mono-num text-[#e2e8f0]">
                          {formatAudCompact(costEstimate.topsoilStripAud)}
                        </span>
                      </div>
                    </div>

                    {/* Collapsible Editable AU Civil Unit Rates */}
                    {ratesExpanded && (
                      <div className="pt-2 border-t border-[#222d3c] grid grid-cols-2 gap-1.5 text-[10px]">
                        {(
                          [
                            { key: 'bulkCutToFillAudPerM3', label: 'Cut-Fill $/m³', step: 1 },
                            { key: 'spoilExportAudPerM3', label: 'Export $/m³', step: 2 },
                            { key: 'fillImportAudPerM3', label: 'Import $/m³', step: 2 },
                            { key: 'rockAllowancePct', label: 'Rock Allow. %', step: 5 },
                            { key: 'retainingWallAudPerM2', label: 'Retaining $/m²', step: 25 },
                            { key: 'topsoilStripAudPerM2', label: 'Topsoil $/m²', step: 0.2 },
                          ] as const
                        ).map((field) => (
                          <label
                            key={field.key}
                            className="flex flex-col gap-0.5 bg-[#151d28] border border-[#243142] rounded-[2px] p-1.5"
                          >
                            <span className="text-[#8b9bb0]">{field.label}</span>
                            <input
                              id={`input-rate-${field.key}`}
                              type="number"
                              step={field.step}
                              min={0}
                              value={costRates[field.key]}
                              onChange={(e) =>
                                setCostRates({
                                  [field.key]: Number(e.target.value),
                                })
                              }
                              className="bg-[#0b1017] border border-[#2a384a] rounded-[2px] px-1.5 py-0.5 font-mono-num text-[11px] text-[#f8fafc] outline-none focus:border-[#38bdf8]"
                            />
                          </label>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Engineering Deliverables & CAD Exports */}
                <div className="space-y-1.5">
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      id="btn-export-pdf"
                      type="button"
                      onClick={handleExportPdf}
                      className="h-[30px] rounded-[4px] bg-[#0f2940] hover:bg-[#143757] border border-[#246394] text-[10.5px] font-semibold text-[#bae6fd] flex items-center justify-center gap-1 transition-colors"
                    >
                      <FileText className="w-3.5 h-3.5 text-[#38bdf8]" />
                      Site Report .PDF
                    </button>
                    <button
                      id="btn-export-csv"
                      type="button"
                      onClick={handleExportCsv}
                      className="h-[30px] rounded-[4px] bg-[#16202c] hover:bg-[#1e2c3d] border border-[#2a394d] text-[10.5px] font-medium text-[#e2e8f0] flex items-center justify-center gap-1 transition-colors"
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-400" />
                      Metric XYZ .CSV
                    </button>
                    <button
                      id="btn-export-dxf"
                      type="button"
                      onClick={handleExportDxf}
                      className="h-[30px] rounded-[4px] bg-[#16202c] hover:bg-[#1e2c3d] border border-[#2a394d] text-[10.5px] font-medium text-[#e2e8f0] flex items-center justify-center gap-1 transition-colors"
                      title="Export 3D contours, site boundary, graded pads, D8 channels & design TIN for AutoCAD / Civil 3D / 12d Model"
                    >
                      <FileCode2 className="w-3.5 h-3.5 text-amber-400" />
                      3D CAD .DXF
                    </button>
                    <button
                      id="btn-export-landxml"
                      type="button"
                      onClick={handleExportLandXml}
                      className="h-[30px] rounded-[4px] bg-[#16202c] hover:bg-[#1e2c3d] border border-[#2a394d] text-[10.5px] font-medium text-[#e2e8f0] flex items-center justify-center gap-1 transition-colors"
                      title="Export LandXML 1.2 with dual Existing DTM and Proposed Design TIN surfaces for 12d Model & Civil 3D"
                    >
                      <FileCode2 className="w-3.5 h-3.5 text-cyan-400" />
                      12d .LandXML
                    </button>
                  </div>

                  {/* Bidirectional GIS Raster & Sparse Terrain Patch Interchange */}
                  <div className="grid grid-cols-5 gap-1">
                    <button
                      id="btn-export-geotiff-proposed"
                      type="button"
                      onClick={() => handleExportGeoTiff('proposed')}
                      className="h-[24px] rounded-[3px] bg-[#111c28] hover:bg-[#1a2b3d] border border-[#24394f] text-[9.5px] font-mono-num font-semibold text-sky-200 transition-colors"
                      title="Export projected MGA2020 Float32 GeoTIFF of Proposed Design Grade for QGIS / Civil 3D / HEC-RAS"
                    >
                      Grade .TIF
                    </button>
                    <button
                      id="btn-export-geotiff-cutfill"
                      type="button"
                      onClick={() => handleExportGeoTiff('cutfill')}
                      className="h-[24px] rounded-[3px] bg-[#111c28] hover:bg-[#1a2b3d] border border-[#24394f] text-[9.5px] font-mono-num font-semibold text-rose-200 transition-colors"
                      title="Export projected MGA2020 Float32 GeoTIFF of Cut/Fill Depth Delta (+Cut / -Fill)"
                    >
                      C/F .TIF
                    </button>
                    <button
                      id="btn-export-ascii"
                      type="button"
                      onClick={handleExportAscii}
                      className="h-[24px] rounded-[3px] bg-[#111c28] hover:bg-[#1a2b3d] border border-[#24394f] text-[9.5px] font-mono-num font-semibold text-emerald-200 transition-colors"
                      title="Export ESRI ASCII Grid (.asc) for TUFLOW / HEC-RAS / QGIS"
                    >
                      .ASC Grid
                    </button>
                    <button
                      id="btn-export-xyz"
                      type="button"
                      onClick={handleExportMetricXyz}
                      className="h-[24px] rounded-[3px] bg-[#111c28] hover:bg-[#1a2b3d] border border-[#24394f] text-[9.5px] font-mono-num font-semibold text-amber-200 transition-colors"
                      title="Export Metric MGA2020 Easting Northing RL (.xyz)"
                    >
                      .XYZ
                    </button>
                    <button
                      id="btn-export-patch-json"
                      type="button"
                      onClick={handleExportPatchJson}
                      className="h-[24px] rounded-[3px] bg-[#111c28] hover:bg-[#1a2b3d] border border-[#24394f] text-[9.5px] font-mono-num font-semibold text-violet-200 transition-colors"
                      title="Export compact Int16 sparse grading delta patch (.cutsheet.json) for sharing & reloading"
                    >
                      .Patch
                    </button>
                  </div>

                  <button
                    id="btn-send-feasibility"
                    type="button"
                    disabled={isEmbeddedOS && (isPatchInFlight || isCurrentPreviewSynced)}
                    onClick={() => void onSendToFeasibility()}
                    className={`w-full h-[28px] rounded-[4px] text-[11px] font-medium flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50 ${
                      isEmbeddedOS
                        ? 'bg-[#0284c7] hover:bg-[#0369a1] text-white font-semibold'
                        : 'bg-[#141d29] hover:bg-[#1c2838] border border-[#253345] text-[#94a3b8] hover:text-[#e2e8f0]'
                    }`}
                  >
                    <Send className="w-3 h-3" />
                    {isEmbeddedOS
                      ? isPatchInFlight
                        ? 'Sending to Lab project...'
                        : syncPreview?.mode === 'site-only-unlock'
                          ? 'Confirm & Set Site Location'
                          : isCurrentPreviewSynced
                            ? 'Sent to Lab project'
                            : 'Send to Lab project'
                      : 'Copy Engineering Summary JSON'}
                  </button>

                  {/* Cut/Fill Legend */}
                  <div className="flex items-center justify-between text-[10px] text-[#8b9bb0] px-0.5 pt-0.5">
                    <span className="flex items-center gap-1">
                      <span className="w-2.5 h-2 rounded-[1px] bg-red-500" /> Cut (Excavate)
                    </span>
                    <span className="flex items-center gap-1">
                      <span className="w-2.5 h-2 rounded-[1px] bg-slate-500" /> On-Grade
                    </span>
                    <span className="flex items-center gap-1">
                      <span className="w-2.5 h-2 rounded-[1px] bg-blue-500" /> Fill (Import)
                    </span>
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </aside>
  );
}
