import type {
  ContourInterval,
  CutFillParams,
  CutFillStats,
  DesignPad,
  GradingSculptFeature,
  HillshadeParams,
  HydrologyResult,
  LensMode,
  SlopeBreakdown,
} from '../types/terrain';

export interface WorkerGridInitPayload {
  width: number;
  height: number;
  originX: number;
  originY: number;
  cellSizeX: number;
  cellSizeY: number;
  epsg: number;
  polygonAreaM2: number;
  minDtm: number;
  maxDtm: number;
  dtm: Float32Array;
  ndsm: Float32Array;
  siteMask: Uint8Array;
  siteRingMetric: [number, number][];
  lensMode: LensMode;
  hillshadeParams: HillshadeParams;
  contourInterval: ContourInterval;
  flowThresholdCells: number;
  cutFillParams: CutFillParams;
  designPads?: DesignPad[];
  gradingFeatures?: GradingSculptFeature[];
}

export type WorkerRequest =
  | { id: number; type: 'INIT_GRID'; payload: WorkerGridInitPayload }
  | {
      id: number;
      type: 'RENDER_LENS';
      payload: {
        mode: LensMode;
        hillshadeParams: HillshadeParams;
        maskOutsideSite?: boolean;
      };
    }
  | {
      id: number;
      type: 'UPDATE_CONTOURS';
      payload: { interval: ContourInterval };
    }
  | {
      id: number;
      type: 'UPDATE_STREAMLINES';
      payload: { thresholdCells: number };
    }
  | {
      id: number;
      type: 'UPDATE_CUTFILL';
      payload: {
        cutFillParams: CutFillParams;
        designPads?: DesignPad[];
        gradingFeatures?: GradingSculptFeature[];
        lensMode: LensMode;
        hillshadeParams: HillshadeParams;
      };
    };

export interface InitGridResponseData {
  slopePct: Float32Array;
  slopeBreakdown: SlopeBreakdown;
  hydrology: HydrologyResult;
  contoursGeoJson: GeoJSON.FeatureCollection<GeoJSON.LineString>;
  proposedGrid: Float32Array;
  cutFillGrid: Float32Array;
  cutFillStats: CutFillStats;
  suitabilityGrid: Float32Array;
  lensRgba: Uint8ClampedArray;
  width: number;
  height: number;
}

export interface RenderLensResponseData {
  lensRgba: Uint8ClampedArray;
  width: number;
  height: number;
}

export interface UpdateContoursResponseData {
  contoursGeoJson: GeoJSON.FeatureCollection<GeoJSON.LineString>;
}

export interface UpdateStreamlinesResponseData {
  streamlinesGeoJson: GeoJSON.FeatureCollection<GeoJSON.LineString>;
}

export interface UpdateCutFillResponseData {
  proposedGrid: Float32Array;
  cutFillGrid: Float32Array;
  cutFillStats: CutFillStats;
  lensRgba: Uint8ClampedArray | null;
  width: number;
  height: number;
}

export type WorkerResponse =
  | { id: number; ok: true; type: 'INIT_GRID'; data: InitGridResponseData }
  | { id: number; ok: true; type: 'RENDER_LENS'; data: RenderLensResponseData }
  | { id: number; ok: true; type: 'UPDATE_CONTOURS'; data: UpdateContoursResponseData }
  | { id: number; ok: true; type: 'UPDATE_STREAMLINES'; data: UpdateStreamlinesResponseData }
  | { id: number; ok: true; type: 'UPDATE_CUTFILL'; data: UpdateCutFillResponseData }
  | { id: number; ok: false; error: string };
