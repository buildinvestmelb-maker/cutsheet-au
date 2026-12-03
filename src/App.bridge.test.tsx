import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyProjectPatch,
  getGoldenBaysideProject,
  getGoldenWoodleaProject,
  type ProjectV2,
} from '@development-awareness/lab-contract';
import { __resetOriginGuardForTests } from './bridge/originGuard';
import { useStudioOsBridge, type UseStudioOsBridgeResult } from './bridge/useStudioOsBridge';
import { InspectorDrawer } from './components/InspectorDrawer';
import { MapFooter } from './components/MapFooter';
import { TopBar } from './components/TopBar';
import { useAppStore } from './store/useAppStore';
import type { CutFillStats, DemGridData, PadSolarAudit, SitePolygon } from './types/terrain';

const DESKTOP_ORIGIN_WWW = 'https://www.developmentawareness.com';

const WOODLEA_SNAPPED_POLYGON: SitePolygon = {
  ring: [
    [144.6637, -37.7172],
    [144.66386, -37.7172],
    [144.66386, -37.71691],
    [144.6637, -37.71691],
  ],
  name: 'Lot 1874 / PS747845',
  parcel: {
    spi: '1874\\PS747845',
    identifierLabel: 'VIC SPI',
    lotNumber: '1874',
    planNumber: 'PS747845',
    pfi: '42911022',
    lgaCode: '344',
    state: 'VIC',
    agency: 'DataVic Vicmap WFS',
  },
};

const SAMPLE_DEM_GEM15: DemGridData = {
  sourceType: 'gem15',
  sourceLabel: 'Google GEM-15 (15m)',
  epsg: 7855,
  projString: '+proj=utm +zone=55 +south +ellps=GRS80 +units=m +no_defs',
  width: 8,
  height: 8,
  cellSizeX: 15,
  cellSizeY: 15,
  originX: 294000,
  originY: 5823000,
  maxX: 294120,
  minY: 5822880,
  wgs84Corners: [
    [144.663, -37.716],
    [144.665, -37.716],
    [144.665, -37.718],
    [144.663, -37.718],
  ],
  dtm: new Float32Array(64),
  dsm: new Float32Array(64),
  dsmMean: new Float32Array(64),
  ndsm: new Float32Array(64),
  siteMask: new Uint8Array(64).fill(1),
  siteRingMetric: [],
  polygonAreaM2: 452.4,
  sitePixelCount: 16,
  minDtm: 112.1,
  maxDtm: 113.4,
  maxNdsm: 0.4,
  hasDsm: false,
  verticalDatum: 'EGM96',
  tiles: [],
};

const SAMPLE_CUT_FILL: CutFillStats = {
  siteAreaM2: 452.4,
  siteAreaHa: 0.04524,
  totalCutM3: 450,
  totalFillM3: 320,
  netSpoilM3: 130,
  actualRatio: 1.4,
  truckLoadsNet: 12,
  truckLoadsCut: 42,
  maxCutDepthM: 1.2,
  maxFillDepthM: 0.9,
  avgExistingSlopePct: 4.5,
  designGradePct: 1.0,
  planeDatumM: 112.84,
  planeSlopeX: 0,
  planeSlopeY: 0,
  planeOriginX: 0,
  planeOriginY: 0,
  terraceCount: 0,
  retainingWallLengthM: 24,
  retainingWallAreaM2: 36,
  retainingWallMaxHeightM: 1.5,
};

const SAMPLE_SOLAR: PadSolarAudit[] = [
  {
    padId: 'site-center',
    padName: 'Site Center',
    winterSunHours: 7.5,
    maxPossibleHours: 8.0,
    shadedSlots: ['08:00'],
    surroundingTerrainShaded: false,
    canopyShaded: false,
    summary: '7.5h / 8.0h · Unobstructed 21 Jun winter sun',
  },
];

function setReferrer(url: string): void {
  Object.defineProperty(document, 'referrer', {
    configurable: true,
    value: url,
  });
}

