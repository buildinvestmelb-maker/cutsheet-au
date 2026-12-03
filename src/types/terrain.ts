export type ToolMode =
  | 'inspect'
  | 'snap-parcel'
  | 'amalgamate'
  | 'draw-polygon'
  | 'draw-rect'
  | 'draw-profile'
  | 'add-borehole';

export type LensMode =
  | 'hillshade'
  | 'slope'
  | 'aspect'
  | 'elevation'
  | 'sweetspot'
  | 'canopy'
  | 'cutfill';

export type BasemapMode = 'satellite' | 'dark';

export type GradingMode = 'best-fit' | 'max-grade' | 'flat-pad' | 'auto-terrace';

export type InspectorTab = 'terrain' | 'drainage' | 'earthworks';

export type DemSourceType = 'gem15' | 'qld-lidar' | 'nsw-lidar' | 'local-geotiff' | 'local-survey';

export type ElevationVerticalDatum = 'AHD' | 'EGM96' | 'LOCAL';

export type ContourInterval = 0.5 | 1 | 2 | 5;

export interface LngLat {
  lng: number;
  lat: number;
}

export interface ParcelInfo {
  /** State-standard legal identifier (VIC SPI, NSW Lot//DP, QLD LotPlan, WA Land ID, TAS PID, ACT Block/Sec, NT LAIS) */
  spi: string;
  /** Short label for the legal identifier */
  identifierLabel?: string;
  lotNumber: string | null;
  planNumber: string | null;
  pfi: string;
  lgaCode: string | null;
  state?: AustralianStateCode;
  agency?: string;
  address?: string | null;
  tenure?: string | null;
}

/** Backwards-compatible alias for ParcelInfo */
export type VicmapParcelInfo = ParcelInfo;

export interface SitePolygon {
  /** Closed or unclosed ring of [lng, lat] coordinates in WGS84 */
  ring: [number, number][];
  name?: string;
  parcel?: VicmapParcelInfo | null;
}

export interface AmalgamatedLot {
  id: string;
  name: string;
  state: AustralianStateCode;
  parcel: ParcelInfo;
  ring: [number, number][];
  areaM2: number;
  acquisitionPriceAud: number;
}

export interface AmalgamationUnlockBadge {
  label: string;
  detail: string;
  unlocked: boolean;
}

export interface SiteAmalgamationSummary {
  lotCount: number;
  isContiguous: boolean;
  componentCount: number;
  totalAreaM2: number;
  totalAreaHa: number;
  totalAcquisitionAud: number;
  blendedLandRatePerM2: number;
  frontageM: number;
  depthM: number;
  orientationDeg: number;
  mergedRing: [number, number][];
  /** Individual lot rings preserved for dashed internal boundary visualization */
  constituentRings: { id: string; name: string; spi: string; ring: [number, number][] }[];
  unlocks: AmalgamationUnlockBadge[];
  warning: string | null;
}

export interface SandboxPlanOverlay {
  id: string;
  fileName: string;
  kind: 'raster' | 'vector';
  visible: boolean;
  opacity: number;
  locked: boolean;
  editPins: boolean;
  imageUrl?: string;
  /** [TL, TR, BR, BL] WGS84 corners for MapLibre image overlay */
  corners?: [
    [number, number],
    [number, number],
    [number, number],
    [number, number],
  ];
  /** Base unrotated corners for smooth rotation/scale slider transforms */
  baseCorners?: [
    [number, number],
    [number, number],
    [number, number],
    [number, number],
  ];
  rotationDeg: number;
  scalePct: number;
  vectorGeoJson?: GeoJSON.FeatureCollection;
  entityCount?: number;
}

/**
 * Interactive 2D/3D Custom Graded Building Pad / Bench with Cut & Fill Batters or Retaining Walls.
 */
export interface DesignPad {
  id: string;
  name: string;
  /** Center in native metric coordinates (easting, northing) */
  centerEasting: number;
  centerNorthing: number;
  /** Grid UV [u, v] in [0..1] */
  u: number;
  v: number;
  widthM: number;
  depthM: number;
  rotationDeg: number;
  /** Target finished pad level (m in active datum) */
  targetElevationM: number;
  /** Cut batter slope H:V (e.g. 2 = 1V:2H; 0 = vertical retaining wall) */
  cutBatterRatio: number;
  /** Fill batter slope H:V (e.g. 2 = 1V:2H; 0 = vertical retaining wall) */
  fillBatterRatio: number;
  /** Optional per-edge batter override H:V (0 = vertical retaining wall; undefined = use pad cut/fill default) */
  edgeBatters?: {
    n?: number;
    e?: number;
    s?: number;
    w?: number;
  };
}

