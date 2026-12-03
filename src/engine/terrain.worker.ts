import { ensureEpsgRegistered } from './crs';
import { solveBulkEarthworks } from './earthworks';
import {
  assembleHydrologyResult,
  buildStreamlinesGeoJson,
  computeHydrologyCore,
  type HydrologyCore,
} from './hydrology';
import { computeSiteSuitabilityGrid } from './siteAwareness';
import {
  computeSlopeAndCanopyBreakdown,
  computeSlopeGrid,
  generateContoursGeoJson,
  renderLensRgba,
} from './terrainMath';
import type { WorkerGridInitPayload, WorkerRequest, WorkerResponse } from './workerProtocol';

interface WorkerState {
  grid: WorkerGridInitPayload;
  slopePct: Float32Array;
  dzdx: Float32Array;
  dzdy: Float32Array;
  hydrologyCore: HydrologyCore;
  cutFillGrid: Float32Array;
  proposedGrid: Float32Array;
  suitabilityGrid: Float32Array;
}

let state: WorkerState | null = null;

function postResp(msg: WorkerResponse, transfer?: Transferable[]): void {
  if (transfer && transfer.length > 0) {
    (globalThis as unknown as { postMessage: (m: unknown, t: Transferable[]) => void }).postMessage(
      msg,
      transfer,
    );
  } else {
    (globalThis as unknown as { postMessage: (m: unknown) => void }).postMessage(msg);
  }
}

