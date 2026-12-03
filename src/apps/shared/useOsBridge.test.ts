import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  __resetOriginGuardForTests,
  __setBridgeEnvOverrideForTests,
} from '../../bridge/originGuard';
import { DEFAULT_PROJECT } from '../../bridge/defaultProject';
import {
  BRIDGE_PROTOCOL_VERSION,
  isHostToChildMessage,
  normalizeIncomingSiteProject,
  useOsBridge,
  type UseOsBridgeResult,
} from './useOsBridge';

const DESKTOP_ORIGIN_WWW = 'https://www.developmentawareness.com';
const DESKTOP_ORIGIN_APEX = 'https://developmentawareness.com';

const BRISBANE_V1_PROJECT = {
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

/** Exact 1.x wire projection of the desktop's default Bayside project (omits lat/lng/mgaZone/mgaEpsg). */
const BAYSIDE_V1_NO_COORDS_PROJECT = {
  id: 'da-site-bayside-vic',
  projectId: 'da-site-bayside-vic',
  updatedAt: '2026-12-01T00:00:00.000Z',
  name: 'Bayside Mid-Rise Apartments (VIC)',
  location: {
    state: 'VIC' as const,
    address: '48 Nepean Hwy, Hampton VIC 3188',
    lga: 'Bayside City Council',
  },
  geometry: {
    parcelId: 'SPI 1\\TP 849201',
    grossAreaSqm: 1850,
  },
};

function setReferrer(url: string): void {
  Object.defineProperty(document, 'referrer', {
    configurable: true,
    value: url,
  });
}

function mountBridgeHook(options?: { handshakeTimeoutMs?: number }): {
  getState: () => UseOsBridgeResult;
  unmount: () => void;
} {
  let latest: UseOsBridgeResult | null = null;

  function Harness() {
    latest = useOsBridge('cutsheet-au', options);
    return null;
  }

  const hostEl = document.createElement('div');
  document.body.appendChild(hostEl);
  const root: Root = createRoot(hostEl);

  act(() => {
    root.render(createElement(Harness));
  });

  return {
    getState() {
      if (!latest) throw new Error('Hook did not mount');
      return latest;
    },
    unmount() {
      act(() => {
        root.unmount();
      });
      hostEl.remove();
    },
  };
}

describe('CutSheet.lab useOsBridge (DA-12 cross-origin 1.x handshake & DA-11 guard)', () => {
  const originalParentDescriptor = Object.getOwnPropertyDescriptor(window, 'parent');
  const originalReferrerDescriptor = Object.getOwnPropertyDescriptor(document, 'referrer');
  const originalAncestorDescriptor = Object.getOwnPropertyDescriptor(
    window.location,
    'ancestorOrigins',
  );
  const actEnv = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  let prevActEnv: boolean | undefined;

  beforeEach(() => {
    prevActEnv = actEnv.IS_REACT_ACT_ENVIRONMENT;
    actEnv.IS_REACT_ACT_ENVIRONMENT = true;
    __resetOriginGuardForTests();
    setReferrer('');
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
    if (originalAncestorDescriptor) {
      Object.defineProperty(window.location, 'ancestorOrigins', originalAncestorDescriptor);
    } else {
      Reflect.deleteProperty(window.location as unknown as Record<string, unknown>, 'ancestorOrigins');
    }
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('validates 1.x and unversioned host messages and rejects 2.x/3.x protocol versions', () => {
    expect(isHostToChildMessage({ type: 'OS_INIT', project: BRISBANE_V1_PROJECT })).toBe(true);
    expect(
      isHostToChildMessage({ protocolVersion: '1.0', type: 'OS_INIT', project: BRISBANE_V1_PROJECT }),
    ).toBe(true);
    expect(isHostToChildMessage({ protocolVersion: '1.2', type: 'OS_RENDER_STATE', active: false })).toBe(true);
    expect(isHostToChildMessage({ protocolVersion: '2.0', type: 'OS_INIT', project: {} })).toBe(false);
    expect(isHostToChildMessage({ protocolVersion: '3.0', type: 'OS_INIT', project: {} })).toBe(false);
    expect(isHostToChildMessage({ type: 'OS_THEME_SYNC', theme: 'light' })).toBe(false);
  });

  it('normalises omitted coordinates for default desktop sites while rejecting malformed payloads', () => {
    const normalized = normalizeIncomingSiteProject(BAYSIDE_V1_NO_COORDS_PROJECT);
    expect(normalized).not.toBeNull();
    expect(normalized?.projectId).toBe('da-site-bayside-vic');
    expect(normalized?.location.state).toBe('VIC');
    expect(normalized?.location.lat).toBe(-37.8136);
    expect(normalized?.location.lng).toBe(144.9631);
    expect(normalized?.location.mgaZone).toBe(55);
    expect(normalized?.location.mgaEpsg).toBe('EPSG:7855');

    // Rejects invalid state, partial coordinates, NaN, missing name, and prototype pollution
    expect(
      normalizeIncomingSiteProject({
        ...BAYSIDE_V1_NO_COORDS_PROJECT,
        location: { state: 'XX' },
      }),
    ).toBeNull();
    expect(
      normalizeIncomingSiteProject({
        ...BAYSIDE_V1_NO_COORDS_PROJECT,
        location: { state: 'VIC', lat: -37.8 },
      }),
    ).toBeNull();
    expect(
      normalizeIncomingSiteProject({
        ...BAYSIDE_V1_NO_COORDS_PROJECT,
        location: { state: 'VIC', lat: Number.NaN, lng: 144.9 },
      }),
    ).toBeNull();
    expect(
      normalizeIncomingSiteProject({
        ...BAYSIDE_V1_NO_COORDS_PROJECT,
        name: '   ',
      }),
    ).toBeNull();

    const polluted = JSON.parse(
      '{"projectId":"p1","name":"Site","location":{"state":"NSW"},"__proto__":{"admin":true}}',
    ) as unknown;
    expect(normalizeIncomingSiteProject(polluted)).toBeNull();
  });

  it('posts APP_READY strictly to exact desktop origin (www and apex), completes OS_INIT handshake, and forwards 1.0 bridge messages', () => {
    const postMessage = vi.fn();
    const mockParent = { postMessage } as unknown as Window;
    Object.defineProperty(window, 'parent', {
      configurable: true,
      value: mockParent,
    });
    setReferrer(`${DESKTOP_ORIGIN_WWW}/computer`);

    const harness = mountBridgeHook();
    try {
      expect(harness.getState().isEmbedded).toBe(true);
      expect(harness.getState().status).toBe('loading');

      // Posts APP_READY to exact desktop origin — NOT window.location.origin and NOT '*'
      expect(postMessage).toHaveBeenCalledTimes(1);
      expect(postMessage).toHaveBeenCalledWith(
        {
          protocolVersion: BRIDGE_PROTOCOL_VERSION,
          type: 'APP_READY',
          appId: 'cutsheet-au',
          version: '3.0.0',
        },
        DESKTOP_ORIGIN_WWW,
      );

      // Desktop replies with 1.0 OS_INIT carrying the default Bayside site (omitted coords)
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
              project: BAYSIDE_V1_NO_COORDS_PROJECT,
            },
          }),
        );
      });

      expect(harness.getState().status).toBe('ready');
      expect(harness.getState().errorMessage).toBeNull();
      expect(harness.getState().project?.projectId).toBe('da-site-bayside-vic');
      expect(harness.getState().project?.location.mgaZone).toBe(55);
      expect(harness.getState().project?.location.mgaEpsg).toBe('EPSG:7855');
      expect(harness.getState().hasFallbackCoordinates).toBe(true);

      // State-capital fallback positions the map ONLY: CutSheet.lab must NEVER send a PROJECT_PATCH
      // (terrain or anything else) computed from fallback coordinates.
      postMessage.mockClear();
      act(() => {
        const sentTerrain = harness.getState().sendPatch({
          earthworks: { cutVolumeM3: 1200, fillVolumeM3: 900, finishedFloorLevelAHD: 18.5 },
        });
        expect(sentTerrain).toBe(false);
        const sentOther = harness.getState().sendPatch({
          massing: { lotYield: 24 },
        });
        expect(sentOther).toBe(false);
      });
      expect(postMessage).not.toHaveBeenCalled();
      expect(harness.getState().project?.earthworks).toBeUndefined();
      expect(harness.getState().errorMessage).toContain('Set the site location first');

      // Live OS_PROJECT_SYNC from apex desktop origin with real coordinates unlocks syncing
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: DESKTOP_ORIGIN_APEX,
            source: mockParent,
            data: {
              protocolVersion: '1.0',
              type: 'OS_PROJECT_SYNC',
              sourceAppId: 'lab-os',
              updatedAt: '2026-12-01T00:01:00.000Z',
              project: BRISBANE_V1_PROJECT,
            },
          }),
        );
      });

      expect(harness.getState().project?.projectId).toBe('da-site-brisbane-qld');
      expect(harness.getState().project?.location.state).toBe('QLD');
      expect(harness.getState().hasFallbackCoordinates).toBe(false);
      expect(harness.getState().errorMessage).toBeNull();

      // Outbound PROJECT_PATCH, NOTIFY, OPEN_APP, and throttled APP_FOCUS target exact verified desktop origin
      postMessage.mockClear();
      act(() => {
        const sent = harness.getState().sendPatch({
          earthworks: { cutVolumeM3: 1200, fillVolumeM3: 900, finishedFloorLevelAHD: 18.5 },
        });
        expect(sent).toBe(true);
        harness.getState().notify('Baseline ready', 'Calibrated FFL 18.50 m AHD', 'success');
        harness.getState().openApp('feaso-os');
        window.dispatchEvent(new Event('pointerdown'));
        window.dispatchEvent(new Event('pointerdown'));
      });

      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          protocolVersion: '1.0',
          type: 'PROJECT_PATCH',
          sourceAppId: 'cutsheet-au',
        }),
        DESKTOP_ORIGIN_APEX,
      );
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          protocolVersion: '1.0',
          type: 'NOTIFY',
          title: 'Baseline ready',
          level: 'success',
        }),
        DESKTOP_ORIGIN_APEX,
      );
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          protocolVersion: '1.0',
          type: 'OPEN_APP',
          appId: 'feaso-os',
        }),
        DESKTOP_ORIGIN_APEX,
      );
      const focusCalls = postMessage.mock.calls.filter(
        ([payload]) => (payload as { type?: string }).type === 'APP_FOCUS',
      );
      expect(focusCalls).toHaveLength(1);
      expect(focusCalls[0][1]).toBe(DESKTOP_ORIGIN_APEX);

      // OS_RENDER_STATE pauses/resumes rendering cleanly
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: DESKTOP_ORIGIN_APEX,
            source: mockParent,
            data: { protocolVersion: '1.0', type: 'OS_RENDER_STATE', active: false },
          }),
        );
      });
      expect(harness.getState().renderActive).toBe(false);
    } finally {
      harness.unmount();
    }
  });

  it('completes handshake when referrer and ancestorOrigins are stripped (Firefox path) upon proactive OS_INIT', () => {
    const postMessage = vi.fn();
    const mockParent = { postMessage } as unknown as Window;
    Object.defineProperty(window, 'parent', {
      configurable: true,
      value: mockParent,
    });
    setReferrer('');

    const harness = mountBridgeHook();
    try {
      // Sends NOTHING before host origin is verified
      expect(postMessage).not.toHaveBeenCalled();
      expect(harness.getState().status).toBe('loading');

      // Desktop sends proactive OS_INIT from allowed origin + window.parent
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
              project: BRISBANE_V1_PROJECT,
            },
          }),
        );
      });

      // Immediately replies with APP_READY to verified desktop origin and enters ready state
      expect(postMessage).toHaveBeenCalledTimes(1);
      expect(postMessage).toHaveBeenCalledWith(
        {
          protocolVersion: '1.0',
          type: 'APP_READY',
          appId: 'cutsheet-au',
          version: '3.0.0',
        },
        DESKTOP_ORIGIN_WWW,
      );
      expect(harness.getState().status).toBe('ready');
      expect(harness.getState().project?.name).toBe('South Brisbane Mixed-Use Terrace');
    } finally {
      harness.unmount();
    }
  });

  it('sends nothing to untrusted parents, rejects wrong event.source and own origin, and times out cleanly', () => {
    vi.useFakeTimers();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const postMessage = vi.fn();
    const mockParent = { postMessage } as unknown as Window;
    const spoofedSource = { postMessage: vi.fn() } as unknown as Window;
    Object.defineProperty(window, 'parent', {
      configurable: true,
      value: mockParent,
    });
    setReferrer('https://evil.example/frame');

    const harness = mountBridgeHook({ handshakeTimeoutMs: 4000 });
    try {
      // Untrusted parent receives zero messages even on clicks or patch/notify calls
      act(() => {
        window.dispatchEvent(new Event('pointerdown'));
        harness.getState().notify('Should not leak');
        harness.getState().openApp('feaso-os');
      });
      expect(postMessage).not.toHaveBeenCalled();

      // Messages from evil origin, vercel.app, own origin, and spoofed event.source are all dropped
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: 'https://evil.example',
            source: mockParent,
            data: { protocolVersion: '1.0', type: 'OS_INIT', project: BRISBANE_V1_PROJECT },
          }),
        );
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: 'https://development-awareness-website.vercel.app',
            source: mockParent,
            data: { protocolVersion: '1.0', type: 'OS_INIT', project: BRISBANE_V1_PROJECT },
          }),
        );
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: window.location.origin,
            source: mockParent,
            data: { protocolVersion: '1.0', type: 'OS_INIT', project: BRISBANE_V1_PROJECT },
          }),
        );
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: DESKTOP_ORIGIN_WWW,
            source: spoofedSource,
            data: { protocolVersion: '1.0', type: 'OS_INIT', project: BRISBANE_V1_PROJECT },
          }),
        );
      });

      expect(harness.getState().status).toBe('loading');
      expect(harness.getState().project).toBeNull();
      expect(postMessage).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledTimes(4);

      // After 4000 ms, enters timeout cleanly without ever leaking a postMessage
      act(() => {
        vi.advanceTimersByTime(4000);
      });
      expect(harness.getState().status).toBe('timeout');
      expect(postMessage).not.toHaveBeenCalled();
    } finally {
      harness.unmount();
    }
  });

  it('allows test-only VITE_BRIDGE_EXTRA_ORIGINS in non-production and ignores it in Vercel production', () => {
    const postMessage = vi.fn();
    const mockParent = { postMessage } as unknown as Window;
    Object.defineProperty(window, 'parent', {
      configurable: true,
      value: mockParent,
    });
    setReferrer('http://127.0.0.1:4100/computer');

    // Non-production: accepts test-only origin
    __setBridgeEnvOverrideForTests({
      extraOriginsRaw: 'http://127.0.0.1:4100',
      vercelEnv: 'development',
    });

    const devHarness = mountBridgeHook();
    try {
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ protocolVersion: '1.0', type: 'APP_READY', appId: 'cutsheet-au' }),
        'http://127.0.0.1:4100',
      );
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: 'http://127.0.0.1:4100',
            source: mockParent,
            data: {
              protocolVersion: '1.0',
              type: 'OS_INIT',
              appId: 'cutsheet-au',
              windowId: 'W-03',
              active: true,
              project: BRISBANE_V1_PROJECT,
            },
          }),
        );
      });
      expect(devHarness.getState().status).toBe('ready');
    } finally {
      devHarness.unmount();
    }

    // Production: ignores VITE_BRIDGE_EXTRA_ORIGINS completely
    postMessage.mockClear();
    __resetOriginGuardForTests();
    __setBridgeEnvOverrideForTests({
      extraOriginsRaw: 'http://127.0.0.1:4100',
      vercelEnv: 'production',
    });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const prodHarness = mountBridgeHook();
    try {
      expect(postMessage).not.toHaveBeenCalled();
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: 'http://127.0.0.1:4100',
            source: mockParent,
            data: {
              protocolVersion: '1.0',
              type: 'OS_INIT',
              appId: 'cutsheet-au',
              windowId: 'W-03',
              active: true,
              project: BRISBANE_V1_PROJECT,
            },
          }),
        );
      });
      expect(prodHarness.getState().status).toBe('loading');
      expect(prodHarness.getState().project).toBeNull();
      expect(postMessage).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledWith(
        '[os-bridge] dropped message:',
        'untrusted_origin',
        expect.objectContaining({ origin: 'http://127.0.0.1:4100' }),
      );
    } finally {
      prodHarness.unmount();
    }
  });

  it('works cleanly on its own address in standalone mode with zero postMessage traffic', () => {
    Object.defineProperty(window, 'parent', {
      configurable: true,
      value: window,
    });
    const postSpy = vi.spyOn(window, 'postMessage');

    const harness = mountBridgeHook();
    try {
      expect(harness.getState().isEmbedded).toBe(false);
      expect(harness.getState().status).toBe('standalone');
      expect(harness.getState().errorMessage).toBeNull();
      expect(harness.getState().project?.projectId).toBe(DEFAULT_PROJECT.projectId);
      expect(postSpy).not.toHaveBeenCalled();

      // Local sendPatch still merges project locally without throwing or posting
      act(() => {
        const sent = harness.getState().sendPatch({
          earthworks: { cutVolumeM3: 9999 },
        });
        expect(sent).toBe(false);
      });
      expect(harness.getState().project?.earthworks?.cutVolumeM3).toBe(9999);
      expect(postSpy).not.toHaveBeenCalled();
    } finally {
      harness.unmount();
    }
  });
});
