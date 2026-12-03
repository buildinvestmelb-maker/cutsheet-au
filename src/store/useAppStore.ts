import { create } from 'zustand';
import { AU_SHOWCASE_SITES } from '../data/auShowcases';
import { fetchPublicAuLidarForPolygon } from '../engine/auLidarClient';
import { computeCivilCostEstimate, DEFAULT_CIVIL_COST_RATES } from '../engine/costEngine';
import { computeWgs84PolygonAreaM2, validateSimplePolygonWgs84, wgs84ToMetric } from '../engine/crs';
import { loadGem15ForPolygon, loadLocalGeoTiff, remaskExistingGrid } from '../engine/gem15Loader';
import {
  computeSubsurfaceStrata,
  createGeotechBorehole,
  DEFAULT_GEOTECH_CONFIG,
} from '../engine/geotechStrata';
import { applyGradingPatch } from '../engine/rasterInterchange';
import { analyzeStructuralRetainingWalls, buildCutFillSpotDepthGrid } from '../engine/retainingAnalysis';
import { loadSandboxPlanFile, transformPlanCorners } from '../engine/sandboxPlanParser';
import { deleteSavedSite, loadSavedSites, upsertSavedSite } from '../engine/savedSites';
import {
  buildShareableSiteUrl,
  clearSiteSession,
  loadSiteSession,
  parseSharedSiteFromHash,
  saveSiteSession,
} from '../engine/shareLink';
import { computeSiteAmalgamation } from '../engine/siteAmalgamation';
import { findOptimalPadCandidate, generateSiteAwarenessReport } from '../engine/siteAwareness';
import {
  analyzeExternalCatchmentInflows,
  computePadWinterSunHours,
  optimizeMultiPadLayout,
  runFullPhysicalStressTest,
} from '../engine/siteOptimizer';
import {
  detectAustralianState,
  detectStateForPolygon,
  fetchStateParcelAtPoint,
} from '../engine/stateOverlayRegistry';
import { reconcileProgressSurvey } from '../engine/surveyReconciliation';
import { parseSurveySurfaceFile } from '../engine/surveySurfaceParser';
import { computeCrossSectionProfile } from '../engine/terrainMath';
import { rgbaToDataUrl, terrainWorker } from '../engine/workerClient';
import type {
  AmalgamatedLot,
  AustralianStateCode,
  BasemapMode,
  CivilCostEstimate,
  CivilCostRates,
  ContourInterval,
  CutFillParams,
  CutFillStats,
  CutSheetTerrainPatch,
  DemGridData,
  DesignPad,
  EarthworksScenario,
  ExternalCatchmentSummary,
  FieldGpsFix,
  GeotechBorehole,
  GeotechConfig,
  GradingSculptFeature,
  HillshadeParams,
  HoverSample,
  HydrologyResult,
  InspectorTab,
  LensMode,
  PadSolarAudit,
  ParetoPadOption,
  ProfileData,
  ProfilePoint,
  ProgressReconciliationResult,
  SandboxPlanOverlay,
  SavedSiteRecord,
  SiteAmalgamationSummary,
  SiteAwarenessReport,
  SitePolygon,
  SiteStressTestReport,
  SlopeBreakdown,
  StructuralRetainingSummary,
  SubsurfaceStrataSummary,
  ToolMode,
} from '../types/terrain';

export interface UndoSnapshot {
  cutFillParams: CutFillParams;
  designPads: DesignPad[];
  gradingFeatures: GradingSculptFeature[];
  selectedPadId: string | null;
  costRates: CivilCostRates;
  label: string;
}

export interface FlyToTarget {
  center?: [number, number];
  zoom?: number;
  bounds?: [[number, number], [number, number]];
  nonce: number;
}

export interface ToastMessage {
  text: string;
  tone: 'info' | 'success' | 'error';
  nonce: number;
}

export interface OsSiteMeta {
  projectId?: string;
  name?: string;
  state?: string;
  address?: string | null;
  lga?: string | null;
  coordinates?: { lat: number; lng: number } | null;
  lotPlan?: string | null;
  grossAreaSqm?: number | null;
  netAreaSqm?: number | null;
  bal?: string | null;
  revision?: number | null;
  hasFallbackCoordinates?: boolean;
  bridgeStatus?: 'loading' | 'ready' | 'timeout' | 'standalone' | 'error';
}

export interface LastSearchHint {
  address: string;
  lga: string | null;
  stateCode: AustralianStateCode | null;
  lat: number;
  lng: number;
}

interface AppState {
  // UI & Navigation
  toolMode: ToolMode;
  basemapMode: BasemapMode;
  inspectorOpen: boolean;
  inspectorTab: InspectorTab;
  copilotOpen: boolean;
  savedSitesOpen: boolean;
  modal3DOpen: boolean;
  modal3DInitialMode: 'default' | 'storm' | 'pad' | 'slice';
  last3DSnapshotUrl: string | null;
  map3DEnabled: boolean;
  map3DExaggeration: number;
  map3DShowDesignPlane: boolean;
  map3DShowFlowParticles: boolean;
  demRevision: number;
  isEmbeddedOS: boolean;
  osSiteMeta: OsSiteMeta | null;
  lastSearchHint: LastSearchHint | null;
  flyTo: FlyToTarget | null;
  toast: ToastMessage | null;

  // Loading & status
  isAnalysing: boolean;
  isSnappingParcel: boolean;
  statusMessage: string | null;
  errorMessage: string | null;

  // Site Geometry & Profile
  sitePolygon: SitePolygon | null;
  draftVertices: [number, number][];
  profileLine: [[number, number], [number, number]] | null;
  profileDraftStart: [number, number] | null;
  profileData: ProfileData | null;
  profileHoverPoint: ProfilePoint | null;
  profileBlockerLngLat: [number, number] | null;

  // Cursor Readout
  cursorLngLat: [number, number] | null;
  hoverSample: HoverSample | null;

  // Loaded DEM & Computed Foundational Site Analysis Layers
  demGrid: DemGridData | null;
  autoStreamPublicLidar: boolean;
  preferredSurveyMgaEpsg: number;
  slopePct: Float32Array | null;
  slopeBreakdown: SlopeBreakdown | null;
  hydrology: HydrologyResult | null;
  contoursGeoJson: GeoJSON.FeatureCollection<GeoJSON.LineString> | null;
  proposedGrid: Float32Array | null;
  cutFillGrid: Float32Array | null;
  cutFillStats: CutFillStats | null;
  retainingSummary: StructuralRetainingSummary | null;
  spotDepthGridGeoJson: GeoJSON.FeatureCollection<GeoJSON.Point> | null;
  suitabilityGrid: Float32Array | null;
  siteAwareness: SiteAwarenessReport | null;
  lensImageUrl: string | null;

  // Multi-Pad Earthworks Designer, Hydraulic Grading Features, Geotech Strata & Progress Reconciliation
  designPads: DesignPad[];
  gradingFeatures: GradingSculptFeature[];
  selectedPadId: string | null;
  costRates: CivilCostRates;
  costEstimate: CivilCostEstimate | null;
  geotechConfig: GeotechConfig;
  subsurfaceStrata: SubsurfaceStrataSummary | null;
  progressReconciliation: ProgressReconciliationResult | null;
  showProgressDiff: boolean;
  externalCatchment: ExternalCatchmentSummary | null;
  padSolarAudits: PadSolarAudit[];
  paretoOptions: ParetoPadOption[];
  stressTestReport: SiteStressTestReport | null;
  fieldStakeoutActive: boolean;
  fieldGpsFix: FieldGpsFix | null;
  fieldSimulateWalk: boolean;
  pinnedScenario: EarthworksScenario | null;
  undoStack: UndoSnapshot[];
  redoStack: UndoSnapshot[];
  savedSites: SavedSiteRecord[];

  // Cadastral Boundaries, Site Amalgamation & Plan/CAD Overlay (Pure Site Geometry)
  showCadastreLines: boolean;
  showRetainingWalls: boolean;
  showSpotDepthGrid: boolean;
  amalgamationLots: AmalgamatedLot[];
  amalgamationSummary: SiteAmalgamationSummary | null;
  sandboxPlan: SandboxPlanOverlay | null;

  // Lens & Engine Controls
  lensMode: LensMode;
  lensOpacity: number;
  hillshadeParams: HillshadeParams;
  showContours: boolean;
  contourInterval: ContourInterval;
  showStreamlines: boolean;
  showBasins: boolean;
  flowThresholdCells: number;
  cutFillParams: CutFillParams;

  // Actions
  setToolMode: (mode: ToolMode) => void;
  setBasemapMode: (mode: BasemapMode) => void;
  setInspectorOpen: (open: boolean) => void;
  setInspectorTab: (tab: InspectorTab) => void;
  setCopilotOpen: (open: boolean) => void;
  setSavedSitesOpen: (open: boolean) => void;
  setModal3DOpen: (open: boolean, initialMode?: 'default' | 'storm' | 'pad' | 'slice') => void;
  setLast3DSnapshotUrl: (url: string | null) => void;
  setMap3DEnabled: (enabled: boolean) => void;
  setMap3DExaggeration: (exag: number) => void;
  setMap3DShowDesignPlane: (show: boolean) => void;
  setMap3DShowFlowParticles: (show: boolean) => void;
  setShowCadastreLines: (show: boolean) => void;
  setShowRetainingWalls: (show: boolean) => void;
  setShowSpotDepthGrid: (show: boolean) => void;
  setAutoStreamPublicLidar: (enabled: boolean) => void;
  setPreferredSurveyMgaEpsg: (epsg: number) => void;
  setIsEmbeddedOS: (embedded: boolean) => void;
  setOsSiteMeta: (meta: OsSiteMeta | null) => void;
  setLastSearchHint: (hint: LastSearchHint | null) => void;
  requestFlyTo: (target: Omit<FlyToTarget, 'nonce'>) => void;
  showToast: (text: string, tone?: 'info' | 'success' | 'error') => void;
  clearError: () => void;

  setSitePolygon: (poly: SitePolygon | null) => void;
  setDraftVertices: (verts: [number, number][]) => void;
  setCursorState: (lngLat: [number, number] | null, sample: HoverSample | null) => void;
  setProfileDraftStart: (pt: [number, number] | null) => void;
  setProfileLine: (line: [[number, number], [number, number]] | null) => void;
  setProfileHoverPoint: (pt: ProfilePoint | null) => void;
  setProfileBlockerLngLat: (pt: [number, number] | null) => void;

  clearSite: () => void;
  analyseSite: (overridePolygon?: SitePolygon) => Promise<void>;
  loadShowcaseSite: (showcaseId: string, open3D?: boolean) => Promise<void>;
  snapParcelAtPoint: (lng: number, lat: number) => Promise<void>;
  loadLocalGeoTiffFile: (file: File) => Promise<void>;
  loadLocalSurveyFile: (file: File) => Promise<void>;
  importGradingPatchFile: (file: File) => Promise<void>;

  // Multi-Pad Earthworks Modeling, Hydraulic Grading Features & Pareto Optimizer Actions
  addDesignPadAtUv: (u?: number, v?: number) => void;
  autoPlaceOptimalPad: (requestedWidthM?: number, requestedDepthM?: number) => DesignPad | null;
  updateDesignPad: (padId: string, patch: Partial<DesignPad>) => void;
  balancePadElevation: (padId: string) => void;
  convertHighEdgesToRetaining: () => void;
  removeDesignPad: (padId: string) => void;
  clearDesignPads: () => void;
  setSelectedPadId: (padId: string | null) => void;
  commitGradingFeatures: (features: GradingSculptFeature[]) => void;
  clearGradingFeatures: () => void;
  setGeotechConfig: (patch: Partial<GeotechConfig>) => void;
  addGeotechBoreholeAtLngLat: (lng: number, lat: number) => void;
  updateGeotechBorehole: (id: string, patch: Partial<GeotechBorehole>) => void;
  removeGeotechBorehole: (id: string) => void;
  clearGeotechBoreholes: () => void;
  loadProgressSurveyFile: (file: File) => Promise<void>;
  setProgressBulkDensity: (density: number) => void;
  setShowProgressDiff: (show: boolean) => void;
  clearProgressReconciliation: () => void;
  runMultiPadOptimizer: (padSpecs?: { name: string; widthM: number; depthM: number }[]) => ParetoPadOption[];
  applyParetoOption: (optionId: string) => void;
  runSiteStressTest: () => SiteStressTestReport | null;
  setFieldStakeoutActive: (active: boolean) => void;
  setFieldGpsFix: (fix: FieldGpsFix | null) => void;
  setFieldSimulateWalk: (sim: boolean) => void;
  undo: () => void;
  redo: () => void;

