import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetOriginGuardForTests } from './bridge/originGuard';
import { useStudioOsBridge, type UseStudioOsBridgeResult } from './bridge/useStudioOsBridge';
import { InspectorDrawer } from './components/InspectorDrawer';
import { MapFooter } from './components/MapFooter';
import { TopBar } from './components/TopBar';
import { useAppStore } from './store/useAppStore';

const DESKTOP_ORIGIN_WWW = 'https://www.developmentawareness.com';

const NO_COORDS_PROJECT = {
  id: 'da-site-draft-nsw',
  projectId: 'da-site-draft-nsw',
  updatedAt: '2026-12-01T00:00:00.000Z',
  name: 'Draft Western Precinct (No Coords)',
  location: {
    state: 'NSW' as const,
    address: 'Kemps Creek NSW 2178',
    lga: 'Penrith City Council',
  },
  geometry: {
    grossAreaSqm: 25000,
  },
};

const REAL_COORDS_PROJECT = {
  id: 'da-site-brisbane-qld',
  projectId: 'da-site-brisbane-qld',
  updatedAt: '2026-12-01T00:00:00.000Z',
  name: 'South Brisbane Mixed-Use Terrace',
  location: {
    address: '112 Montague Rd, South Brisbane QLD 4101',
    lga: 'Brisbane City Council',
    state: 'QLD' as const,
    lat: -27.4765,
    lng: 153.0124,
    mgaZone: 56,
    mgaEpsg: 'EPSG:7856',
  },
  geometry: {
    parcelId: 'LOT 4 RP 104482',
    grossAreaSqm: 1420,
    netDevelopableAreaSqm: 1280,
  },
};

function setReferrer(url: string): void {
  Object.defineProperty(document, 'referrer', {
    configurable: true,
    value: url,
  });
}

describe('Map Lab. DA studio bridge integration (DA-12 / DA-19)', () => {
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
      inspectorTab: 'earthworks',
      isEmbeddedOS: false,
      osSiteMeta: null,
      sitePolygon: null,
      demGrid: null,
      cutFillStats: null,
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

  it('completes APP_READY -> OS_INIT, shows "<site name> (<STATE>" in UI, blocks PROJECT_PATCH on fallback coordinates, and unlocks sync once real coordinates arrive', async () => {
    const postMessage = vi.fn();
    const mockParent = { postMessage } as unknown as Window;
    Object.defineProperty(window, 'parent', {
      configurable: true,
      value: mockParent,
    });

    let latestBridge: UseStudioOsBridgeResult | null = null;

    function StudioBridgeHarness() {
      const bridge = useStudioOsBridge();
      latestBridge = bridge;
      return createElement(
        'div',
        { id: 'app-root', 'data-bridge-status': bridge.status },
        createElement(TopBar),
        createElement(InspectorDrawer, {
          onTriggerFileUpload: () => {},
          onCaptureMapSnapshot: () => null,
          onSendToFeasibility: bridge.sendToFeasibility,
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

      // Brand title is Map Lab. DA
      expect(hostEl.querySelector('h1')?.textContent).toBe('Map Lab. DA');

      // Posts protocol 1.0 APP_READY strictly to exact desktop origin — never '*'
      expect(postMessage).toHaveBeenCalledTimes(1);
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          protocolVersion: '1.0',
          type: 'APP_READY',
          appId: 'cutsheet-au',
        }),
        DESKTOP_ORIGIN_WWW,
      );
      expect(postMessage.mock.calls[0][1]).not.toBe('*');

      postMessage.mockClear();

      // 1. OS_INIT with omitted coordinates (fallback state-capital coords)
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: DESKTOP_ORIGIN_WWW,
            source: mockParent,
            data: {
              protocolVersion: '1.0',
              type: 'OS_INIT',
              appId: 'cutsheet-au',
              windowId: 'W-03',
              active: true,
              theme: 'dark',
              project: NO_COORDS_PROJECT,
            },
          }),
        );
      });

      expect(hostEl.querySelector('#app-root')?.getAttribute('data-bridge-status')).toBe('ready');
      expect(hostEl.textContent).toContain('Draft Western Precinct (No Coords) (NSW');
      expect(hostEl.querySelector('#os-fallback-location-notice')?.textContent).toContain(
        'Set the site location first',
      );
      expect(postMessage).not.toHaveBeenCalled();

      // Even if cutFillStats are populated locally, sendToFeasibility MUST block PROJECT_PATCH
      // while on fallback coordinates and show 'Set the site location first'
      act(() => {
        useAppStore.setState({
          cutFillStats: {
            siteAreaM2: 1420,
            siteAreaHa: 0.142,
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
            planeDatumM: 18.4,
            planeSlopeX: 0,
            planeSlopeY: 0,
            planeOriginX: 0,
            planeOriginY: 0,
            terraceCount: 0,
            retainingWallLengthM: 24,
            retainingWallAreaM2: 36,
            retainingWallMaxHeightM: 1.5,
          },
        });
      });

      await act(async () => {
        await latestBridge?.sendToFeasibility();
      });

      expect(postMessage).not.toHaveBeenCalled();
      expect(useAppStore.getState().toast?.text).toContain('Set the site location first');

      // 2. OS_PROJECT_SYNC supplies real site coordinates (South Brisbane, QLD)
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: DESKTOP_ORIGIN_WWW,
            source: mockParent,
            data: {
              protocolVersion: '1.0',
              type: 'OS_PROJECT_SYNC',
              sourceAppId: 'lab-os',
              updatedAt: '2026-12-01T00:02:00.000Z',
              project: REAL_COORDS_PROJECT,
            },
          }),
        );
      });

      // UI shows "<site name> (<STATE>" (matching live bridge suite check) and removes fallback notice
      expect(hostEl.querySelector('#os-footer-project')?.textContent).toBe(
        'South Brisbane Mixed-Use Terrace (QLD)',
      );
      expect(hostEl.querySelector('#os-project-context')?.textContent).toContain(
        'South Brisbane Mixed-Use Terrace (QLD)',
      );
      expect(hostEl.querySelector('#os-fallback-location-notice')).toBeNull();
      // Zero unsolicited PROJECT_PATCH after OS_PROJECT_SYNC
      expect(postMessage).not.toHaveBeenCalled();

      // Explicit sync now sends PROJECT_PATCH strictly to exact desktop origin
      await act(async () => {
        await latestBridge?.sendToFeasibility();
      });

      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          protocolVersion: '1.0',
          type: 'PROJECT_PATCH',
          sourceAppId: 'cutsheet-au',
          patch: expect.objectContaining({
            earthworks: expect.objectContaining({
              cutVolumeM3: 450,
              fillVolumeM3: 320,
              netBalanceM3: 130,
              finishedFloorLevelAHD: 18.4,
            }),
          }),
        }),
        DESKTOP_ORIGIN_WWW,
      );
      for (const [, targetOrigin] of postMessage.mock.calls) {
        expect(targetOrigin).toBe(DESKTOP_ORIGIN_WWW);
      }
    } finally {
      act(() => {
        root.unmount();
      });
      hostEl.remove();
    }
  });
});
