import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyProjectPatch,
  getGoldenBaysideProject,
  getGoldenWoodleaProject,
  type ProjectV2,
} from '@development-awareness/lab-contract';
import {
  __resetOriginGuardForTests,
  __setBridgeEnvOverrideForTests,
} from '../../bridge/originGuard';
import { DEFAULT_PROJECT } from '../../bridge/defaultProject';
import {
  BRIDGE_PROTOCOL_VERSION,
  isHostToChildMessage,
  useOsBridge,
  type UseOsBridgeOptions,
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

function setReferrer(url: string): void {
  Object.defineProperty(document, 'referrer', {
    configurable: true,
    value: url,
  });
}

function mountBridgeHook(options?: UseOsBridgeOptions): {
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

describe('CutSheet.lab useOsBridge (@development-awareness/lab-contract 2.0 + DA-12 guard)', () => {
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

  it('validates 2.x and narrow 1.x host messages while rejecting OS_PAYLOAD and 3.0', () => {
    const woodlea = getGoldenWoodleaProject();
    expect(
      isHostToChildMessage({
        protocolVersion: '2.0',
        type: 'OS_INIT',
        appId: 'cutsheet-au',
        windowId: 'W-03',
        active: true,
        theme: 'dark',
        project: woodlea,
      }),
    ).toBe(true);
    expect(
      isHostToChildMessage({
        protocolVersion: '1.0',
        type: 'OS_INIT',
        project: BRISBANE_V1_PROJECT,
      }),
    ).toBe(true);
    expect(
      isHostToChildMessage({
        protocolVersion: '2.0',
        type: 'OS_THEME_SYNC',
        theme: 'light',
      }),
    ).toBe(true);
    expect(isHostToChildMessage({ protocolVersion: '2.0', type: 'OS_PAYLOAD' })).toBe(false);
    expect(isHostToChildMessage({ protocolVersion: '3.0', type: 'OS_INIT', project: woodlea })).toBe(
      false,
    );
  });

  it('completes 2.0 APP_READY -> OS_INIT, enforces Decision 2 constrained fallback unlock, handles commit acks, and forwards 2.0 messages', () => {
    const postMessage = vi.fn();
    const onCommitAck = vi.fn();
    const mockParent = { postMessage } as unknown as Window;
    Object.defineProperty(window, 'parent', {
      configurable: true,
      value: mockParent,
    });
    setReferrer(`${DESKTOP_ORIGIN_WWW}/computer`);

    const bayside = getGoldenBaysideProject();
    const harness = mountBridgeHook({ onCommitAck });

    try {
      expect(harness.getState().isEmbedded).toBe(true);
      expect(harness.getState().status).toBe('loading');

      // Posts protocol 2.0 APP_READY strictly to exact desktop origin — never '*'
      expect(postMessage).toHaveBeenCalledTimes(1);
      expect(postMessage).toHaveBeenCalledWith(
        {
          protocolVersion: BRIDGE_PROTOCOL_VERSION,
          type: 'APP_READY',
          appId: 'cutsheet-au',
          appVersion: '3.0.0',
        },
        DESKTOP_ORIGIN_WWW,
      );

      // Desktop replies with 2.0 OS_INIT carrying Bayside (site.coordinates === null)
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

      expect(harness.getState().status).toBe('ready');
      expect(harness.getState().project?.identity.id).toBe('da-site-bayside-vic');
      expect(harness.getState().revision).toBe(1);
      expect(harness.getState().hasFallbackCoordinates).toBe(true);
      const extSeqAfterInit = harness.getState().externalSyncSeq;

      // Decision 2: while site.coordinates === null, terrain, environment, and mixed patches MUST be blocked
      postMessage.mockClear();
      act(() => {
        expect(harness.getState().sendPatch({ terrain: { cutM3: 1200, fillM3: 900 } })).toBe(false);
        expect(harness.getState().sendPatch({ environment: { solarHours: 7.0 } })).toBe(false);
        expect(
          harness.getState().sendPatch({
            site: { coordinates: { lat: -37.934, lng: 145.002 } },
            terrain: { cutM3: 100 },
          }),
        ).toBe(false);
      });
      expect(postMessage).not.toHaveBeenCalled();
      expect(harness.getState().errorMessage).toContain('Set the site location first');

      // Decision 2 (Step 1): explicit site-only unlock patch with real Australian coordinates IS permitted
      const siteUnlockPatch = {
        site: {
          state: 'VIC' as const,
          coordinates: { lat: -37.9342, lng: 145.0025 },
          mgaZone: 55,
          grossAreaSqm: 2150,
        },
      };
      act(() => {
        expect(harness.getState().sendPatch(siteUnlockPatch)).toBe(true);
      });
      expect(postMessage).toHaveBeenCalledTimes(1);
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          protocolVersion: '2.0',
          type: 'PROJECT_PATCH',
          projectId: bayside.identity.id,
          baseRevision: 1,
          sourceAppId: 'cutsheet-au',
          patch: siteUnlockPatch,
        }),
        DESKTOP_ORIGIN_WWW,
      );

      // Authoritative revision & fallback lock: while awaiting ack, revision stays 1,
      // fallback remains true, and duplicate rapid clicks are blocked (idempotency)
      expect(harness.getState().revision).toBe(1);
      expect(harness.getState().hasFallbackCoordinates).toBe(true);
      expect(harness.getState().isPatchInFlight).toBe(true);
      act(() => {
        expect(harness.getState().sendPatch(siteUnlockPatch)).toBe(false);
        expect(harness.getState().sendPatch({ terrain: { cutM3: 200 } })).toBe(false);
      });
      expect(postMessage).toHaveBeenCalledTimes(1);

      // Desktop commits site patch and sends 2.0 OS_PROJECT_SYNC commit ack (sourceAppId: 'cutsheet-au')
      const appliedSite = applyProjectPatch(bayside, siteUnlockPatch, 'cutsheet-au', {
        baseRevision: 1,
      });
      expect(appliedSite.ok).toBe(true);
      const rev2Project: ProjectV2 = appliedSite.ok ? appliedSite.project : bayside;

      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: DESKTOP_ORIGIN_APEX,
            source: mockParent,
            data: {
              protocolVersion: '2.0',
              type: 'OS_PROJECT_SYNC',
              sourceAppId: 'cutsheet-au',
              revision: 2,
              updatedAt: rev2Project.identity.updatedAt,
              project: rev2Project,
            },
          }),
        );
      });

      // Commit ack updates revision to 2, clears fallback lock & in-flight flag,
      // increments commitAckSeq WITHOUT incrementing externalSyncSeq
      expect(harness.getState().revision).toBe(2);
      expect(harness.getState().hasFallbackCoordinates).toBe(false);
      expect(harness.getState().isPatchInFlight).toBe(false);
      expect(harness.getState().commitAckSeq).toBe(1);
      expect(harness.getState().externalSyncSeq).toBe(extSeqAfterInit);
      expect(onCommitAck).toHaveBeenCalledWith(rev2Project, 2);

      // Step 2: Now environment.solarHours and terrain ARE permitted and send baseRevision: 2
      postMessage.mockClear();
      act(() => {
        expect(
          harness.getState().sendPatch({
            environment: { solarHours: 7.5 },
            terrain: { cutM3: 185, fillM3: 142, netBalanceM3: 43, fflAhdM: null },
          }),
        ).toBe(true);
        harness.getState().notify('Map Lab synced', 'Solar & terrain updated', 'success');
        harness.getState().openApp('feaso-os');
        window.dispatchEvent(new Event('pointerdown'));
        window.dispatchEvent(new Event('pointerdown'));
      });

      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          protocolVersion: '2.0',
          type: 'PROJECT_PATCH',
          projectId: bayside.identity.id,
          baseRevision: 2,
          sourceAppId: 'cutsheet-au',
        }),
        DESKTOP_ORIGIN_APEX,
      );
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          protocolVersion: '2.0',
          type: 'NOTIFY',
          title: 'Map Lab synced',
          level: 'success',
        }),
        DESKTOP_ORIGIN_APEX,
      );
      // Alias 'feaso-os' is canonically resolved to 'feasolab-au' on 2.0 OPEN_APP
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          protocolVersion: '2.0',
          type: 'OPEN_APP',
          targetAppId: 'feasolab-au',
          sourceAppId: 'cutsheet-au',
        }),
        DESKTOP_ORIGIN_APEX,
      );
      const focusCalls = postMessage.mock.calls.filter(
        ([payload]) => (payload as { type?: string }).type === 'APP_FOCUS',
      );
      expect(focusCalls).toHaveLength(1);
      expect(focusCalls[0][1]).toBe(DESKTOP_ORIGIN_APEX);

      // OS_RENDER_STATE pauses rendering cleanly
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: DESKTOP_ORIGIN_APEX,
            source: mockParent,
            data: { protocolVersion: '2.0', type: 'OS_RENDER_STATE', active: false },
          }),
        );
      });
      expect(harness.getState().renderActive).toBe(false);
    } finally {
      harness.unmount();
    }
  });

  it('retries stale_revision strictly once on OS_PATCH_REJECTED and surfaces calm error on second rejection', () => {
    const postMessage = vi.fn();
    const onPatchRejected = vi.fn();
    const mockParent = { postMessage } as unknown as Window;
    Object.defineProperty(window, 'parent', { configurable: true, value: mockParent });
    setReferrer(`${DESKTOP_ORIGIN_WWW}/computer`);

    const woodlea = getGoldenWoodleaProject();
    const harness = mountBridgeHook({ onPatchRejected });

    try {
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

      postMessage.mockClear();
      act(() => {
        expect(harness.getState().sendPatch({ environment: { solarHours: 6.5 } })).toBe(true);
      });
      expect(postMessage).toHaveBeenCalledTimes(1);
      expect(postMessage.mock.calls[0][0].baseRevision).toBe(1);

      // First stale_revision -> automatically retries once with baseRevision: 3
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: DESKTOP_ORIGIN_WWW,
            source: mockParent,
            data: {
              protocolVersion: '2.0',
              type: 'OS_PATCH_REJECTED',
              projectId: woodlea.identity.id,
              reason: 'stale_revision',
              rejectedPaths: ['identity.revision'],
              revision: 3,
            },
          }),
        );
      });
      expect(harness.getState().revision).toBe(3);
      expect(postMessage).toHaveBeenCalledTimes(2);
      expect(postMessage.mock.calls[1][0].baseRevision).toBe(3);
      expect(onPatchRejected).not.toHaveBeenCalled();

      // Second stale_revision -> stops retrying, clears in-flight, surfaces calm notice
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: DESKTOP_ORIGIN_WWW,
            source: mockParent,
            data: {
              protocolVersion: '2.0',
              type: 'OS_PATCH_REJECTED',
              projectId: woodlea.identity.id,
              reason: 'stale_revision',
              rejectedPaths: ['identity.revision'],
              revision: 4,
            },
          }),
        );
      });
      expect(postMessage).toHaveBeenCalledTimes(2);
      expect(harness.getState().revision).toBe(4);
      expect(harness.getState().isPatchInFlight).toBe(false);
      expect(onPatchRejected).toHaveBeenCalledTimes(1);
      expect(harness.getState().errorMessage).toContain('revision 4');
    } finally {
      harness.unmount();
    }
  });

  it('bootstraps in referrer-stripped / Firefox browsers from proactive 1.0 OS_INIT, sends 2.0 APP_READY, and adopts 2.0 OS_INIT', () => {
    const postMessage = vi.fn();
    const mockParent = { postMessage } as unknown as Window;
    Object.defineProperty(window, 'parent', { configurable: true, value: mockParent });
    setReferrer('');

    const woodlea = getGoldenWoodleaProject();
    woodlea.identity.revision = 5;

    const harness = mountBridgeHook();
    try {
      expect(postMessage).not.toHaveBeenCalled();
      expect(harness.getState().status).toBe('loading');

      // Desktop sends proactive 1.0 OS_INIT at load + 250ms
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
              project: BRISBANE_V1_PROJECT,
            },
          }),
        );
      });

      // Immediately replies with protocol 2.0 APP_READY to verified desktop origin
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

      // Desktop upgrades window to protocol 2.0 and sends authoritative 2.0 OS_INIT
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

      expect(harness.getState().status).toBe('ready');
      expect(harness.getState().project?.identity.id).toBe(woodlea.identity.id);
      expect(harness.getState().revision).toBe(5);
      expect(postMessage).toHaveBeenCalledTimes(1);
    } finally {
      harness.unmount();
    }
  });

  it('sends nothing to untrusted parents, rejects wrong event.source and own origin, and respects VERCEL_ENV=production stripping', () => {
    vi.useFakeTimers();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const postMessage = vi.fn();
    const mockParent = { postMessage } as unknown as Window;
    const spoofedSource = { postMessage: vi.fn() } as unknown as Window;
    Object.defineProperty(window, 'parent', { configurable: true, value: mockParent });
    setReferrer('https://evil.example/frame');

    const woodlea = getGoldenWoodleaProject();
    const harness = mountBridgeHook({ handshakeTimeoutMs: 4000 });
    try {
      act(() => {
        window.dispatchEvent(new Event('pointerdown'));
        harness.getState().notify('Should not leak');
        harness.getState().openApp('feasolab-au');
      });
      expect(postMessage).not.toHaveBeenCalled();

      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: 'https://evil.example',
            source: mockParent,
            data: { protocolVersion: '2.0', type: 'OS_INIT', project: woodlea },
          }),
        );
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: DESKTOP_ORIGIN_WWW,
            source: spoofedSource,
            data: { protocolVersion: '2.0', type: 'OS_INIT', project: woodlea },
          }),
        );
      });
      expect(harness.getState().status).toBe('loading');
      expect(warnSpy).toHaveBeenCalledTimes(2);

      act(() => {
        vi.advanceTimersByTime(4000);
      });
      expect(harness.getState().status).toBe('timeout');
      expect(postMessage).not.toHaveBeenCalled();
    } finally {
      harness.unmount();
    }

    // Production strips VITE_BRIDGE_EXTRA_ORIGINS completely
    __resetOriginGuardForTests();
    __setBridgeEnvOverrideForTests({
      extraOriginsRaw: 'http://127.0.0.1:4100',
      vercelEnv: 'production',
    });
    setReferrer('http://127.0.0.1:4100/computer');

    const prodHarness = mountBridgeHook();
    try {
      expect(postMessage).not.toHaveBeenCalled();
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: 'http://127.0.0.1:4100',
            source: mockParent,
            data: { protocolVersion: '2.0', type: 'OS_INIT', project: woodlea },
          }),
        );
      });
      expect(prodHarness.getState().status).toBe('loading');
      expect(prodHarness.getState().project).toBeNull();
    } finally {
      prodHarness.unmount();
    }
  });

  it('works cleanly on its own address in standalone mode with zero postMessage traffic', () => {
    Object.defineProperty(window, 'parent', { configurable: true, value: window });
    const postSpy = vi.spyOn(window, 'postMessage');

    const harness = mountBridgeHook();
    try {
      expect(harness.getState().isEmbedded).toBe(false);
      expect(harness.getState().status).toBe('standalone');
      expect(harness.getState().project?.identity.id).toBe(DEFAULT_PROJECT.identity.id);
      expect(postSpy).not.toHaveBeenCalled();

      act(() => {
        const sent = harness.getState().sendPatch({
          terrain: { cutM3: 9999, fillM3: 1000, netBalanceM3: 8999, fflAhdM: null },
        });
        expect(sent).toBe(false);
      });
      expect(harness.getState().project?.terrain.cutM3).toBe(9999);
      expect(postSpy).not.toHaveBeenCalled();
    } finally {
      harness.unmount();
    }
  });
});