  // Saved Sites & Side-by-Side Scenario Portfolio
  saveCurrentSite: (customName?: string) => SavedSiteRecord | null;
  loadSavedSiteById: (id: string) => Promise<void>;
  deleteSavedSiteById: (id: string) => void;

  // Site Amalgamation & Plan Overlay Actions
  toggleAmalgamateParcelAtPoint: (lng: number, lat: number) => Promise<void>;
  startAmalgamationFromCurrentSite: () => void;
  removeAmalgamationLot: (lotId: string) => void;
  applyAmalgamatedSite: () => Promise<void>;
  clearAmalgamation: () => void;

  uploadSandboxPlanFile: (file: File) => Promise<void>;
  updateSandboxPlan: (patch: Partial<SandboxPlanOverlay>) => void;
  setSandboxPlanCorner: (cornerIdx: 0 | 1 | 2 | 3, lngLat: [number, number]) => void;
  clearSandboxPlan: () => void;

  setLensMode: (mode: LensMode) => void;
  setLensOpacity: (opacity: number) => void;
  setHillshadeParams: (patch: Partial<HillshadeParams>) => void;
  setShowContours: (show: boolean) => void;
  setContourInterval: (interval: ContourInterval) => void;
  setShowStreamlines: (show: boolean) => void;
  setShowBasins: (show: boolean) => void;
  setFlowThresholdCells: (cells: number) => void;
  setCutFillParams: (patch: Partial<CutFillParams>) => void;
  setCostRates: (patch: Partial<CivilCostRates>) => void;
  pinCurrentScenario: () => void;
  clearPinnedScenario: () => void;
  copyShareLink: () => Promise<void>;
  restoreFromShareHash: () => void;
}

let lensSeq = 0;
let contourSeq = 0;
let streamSeq = 0;
let cutFillSeq = 0;
let analyseSeq = 0;
let lastAddPadMs = 0;
let lastUndoPushMs = 0;
let lastUndoLabel = '';
let lidarAbortCtrl: AbortController | null = null;
const MAX_UNDO_DEPTH = 25;

function computeBounds(ring: [number, number][]): [[number, number], [number, number]] {
  let minLng = Infinity;
  let maxLng = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const [lng, lat] of ring) {
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  return [
    [minLng, minLat],
    [maxLng, maxLat],
  ];
}

function clampNum(v: number | undefined, min: number, max: number, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.max(min, Math.min(max, v));
}

function sampleDtmAtUv(grid: DemGridData, u: number, v: number): { easting: number; northing: number; z: number } {
  const cu = Math.max(0.02, Math.min(0.98, u));
  const cv = Math.max(0.02, Math.min(0.98, v));
  const col = Math.max(0, Math.min(grid.width - 1, Math.round(cu * (grid.width - 1))));
  const row = Math.max(0, Math.min(grid.height - 1, Math.round((1 - cv) * (grid.height - 1))));
  const easting = grid.originX + (col + 0.5) * grid.cellSizeX;
  const northing = grid.originY - (row + 0.5) * grid.cellSizeY;
  const rawZ = grid.dtm[row * grid.width + col];
  const z = Number.isFinite(rawZ) ? rawZ : (grid.minDtm + grid.maxDtm) * 0.5;
  return { easting, northing, z };
}

function computeSiteCentroidUv(grid: DemGridData): [number, number] {
  let sumC = 0;
  let sumR = 0;
  let cnt = 0;
  for (let r = 0; r < grid.height; r++) {
    for (let c = 0; c < grid.width; c++) {
      if (grid.siteMask[r * grid.width + c] === 1) {
        sumC += c;
        sumR += r;
        cnt++;
      }
    }
  }
  if (cnt === 0) return [0.5, 0.5];
  const u = sumC / cnt / Math.max(1, grid.width - 1);
  const v = 1 - sumR / cnt / Math.max(1, grid.height - 1);
  return [u, v];
}

function recomputeCostEstimate(options: {
  slopeBreakdown: SlopeBreakdown | null;
  hydrology: HydrologyResult | null;
  cutFillStats: CutFillStats | null;
  costRates: CivilCostRates;
  subsurfaceStrata?: SubsurfaceStrataSummary | null;
}): CivilCostEstimate | null {
  if (!options.cutFillStats || !options.slopeBreakdown) return null;
  return computeCivilCostEstimate({
    cutFillStats: options.cutFillStats,
    slopeBreakdown: options.slopeBreakdown,
    hydrology: options.hydrology,
    rates: options.costRates,
    subsurfaceStrata: options.subsurfaceStrata,
  });
}

function syncSessionSnapshot(get: () => AppState): void {
  const { sitePolygon, demGrid, cutFillParams, costRates, designPads } = get();
  if (!sitePolygon || !demGrid) return;
  saveSiteSession({ sitePolygon, cutFillParams, costRates, designPads });
}

function makeUndoSnapshot(state: AppState, label: string): UndoSnapshot {
  return {
    cutFillParams: { ...state.cutFillParams },
    designPads: state.designPads.map((p) => ({
      ...p,
      edgeBatters: p.edgeBatters ? { ...p.edgeBatters } : undefined,
    })),
    gradingFeatures: state.gradingFeatures.map((f) => ({ ...f })),
    selectedPadId: state.selectedPadId,
    costRates: { ...state.costRates },
    label,
  };
}

function pushUndoSnapshot(
  get: () => AppState,
  set: (partial: Partial<AppState>) => void,
  label: string,
  coalesce = false,
): void {
  const cur = get();
  if (!cur.demGrid) return;
  const now = performance.now();
  if (coalesce && label === lastUndoLabel && now - lastUndoPushMs < 500) {
    lastUndoPushMs = now;
    return;
  }
  lastUndoPushMs = now;
  lastUndoLabel = label;
  const snap = makeUndoSnapshot(cur, label);
  const nextStack = [...cur.undoStack, snap].slice(-MAX_UNDO_DEPTH);
  set({ undoStack: nextStack, redoStack: [] });
}

function runWorkerCutFillSync(
  get: () => AppState,
  set: (partial: Partial<AppState>) => void,
  nextParams: CutFillParams,
  nextPads: DesignPad[],
  overrideFeatures?: GradingSculptFeature[],
): void {
  syncSessionSnapshot(get);
  const { demGrid, lensMode, hillshadeParams, gradingFeatures } = get();
  if (!demGrid) return;
  const activeFeatures = overrideFeatures ?? gradingFeatures;
  const seq = ++cutFillSeq;
  void terrainWorker
    .updateCutFill(nextParams, lensMode, hillshadeParams, nextPads, activeFeatures)
    .then((res) => {
      if (seq !== cutFillSeq) return;
      const latest = get();
      const activeGrid = latest.demGrid;

      const subsurfaceStrata =
        activeGrid && latest.geotechConfig.enabled
          ? computeSubsurfaceStrata(activeGrid, res.cutFillGrid, latest.geotechConfig)
          : null;

      const costEstimate = recomputeCostEstimate({
        slopeBreakdown: latest.slopeBreakdown,
        hydrology: latest.hydrology,
        cutFillStats: res.cutFillStats,
        costRates: latest.costRates,
        subsurfaceStrata,
      });

      const retainingSummary = activeGrid
        ? analyzeStructuralRetainingWalls({
            grid: activeGrid,
            proposedGrid: res.proposedGrid,
            designPads: nextPads,
            cutFillParams: nextParams,
          })
        : null;
      const spotDepthGridGeoJson = activeGrid
        ? buildCutFillSpotDepthGrid(activeGrid, res.cutFillGrid)
        : null;
      const padSolarAudits = activeGrid ? computePadWinterSunHours(activeGrid, nextPads) : [];

      const updates: Partial<AppState> = {
        proposedGrid: res.proposedGrid,
        cutFillGrid: res.cutFillGrid,
        cutFillStats: res.cutFillStats,
        retainingSummary,
        spotDepthGridGeoJson,
        subsurfaceStrata,
        padSolarAudits,
        costEstimate,
      };
      if (res.lensRgba) {
        updates.lensImageUrl = rgbaToDataUrl(res.lensRgba, res.width, res.height, latest.demGrid);
      }
      if (latest.profileLine && latest.demGrid) {
        updates.profileData = computeCrossSectionProfile(
          latest.profileLine,
          latest.demGrid,
          res.proposedGrid,
          140,
        );
      }
      set(updates);
    });
}