globalThis.addEventListener('message', (event: MessageEvent<WorkerRequest>) => {
  const req = event.data;
  try {
    if (req.type === 'INIT_GRID') {
      const g = req.payload;
      ensureEpsgRegistered(g.epsg);

      const { slopePct, dzdx, dzdy } = computeSlopeGrid(
        g.dtm,
        g.width,
        g.height,
        g.cellSizeX,
        g.cellSizeY,
      );

      const slopeBreakdown = computeSlopeAndCanopyBreakdown(
        slopePct,
        g.ndsm,
        g.siteMask,
        g.cellSizeX * g.cellSizeY,
        g.polygonAreaM2,
        dzdx,
        dzdy,
      );

      const hydrologyCore = computeHydrologyCore(
        g.dtm,
        g.siteMask,
        g.width,
        g.height,
        g.originX,
        g.originY,
        g.cellSizeX,
        g.cellSizeY,
        g.epsg,
        g.siteRingMetric,
      );

      const hydrology = assembleHydrologyResult(
        hydrologyCore,
        g.width,
        g.height,
        g.originX,
        g.originY,
        g.cellSizeX,
        g.cellSizeY,
        g.epsg,
        g.flowThresholdCells,
        g.siteRingMetric,
      );

      const contoursGeoJson = generateContoursGeoJson(
        g.dtm,
        g.width,
        g.height,
        g.originX,
        g.originY,
        g.cellSizeX,
        g.cellSizeY,
        g.epsg,
        g.contourInterval,
        g.minDtm,
        g.maxDtm,
        g.siteRingMetric,
      );

      const cfResult = solveBulkEarthworks({
        dtm: g.dtm,
        slopePct,
        siteMask: g.siteMask,
        width: g.width,
        height: g.height,
        originX: g.originX,
        originY: g.originY,
        cellSizeX: g.cellSizeX,
        cellSizeY: g.cellSizeY,
        polygonAreaM2: g.polygonAreaM2,
        params: g.cutFillParams,
        designPads: g.designPads,
        gradingFeatures: g.gradingFeatures,
      });

      const suitabilityGrid = computeSiteSuitabilityGrid({
        width: g.width,
        height: g.height,
        dtm: g.dtm,
        ndsm: g.ndsm,
        slopePct,
        dzdx,
        dzdy,
        siteMask: g.siteMask,
        flowAccum: hydrology.flowAccum,
        depressionDepth: hydrology.depressionDepth,
        maxAccum: hydrology.maxAccum,
        cutFillGrid: cfResult.cutFillGrid,
      });

      const lensRgba = renderLensRgba({
        mode: g.lensMode,
        width: g.width,
        height: g.height,
        dtm: g.dtm,
        ndsm: g.ndsm,
        slopePct,
        dzdx,
        dzdy,
        siteMask: g.siteMask,
        cutFillGrid: cfResult.cutFillGrid,
        suitabilityGrid,
        hillshadeParams: g.hillshadeParams,
        minDtm: g.minDtm,
        maxDtm: g.maxDtm,
        maskOutsideSite: true,
        bleedMarginPx: 1,
      });

      state = {
        grid: g,
        slopePct,
        dzdx,
        dzdy,
        hydrologyCore,
        cutFillGrid: cfResult.cutFillGrid,
        proposedGrid: cfResult.proposedGrid,
        suitabilityGrid,
      };

      // Clone cached arrays so worker retains live copies after Transferable handover
      const slopeCopy = new Float32Array(slopePct);
      const flowAccumCopy = new Float32Array(hydrology.flowAccum);
      const depDepthCopy = new Float32Array(hydrology.depressionDepth);
      const proposedCopy = new Float32Array(cfResult.proposedGrid);
      const cutFillCopy = new Float32Array(cfResult.cutFillGrid);
      const suitabilityCopy = new Float32Array(suitabilityGrid);

      postResp(
        {
          id: req.id,
          ok: true,
          type: 'INIT_GRID',
          data: {
            slopePct: slopeCopy,
            slopeBreakdown,
            hydrology: {
              ...hydrology,
              flowAccum: flowAccumCopy,
              depressionDepth: depDepthCopy,
            },
            contoursGeoJson,
            proposedGrid: proposedCopy,
            cutFillGrid: cutFillCopy,
            cutFillStats: cfResult.stats,
            suitabilityGrid: suitabilityCopy,
            lensRgba,
            width: g.width,
            height: g.height,
          },
        },
        [
          slopeCopy.buffer,
          flowAccumCopy.buffer,
          depDepthCopy.buffer,
          proposedCopy.buffer,
          cutFillCopy.buffer,
          suitabilityCopy.buffer,
          lensRgba.buffer,
        ],
      );
      return;
    }

    if (!state) {
      postResp({ id: req.id, ok: false, error: 'Terrain grid not initialized in worker.' });
      return;
    }

    const g = state.grid;

    if (req.type === 'RENDER_LENS') {
      const lensRgba = renderLensRgba({
        mode: req.payload.mode,
        width: g.width,
        height: g.height,
        dtm: g.dtm,
        ndsm: g.ndsm,
        slopePct: state.slopePct,
        dzdx: state.dzdx,
        dzdy: state.dzdy,
        siteMask: g.siteMask,
        cutFillGrid: state.cutFillGrid,
        suitabilityGrid: state.suitabilityGrid,
        hillshadeParams: req.payload.hillshadeParams,
        minDtm: g.minDtm,
        maxDtm: g.maxDtm,
        maskOutsideSite: req.payload.maskOutsideSite ?? true,
        bleedMarginPx: 1,
      });

      postResp(
        {
          id: req.id,
          ok: true,
          type: 'RENDER_LENS',
          data: { lensRgba, width: g.width, height: g.height },
        },
        [lensRgba.buffer],
      );
      return;
    }

    if (req.type === 'UPDATE_CONTOURS') {
      const contoursGeoJson = generateContoursGeoJson(
        g.dtm,
        g.width,
        g.height,
        g.originX,
        g.originY,
        g.cellSizeX,
        g.cellSizeY,
        g.epsg,
        req.payload.interval,
        g.minDtm,
        g.maxDtm,
        g.siteRingMetric,
      );
      postResp({
        id: req.id,
        ok: true,
        type: 'UPDATE_CONTOURS',
        data: { contoursGeoJson },
      });
      return;
    }

    if (req.type === 'UPDATE_STREAMLINES') {
      const streamlinesGeoJson = buildStreamlinesGeoJson(
        state.hydrologyCore.flowDir,
        state.hydrologyCore.flowAccum,
        g.width,
        g.height,
        g.originX,
        g.originY,
        g.cellSizeX,
        g.cellSizeY,
        g.epsg,
        req.payload.thresholdCells,
        g.siteRingMetric,
      );
      postResp({
        id: req.id,
        ok: true,
        type: 'UPDATE_STREAMLINES',
        data: { streamlinesGeoJson },
      });
      return;
    }

    if (req.type === 'UPDATE_CUTFILL') {
      const cfResult = solveBulkEarthworks({
        dtm: g.dtm,
        slopePct: state.slopePct,
        siteMask: g.siteMask,
        width: g.width,
        height: g.height,
        originX: g.originX,
        originY: g.originY,
        cellSizeX: g.cellSizeX,
        cellSizeY: g.cellSizeY,
        polygonAreaM2: g.polygonAreaM2,
        params: req.payload.cutFillParams,
        designPads: req.payload.designPads,
        gradingFeatures: req.payload.gradingFeatures,
      });

      state.cutFillGrid = cfResult.cutFillGrid;
      state.proposedGrid = cfResult.proposedGrid;

      let lensRgba: Uint8ClampedArray | null = null;
      if (req.payload.lensMode === 'cutfill') {
        lensRgba = renderLensRgba({
          mode: 'cutfill',
          width: g.width,
          height: g.height,
          dtm: g.dtm,
          ndsm: g.ndsm,
          slopePct: state.slopePct,
          dzdx: state.dzdx,
          dzdy: state.dzdy,
          siteMask: g.siteMask,
          cutFillGrid: state.cutFillGrid,
          hillshadeParams: req.payload.hillshadeParams,
          minDtm: g.minDtm,
          maxDtm: g.maxDtm,
          maskOutsideSite: true,
          bleedMarginPx: 1,
        });
      }

      const proposedCopy = new Float32Array(cfResult.proposedGrid);
      const cutFillCopy = new Float32Array(cfResult.cutFillGrid);
      const transfers: Transferable[] = [proposedCopy.buffer, cutFillCopy.buffer];
      if (lensRgba) transfers.push(lensRgba.buffer);

      postResp(
        {
          id: req.id,
          ok: true,
          type: 'UPDATE_CUTFILL',
          data: {
            proposedGrid: proposedCopy,
            cutFillGrid: cutFillCopy,
            cutFillStats: cfResult.stats,
            lensRgba,
            width: g.width,
            height: g.height,
          },
        },
        transfers,
      );
    }
  } catch (err) {
    postResp({
      id: req.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
});
