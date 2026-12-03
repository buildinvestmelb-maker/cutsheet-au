import type {
  ContourInterval,
  CutFillParams,
  DemGridData,
  DesignPad,
  GradingSculptFeature,
  HillshadeParams,
  LensMode,
} from '../types/terrain';
import type {
  InitGridResponseData,
  RenderLensResponseData,
  UpdateContoursResponseData,
  UpdateCutFillResponseData,
  UpdateStreamlinesResponseData,
  WorkerRequest,
  WorkerResponse,
} from './workerProtocol';

type PendingEntry = {
  resolve: (val: unknown) => void;
  reject: (err: Error) => void;
};

class TerrainWorkerClient {
  private worker: Worker | null = null;
  private reqId = 1;
  private pending = new Map<number, PendingEntry>();

  private ensureWorker(): Worker {
    if (!this.worker) {
      this.worker = new Worker(new URL('./terrain.worker.ts', import.meta.url), {
        type: 'module',
      });
      this.worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
        const msg = event.data;
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        if (msg.ok) {
          entry.resolve(msg.data);
        } else {
          entry.reject(new Error(msg.error));
        }
      };
      this.worker.onerror = (event) => {
        const err = new Error(event.message || 'Terrain Web Worker encountered an error.');
        for (const entry of this.pending.values()) {
          entry.reject(err);
        }
        this.pending.clear();
      };
    }
    return this.worker;
  }

  private call<T>(req: Omit<WorkerRequest, 'id'>, transfer?: Transferable[]): Promise<T> {
    const worker = this.ensureWorker();
    const id = this.reqId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (val: unknown) => void,
        reject,
      });
      const msg = { ...req, id } as WorkerRequest;
      if (transfer && transfer.length > 0) {
        worker.postMessage(msg, transfer);
      } else {
        worker.postMessage(msg);
      }
    });
  }

  async initGrid(options: {
    grid: DemGridData;
    lensMode: LensMode;
    hillshadeParams: HillshadeParams;
    contourInterval: ContourInterval;
    flowThresholdCells: number;
    cutFillParams: CutFillParams;
    designPads?: DesignPad[];
    gradingFeatures?: GradingSculptFeature[];
  }): Promise<InitGridResponseData> {
    const { grid } = options;
    // Clone typed arrays so main thread keeps intact copies for hover sampling & 3D modal
    const dtmCopy = new Float32Array(grid.dtm);
    const ndsmCopy = new Float32Array(grid.ndsm);
    const maskCopy = new Uint8Array(grid.siteMask);

    return this.call<InitGridResponseData>(
      {
        type: 'INIT_GRID',
        payload: {
          width: grid.width,
          height: grid.height,
          originX: grid.originX,
          originY: grid.originY,
          cellSizeX: grid.cellSizeX,
          cellSizeY: grid.cellSizeY,
          epsg: grid.epsg,
          polygonAreaM2: grid.polygonAreaM2,
          minDtm: grid.minDtm,
          maxDtm: grid.maxDtm,
          dtm: dtmCopy,
          ndsm: ndsmCopy,
          siteMask: maskCopy,
          siteRingMetric: grid.siteRingMetric,
          lensMode: options.lensMode,
          hillshadeParams: options.hillshadeParams,
          contourInterval: options.contourInterval,
          flowThresholdCells: options.flowThresholdCells,
          cutFillParams: options.cutFillParams,
          designPads: options.designPads,
          gradingFeatures: options.gradingFeatures,
        },
      },
      [dtmCopy.buffer, ndsmCopy.buffer, maskCopy.buffer],
    );
  }

  async renderLens(
    mode: LensMode,
    hillshadeParams: HillshadeParams,
    maskOutsideSite = true,
  ): Promise<RenderLensResponseData> {
    return this.call<RenderLensResponseData>({
      type: 'RENDER_LENS',
      payload: { mode, hillshadeParams, maskOutsideSite },
    });
  }

  async updateContours(interval: ContourInterval): Promise<UpdateContoursResponseData> {
    return this.call<UpdateContoursResponseData>({
      type: 'UPDATE_CONTOURS',
      payload: { interval },
    });
  }

  async updateStreamlines(thresholdCells: number): Promise<UpdateStreamlinesResponseData> {
    return this.call<UpdateStreamlinesResponseData>({
      type: 'UPDATE_STREAMLINES',
      payload: { thresholdCells },
    });
  }

  async updateCutFill(
    cutFillParams: CutFillParams,
    lensMode: LensMode,
    hillshadeParams: HillshadeParams,
    designPads?: DesignPad[],
    gradingFeatures?: GradingSculptFeature[],
  ): Promise<UpdateCutFillResponseData> {
    return this.call<UpdateCutFillResponseData>({
      type: 'UPDATE_CUTFILL',
      payload: { cutFillParams, designPads, gradingFeatures, lensMode, hillshadeParams },
    });
  }
}

export const terrainWorker = new TerrainWorkerClient();

export interface LensClipBounds {
  originX: number;
  originY: number;
  maxX: number;
  minY: number;
  siteRingMetric: [number, number][];
}

/**
 * Converts a worker-rendered RGBA buffer to a crisp PNG data URL for MapLibre ImageSource.
 * When `clipBounds` is supplied, upscales smoothly and applies an anti-aliased vector polygon clip
 * so terrain overlays stop razor-cleanly on the selected site boundary with zero surrounding bleed.
 */
export function rgbaToDataUrl(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  clipBounds?: LensClipBounds | null,
): string {
  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = width;
  srcCanvas.height = height;
  const srcCtx = srcCanvas.getContext('2d');
  if (!srcCtx) return '';
  const imageData = new ImageData(new Uint8ClampedArray(rgba), width, height);
  srcCtx.putImageData(imageData, 0, 0);

  if (!clipBounds || clipBounds.siteRingMetric.length < 3) {
    return srcCanvas.toDataURL('image/png');
  }

  const spanX = clipBounds.maxX - clipBounds.originX;
  const spanY = clipBounds.originY - clipBounds.minY;
  if (spanX <= 0 || spanY <= 0) {
    return srcCanvas.toDataURL('image/png');
  }

  const maxDim = Math.max(width, height, 1);
  const scale = Math.max(1, Math.min(8, Math.floor(1024 / maxDim)));
  const outW = width * scale;
  const outH = height * scale;

  const outCanvas = document.createElement('canvas');
  outCanvas.width = outW;
  outCanvas.height = outH;
  const outCtx = outCanvas.getContext('2d');
  if (!outCtx) return srcCanvas.toDataURL('image/png');

  outCtx.save();
  outCtx.beginPath();
  for (let i = 0; i < clipBounds.siteRingMetric.length; i++) {
    const [ex, ny] = clipBounds.siteRingMetric[i];
    const px = ((ex - clipBounds.originX) / spanX) * outW;
    const py = ((clipBounds.originY - ny) / spanY) * outH;
    if (i === 0) outCtx.moveTo(px, py);
    else outCtx.lineTo(px, py);
  }
  outCtx.closePath();
  outCtx.clip();

  outCtx.imageSmoothingEnabled = true;
  outCtx.imageSmoothingQuality = 'high';
  outCtx.drawImage(srcCanvas, 0, 0, outW, outH);
  outCtx.restore();

  return outCanvas.toDataURL('image/png');
}