describe('Map Lab. DA studio bridge integration (DA-19 step 2 / lab-contract 2.0)', () => {
  const originalParentDescriptor = Object.getOwnPropertyDescriptor(window, 'parent');
  const originalReferrerDescriptor = Object.getOwnPropertyDescriptor(document, 'referrer');
  const actEnv = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  let prevActEnv: boolean | undefined;

  beforeEach(() => {
    prevActEnv = actEnv.IS_REACT_ACT_ENVIRONMENT;
    actEnv.IS_REACT_ACT_ENVIRONMENT = true;
    __resetOriginGuardForTests();
    setReferrer(`${DESKTOP_ORIGIN_WWW}/computer`);
    useAppStore.setState({
      inspectorOpen: true,
      inspectorTab: 'terrain',
      isEmbeddedOS: false,
      osSiteMeta: null,
      lastSearchHint: null,
      sitePolygon: null,
      demGrid: null,
      cutFillStats: null,
      padSolarAudits: [],
      toast: null,
    });
  });

  afterEach(() => {
    actEnv.IS_REACT_ACT_ENVIRONMENT = prevActEnv;
    __resetOriginGuardForTests();
    if (originalParentDescriptor) {
      Object.defineProperty(window, 'parent', originalParentDescriptor);
    }
    if (originalReferrerDescriptor) {
      Object.defineProperty(document, 'referrer', originalReferrerDescriptor);
    } else {
      setReferrer('');
    }
    vi.restoreAllMocks();
  });

  it('completes 2.0 handshake, emits zero automatic patches, renders Send to Lab project panel for Woodlea, and sends Site + Environment.solarHours + Terrain on click', async () => {
    const postMessage = vi.fn();
    const mockParent = { postMessage } as unknown as Window;
    Object.defineProperty(window, 'parent', { configurable: true, value: mockParent });

    const bridgeRef: { current: UseStudioOsBridgeResult | null } = { current: null };

    function StudioBridgeHarness() {
      const bridge = useStudioOsBridge();
      bridgeRef.current = bridge;
      return createElement(
        'div',
        { id: 'app-root', 'data-bridge-status': bridge.status },
        createElement(TopBar),
        createElement(InspectorDrawer, {
          onTriggerFileUpload: () => {},
          onCaptureMapSnapshot: () => null,
          onSendToFeasibility: bridge.sendToLabProject,
          onSnapProjectParcel: bridge.snapProjectParcel,
          syncPreview: bridge.syncPreview,
          isPatchInFlight: bridge.isPatchInFlight,
          isCurrentPreviewSynced: bridge.isCurrentPreviewSynced,
          lastSyncedRevision: bridge.lastSyncedRevision,
          lastSyncNotice: bridge.lastSyncNotice,
          bridgeErrorMessage: bridge.errorMessage,
        }),
        createElement(MapFooter),
      );
    }

    const hostEl = document.createElement('div');
    document.body.appendChild(hostEl);
    const root: Root = createRoot(hostEl);

    try {
      act(() => {
        root.render(createElement(StudioBridgeHarness));
      });

      expect(hostEl.querySelector('h1')?.textContent).toBe('Map Lab. DA');

      // Posts protocol 2.0 APP_READY strictly to exact desktop origin
      expect(postMessage).toHaveBeenCalledTimes(1);
      expect(postMessage).toHaveBeenCalledWith(
        {
          protocolVersion: '2.0',
          type: 'APP_READY',
          appId: 'cutsheet-au',
          appVersion: '3.0.0',
        },
        DESKTOP_ORIGIN_WWW,
      );

      postMessage.mockClear();

      // 1. OS_INIT delivers Woodlea Schema v2 golden project
      const woodlea = getGoldenWoodleaProject();
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: DESKTOP_ORIGIN_WWW,
            source: mockParent,
            data: {
              protocolVersion: '2.0',
              type: 'OS_INIT',
              appId: 'cutsheet-au',
              windowId: 'W-03',
              active: true,
              theme: 'dark',
              project: woodlea,
            },
          }),
        );
      });

      expect(hostEl.querySelector('#app-root')?.getAttribute('data-bridge-status')).toBe('ready');
      expect(hostEl.querySelector('#os-footer-project')?.textContent).toBe(
        'Woodlea Pavilion Residence — Lot 4218 (VIC)',
      );
      expect(hostEl.querySelector('#btn-snap-project-parcel')?.textContent).toContain(
        'Snap Project Parcel & Analyse',
      );
      // Zero unsolicited patches on open
      expect(postMessage).not.toHaveBeenCalled();

      // 2. Simulate Woodlea parcel snap + GEM-15 terrain/solar analysis finishing
      act(() => {
        useAppStore.setState({
          sitePolygon: WOODLEA_SNAPPED_POLYGON,
          demGrid: SAMPLE_DEM_GEM15,
          cutFillStats: SAMPLE_CUT_FILL,
          padSolarAudits: SAMPLE_SOLAR,
        });
      });

      // Decision 3: STILL zero automatic PROJECT_PATCH! Review panel shows exact payload instead
      expect(postMessage).not.toHaveBeenCalled();

      const panel = hostEl.querySelector('#os-send-lab-panel');
      expect(panel).not.toBeNull();
      expect(panel?.textContent).toContain('Send to Lab project');
      expect(panel?.textContent).toContain('1874\\PS747845');
      expect(panel?.textContent).toContain('452.4 m²');
      expect(panel?.textContent).toContain('7.5 h');
      expect(panel?.textContent).toContain('450 m³');
      expect(panel?.textContent).toContain('320 m³');
      expect(panel?.textContent).toContain('+130 m³');
      expect(panel?.textContent).toContain('null (GEM-15 / EGM96 — not AHD)');

      // 3. One-click Send to Lab project emits strict 2.0 PROJECT_PATCH
      const sendBtn = hostEl.querySelector<HTMLButtonElement>('#btn-send-to-lab-project');
      expect(sendBtn).not.toBeNull();
      expect(sendBtn?.disabled).toBe(false);

      await act(async () => {
        sendBtn?.click();
      });

      expect(postMessage).toHaveBeenCalledTimes(1);
      const [sentEnvelope, sentOrigin] = postMessage.mock.calls[0];
      expect(sentOrigin).toBe(DESKTOP_ORIGIN_WWW);
      expect(sentEnvelope).toMatchObject({
        protocolVersion: '2.0',
        type: 'PROJECT_PATCH',
        projectId: woodlea.identity.id,
        baseRevision: 1,
        sourceAppId: 'cutsheet-au',
        patch: {
          site: {
            address: woodlea.site.address,
            lga: 'City of Melton',
            state: 'VIC',
            mgaZone: 55,
            lotPlan: '1874\\PS747845',
            grossAreaSqm: 452.4,
          },
          environment: {
            solarHours: 7.5,
          },
          terrain: {
            cutM3: 450,
            fillM3: 320,
            netBalanceM3: 130,
            fflAhdM: null,
          },
        },
      });
      // Decision 1 & Extra (a): untouched keys absent
      expect('floodOverlay' in sentEnvelope.patch.environment).toBe(false);
      expect('bal' in sentEnvelope.patch.environment).toBe(false);
      expect('netAreaSqm' in sentEnvelope.patch.site).toBe(false);

      // Desktop applies patch and returns OS_PROJECT_SYNC commit ack
      const applied = applyProjectPatch(woodlea, sentEnvelope.patch, 'cutsheet-au', {
        baseRevision: 1,
      });
      expect(applied.ok).toBe(true);
      const rev2: ProjectV2 = applied.ok ? applied.project : woodlea;

      postMessage.mockClear();
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: DESKTOP_ORIGIN_WWW,
            source: mockParent,
            data: {
              protocolVersion: '2.0',
              type: 'OS_PROJECT_SYNC',
              sourceAppId: 'cutsheet-au',
              revision: 2,
              updatedAt: rev2.identity.updatedAt,
              project: rev2,
            },
          }),
        );
      });

      expect(bridgeRef.current?.revision).toBe(2);
      expect(bridgeRef.current?.isCurrentPreviewSynced).toBe(true);
      expect(hostEl.querySelector('#btn-send-to-lab-project')?.textContent).toContain('rev 2');
      // Commit ack emits NOTIFY at most, never another PROJECT_PATCH
      const extraPatches = postMessage.mock.calls.filter(([m]) => m.type === 'PROJECT_PATCH');
      expect(extraPatches).toEqual([]);
    } finally {
      act(() => {
        root.unmount();
      });
      hostEl.remove();
    }
  });

  it('enforces two-step fallback unlock (Decision 2) and displays netAreaSqm clear warning (Extra a)', async () => {
    const postMessage = vi.fn();
    const mockParent = { postMessage } as unknown as Window;
    Object.defineProperty(window, 'parent', { configurable: true, value: mockParent });

    function StudioBridgeHarness() {
      const bridge = useStudioOsBridge();
      return createElement(
        'div',
        { id: 'app-root', 'data-bridge-status': bridge.status },
        createElement(InspectorDrawer, {
          onTriggerFileUpload: () => {},
          onCaptureMapSnapshot: () => null,
          onSendToFeasibility: bridge.sendToLabProject,
          onSnapProjectParcel: bridge.snapProjectParcel,
          syncPreview: bridge.syncPreview,
          isPatchInFlight: bridge.isPatchInFlight,
          isCurrentPreviewSynced: bridge.isCurrentPreviewSynced,
          lastSyncedRevision: bridge.lastSyncedRevision,
          lastSyncNotice: bridge.lastSyncNotice,
          bridgeErrorMessage: bridge.errorMessage,
        }),
      );
    }

    const hostEl = document.createElement('div');
    document.body.appendChild(hostEl);
    const root: Root = createRoot(hostEl);

    try {
      act(() => {
        root.render(createElement(StudioBridgeHarness));
      });
      postMessage.mockClear();

      // Bayside has site.coordinates === null and netAreaSqm === null; add a large prior netAreaSqm
      const bayside = getGoldenBaysideProject();
      bayside.site.netAreaSqm = 1500;

      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: DESKTOP_ORIGIN_WWW,
            source: mockParent,
            data: {
              protocolVersion: '2.0',
              type: 'OS_INIT',
              appId: 'cutsheet-au',
              windowId: 'W-03',
              active: true,
              theme: 'dark',
              project: bayside,
            },
          }),
        );
      });

      expect(hostEl.querySelector('#os-fallback-location-notice')?.textContent).toContain(
        'Set the site location first.',
      );

      // User snaps/draws a real Australian parcel (452.4 m² < existing 1500 m² netAreaSqm) + analyses
      act(() => {
        useAppStore.setState({
          sitePolygon: WOODLEA_SNAPPED_POLYGON,
          demGrid: SAMPLE_DEM_GEM15,
          cutFillStats: SAMPLE_CUT_FILL,
          padSolarAudits: SAMPLE_SOLAR,
        });
      });

      // Step 1 panel warns about clearing netAreaSqm AND restricts button to site-only unlock
      expect(hostEl.querySelector('#os-net-area-clear-note')?.textContent).toContain(
        'site.netAreaSqm',
      );
      expect(hostEl.querySelector('#btn-send-to-lab-project')?.textContent).toContain(
        'Confirm & Set Site Location',
      );

      await act(async () => {
        hostEl.querySelector<HTMLButtonElement>('#btn-send-to-lab-project')?.click();
      });

      expect(postMessage).toHaveBeenCalledTimes(1);
      const step1Patch = postMessage.mock.calls[0][0].patch;
      expect(step1Patch.site.netAreaSqm).toBeNull();
      expect(step1Patch.site.coordinates).toBeDefined();
      expect(step1Patch.environment).toBeUndefined();
      expect(step1Patch.terrain).toBeUndefined();

      // Desktop acknowledges Step 1 site location patch
      const applied1 = applyProjectPatch(bayside, step1Patch, 'cutsheet-au', { baseRevision: 1 });
      expect(applied1.ok).toBe(true);
      const rev2 = applied1.ok ? applied1.project : bayside;

      postMessage.mockClear();
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: DESKTOP_ORIGIN_WWW,
            source: mockParent,
            data: {
              protocolVersion: '2.0',
              type: 'OS_PROJECT_SYNC',
              sourceAppId: 'cutsheet-au',
              revision: 2,
              updatedAt: rev2.identity.updatedAt,
              project: rev2,
            },
          }),
        );
      });

      // Step 2: fallback banner is gone and panel now exposes full Send to Lab project (including solar + terrain)
      expect(hostEl.querySelector('#os-fallback-location-notice')).toBeNull();
      expect(hostEl.querySelector('#btn-send-to-lab-project')?.textContent).toContain(
        'Send to Lab project',
      );

      await act(async () => {
        hostEl.querySelector<HTMLButtonElement>('#btn-send-to-lab-project')?.click();
      });

      const step2Msg = postMessage.mock.calls.find(([m]) => m.type === 'PROJECT_PATCH')?.[0];
      expect(step2Msg).toBeDefined();
      expect(step2Msg.baseRevision).toBe(2);
      expect(step2Msg.patch.environment).toEqual({ solarHours: 7.5 });
      expect(step2Msg.patch.terrain).toEqual({
        cutM3: 450,
        fillM3: 320,
        netBalanceM3: 130,
        fflAhdM: null,
      });
    } finally {
      act(() => {
        root.unmount();
      });
      hostEl.remove();
    }
  });
});