export interface DesignPadVolumeSummary {
  padId: string;
  cutM3: number;
  fillM3: number;
  netM3: number;
  retainingWallAreaM2: number;
}

export interface StacTileInfo {
  cellId: string;
  groupId: string;
  epsg: number;
  bbox: [number, number, number, number];
  dtmUrl: string;
  dsmUrl: string;
  itemUrl: string;
}

export interface DemGridData {
  sourceType: DemSourceType;
  sourceLabel: string;
  epsg: number;
  projString: string;
  width: number;
  height: number;
  cellSizeX: number;
  cellSizeY: number;
  originX: number;
  originY: number;
  maxX: number;
  minY: number;
  wgs84Corners: [
    [number, number],
    [number, number],
    [number, number],
    [number, number],
  ];
  dtm: Float32Array;
  dsm: Float32Array;
  dsmMean: Float32Array;
  ndsm: Float32Array;
  siteMask: Uint8Array;
  siteRingMetric: [number, number][];
  polygonAreaM2: number;
  sitePixelCount: number;
  minDtm: number;
  maxDtm: number;
  maxNdsm: number;
  hasDsm: boolean;
  verticalDatum?: ElevationVerticalDatum;
  attribution?: string;
  nativeGsdM?: number;
  tiles: StacTileInfo[];
}

export type AustralianStateCode = 'NSW' | 'VIC' | 'QLD' | 'WA' | 'SA' | 'TAS' | 'ACT' | 'NT';

export interface AspectBreakdown {
  n: number;
  ne: number;
  e: number;
  se: number;
  s: number;
  sw: number;
  w: number;
  nw: number;
  flat: number;
  dominantLabel: string;
}

export interface SlopeBreakdown {
  flatPct: number; // 0-5%
  moderatePct: number; // 5-10%
  benchingPct: number; // 10-15%
  steepPct: number; // >15%
  flatHa: number;
  moderateHa: number;
  benchingHa: number;
  steepHa: number;
  avgSlopePct: number;
  maxSlopePct: number;
  canopyCoverOver2mPct: number;
  canopyCoverOver5mPct: number;
  lowConfidenceHa: number;
  aspect?: AspectBreakdown;
}

export interface BasinFeature {
  id: number;
  lng: number;
  lat: number;
  easting: number;
  northing: number;
  areaM2: number;
  volumeM3: number;
  maxDepthM: number;
  ringWgs84: [number, number][];
}

export interface HydrologyResult {
  flowAccum: Float32Array;
  depressionDepth: Float32Array;
  maxAccum: number;
  streamlinesGeoJson: GeoJSON.FeatureCollection<GeoJSON.LineString>;
  basins: BasinFeature[];
  basinsGeoJson: GeoJSON.FeatureCollection<GeoJSON.Polygon>;
  basinPointsGeoJson: GeoJSON.FeatureCollection<GeoJSON.Point>;
  totalDepressionVolumeM3: number;
}

export interface CutFillParams {
  targetRatio: number; // 0.80 - 1.40, default 1.10
  gradingMode: GradingMode;
  maxGradePct: number; // 0.5 - 15%
  terraceBenchWidthM: number; // 18 - 60m, default 32m
  terraceMaxWallM: number; // 0.6 - 3.0m, default 1.2m
  /** Optional explicit bulk datum RL override (m) triggered by RL Sensitivity Curve */
  fixedDatumRlM?: number | null;
}

export interface CutFillStats {
  siteAreaM2: number;
  siteAreaHa: number;
  totalCutM3: number;
  totalFillM3: number;
  netSpoilM3: number;
  actualRatio: number;
  truckLoadsNet: number;
  truckLoadsCut: number;
  maxCutDepthM: number;
  maxFillDepthM: number;
  avgExistingSlopePct: number;
  designGradePct: number;
  planeDatumM: number;
  planeSlopeX: number;
  planeSlopeY: number;
  planeOriginX: number;
  planeOriginY: number;
  terraceCount: number;
  retainingWallLengthM: number;
  retainingWallAreaM2: number;
  retainingWallMaxHeightM: number;
  padVolumes?: DesignPadVolumeSummary[];
}