export const useAppStore = create<AppState>((set, get) => ({
  toolMode: 'inspect',
  basemapMode: 'satellite',
  inspectorOpen: typeof window !== 'undefined' ? window.innerWidth >= 640 : true,
  inspectorTab: 'terrain',
  copilotOpen: false,
  savedSitesOpen: false,
  modal3DOpen: false,
  modal3DInitialMode: 'default',
  last3DSnapshotUrl: null,
  map3DEnabled: false,
  map3DExaggeration: 2.2,
  map3DShowDesignPlane: true,
  map3DShowFlowParticles: false,
  demRevision: 0,
  isEmbeddedOS: false,
  osSiteMeta: null,
  lastSearchHint: null,
  flyTo: null,
  toast: null,

  isAnalysing: false,
  isSnappingParcel: false,
  statusMessage: null,
  errorMessage: null,

  sitePolygon: null,
  draftVertices: [],
  profileLine: null,
  profileDraftStart: null,
  profileData: null,
  profileHoverPoint: null,
  profileBlockerLngLat: null,

  cursorLngLat: null,
  hoverSample: null,

  demGrid: null,
  autoStreamPublicLidar: true,
  preferredSurveyMgaEpsg: 7855,
  slopePct: null,
  slopeBreakdown: null,
  hydrology: null,
  contoursGeoJson: null,
  proposedGrid: null,
  cutFillGrid: null,
  cutFillStats: null,
  retainingSummary: null,
  spotDepthGridGeoJson: null,
  suitabilityGrid: null,
  siteAwareness: null,
  lensImageUrl: null,

  designPads: [],
  gradingFeatures: [],
  selectedPadId: null,
  costRates: { ...DEFAULT_CIVIL_COST_RATES },
  costEstimate: null,
  geotechConfig: { ...DEFAULT_GEOTECH_CONFIG, boreholes: [] },
  subsurfaceStrata: null,
  progressReconciliation: null,
  showProgressDiff: false,
  externalCatchment: null,
  padSolarAudits: [],
  paretoOptions: [],
  stressTestReport: null,
  fieldStakeoutActive: false,
  fieldGpsFix: null,
  fieldSimulateWalk: false,
  pinnedScenario: null,
  undoStack: [],
  redoStack: [],
  savedSites: typeof window !== 'undefined' ? loadSavedSites() : [],

  showCadastreLines: false,
  showRetainingWalls: true,
  showSpotDepthGrid: false,
  amalgamationLots: [],
  amalgamationSummary: null,
  sandboxPlan: null,

  lensMode: 'hillshade',
  lensOpacity: 0.78,
  hillshadeParams: {
    exaggeration: 4,
    azimuth: 315,
    altitude: 42,
  },
  showContours: true,
  contourInterval: 1,
  showStreamlines: true,
  showBasins: true,
  flowThresholdCells: 22,
  cutFillParams: {
    targetRatio: 1.1,
    gradingMode: 'best-fit',
    maxGradePct: 5.0,
    terraceBenchWidthM: 32,
    terraceMaxWallM: 1.2,
  },

  setToolMode: (toolMode) =>
    set({
      toolMode,
      draftVertices: [],
      profileDraftStart: null,
      ...(toolMode === 'amalgamate' ? { inspectorOpen: true, inspectorTab: 'terrain' as const } : {}),
    }),

  setBasemapMode: (basemapMode) => set({ basemapMode }),
  setInspectorOpen: (inspectorOpen) => set({ inspectorOpen }),
  setInspectorTab: (inspectorTab) => set({ inspectorTab }),
  setCopilotOpen: (copilotOpen) => set({ copilotOpen }),
  setSavedSitesOpen: (savedSitesOpen) => set({ savedSitesOpen }),
  setModal3DOpen: (modal3DOpen, initialMode = 'default') =>
    set({ modal3DOpen, modal3DInitialMode: modal3DOpen ? initialMode : 'default' }),
  setLast3DSnapshotUrl: (last3DSnapshotUrl) => set({ last3DSnapshotUrl }),
  setMap3DEnabled: (map3DEnabled) => set({ map3DEnabled }),
  setMap3DExaggeration: (map3DExaggeration) =>
    set({ map3DExaggeration: clampNum(map3DExaggeration, 0.5, 10, 2.2) }),
  setMap3DShowDesignPlane: (map3DShowDesignPlane) => set({ map3DShowDesignPlane }),
  setMap3DShowFlowParticles: (map3DShowFlowParticles) => set({ map3DShowFlowParticles }),
  setShowCadastreLines: (showCadastreLines) => set({ showCadastreLines }),
  setShowRetainingWalls: (showRetainingWalls) => set({ showRetainingWalls }),
  setShowSpotDepthGrid: (showSpotDepthGrid) => set({ showSpotDepthGrid }),
  setPreferredSurveyMgaEpsg: (epsg) =>
    set({ preferredSurveyMgaEpsg: epsg >= 7849 && epsg <= 7856 ? epsg : 7855 }),
  setAutoStreamPublicLidar: (autoStreamPublicLidar) => {
    set({ autoStreamPublicLidar });
    const cur = get();
    if (
      cur.sitePolygon &&
      cur.demGrid &&
      cur.demGrid.sourceType !== 'local-geotiff' &&
      cur.demGrid.sourceType !== 'local-survey' &&
      !cur.isAnalysing
    ) {
      void cur.analyseSite(cur.sitePolygon);
    }
  },
  setIsEmbeddedOS: (isEmbeddedOS) => set({ isEmbeddedOS }),
  setOsSiteMeta: (osSiteMeta) => set({ osSiteMeta }),
  setLastSearchHint: (lastSearchHint) => set({ lastSearchHint }),
  requestFlyTo: (target) => set({ flyTo: { ...target, nonce: Date.now() + Math.random() } }),
  showToast: (text, tone = 'info') =>
    set({ toast: { text, tone, nonce: Date.now() + Math.random() } }),
  clearError: () => set({ errorMessage: null }),

  setSitePolygon: (sitePolygon) => {
    if (sitePolygon) {
      const check = validateSimplePolygonWgs84(sitePolygon.ring);
      if (!check.valid) {
        const msg = check.reason ?? 'Invalid site boundary polygon.';
        set({ errorMessage: msg });
        get().showToast(msg, 'error');
        return;
      }
    }
    set({ sitePolygon, draftVertices: [], designPads: [], selectedPadId: null, last3DSnapshotUrl: null });
  },
  setDraftVertices: (draftVertices) => set({ draftVertices }),
  setCursorState: (cursorLngLat, hoverSample) => set({ cursorLngLat, hoverSample }),
  setProfileDraftStart: (profileDraftStart) => set({ profileDraftStart }),
  setProfileHoverPoint: (profileHoverPoint) => set({ profileHoverPoint }),
  setProfileBlockerLngLat: (profileBlockerLngLat) => set({ profileBlockerLngLat }),

  setProfileLine: (line) => {
    if (!line) {
      set({
        profileLine: null,
        profileData: null,
        profileHoverPoint: null,
        profileBlockerLngLat: null,
        profileDraftStart: null,
      });
      return;
    }
    const { demGrid, proposedGrid } = get();
    if (!demGrid) {
      set({ profileLine: line, profileData: null, profileDraftStart: null });
      return;
    }
    const profileData = computeCrossSectionProfile(line, demGrid, proposedGrid, 140);
    set({
      profileLine: line,
      profileData,
      profileHoverPoint: null,
      profileBlockerLngLat: null,
      profileDraftStart: null,
    });
  },

  clearSite: () => {
    analyseSeq++;
    if (lidarAbortCtrl) lidarAbortCtrl.abort();
    clearSiteSession();
    try {
      if (typeof window !== 'undefined' && window.location.hash.includes('site=')) {
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
      }
    } catch {
      // ignore history errors
    }
    set({
      sitePolygon: null,
      draftVertices: [],
      profileLine: null,
      profileDraftStart: null,
      profileData: null,
      profileHoverPoint: null,
      profileBlockerLngLat: null,
      demGrid: null,
      slopePct: null,
      slopeBreakdown: null,
      hydrology: null,
      contoursGeoJson: null,
      proposedGrid: null,
      cutFillGrid: null,
      cutFillStats: null,
      retainingSummary: null,
      spotDepthGridGeoJson: null,
      suitabilityGrid: null,
      siteAwareness: null,
      lensImageUrl: null,
      designPads: [],
      gradingFeatures: [],
      selectedPadId: null,
      costEstimate: null,
      subsurfaceStrata: null,
      progressReconciliation: null,
      showProgressDiff: false,
      externalCatchment: null,
      padSolarAudits: [],
      paretoOptions: [],
      stressTestReport: null,
      fieldStakeoutActive: false,
      fieldGpsFix: null,
      fieldSimulateWalk: false,
      pinnedScenario: null,
      undoStack: [],
      redoStack: [],
      amalgamationLots: [],
      amalgamationSummary: null,
      sandboxPlan: null,
      hoverSample: null,
      errorMessage: null,
      statusMessage: null,
      isAnalysing: false,
      copilotOpen: false,
      modal3DOpen: false,
      last3DSnapshotUrl: null,
      map3DEnabled: false,
      inspectorTab: 'terrain',
    });
  },

  // --- Multi-Pad Earthworks Modeling & Deterministic Optimizer Actions ---
  addDesignPadAtUv: (uArg, vArg) => {
    const now = performance.now();
    if (now - lastAddPadMs < 260) return; // Prevent accidental double/triple-click duplicate pads
    lastAddPadMs = now;

    const cur = get();
    const grid = cur.demGrid;
    if (!grid) {
      cur.showToast('Analyse a site first before placing graded pads.', 'info');
      return;
    }
    if (cur.designPads.length >= 16) {
      cur.showToast('Maximum of 16 custom graded pads reached.', 'info');
      return;
    }

    const [cu, cv] =
      typeof uArg === 'number' && typeof vArg === 'number'
        ? [uArg, vArg]
        : computeSiteCentroidUv(grid);

    const sampled = sampleDtmAtUv(grid, cu, cv);
    const spanM = Math.min(
      Math.max(12, Math.sqrt(Math.max(200, grid.polygonAreaM2)) * 0.24),
      60,
    );
    const widthM = Math.round(spanM / 2) * 2;
    const depthM = Math.max(10, Math.round((spanM * 0.72) / 2) * 2);
    const padNum = cur.designPads.length + 1;
    const newPad: DesignPad = {
      id: `pad-${Date.now()}-${padNum}`,
      name: `Pad ${padNum}`,
      centerEasting: sampled.easting,
      centerNorthing: sampled.northing,
      u: cu,
      v: cv,
      widthM,
      depthM,
      rotationDeg: 0,
      targetElevationM: Math.round(sampled.z * 10) / 10,
      cutBatterRatio: 2,
      fillBatterRatio: 2,
    };

    pushUndoSnapshot(get, set, `Place ${newPad.name}`);
    const nextPads = [...cur.designPads, newPad];
    set({ designPads: nextPads, selectedPadId: newPad.id });
    runWorkerCutFillSync(get, set, cur.cutFillParams, nextPads);
    cur.showToast(`Placed ${newPad.name} (${widthM}m × ${depthM}m @ RL ${newPad.targetElevationM.toFixed(1)}m)`, 'success');
  },

  autoPlaceOptimalPad: (requestedWidthM, requestedDepthM) => {
    const now = performance.now();
    if (now - lastAddPadMs < 260) return null;
    lastAddPadMs = now;

    const cur = get();
    const grid = cur.demGrid;
    if (!grid || !cur.slopePct || !cur.suitabilityGrid) {
      cur.showToast('Analyse a site first to compute the optimal pad location.', 'info');
      return null;
    }
    if (cur.designPads.length >= 16) {
      cur.showToast('Maximum of 16 custom graded pads reached.', 'info');
      return null;
    }

    const candidate =
      requestedWidthM === undefined && requestedDepthM === undefined && cur.siteAwareness?.optimalPad
        ? cur.siteAwareness.optimalPad
        : findOptimalPadCandidate({
            grid,
            slopePct: cur.slopePct,
            suitabilityGrid: cur.suitabilityGrid,
            hydrology: cur.hydrology,
            requestedWidthM,
            requestedDepthM,
          });

    if (!candidate) {
      cur.showToast('Could not locate a valid interior pad footprint for this site.', 'error');
      return null;
    }

    const padNum = cur.designPads.length + 1;
    const newPad: DesignPad = {
      id: `pad-opt-${Date.now()}-${padNum}`,
      name: `Optimal Pad ${padNum}`,
      centerEasting: candidate.easting,
      centerNorthing: candidate.northing,
      u: candidate.u,
      v: candidate.v,
      widthM: candidate.widthM,
      depthM: candidate.depthM,
      rotationDeg: 0,
      targetElevationM: candidate.targetElevationM,
      cutBatterRatio: 2,
      fillBatterRatio: 2,
    };

    pushUndoSnapshot(get, set, `Auto-Place ${newPad.name}`);
    const nextPads = [...cur.designPads, newPad];
    set({ designPads: nextPads, selectedPadId: newPad.id });
    runWorkerCutFillSync(get, set, cur.cutFillParams, nextPads);
    cur.showToast(
      `Placed ${newPad.name} (${candidate.suitabilityScore}/100 Sweet-Spot · Balanced RL ${candidate.targetElevationM.toFixed(1)}m)`,
      'success',
    );
    return newPad;
  },

  updateDesignPad: (padId, patch) => {
    const cur = get();
    pushUndoSnapshot(get, set, `Edit pad ${padId}`, true);
    const nextPads = cur.designPads.map((p) => {
      if (p.id !== padId) return p;
      const merged: DesignPad = {
        ...p,
        ...patch,
        name:
          patch.name !== undefined
            ? String(patch.name).slice(0, 48) || p.name
            : p.name,
        widthM: clampNum(patch.widthM, 4, 500, p.widthM),
        depthM: clampNum(patch.depthM, 4, 500, p.depthM),
        rotationDeg: clampNum(patch.rotationDeg, -180, 180, p.rotationDeg),
        targetElevationM: clampNum(patch.targetElevationM, -100, 3000, p.targetElevationM),
        cutBatterRatio: clampNum(patch.cutBatterRatio, 0, 10, p.cutBatterRatio),
        fillBatterRatio: clampNum(patch.fillBatterRatio, 0, 10, p.fillBatterRatio),
      };
      return merged;
    });
    set({ designPads: nextPads });
    runWorkerCutFillSync(get, set, cur.cutFillParams, nextPads);
  },

  balancePadElevation: (padId) => {
    const cur = get();
    const grid = cur.demGrid;
    const pad = cur.designPads.find((p) => p.id === padId);
    if (!grid || !pad) return;

    // Collect existing DTM samples inside the rotated pad footprint
    const halfW = pad.widthM * 0.5;
    const halfD = pad.depthM * 0.5;
    const rad = (-pad.rotationDeg * Math.PI) / 180;
    const cosR = Math.cos(rad);
    const sinR = Math.sin(rad);
    const maxR = Math.hypot(halfW, halfD);

    const minCol = Math.max(0, Math.floor((pad.centerEasting - maxR - grid.originX) / grid.cellSizeX));
    const maxCol = Math.min(grid.width - 1, Math.ceil((pad.centerEasting + maxR - grid.originX) / grid.cellSizeX));
    const minRow = Math.max(0, Math.floor((grid.originY - (pad.centerNorthing + maxR)) / grid.cellSizeY));
    const maxRow = Math.min(grid.height - 1, Math.ceil((grid.originY - (pad.centerNorthing - maxR)) / grid.cellSizeY));

    const zs: number[] = [];
    let zMin = Infinity;
    let zMax = -Infinity;
    for (let r = minRow; r <= maxRow; r++) {
      const ny = grid.originY - (r + 0.5) * grid.cellSizeY;
      for (let c = minCol; c <= maxCol; c++) {
        const idx = r * grid.width + c;
        if (grid.siteMask[idx] !== 1) continue;
        const z = grid.dtm[idx];
        if (!Number.isFinite(z)) continue;
        const ex = grid.originX + (c + 0.5) * grid.cellSizeX;
        const dx = ex - pad.centerEasting;
        const dy = ny - pad.centerNorthing;
        const lx = dx * cosR - dy * sinR;
        const ly = dx * sinR + dy * cosR;
        if (Math.abs(lx) <= halfW && Math.abs(ly) <= halfD) {
          zs.push(z);
          if (z < zMin) zMin = z;
          if (z > zMax) zMax = z;
        }
      }
    }

    if (zs.length === 0) {
      const s = sampleDtmAtUv(grid, pad.u, pad.v);
      cur.updateDesignPad(padId, { targetElevationM: Math.round(s.z * 10) / 10 });
      return;
    }

    // Bisect RL to exact 1.05:1 cut-to-fill compaction balance inside footprint
    let lo = zMin;
    let hi = zMax;
    const targetRatio = 1.05;
    for (let iter = 0; iter < 18; iter++) {
      const mid = (lo + hi) * 0.5;
      let cut = 0;
      let fill = 0;
      for (let i = 0; i < zs.length; i++) {
        const diff = zs[i] - mid;
        if (diff > 0) cut += diff;
        else fill += -diff;
      }
      if (cut > fill * targetRatio) lo = mid;
      else hi = mid;
    }
    const balancedRl = Math.round(((lo + hi) * 0.5) * 10) / 10;
    cur.updateDesignPad(padId, { targetElevationM: balancedRl });
    cur.showToast(`Balanced ${pad.name} → RL ${balancedRl.toFixed(1)}m (1.05:1 zero-spoil)`, 'success');
  },

  convertHighEdgesToRetaining: () => {
    const cur = get();
    if (cur.designPads.length === 0) return;
    pushUndoSnapshot(get, set, 'Convert pad edges to retaining walls');
    const nextPads = cur.designPads.map((p) => ({
      ...p,
      cutBatterRatio: 0,
      fillBatterRatio: 0,
    }));
    set({ designPads: nextPads, showRetainingWalls: true });
    runWorkerCutFillSync(get, set, cur.cutFillParams, nextPads);
    cur.showToast('Switched pad edges to vertical Retaining Walls (highlighting >1.0m / >2.0m)', 'success');
  },

  removeDesignPad: (padId) => {
    const cur = get();
    pushUndoSnapshot(get, set, 'Remove pad');
    const nextPads = cur.designPads.filter((p) => p.id !== padId);
    const nextSel =
      cur.selectedPadId === padId ? (nextPads[nextPads.length - 1]?.id ?? null) : cur.selectedPadId;
    set({ designPads: nextPads, selectedPadId: nextSel });
    runWorkerCutFillSync(get, set, cur.cutFillParams, nextPads);
  },

  clearDesignPads: () => {
    const cur = get();
    if (cur.designPads.length === 0) return;
    pushUndoSnapshot(get, set, 'Clear pads');
    set({ designPads: [], selectedPadId: null });
    runWorkerCutFillSync(get, set, cur.cutFillParams, []);
  },

  setSelectedPadId: (selectedPadId) => set({ selectedPadId }),

  commitGradingFeatures: (features) => {
    const cur = get();
    if (!cur.demGrid || features.length === 0) return;
    pushUndoSnapshot(get, set, `Commit ${features.length} hydraulic feature(s)`);
    const nextFeatures = [...cur.gradingFeatures, ...features].slice(-40);
    set({ gradingFeatures: nextFeatures });
    runWorkerCutFillSync(get, set, cur.cutFillParams, cur.designPads, nextFeatures);
    cur.showToast(
      `Committed ${features.length} hydraulic earthworks feature${features.length === 1 ? '' : 's'} into Design Grade & Cut/Fill m³`,
      'success',
    );
  },

  clearGradingFeatures: () => {
    const cur = get();
    if (cur.gradingFeatures.length === 0) return;
    pushUndoSnapshot(get, set, 'Clear hydraulic bunds/swales');
    set({ gradingFeatures: [] });
    runWorkerCutFillSync(get, set, cur.cutFillParams, cur.designPads, []);
    cur.showToast('Cleared committed bunds/swales from Design Grade', 'info');
  },

  setGeotechConfig: (patch) => {
    const cur = get();
    const nextCfg: GeotechConfig = {
      ...cur.geotechConfig,
      ...patch,
      topsoilDepthM: clampNum(patch.topsoilDepthM, 0, 5, cur.geotechConfig.topsoilDepthM),
      weatheredRockDepthM: clampNum(patch.weatheredRockDepthM, 0, 20, cur.geotechConfig.weatheredRockDepthM),
      hardRockDepthM: clampNum(patch.hardRockDepthM, 0, 30, cur.geotechConfig.hardRockDepthM),
      weatheredRockRateAudPerM3: clampNum(
        patch.weatheredRockRateAudPerM3,
        0,
        1500,
        cur.geotechConfig.weatheredRockRateAudPerM3,
      ),
      hardRockRateAudPerM3: clampNum(
        patch.hardRockRateAudPerM3,
        0,
        2000,
        cur.geotechConfig.hardRockRateAudPerM3,
      ),
      boreholes: patch.boreholes ?? cur.geotechConfig.boreholes,
    };
    // Ensure monotonic depth horizons
    if (nextCfg.weatheredRockDepthM < nextCfg.topsoilDepthM) {
      nextCfg.weatheredRockDepthM = nextCfg.topsoilDepthM;
    }
    if (nextCfg.hardRockDepthM < nextCfg.weatheredRockDepthM) {
      nextCfg.hardRockDepthM = nextCfg.weatheredRockDepthM;
    }

    const subsurfaceStrata =
      cur.demGrid && cur.cutFillGrid && nextCfg.enabled
        ? computeSubsurfaceStrata(cur.demGrid, cur.cutFillGrid, nextCfg)
        : null;
    const costEstimate = recomputeCostEstimate({
      slopeBreakdown: cur.slopeBreakdown,
      hydrology: cur.hydrology,
      cutFillStats: cur.cutFillStats,
      costRates: cur.costRates,
      subsurfaceStrata,
    });
    set({ geotechConfig: nextCfg, subsurfaceStrata, costEstimate });
  },

  addGeotechBoreholeAtLngLat: (lng, lat) => {
    const cur = get();
    const grid = cur.demGrid;
    if (!grid) {
      cur.showToast('Analyse a site first before placing geotechnical boreholes.', 'info');
      return;
    }
    if (cur.geotechConfig.boreholes.length >= 16) {
      cur.showToast('Maximum of 16 boreholes reached.', 'info');
      return;
    }
    const [easting, northing] = wgs84ToMetric(lng, lat, grid.epsg);
    const bh = createGeotechBorehole({
      existingCount: cur.geotechConfig.boreholes.length,
      easting,
      northing,
      lng,
      lat,
      config: cur.geotechConfig,
    });
    cur.setGeotechConfig({
      enabled: true,
      boreholes: [...cur.geotechConfig.boreholes, bh],
    });
    cur.showToast(
      `Placed ${bh.label} (Weathered ${bh.weatheredRockDepthM.toFixed(1)}m · Hard Rock ${bh.hardRockDepthM.toFixed(1)}m)`,
      'success',
    );
  },

  updateGeotechBorehole: (id, patch) => {
    const cur = get();
    const nextBhs = cur.geotechConfig.boreholes.map((b) => {
      if (b.id !== id) return b;
      const top = clampNum(patch.topsoilDepthM, 0, 5, b.topsoilDepthM);
      const wr = Math.max(top, clampNum(patch.weatheredRockDepthM, 0, 20, b.weatheredRockDepthM));
      const hr = Math.max(wr, clampNum(patch.hardRockDepthM, 0, 30, b.hardRockDepthM));
      return {
        ...b,
        ...patch,
        topsoilDepthM: top,
        weatheredRockDepthM: wr,
        hardRockDepthM: hr,
      };
    });
    cur.setGeotechConfig({ boreholes: nextBhs });
  },

  removeGeotechBorehole: (id) => {
    const cur = get();
    cur.setGeotechConfig({
      boreholes: cur.geotechConfig.boreholes.filter((b) => b.id !== id),
    });
  },

  clearGeotechBoreholes: () => {
    get().setGeotechConfig({ boreholes: [] });
  },

  loadProgressSurveyFile: async (file) => {
    const cur = get();
    if (!cur.demGrid) {
      cur.showToast('Load or analyse a Baseline Survey A first before reconciling Progress Survey B.', 'info');
      return;
    }
    set({ statusMessage: `Reconciling Progress Survey B (${file.name})...`, errorMessage: null });
    try {
      const lower = file.name.toLowerCase();
      let surveyBGrid: DemGridData;
      let ptCount = 0;

      if (lower.endsWith('.tif') || lower.endsWith('.tiff')) {
        const res = await loadLocalGeoTiff(file);
        surveyBGrid = res.grid;
        ptCount = res.grid.sitePixelCount;
      } else {
        const parsed = await parseSurveySurfaceFile(file, {
          existingSitePolygon: cur.sitePolygon,
          preferredMgaEpsg: cur.demGrid.epsg,
          fallbackCenterLngLat: cur.demGrid.wgs84Corners[0],
        });
        surveyBGrid = parsed.grid;
        ptCount = parsed.pointCount;
      }

      const latest = get();
      if (!latest.demGrid) return;
      const density = latest.progressReconciliation?.bulkDensityTPerM3 ?? 1.65;
      const rec = reconcileProgressSurvey({
        baselineGrid: latest.demGrid,
        proposedGrid: latest.proposedGrid,
        surveyBSource: surveyBGrid,
        surveyBName: file.name,
        surveyBPointCount: ptCount,
        bulkDensityTPerM3: density,
      });

      set({
        progressReconciliation: rec,
        showProgressDiff: true,
        statusMessage: null,
        errorMessage: null,
      });
      latest.showToast(
        `Reconciled ${file.name}: ${rec.earthworksCompletionPct.toFixed(0)}% complete · Stockpile ${Math.round(rec.stockpileTonnes).toLocaleString('en-AU')} t`,
        'success',
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      set({ statusMessage: null, errorMessage: `Progress reconciliation error: ${msg}` });
      get().showToast(`Progress survey error: ${msg}`, 'error');
    }
  },

  setProgressBulkDensity: (density) => {
    const cur = get();
    const rec = cur.progressReconciliation;
    if (!rec) return;
    const safe = clampNum(density, 0.8, 3.0, 1.65);
    set({
      progressReconciliation: {
        ...rec,
        bulkDensityTPerM3: safe,
        stockpileTonnes: rec.stockpileVolumeM3 * safe,
      },
    });
  },

  setShowProgressDiff: (showProgressDiff) => set({ showProgressDiff }),

  clearProgressReconciliation: () =>
    set({ progressReconciliation: null, showProgressDiff: false }),

  runMultiPadOptimizer: (padSpecs) => {
    const cur = get();
    if (!cur.demGrid || !cur.slopePct || !cur.slopeBreakdown || !cur.hydrology || !cur.suitabilityGrid) {
      cur.showToast('Analyse a site first before running the Multi-Pad Pareto Optimizer.', 'info');
      return [];
    }
    const options = optimizeMultiPadLayout({
      grid: cur.demGrid,
      slopePct: cur.slopePct,
      slopeBreakdown: cur.slopeBreakdown,
      hydrology: cur.hydrology,
      suitabilityGrid: cur.suitabilityGrid,
      cutFillParams: cur.cutFillParams,
      costRates: cur.costRates,
      gradingFeatures: cur.gradingFeatures,
      padSpecs: padSpecs ?? [
        { name: 'Pad 1 (Main)', widthM: 28, depthM: 18 },
        { name: 'Pad 2 (Secondary)', widthM: 16, depthM: 12 },
      ],
    });
    if (options.length === 0) {
      cur.showToast('Could not generate multi-pad Pareto layouts for this site.', 'error');
      return [];
    }
    // Automatically preview the Balanced Zero-Spoil preset (index 1 if available)
    const defaultPick = options[1] ?? options[0];
    pushUndoSnapshot(get, set, `Pareto Optimize (${defaultPick.label})`);
    set({
      paretoOptions: options,
      designPads: defaultPick.pads,
      selectedPadId: defaultPick.pads[0]?.id ?? null,
      inspectorOpen: true,
      inspectorTab: 'earthworks',
    });
    runWorkerCutFillSync(get, set, cur.cutFillParams, defaultPick.pads);
    cur.showToast(
      `Generated 3 Pareto Multi-Pad layouts — applied "${defaultPick.label}" (${defaultPick.pads.length} pads)`,
      'success',
    );
    return options;
  },

  applyParetoOption: (optionId) => {
    const cur = get();
    const opt = cur.paretoOptions.find((o) => o.id === optionId);
    if (!opt || !cur.demGrid) return;
    pushUndoSnapshot(get, set, `Apply Pareto: ${opt.label}`);
    const clonedPads = opt.pads.map((p) => ({
      ...p,
      edgeBatters: p.edgeBatters ? { ...p.edgeBatters } : undefined,
    }));
    set({
      designPads: clonedPads,
      selectedPadId: clonedPads[0]?.id ?? null,
    });
    runWorkerCutFillSync(get, set, cur.cutFillParams, clonedPads);
    cur.showToast(`Applied Pareto preset: ${opt.label}`, 'success');
  },

  runSiteStressTest: () => {
    const cur = get();
    if (
      !cur.demGrid ||
      !cur.slopePct ||
      !cur.slopeBreakdown ||
      !cur.hydrology ||
      !cur.proposedGrid ||
      !cur.cutFillGrid
    ) {
      cur.showToast('Analyse a site first before running the Full Physical Stress-Test.', 'info');
      return null;
    }
    const report = runFullPhysicalStressTest({
      grid: cur.demGrid,
      slopePct: cur.slopePct,
      slopeBreakdown: cur.slopeBreakdown,
      hydrology: cur.hydrology,
      cutFillParams: cur.cutFillParams,
      designPads: cur.designPads,
      gradingFeatures: cur.gradingFeatures,
      costRates: cur.costRates,
      geotechConfig: cur.geotechConfig,
      proposedGrid: cur.proposedGrid,
      cutFillGrid: cur.cutFillGrid,
    });
    set({
      stressTestReport: report,
      padSolarAudits: report.solarAudits,
      inspectorOpen: true,
      inspectorTab: 'terrain',
    });
    cur.showToast(`Full Physical Stress-Test completed in ${report.durationMs} ms`, 'success');
    return report;
  },

  setFieldStakeoutActive: (fieldStakeoutActive) =>
    set((s) => ({
      fieldStakeoutActive,
      fieldSimulateWalk: fieldStakeoutActive ? s.fieldSimulateWalk : false,
      fieldGpsFix: fieldStakeoutActive ? s.fieldGpsFix : null,
    })),

  setFieldGpsFix: (fieldGpsFix) => set({ fieldGpsFix }),
  setFieldSimulateWalk: (fieldSimulateWalk) => set({ fieldSimulateWalk }),

  undo: () => {
    const cur = get();
    if (cur.undoStack.length === 0 || !cur.demGrid) return;
    const prev = cur.undoStack[cur.undoStack.length - 1];
    const nextUndo = cur.undoStack.slice(0, -1);
    const currentSnap = makeUndoSnapshot(cur, prev.label);
    const nextRedo = [...cur.redoStack, currentSnap].slice(-MAX_UNDO_DEPTH);

    const costEstimate = recomputeCostEstimate({
      slopeBreakdown: cur.slopeBreakdown,
      hydrology: cur.hydrology,
      cutFillStats: cur.cutFillStats,
      costRates: prev.costRates,
      subsurfaceStrata: cur.subsurfaceStrata,
    });

    const restoredPads = prev.designPads.map((p) => ({
      ...p,
      edgeBatters: p.edgeBatters ? { ...p.edgeBatters } : undefined,
    }));
    const restoredFeatures = (prev.gradingFeatures ?? []).map((f) => ({ ...f }));

    set({
      cutFillParams: { ...prev.cutFillParams },
      designPads: restoredPads,
      gradingFeatures: restoredFeatures,
      selectedPadId: prev.selectedPadId,
      costRates: { ...prev.costRates },
      costEstimate,
      undoStack: nextUndo,
      redoStack: nextRedo,
    });
    runWorkerCutFillSync(get, set, prev.cutFillParams, restoredPads, restoredFeatures);
    cur.showToast(`Undid: ${prev.label}`, 'info');
  },

  redo: () => {
    const cur = get();
    if (cur.redoStack.length === 0 || !cur.demGrid) return;
    const next = cur.redoStack[cur.redoStack.length - 1];
    const nextRedo = cur.redoStack.slice(0, -1);
    const currentSnap = makeUndoSnapshot(cur, next.label);
    const nextUndo = [...cur.undoStack, currentSnap].slice(-MAX_UNDO_DEPTH);

    const costEstimate = recomputeCostEstimate({
      slopeBreakdown: cur.slopeBreakdown,
      hydrology: cur.hydrology,
      cutFillStats: cur.cutFillStats,
      costRates: next.costRates,
      subsurfaceStrata: cur.subsurfaceStrata,
    });

    const restoredPads = next.designPads.map((p) => ({
      ...p,
      edgeBatters: p.edgeBatters ? { ...p.edgeBatters } : undefined,
    }));
    const restoredFeatures = (next.gradingFeatures ?? []).map((f) => ({ ...f }));

    set({
      cutFillParams: { ...next.cutFillParams },
      designPads: restoredPads,
      gradingFeatures: restoredFeatures,
      selectedPadId: next.selectedPadId,
      costRates: { ...next.costRates },
      costEstimate,
      undoStack: nextUndo,
      redoStack: nextRedo,
    });
    runWorkerCutFillSync(get, set, next.cutFillParams, restoredPads, restoredFeatures);
    cur.showToast(`Redid: ${next.label}`, 'info');
  },

  saveCurrentSite: (customName) => {
    const cur = get();
    if (!cur.sitePolygon || !cur.demGrid || !cur.cutFillStats || !cur.slopeBreakdown) {
      cur.showToast('Analyse a site first before saving to your comparison portfolio.', 'info');
      return null;
    }

    const modeLabel =
      cur.cutFillParams.gradingMode === 'auto-terrace'
        ? 'Terrace'
        : cur.cutFillParams.gradingMode === 'flat-pad'
          ? 'Flat Pad'
          : cur.cutFillParams.gradingMode === 'max-grade'
            ? `Max ${cur.cutFillParams.maxGradePct.toFixed(0)}%`
            : 'Best-Fit';
    const padTag = cur.designPads.length > 0 ? ` · ${cur.designPads.length} Pad${cur.designPads.length > 1 ? 's' : ''}` : '';
    const defaultLabel = `${cur.sitePolygon.name || `Site (${cur.cutFillStats.siteAreaHa.toFixed(2)} ha)`} (${modeLabel}${padTag})`;
    const baseName = customName?.trim() || defaultLabel;
    const modeTag = cur.cutFillParams.gradingMode;
    const record: SavedSiteRecord = {
      id: `site-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: baseName.slice(0, 80),
      savedAtIso: new Date().toISOString(),
      sitePolygon: {
        ...cur.sitePolygon,
        name: baseName.slice(0, 80),
        ring: cur.sitePolygon.ring.map(([lng, lat]) => [lng, lat]),
      },
      cutFillParams: { ...cur.cutFillParams },
      costRates: { ...cur.costRates },
      designPads: cur.designPads.map((p) => ({ ...p })),
      metrics: {
        areaHa: Number(cur.cutFillStats.siteAreaHa.toFixed(2)),
        reliefM: Number((cur.demGrid.maxDtm - cur.demGrid.minDtm).toFixed(1)),
        avgSlopePct: Number(cur.slopeBreakdown.avgSlopePct.toFixed(1)),
        usableUnder15Pct: Number(Math.max(0, 100 - cur.slopeBreakdown.steepPct).toFixed(1)),
        sweetSpotHa: Number((cur.siteAwareness?.sweetSpotAreaHa ?? 0).toFixed(2)),
        pondingM3: Math.round(cur.hydrology?.totalDepressionVolumeM3 ?? 0),
        totalCutM3: Math.round(cur.cutFillStats.totalCutM3),
        totalFillM3: Math.round(cur.cutFillStats.totalFillM3),
        netSpoilM3: Math.round(cur.cutFillStats.netSpoilM3),
        retainingGt1mM: Number((cur.retainingSummary?.gt1mLengthM ?? 0).toFixed(1)),
        retainingGt2mM: Number((cur.retainingSummary?.gt2mLengthM ?? 0).toFixed(1)),
        retainingMaxM: Number(
          Math.max(
            cur.retainingSummary?.maxHeightM ?? 0,
            cur.cutFillStats.retainingWallMaxHeightM,
          ).toFixed(1),
        ),
        gradingScore: cur.costEstimate?.developability.score ?? 0,
        estSiteworksAud: Math.round(cur.costEstimate?.totalSiteworksAud ?? 0),
        costPerHaAud: Math.round(cur.costEstimate?.costPerHaAud ?? 0),
        sourceLabel: cur.demGrid.sourceLabel,
        resolutionM: Number(cur.demGrid.cellSizeX.toFixed(2)),
        verticalDatum: cur.demGrid.verticalDatum ?? (cur.demGrid.sourceType === 'gem15' ? 'EGM96' : 'LOCAL'),
        padCount: cur.designPads.length,
        gradingMode: modeTag,
      },
    };

    const nextSaved = upsertSavedSite(record);
    set({ savedSites: nextSaved });
    cur.showToast(`Saved "${record.name}" to Portfolio (${nextSaved.length} saved)`, 'success');
    return record;
  },

  loadSavedSiteById: async (id) => {
    const cur = get();
    const rec = cur.savedSites.find((s) => s.id === id);
    if (!rec) return;
    set({
      savedSitesOpen: false,
      sitePolygon: rec.sitePolygon,
      cutFillParams: { ...rec.cutFillParams },
      costRates: { ...rec.costRates },
      designPads: rec.designPads.map((p) => ({ ...p })),
      selectedPadId: rec.designPads[0]?.id ?? null,
      undoStack: [],
      redoStack: [],
      pinnedScenario: null,
      toolMode: 'inspect',
      inspectorOpen: true,
    });
    get().requestFlyTo({ bounds: computeBounds(rec.sitePolygon.ring) });
    await get().analyseSite(rec.sitePolygon);
  },

  deleteSavedSiteById: (id) => {
    const next = deleteSavedSite(id);
    set({ savedSites: next });
    get().showToast('Removed site from saved portfolio', 'info');
  },

  // --- Site Amalgamation Actions (Pure Cadastral Super-Lot Fusion) ---
  toggleAmalgamateParcelAtPoint: async (lng, lat) => {
    const stateCode = detectAustralianState(lng, lat);
    set({
      isSnappingParcel: true,
      errorMessage: null,
      statusMessage: stateCode
        ? `Selecting ${stateCode} parcel to combine...`
        : 'Selecting parcel to combine...',
    });
    try {
      const hit = await fetchStateParcelAtPoint(lng, lat);
      if (!hit) {
        set({ isSnappingParcel: false, statusMessage: null });
        get().showToast(
          'No cadastral parcel found at that click. Zoom in (>= z14) and click inside a lot.',
          'info',
        );
        return;
      }

      const cur = get();
      const lotId = `${hit.state}:${hit.parcel.spi || hit.parcel.pfi || hit.name}`;
      const exists = cur.amalgamationLots.some((l) => l.id === lotId);

      let nextLots: AmalgamatedLot[];
      if (exists) {
        nextLots = cur.amalgamationLots.filter((l) => l.id !== lotId);
        get().showToast(`Removed ${hit.name} (${nextLots.length} lots selected)`, 'info');
      } else {
        const areaM2 = computeWgs84PolygonAreaM2(hit.ring);
        const newLot: AmalgamatedLot = {
          id: lotId,
          name: hit.name,
          state: hit.state,
          parcel: hit.parcel,
          ring: hit.ring,
          areaM2,
          acquisitionPriceAud: 0,
        };
        nextLots = [...cur.amalgamationLots, newLot];
        get().showToast(
          `Added ${hit.name} (${Math.round(areaM2).toLocaleString('en-AU')} m²) — ${nextLots.length} lots combined`,
          'success',
        );
      }

      const summary = computeSiteAmalgamation(nextLots);
      const nextSitePoly: SitePolygon | null = summary
        ? {
            ring: summary.mergedRing,
            name:
              summary.lotCount > 1
                ? `Combined Super-Lot (${summary.lotCount} Parcels)`
                : nextLots[0].name,
            parcel: {
              ...nextLots[0].parcel,
              spi:
                summary.lotCount > 1
                  ? `${nextLots[0].parcel.spi} + ${summary.lotCount - 1} more`
                  : nextLots[0].parcel.spi,
            },
          }
        : cur.sitePolygon;

      set({
        isSnappingParcel: false,
        statusMessage: null,
        amalgamationLots: nextLots,
        amalgamationSummary: summary,
        sitePolygon: nextSitePoly,
        inspectorOpen: true,
        inspectorTab: 'terrain',
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      set({ isSnappingParcel: false, statusMessage: null, errorMessage: message });
      get().showToast(message, 'error');
    }
  },

  startAmalgamationFromCurrentSite: () => {
    const cur = get();
    const nextLots = [...cur.amalgamationLots];
    if (cur.sitePolygon && nextLots.length === 0) {
      const st: AustralianStateCode =
        cur.sitePolygon.parcel?.state ?? detectStateForPolygon(cur.sitePolygon.ring) ?? 'VIC';
      const areaM2 = computeWgs84PolygonAreaM2(cur.sitePolygon.ring);
      const spi = cur.sitePolygon.parcel?.spi ?? `SITE-${Date.now()}`;
      nextLots.push({
        id: `${st}:${spi}`,
        name: cur.sitePolygon.name || 'Base Parcel',
        state: st,
        parcel: cur.sitePolygon.parcel ?? {
          spi,
          identifierLabel: `${st} Site`,
          lotNumber: null,
          planNumber: null,
          pfi: spi,
          lgaCode: null,
          state: st,
        },
        ring: cur.sitePolygon.ring,
        areaM2,
        acquisitionPriceAud: 0,
      });
    }
    const summary = computeSiteAmalgamation(nextLots);
    set({
      toolMode: 'amalgamate',
      showCadastreLines: true,
      amalgamationLots: nextLots,
      amalgamationSummary: summary,
      inspectorOpen: true,
      inspectorTab: 'terrain',
    });
    get().showToast(
      'Combine Parcels ON — click adjoining lots on the map to fuse boundaries',
      'info',
    );
  },

  removeAmalgamationLot: (lotId) => {
    const cur = get();
    const nextLots = cur.amalgamationLots.filter((l) => l.id !== lotId);
    const summary = computeSiteAmalgamation(nextLots);
    const nextPoly: SitePolygon | null = summary
      ? {
          ring: summary.mergedRing,
          name:
            summary.lotCount > 1
              ? `Combined Super-Lot (${summary.lotCount} Parcels)`
              : nextLots[0].name,
          parcel: nextLots[0].parcel,
        }
      : cur.sitePolygon;
    set({
      amalgamationLots: nextLots,
      amalgamationSummary: summary,
      sitePolygon: nextPoly,
    });
  },

  applyAmalgamatedSite: async () => {
    const cur = get();
    const summary = cur.amalgamationSummary;
    if (!summary || summary.mergedRing.length < 3) {
      get().showToast('Select at least 1 parcel to combine first.', 'info');
      return;
    }
    const mergedPoly: SitePolygon = {
      ring: summary.mergedRing,
      name:
        summary.lotCount > 1
          ? `Combined Super-Lot (${summary.lotCount} Parcels)`
          : cur.amalgamationLots[0]?.name || 'Combined Site',
      parcel: cur.amalgamationLots[0]
        ? {
            ...cur.amalgamationLots[0].parcel,
            spi:
              summary.lotCount > 1
                ? `${cur.amalgamationLots[0].parcel.spi} (+${summary.lotCount - 1})`
                : cur.amalgamationLots[0].parcel.spi,
          }
        : null,
    };
    get().requestFlyTo({ bounds: computeBounds(summary.mergedRing) });
    await get().analyseSite(mergedPoly);
    set({ inspectorTab: 'terrain' });
  },

  clearAmalgamation: () => {
    const cur = get();
    set({
      amalgamationLots: [],
      amalgamationSummary: null,
      toolMode: cur.toolMode === 'amalgamate' ? 'inspect' : cur.toolMode,
    });
  },

  // --- Custom Site Plan / CAD Overlay Actions ---
  uploadSandboxPlanFile: async (file) => {
    try {
      const cur = get();
      const overlay = await loadSandboxPlanFile(file, cur.sitePolygon?.ring ?? null);
      set({ sandboxPlan: overlay, inspectorOpen: true, inspectorTab: 'terrain' });
      get().showToast(
        overlay.kind === 'raster'
          ? `Loaded plan "${file.name}" — drag the 4 cyan corner pins on the map to align`
          : `Parsed ${overlay.entityCount ?? 0} CAD entities from "${file.name}"`,
        'success',
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      get().showToast(msg, 'error');
    }
  },

  updateSandboxPlan: (patch) => {
    const cur = get().sandboxPlan;
    if (!cur) return;
    const next: SandboxPlanOverlay = { ...cur, ...patch };
    if (
      next.kind === 'raster' &&
      next.baseCorners &&
      (patch.rotationDeg !== undefined || patch.scalePct !== undefined)
    ) {
      next.corners = transformPlanCorners(next.baseCorners, next.rotationDeg, next.scalePct);
    }
    set({ sandboxPlan: next });
  },

  setSandboxPlanCorner: (cornerIdx, lngLat) => {
    const cur = get().sandboxPlan;
    if (!cur || cur.kind !== 'raster' || !cur.corners || cur.locked) return;
    const nextCorners: [[number, number], [number, number], [number, number], [number, number]] = [
      cur.corners[0],
      cur.corners[1],
      cur.corners[2],
      cur.corners[3],
    ];
    nextCorners[cornerIdx] = lngLat;
    set({
      sandboxPlan: {
        ...cur,
        corners: nextCorners,
        baseCorners: nextCorners,
        rotationDeg: 0,
        scalePct: 100,
      },
    });
  },

  clearSandboxPlan: () => set({ sandboxPlan: null }),

  snapParcelAtPoint: async (lng, lat) => {
    const stateCode = detectAustralianState(lng, lat);
    set({
      isSnappingParcel: true,
      errorMessage: null,
      statusMessage: stateCode
        ? `Querying ${stateCode} cadastral parcel boundary...`
        : 'Querying Australian cadastral parcel...',
    });
    try {
      const hit = await fetchStateParcelAtPoint(lng, lat);
      if (!hit) {
        set({ isSnappingParcel: false, statusMessage: null });
        get().showToast(
          'No cadastral parcel found at that point. Zoom in and click directly inside a lot.',
          'info',
        );
        return;
      }
      set({ isSnappingParcel: false, statusMessage: null });
      get().requestFlyTo({ bounds: computeBounds(hit.ring) });
      get().showToast(`Snapped ${hit.state} · ${hit.name} (${hit.parcel.spi})`, 'success');
      await get().analyseSite({
        ring: hit.ring,
        name: hit.name,
        parcel: hit.parcel,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      set({ isSnappingParcel: false, statusMessage: null, errorMessage: message });
      get().showToast(message, 'error');
    }
  },

  analyseSite: async (overridePolygon) => {
    const state = get();
    const polygon = overridePolygon ?? state.sitePolygon;
    if (!polygon || polygon.ring.length < 3) {
      set({ errorMessage: 'Draw or select a site polygon first before running analysis.' });
      return;
    }

    const validCheck = validateSimplePolygonWgs84(polygon.ring);
    if (!validCheck.valid) {
      const msg = validCheck.reason ?? 'Invalid site boundary polygon.';
      set({ errorMessage: msg, isAnalysing: false, statusMessage: null });
      get().showToast(msg, 'error');
      return;
    }

    if (detectStateForPolygon(polygon.ring) === null) {
      get().showToast(
        'Coordinates are outside Australia — public LiDAR & cadastre layers are Australia-only; streaming global GEM-15 DEM.',
        'info',
      );
    }

    // Abort any stale in-flight public LiDAR stream & supersede older analysis runs (No Double Actions)
    const mySeq = ++analyseSeq;
    if (lidarAbortCtrl) {
      lidarAbortCtrl.abort();
    }
    const localAbort = new AbortController();
    lidarAbortCtrl = localAbort;

    set({
      sitePolygon: polygon,
      isAnalysing: true,
      pinnedScenario: null,
      errorMessage: null,
      statusMessage: 'Preparing site analysis...',
      toolMode: 'inspect',
      draftVertices: [],
      inspectorOpen: true,
    });

    try {
      let grid: DemGridData | null = null;
      const existing = get().demGrid;
      let canReuseLocal = false;
      if (existing && (existing.sourceType === 'local-geotiff' || existing.sourceType === 'local-survey')) {
        const [tl, tr, br, bl] = existing.wgs84Corners;
        const minLng = Math.min(tl[0], tr[0], br[0], bl[0]);
        const maxLng = Math.max(tl[0], tr[0], br[0], bl[0]);
        const minLat = Math.min(tl[1], tr[1], br[1], bl[1]);
        const maxLat = Math.max(tl[1], tr[1], br[1], bl[1]);
        canReuseLocal = polygon.ring.every(
          ([lng, lat]) => lng >= minLng && lng <= maxLng && lat >= minLat && lat <= maxLat,
        );
      }

      if (canReuseLocal && existing) {
        set({ statusMessage: 'Clipping local survey surface to drawn parcel...' });
        grid = remaskExistingGrid(existing, polygon.ring);
      } else {
        if (get().autoStreamPublicLidar) {
          grid = await fetchPublicAuLidarForPolygon(
            polygon.ring,
            (msg) => {
              if (mySeq === analyseSeq) set({ statusMessage: msg });
            },
            localAbort.signal,
          );
        }
        if (mySeq !== analyseSeq) return;
        if (!grid) {
          grid = await loadGem15ForPolygon(polygon.ring, (msg) => {
            if (mySeq === analyseSeq) set({ statusMessage: msg });
          });
        }
      }

      if (mySeq !== analyseSeq || !grid) return;

      set({ statusMessage: 'Running topography, hydrology & bulk earthworks solver...' });

      const cur = get();
      const cellAreaHa = (grid.cellSizeX * grid.cellSizeY) / 10000;
      const defaultThresholdCells = Math.max(
        10,
        Math.min(250, Math.round(0.9 / Math.max(1e-5, cellAreaHa))),
      );

      // Keep designPads only if they fall inside this grid's CRS/extent
      const validPads = cur.designPads.filter(
        (p) =>
          p.centerEasting >= grid.originX &&
          p.centerEasting <= grid.maxX &&
          p.centerNorthing >= grid.minY &&
          p.centerNorthing <= grid.originY,
      );

      const workerResult = await terrainWorker.initGrid({
        grid,
        lensMode: cur.lensMode,
        hillshadeParams: cur.hillshadeParams,
        contourInterval: cur.contourInterval,
        flowThresholdCells: defaultThresholdCells,
        cutFillParams: cur.cutFillParams,
        designPads: validPads,
        gradingFeatures: cur.gradingFeatures,
      });

      if (mySeq !== analyseSeq) return;

      const lensImageUrl = rgbaToDataUrl(
        workerResult.lensRgba,
        workerResult.width,
        workerResult.height,
        grid,
      );

      const prevLine = get().profileLine;
      const nextProfileData = prevLine
        ? computeCrossSectionProfile(prevLine, grid, workerResult.proposedGrid, 140)
        : null;

      const curGeo = get().geotechConfig;
      const subsurfaceStrata = curGeo.enabled
        ? computeSubsurfaceStrata(grid, workerResult.cutFillGrid, curGeo)
        : null;

      const costEstimate = recomputeCostEstimate({
        slopeBreakdown: workerResult.slopeBreakdown,
        hydrology: workerResult.hydrology,
        cutFillStats: workerResult.cutFillStats,
        costRates: get().costRates,
        subsurfaceStrata,
      });

      const siteAwareness = generateSiteAwarenessReport({
        grid,
        slopePct: workerResult.slopePct,
        slopeBreakdown: workerResult.slopeBreakdown,
        hydrology: workerResult.hydrology,
        cutFillStats: workerResult.cutFillStats,
        costEstimate,
        suitabilityGrid: workerResult.suitabilityGrid,
      });

      const retainingSummary = analyzeStructuralRetainingWalls({
        grid,
        proposedGrid: workerResult.proposedGrid,
        designPads: validPads,
        cutFillParams: get().cutFillParams,
      });
      const spotDepthGridGeoJson = buildCutFillSpotDepthGrid(grid, workerResult.cutFillGrid);
      const externalCatchment = analyzeExternalCatchmentInflows(grid, workerResult.hydrology);
      const padSolarAudits = computePadWinterSunHours(grid, validPads);

      set({
        demGrid: grid,
        demRevision: get().demRevision + 1,
        slopePct: workerResult.slopePct,
        slopeBreakdown: workerResult.slopeBreakdown,
        hydrology: workerResult.hydrology,
        contoursGeoJson: workerResult.contoursGeoJson,
        proposedGrid: workerResult.proposedGrid,
        cutFillGrid: workerResult.cutFillGrid,
        cutFillStats: workerResult.cutFillStats,
        retainingSummary,
        spotDepthGridGeoJson,
        subsurfaceStrata,
        externalCatchment,
        padSolarAudits,
        paretoOptions: [],
        stressTestReport: null,
        suitabilityGrid: workerResult.suitabilityGrid,
        siteAwareness,
        designPads: validPads,
        flowThresholdCells: defaultThresholdCells,
        lensImageUrl,
        profileData: nextProfileData,
        costEstimate,
        isAnalysing: false,
        statusMessage: null,
        errorMessage: null,
      });

      syncSessionSnapshot(get);

      const sourceToastName =
        grid.sourceType === 'qld-lidar'
          ? `QLD Public LiDAR (${grid.cellSizeX.toFixed(1)}m AHD)`
          : grid.sourceType === 'nsw-lidar'
            ? `NSW Public LiDAR (${grid.cellSizeX.toFixed(1)}m AHD)`
            : grid.sourceType === 'local-geotiff'
              ? 'Uploaded Survey GeoTIFF'
              : grid.sourceType === 'local-survey'
                ? grid.sourceLabel
                : 'Google GEM-15 (15m EGM96)';

      get().showToast(
        `Analysed ${workerResult.cutFillStats.siteAreaHa.toFixed(2)} ha via ${sourceToastName}`,
        'success',
      );
    } catch (err) {
      if (mySeq !== analyseSeq) return;
      const message = err instanceof Error ? err.message : String(err);
      set({
        isAnalysing: false,
        statusMessage: null,
        errorMessage: message,
      });
      get().showToast(message, 'error');
    }
  },

  loadShowcaseSite: async (showcaseId, open3D = false) => {
    const preset = AU_SHOWCASE_SITES.find((s) => s.id === showcaseId);
    if (!preset) return;
    set({
      sitePolygon: preset.polygon,
      designPads: [],
      selectedPadId: null,
      pinnedScenario: null,
      undoStack: [],
      redoStack: [],
      toolMode: 'inspect',
      inspectorOpen: true,
      inspectorTab: 'terrain',
    });
    get().requestFlyTo({ bounds: computeBounds(preset.polygon.ring) });
    await get().analyseSite(preset.polygon);
    if (open3D && get().demGrid) {
      get().setModal3DOpen(true, 'default');
    }
  },

  loadLocalGeoTiffFile: async (file) => {
    const mySeq = ++analyseSeq;
    set({
      isAnalysing: true,
      pinnedScenario: null,
      errorMessage: null,
      statusMessage: `Loading ${file.name}...`,
      inspectorOpen: true,
    });

    try {
      const { grid, siteRingWgs84 } = await loadLocalGeoTiff(file, undefined, (msg) => {
        if (mySeq === analyseSeq) set({ statusMessage: msg });
      });

      if (mySeq !== analyseSeq) return;

      const sitePolygon: SitePolygon = {
        ring: siteRingWgs84,
        name: file.name.replace(/\.(tif|tiff)$/i, ''),
      };

      const cellAreaHa = (grid.cellSizeX * grid.cellSizeY) / 10000;
      const defaultThresholdCells = Math.max(
        8,
        Math.min(400, Math.round(0.25 / Math.max(1e-5, cellAreaHa))),
      );

      set({ statusMessage: 'Computing terrain, D8 drainage & bulk cut/fill...' });
      const cur = get();
      const workerResult = await terrainWorker.initGrid({
        grid,
        lensMode: cur.lensMode,
        hillshadeParams: cur.hillshadeParams,
        contourInterval: cur.contourInterval,
        flowThresholdCells: defaultThresholdCells,
        cutFillParams: cur.cutFillParams,
        designPads: [],
      });

      if (mySeq !== analyseSeq) return;

      const lensImageUrl = rgbaToDataUrl(
        workerResult.lensRgba,
        workerResult.width,
        workerResult.height,
        grid,
      );

      const curGeo = get().geotechConfig;
      const subsurfaceStrata = curGeo.enabled
        ? computeSubsurfaceStrata(grid, workerResult.cutFillGrid, curGeo)
        : null;

      const costEstimate = recomputeCostEstimate({
        slopeBreakdown: workerResult.slopeBreakdown,
        hydrology: workerResult.hydrology,
        cutFillStats: workerResult.cutFillStats,
        costRates: get().costRates,
        subsurfaceStrata,
      });

      const siteAwareness = generateSiteAwarenessReport({
        grid,
        slopePct: workerResult.slopePct,
        slopeBreakdown: workerResult.slopeBreakdown,
        hydrology: workerResult.hydrology,
        cutFillStats: workerResult.cutFillStats,
        costEstimate,
        suitabilityGrid: workerResult.suitabilityGrid,
      });

      const retainingSummary = analyzeStructuralRetainingWalls({
        grid,
        proposedGrid: workerResult.proposedGrid,
        designPads: [],
        cutFillParams: get().cutFillParams,
      });
      const spotDepthGridGeoJson = buildCutFillSpotDepthGrid(grid, workerResult.cutFillGrid);
      const externalCatchment = analyzeExternalCatchmentInflows(grid, workerResult.hydrology);
      const padSolarAudits = computePadWinterSunHours(grid, []);

      set({
        sitePolygon,
        demGrid: grid,
        demRevision: get().demRevision + 1,
        slopePct: workerResult.slopePct,
        slopeBreakdown: workerResult.slopeBreakdown,
        hydrology: workerResult.hydrology,
        contoursGeoJson: workerResult.contoursGeoJson,
        proposedGrid: workerResult.proposedGrid,
        cutFillGrid: workerResult.cutFillGrid,
        cutFillStats: workerResult.cutFillStats,
        retainingSummary,
        spotDepthGridGeoJson,
        subsurfaceStrata,
        externalCatchment,
        padSolarAudits,
        progressReconciliation: null,
        showProgressDiff: false,
        paretoOptions: [],
        stressTestReport: null,
        suitabilityGrid: workerResult.suitabilityGrid,
        siteAwareness,
        designPads: [],
        gradingFeatures: [],
        selectedPadId: null,
        undoStack: [],
        redoStack: [],
        flowThresholdCells: defaultThresholdCells,
        lensImageUrl,
        costEstimate,
        profileLine: null,
        profileData: null,
        isAnalysing: false,
        statusMessage: null,
        errorMessage: null,
      });

      get().requestFlyTo({ bounds: computeBounds(siteRingWgs84) });
      get().showToast(`Loaded local survey: ${file.name} (${grid.cellSizeX.toFixed(2)}m GSD)`, 'success');
    } catch (err) {
      if (mySeq !== analyseSeq) return;
      const message = err instanceof Error ? err.message : String(err);
      set({
        isAnalysing: false,
        statusMessage: null,
        errorMessage: `Failed to read GeoTIFF: ${message}`,
      });
      get().showToast(`GeoTIFF error: ${message}`, 'error');
    }
  },

  loadLocalSurveyFile: async (file) => {
    const lower = file.name.toLowerCase();
    if (lower.endsWith('.json')) {
      await get().importGradingPatchFile(file);
      return;
    }
    if (lower.endsWith('.tif') || lower.endsWith('.tiff')) {
      await get().loadLocalGeoTiffFile(file);
      return;
    }

    const mySeq = ++analyseSeq;
    const prevState = get();
    set({
      isAnalysing: true,
      pinnedScenario: null,
      errorMessage: null,
      statusMessage: `Gridding survey points from ${file.name}...`,
      inspectorOpen: true,
    });

    try {
      const parsed = await parseSurveySurfaceFile(file, {
        existingSitePolygon: prevState.sitePolygon,
        preferredMgaEpsg: prevState.preferredSurveyMgaEpsg,
        fallbackCenterLngLat: prevState.cursorLngLat ?? [144.9631, -37.8136],
      });

      if (mySeq !== analyseSeq) return;

      const { grid, sitePolygon, pointCount, formatLabel } = parsed;
      const cellAreaHa = (grid.cellSizeX * grid.cellSizeY) / 10000;
      const defaultThresholdCells = Math.max(
        8,
        Math.min(400, Math.round(0.25 / Math.max(1e-5, cellAreaHa))),
      );

      set({ statusMessage: `Interpolated ${pointCount.toLocaleString()} pts — computing terrain, drainage & cut/fill...` });
      const cur = get();
      const workerResult = await terrainWorker.initGrid({
        grid,
        lensMode: cur.lensMode,
        hillshadeParams: cur.hillshadeParams,
        contourInterval: cur.contourInterval,
        flowThresholdCells: defaultThresholdCells,
        cutFillParams: cur.cutFillParams,
        designPads: [],
        gradingFeatures: [],
      });

      if (mySeq !== analyseSeq) return;

      const lensImageUrl = rgbaToDataUrl(
        workerResult.lensRgba,
        workerResult.width,
        workerResult.height,
        grid,
      );

      const curGeo = get().geotechConfig;
      const subsurfaceStrata = curGeo.enabled
        ? computeSubsurfaceStrata(grid, workerResult.cutFillGrid, curGeo)
        : null;

      const costEstimate = recomputeCostEstimate({
        slopeBreakdown: workerResult.slopeBreakdown,
        hydrology: workerResult.hydrology,
        cutFillStats: workerResult.cutFillStats,
        costRates: get().costRates,
        subsurfaceStrata,
      });

      const siteAwareness = generateSiteAwarenessReport({
        grid,
        slopePct: workerResult.slopePct,
        slopeBreakdown: workerResult.slopeBreakdown,
        hydrology: workerResult.hydrology,
        cutFillStats: workerResult.cutFillStats,
        costEstimate,
        suitabilityGrid: workerResult.suitabilityGrid,
      });

      const retainingSummary = analyzeStructuralRetainingWalls({
        grid,
        proposedGrid: workerResult.proposedGrid,
        designPads: [],
        cutFillParams: get().cutFillParams,
      });
      const spotDepthGridGeoJson = buildCutFillSpotDepthGrid(grid, workerResult.cutFillGrid);
      const externalCatchment = analyzeExternalCatchmentInflows(grid, workerResult.hydrology);
      const padSolarAudits = computePadWinterSunHours(grid, []);

      set({
        sitePolygon,
        demGrid: grid,
        demRevision: get().demRevision + 1,
        slopePct: workerResult.slopePct,
        slopeBreakdown: workerResult.slopeBreakdown,
        hydrology: workerResult.hydrology,
        contoursGeoJson: workerResult.contoursGeoJson,
        proposedGrid: workerResult.proposedGrid,
        cutFillGrid: workerResult.cutFillGrid,
        cutFillStats: workerResult.cutFillStats,
        retainingSummary,
        spotDepthGridGeoJson,
        subsurfaceStrata,
        externalCatchment,
        padSolarAudits,
        progressReconciliation: null,
        showProgressDiff: false,
        paretoOptions: [],
        stressTestReport: null,
        suitabilityGrid: workerResult.suitabilityGrid,
        siteAwareness,
        designPads: [],
        gradingFeatures: [],
        selectedPadId: null,
        undoStack: [],
        redoStack: [],
        flowThresholdCells: defaultThresholdCells,
        lensImageUrl,
        costEstimate,
        profileLine: null,
        profileData: null,
        isAnalysing: false,
        statusMessage: null,
        errorMessage: null,
      });

      syncSessionSnapshot(get);
      get().requestFlyTo({ bounds: computeBounds(sitePolygon.ring) });
      get().showToast(
        `Gridded ${formatLabel} survey (${pointCount.toLocaleString()} pts → ${grid.cellSizeX.toFixed(1)}m GSD · EPSG:${grid.epsg})`,
        'success',
      );
    } catch (err) {
      if (mySeq !== analyseSeq) return;
      const message = err instanceof Error ? err.message : String(err);
      set({
        isAnalysing: false,
        statusMessage: null,
        errorMessage: `Survey import error: ${message}`,
      });
      get().showToast(`Survey import error: ${message}`, 'error');
    }
  },

  importGradingPatchFile: async (file) => {
    const cur = get();
    if (!cur.demGrid) {
      cur.showToast('Load or analyse a site first before importing a .cutsheet.json grading patch.', 'error');
      return;
    }
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as CutSheetTerrainPatch;
      // Validate dimensions, EPSG, and MGA2020 origin strictly against active site
      applyGradingPatch(cur.demGrid, parsed);
      const features = Array.isArray(parsed.gradingFeatures) ? parsed.gradingFeatures : [];
      pushUndoSnapshot(get, set, `Import patch (${file.name})`);
      set({ gradingFeatures: features.slice(-40) });
      runWorkerCutFillSync(get, set, cur.cutFillParams, cur.designPads, features.slice(-40));
      cur.showToast(
        `Applied terrain patch ${file.name} (${parsed.indices.length.toLocaleString()} modified cells · ${features.length} sculpt features)`,
        'success',
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Invalid CutSheet terrain patch JSON.';
      cur.showToast(`Patch import error: ${message}`, 'error');
    }
  },

  setLensMode: (lensMode) => {
    set({ lensMode });
    const { demGrid, hillshadeParams } = get();
    if (!demGrid) return;
    const seq = ++lensSeq;
    void terrainWorker.renderLens(lensMode, hillshadeParams, true).then((res) => {
      if (seq !== lensSeq) return;
      set({ lensImageUrl: rgbaToDataUrl(res.lensRgba, res.width, res.height, get().demGrid) });
    });
  },

  setLensOpacity: (lensOpacity) => set({ lensOpacity: clampNum(lensOpacity, 0.1, 1, 0.78) }),

  setHillshadeParams: (patch) => {
    const cur = get().hillshadeParams;
    const next: HillshadeParams = {
      exaggeration: clampNum(patch.exaggeration, 1, 15, cur.exaggeration),
      azimuth: clampNum(patch.azimuth, 0, 360, cur.azimuth),
      altitude: clampNum(patch.altitude, 5, 85, cur.altitude),
    };
    set({ hillshadeParams: next });
    const { demGrid, lensMode } = get();
    if (!demGrid) return;
    const seq = ++lensSeq;
    void terrainWorker.renderLens(lensMode, next, true).then((res) => {
      if (seq !== lensSeq) return;
      set({ lensImageUrl: rgbaToDataUrl(res.lensRgba, res.width, res.height, get().demGrid) });
    });
  },

  setShowContours: (showContours) => set({ showContours }),

  setContourInterval: (contourInterval) => {
    set({ contourInterval });
    if (!get().demGrid) return;
    const seq = ++contourSeq;
    void terrainWorker.updateContours(contourInterval).then((res) => {
      if (seq !== contourSeq) return;
      set({ contoursGeoJson: res.contoursGeoJson });
    });
  },

  setShowStreamlines: (showStreamlines) => set({ showStreamlines }),
  setShowBasins: (showBasins) => set({ showBasins }),

  setFlowThresholdCells: (flowThresholdCells) => {
    const safe = clampNum(flowThresholdCells, 4, 1000, 22);
    set({ flowThresholdCells: safe });
    const { demGrid, hydrology } = get();
    if (!demGrid || !hydrology) return;
    const seq = ++streamSeq;
    void terrainWorker.updateStreamlines(safe).then((res) => {
      if (seq !== streamSeq) return;
      const curHydro = get().hydrology;
      if (!curHydro) return;
      set({
        hydrology: {
          ...curHydro,
          streamlinesGeoJson: res.streamlinesGeoJson,
        },
      });
    });
  },

  setCutFillParams: (patch) => {
    const cur = get().cutFillParams;
    pushUndoSnapshot(
      get,
      set,
      patch.gradingMode && patch.gradingMode !== cur.gradingMode
        ? `Grading mode → ${patch.gradingMode}`
        : 'Adjust earthworks grading',
      patch.gradingMode === undefined,
    );
    const resolvedFixedRl =
      patch.fixedDatumRlM !== undefined
        ? patch.fixedDatumRlM !== null && Number.isFinite(patch.fixedDatumRlM)
          ? patch.fixedDatumRlM
          : null
        : patch.targetRatio !== undefined
          ? null
          : (cur.fixedDatumRlM ?? null);

    const next: CutFillParams = {
      targetRatio: clampNum(patch.targetRatio, 0.5, 2.5, cur.targetRatio),
      gradingMode: patch.gradingMode ?? cur.gradingMode,
      maxGradePct: clampNum(patch.maxGradePct, 0.5, 20, cur.maxGradePct),
      terraceBenchWidthM: clampNum(patch.terraceBenchWidthM, 10, 100, cur.terraceBenchWidthM),
      terraceMaxWallM: clampNum(patch.terraceMaxWallM, 0.4, 5, cur.terraceMaxWallM),
      fixedDatumRlM: resolvedFixedRl,
    };
    set({ cutFillParams: next });
    runWorkerCutFillSync(get, set, next, get().designPads);
  },

  setCostRates: (patch) => {
    const cur = get().costRates;
    pushUndoSnapshot(get, set, 'Update civil cost rates', true);
    const nextRates: CivilCostRates = {
      bulkCutToFillAudPerM3: clampNum(patch.bulkCutToFillAudPerM3, 0, 5000, cur.bulkCutToFillAudPerM3),
      spoilExportAudPerM3: clampNum(patch.spoilExportAudPerM3, 0, 5000, cur.spoilExportAudPerM3),
      fillImportAudPerM3: clampNum(patch.fillImportAudPerM3, 0, 5000, cur.fillImportAudPerM3),
      rockAllowancePct: clampNum(patch.rockAllowancePct, 0, 100, cur.rockAllowancePct),
      rockExtraAudPerM3: clampNum(patch.rockExtraAudPerM3, 0, 5000, cur.rockExtraAudPerM3),
      topsoilStripAudPerM2: clampNum(patch.topsoilStripAudPerM2, 0, 500, cur.topsoilStripAudPerM2),
      retainingWallAudPerM2: clampNum(patch.retainingWallAudPerM2, 0, 10000, cur.retainingWallAudPerM2),
      targetLotsPerHa: clampNum(patch.targetLotsPerHa, 1, 120, cur.targetLotsPerHa),
    };
    const latest = get();
    const costEstimate = recomputeCostEstimate({
      slopeBreakdown: latest.slopeBreakdown,
      hydrology: latest.hydrology,
      cutFillStats: latest.cutFillStats,
      costRates: nextRates,
      subsurfaceStrata: latest.subsurfaceStrata,
    });
    set({ costRates: nextRates, costEstimate });
    syncSessionSnapshot(get);
  },

  pinCurrentScenario: () => {
    const { cutFillParams, cutFillStats, costEstimate, designPads } = get();
    if (!cutFillStats || !costEstimate) return;
    const modeNames: Record<CutFillParams['gradingMode'], string> = {
      'best-fit': 'Best-Fit',
      'max-grade': `Max ${cutFillParams.maxGradePct.toFixed(0)}%`,
      'flat-pad': 'Flat Pad',
      'auto-terrace': `Terrace ${cutFillParams.terraceBenchWidthM}m`,
    };
    const padTag = designPads.length > 0 ? ` + ${designPads.length} Pad${designPads.length > 1 ? 's' : ''}` : '';
    const scenario: EarthworksScenario = {
      label: `${modeNames[cutFillParams.gradingMode]}${padTag} (${cutFillParams.targetRatio.toFixed(2)}:1)`,
      gradingMode: cutFillParams.gradingMode,
      targetRatio: cutFillParams.targetRatio,
      totalCutM3: cutFillStats.totalCutM3,
      totalFillM3: cutFillStats.totalFillM3,
      netSpoilM3: cutFillStats.netSpoilM3,
      retainingWallLengthM: costEstimate.retainingWallLengthEstM,
      totalSiteworksAud: costEstimate.totalSiteworksAud,
      developabilityScore: costEstimate.developability.score,
    };
    set({ pinnedScenario: scenario });
    get().showToast(`Pinned Scenario A: ${scenario.label}`, 'info');
  },

  clearPinnedScenario: () => set({ pinnedScenario: null }),

  copyShareLink: async () => {
    const { sitePolygon, cutFillParams, costRates, designPads, showToast } = get();
    if (!sitePolygon) {
      showToast('Draw or select a site first to create a shareable link.', 'error');
      return;
    }
    const url = buildShareableSiteUrl({ sitePolygon, cutFillParams, costRates, designPads });
    window.history.replaceState(null, '', url);
    try {
      await navigator.clipboard.writeText(url);
      showToast('Copied shareable site URL to clipboard', 'success');
    } catch {
      showToast('Updated URL hash — copy the address bar to share this site', 'info');
    }
  },

  restoreFromShareHash: () => {
    const hash = typeof window !== 'undefined' ? window.location.hash : '';
    if (hash && hash.includes('site=')) {
      const shared = parseSharedSiteFromHash();
      if (!shared) {
        try {
          window.history.replaceState(null, '', window.location.pathname + window.location.search);
        } catch {
          // ignore history errors
        }
        get().showToast('Ignored invalid or malformed #site link.', 'info');
        return;
      }
      const cur = get();
      set({
        cutFillParams: { ...cur.cutFillParams, ...shared.cutFillParams },
        costRates: { ...cur.costRates, ...shared.costRates },
        designPads: shared.designPads ?? [],
        selectedPadId: shared.designPads?.[0]?.id ?? null,
      });
      get().requestFlyTo({ bounds: computeBounds(shared.sitePolygon.ring) });
      void get().analyseSite(shared.sitePolygon);
      return;
    }

    // No explicit #site hash: recover active tab session across browser reloads (incognito starts clean)
    const cur = get();
    if (cur.sitePolygon || cur.isAnalysing) return;
    const restored = loadSiteSession();
    if (!restored) return;
    set({
      cutFillParams: { ...cur.cutFillParams, ...restored.cutFillParams },
      costRates: { ...cur.costRates, ...restored.costRates },
      designPads: restored.designPads ?? [],
      selectedPadId: restored.designPads?.[0]?.id ?? null,
    });
    get().requestFlyTo({ bounds: computeBounds(restored.sitePolygon.ring) });
    void get().analyseSite(restored.sitePolygon);
  },
}));