export interface CutFillResult {
  proposedGrid: Float32Array;
  cutFillGrid: Float32Array;
  stats: CutFillStats;
}

export interface CivilCostRates {
  bulkCutToFillAudPerM3: number;
  spoilExportAudPerM3: number;
  fillImportAudPerM3: number;
  rockAllowancePct: number;
  rockExtraAudPerM3: number;
  topsoilStripAudPerM2: number;
  retainingWallAudPerM2: number;
  targetLotsPerHa: number;
}

export interface DevelopabilityScore {
  score: number; // 0 - 100
  rating: 'Optimal' | 'Moderate' | 'Constrained' | 'High Risk';
  tone: 'emerald' | 'amber' | 'orange' | 'red';
  summary: string;
}

export interface CivilCostEstimate {
  bulkEarthworksAud: number;
  netSpoilAud: number;
  rockContingencyAud: number;
  topsoilStripAud: number;
  retainingWallAud: number;
  retainingWallLengthEstM: number;
  retainingWallAreaEstM2: number;
  totalSiteworksAud: number;
  costPerHaAud: number;
  usableHa: number;
  usablePct: number;
  developability: DevelopabilityScore;
}

export interface EarthworksScenario {
  label: string;
  gradingMode: GradingMode;
  targetRatio: number;
  totalCutM3: number;
  totalFillM3: number;
  netSpoilM3: number;
  retainingWallLengthM: number;
  totalSiteworksAud: number;
  developabilityScore: number;
}

export interface HillshadeParams {
  exaggeration: number; // 1 - 15
  azimuth: number; // 0 - 360
  altitude: number; // 5 - 85
}

export interface HoverSample {
  lng: number;
  lat: number;
  easting: number;
  northing: number;
  dtmM: number | null;
  dsmM: number | null;
  ndsmM: number | null;
  slopePct: number | null;
  cutFillM: number | null;
  flowAccumHa: number | null;
  insideSite: boolean;
}

export interface ProfilePoint {
  distanceM: number;
  lng: number;
  lat: number;
  dtmM: number | null;
  dsmM: number | null;
  proposedM: number | null;
}

export interface ProfileData {
  line: [[number, number], [number, number]];
  totalDistanceM: number;
  points: ProfilePoint[];
  minDtmM: number;
  maxDtmM: number;
  avgGradePct: number;
  maxGradePct: number;
  netElevationDiffM: number;
  cumulativeGainM: number;
  cumulativeLossM: number;
}

export interface ProfileSightlineResult {
  visibleFlags: boolean[];
  visiblePct: number;
  firstBlockerIdx: number;
  firstBlockerDistanceM: number | null;
  firstBlockerElevationM: number | null;
  firstBlockerLngLat: [number, number] | null;
  observerEyeRlM: number;
  targetEndRlM: number;
  surfaceMode: 'dtm' | 'proposed' | 'dsm';
}

export interface RlSensitivityPoint {
  rlM: number;
  offsetFromCurrentM: number;
  cutM3: number;
  fillM3: number;
  netM3: number;
  estEarthworksAud: number;
}

export interface RlSensitivityCurve {
  points: RlSensitivityPoint[];
  zeroSpoilRlM: number;
  currentRlM: number;
}

export interface CutSheetTerrainPatch {
  kind: 'cutsheet-au:terrain-patch';
  version: 1;
  siteName: string;
  epsg: number;
  verticalDatum: ElevationVerticalDatum;
  width: number;
  height: number;
  originX: number;
  originY: number;
  cellSizeX: number;
  cellSizeY: number;
  scaleM: number;
  offsetM: number;
  /** Changed cell indices within the width*height grid */
  indices: number[];
  /** Int16-quantized proposed elevations for changed indices: z = q * scaleM + offsetM */
  qValues: number[];
  gradingFeatures: GradingSculptFeature[];
}

export interface OSInitPayload {
  lat?: number;
  lng?: number;
  address?: string;
  lga?: string;
  polygonGeoJson?:
    | GeoJSON.Polygon
    | GeoJSON.Feature<GeoJSON.Polygon>
    | GeoJSON.FeatureCollection;
}

export interface AwarenessFlag {
  id: string;
  severity: 'positive' | 'info' | 'caution' | 'hazard';
  title: string;
  detail: string;
  metric: string;
}

export interface AwarenessCallout3D {
  id: string;
  kind: 'sweetspot' | 'crest' | 'ponding' | 'steep';
  label: string;
  metric: string;
  u: number;
  v: number;
  easting: number;
  northing: number;
  elevM: number;
}

export interface OptimalPadCandidate {
  u: number;
  v: number;
  easting: number;
  northing: number;
  widthM: number;
  depthM: number;
  targetElevationM: number;
  suitabilityScore: number;
  estCutM3: number;
  estFillM3: number;
  estNetM3: number;
  meanSlopePct: number;
  dominantAspect: string;
  flowClearanceScore: number;
  rationale: string;
}

export interface SiteAwarenessReport {
  headline: string;
  suitabilityMean: number;
  suitabilityPeak: number;
  sweetSpotAreaHa: number;
  datumNote: string;
  flags: AwarenessFlag[];
  callouts: AwarenessCallout3D[];
  optimalPad: OptimalPadCandidate | null;
}

export interface RetainingWallSegment {
  id: string;
  padId: string;
  padName: string;
  edgeSide: 'N' | 'E' | 'S' | 'W' | 'TERRACE';
  /** Start & end in native metric CRS [easting, northing] */
  startMetric: [number, number];
  endMetric: [number, number];
  /** Start & end in WGS84 [lng, lat] */
  startWgs84: [number, number];
  endWgs84: [number, number];
  lengthM: number;
  heightM: number;
  baseZ: number;
  topZ: number;
  /** 'gt1m' = 1.0m–2.0m structural engineering threshold; 'gt2m' = >2.0m heavy engineered wall */
  tier: 'gt1m' | 'gt2m';
  kind: 'cut' | 'fill';
  /** True when pad batter is explicitly set to vertical retaining (0) or auto-terrace step */
  isVerticalWall: boolean;
}

export interface StructuralRetainingSummary {
  /** Total linear metres of retaining/step edge > 1.0 m (includes > 2.0 m) */
  gt1mLengthM: number;
  /** Linear metres of retaining/step edge between 1.0 m and 2.0 m */
  band1to2mLengthM: number;
  /** Linear metres of heavy retaining/step edge > 2.0 m */
  gt2mLengthM: number;
  maxHeightM: number;
  totalFaceAreaM2: number;
  segments: RetainingWallSegment[];
  geoJson: GeoJSON.FeatureCollection<GeoJSON.LineString>;
  labelPointsGeoJson: GeoJSON.FeatureCollection<GeoJSON.Point>;
}

export interface SavedSiteMetricsSnapshot {
  areaHa: number;
  reliefM: number;
  avgSlopePct: number;
  usableUnder15Pct: number;
  sweetSpotHa: number;
  pondingM3: number;
  totalCutM3: number;
  totalFillM3: number;
  netSpoilM3: number;
  retainingGt1mM: number;
  retainingGt2mM: number;
  retainingMaxM: number;
  gradingScore: number;
  estSiteworksAud: number;
  costPerHaAud: number;
  sourceLabel: string;
  resolutionM: number;
  verticalDatum: ElevationVerticalDatum;
  padCount: number;
  gradingMode: GradingMode;
}

export interface SavedSiteRecord {
  id: string;
  name: string;
  savedAtIso: string;
  sitePolygon: SitePolygon;
  cutFillParams: CutFillParams;
  costRates: CivilCostRates;
  designPads: DesignPad[];
  metrics: SavedSiteMetricsSnapshot;
}

/** Committed 3D civil/hydraulic earthworks sculpt feature (bund, swale, basin, benched pit, flatten, or smooth) */
export interface GradingSculptFeature {
  id: string;
  kind: 'bund' | 'swale' | 'basin' | 'benched-pit' | 'flatten' | 'smooth';
  centerEasting: number;
  centerNorthing: number;
  radiusM: number;
  /** Positive = earth bund/fill (+m), Negative = carved swale/basin/pit (-m) */
  heightDeltaM: number;
  /** Optional bench step height (m) for stepped excavation pits/basins (e.g. 1.5 m or 3.0 m) */
  stepHeightM?: number;
  /** Optional natural angle of repose (deg, default 34 deg) for raised fill relaxation */
  reposeAngleDeg?: number;
  /** Optional flat target elevation (m) for 'flatten' brush */
  targetRlM?: number;
  label: string;
}

/** Geotech borehole subsurface horizon measurement (depths below existing ground surface in metres) */
export interface GeotechBorehole {
  id: string;
  label: string;
  easting: number;
  northing: number;
  lng: number;
  lat: number;
  topsoilDepthM: number;
  weatheredRockDepthM: number;
  hardRockDepthM: number;
}

export interface GeotechConfig {
  enabled: boolean;
  topsoilDepthM: number;
  weatheredRockDepthM: number;
  hardRockDepthM: number;
  weatheredRockRateAudPerM3: number;
  hardRockRateAudPerM3: number;
  boreholes: GeotechBorehole[];
}

export interface SubsurfaceStrataSummary {
  topsoilCutM3: number;
  soilClayCutM3: number;
  weatheredRockCutM3: number;
  hardRockCutM3: number;
  totalCutM3: number;
  weatheredRockAud: number;
  hardRockAud: number;
  rockExtraAud: number;
  /** Elevation (m) of the top of Hard Rock horizon across the DEM grid */
  hardRockSurfaceGrid: Float32Array;
  /** Elevation (m) of the top of Weathered Rock horizon across the DEM grid */
  weatheredRockSurfaceGrid: Float32Array;
  isBoreholeInterpolated: boolean;
  boreholeCount: number;
  maxRockCutDepthM: number;
  honestyLabel: string;
}

/** Two-Survey As-Built / Progress vs Baseline & Design Grade Reconciliation */
export interface ProgressReconciliationResult {
  surveyBName: string;
  surveyBPointCount: number;
  excavatedToDateM3: number;
  filledToDateM3: number;
  netMovedM3: number;
  remainingCutToDesignM3: number;
  remainingFillToDesignM3: number;
  earthworksCompletionPct: number;
  stockpileVolumeM3: number;
  stockpileTonnes: number;
  bulkDensityTPerM3: number;
  overlapPct: number;
  maxExcavatedDepthM: number;
  maxStockpileHeightM: number;
  diffHeatmapUrl: string;
  /** Resampled Survey B elevation grid aligned to baseline DemGridData */
  surveyBGrid: Float32Array;
}

export interface ExternalCatchmentInflow {
  id: string;
  easting: number;
  northing: number;
  lng: number;
  lat: number;
  /** Direction vector pointing INTO the site [dx, dy] */
  inflowBearingDeg: number;
  externalCatchmentHa: number;
  elevM: number;
}

export interface ExternalCatchmentSummary {
  externalCatchmentHa: number;
  inflowCount: number;
  inflows: ExternalCatchmentInflow[];
  inflowsGeoJson: GeoJSON.FeatureCollection<GeoJSON.Point>;
  contextBufferM: number;
}

export interface PadSolarAudit {
  padId: string;
  padName: string;
  winterSunHours: number;
  maxPossibleHours: number;
  shadedSlots: string[];
  surroundingTerrainShaded: boolean;
  canopyShaded: boolean;
  summary: string;
}

export interface ParetoPadOption {
  id: string;
  label: string;
  tagline: string;
  pads: DesignPad[];
  totalCutM3: number;
  totalFillM3: number;
  netSpoilM3: number;
  retainingGt1mM: number;
  estSiteworksAud: number;
  avgWinterSunHours: number;
  suitabilityMean: number;
}

export interface FloodMitigationProof {
  naturalSiteMaxDepthM: number;
  proposedSiteMaxDepthM: number;
  naturalPadMaxDepthM: number;
  proposedPadMaxDepthM: number;
  padDepthReductionPct: number;
  naturalArrClass: 'H1' | 'H2' | 'H3' | 'H4' | 'H5' | 'H6';
  proposedArrClass: 'H1' | 'H2' | 'H3' | 'H4' | 'H5' | 'H6';
  rainMmPerHr: number;
}

export interface SiteStressTestReport {
  ranAtIso: string;
  durationMs: number;
  bestGradingMode: GradingMode;
  bestGradingCostAud: number;
  modeComparison: {
    mode: GradingMode;
    label: string;
    totalCutM3: number;
    totalFillM3: number;
    netSpoilM3: number;
    estSiteworksAud: number;
  }[];
  floodProof: FloodMitigationProof;
  solarAudits: PadSolarAudit[];
  externalCatchmentHa: number;
  inflowCount: number;
  retainingGt1mM: number;
  retainingGt2mM: number;
  hardRockCutM3: number;
  rockExtraAud: number;
  headline: string;
}

export interface FieldGpsFix {
  lng: number;
  lat: number;
  accuracyM: number;
  headingDeg: number | null;
  simulated: boolean;
  timestampMs: number;
}


