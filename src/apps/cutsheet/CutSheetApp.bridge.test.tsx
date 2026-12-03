import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetOriginGuardForTests } from '../../bridge/originGuard';
import { CutSheetApp } from './CutSheetApp';

const DESKTOP_ORIGIN_WWW = 'https://www.developmentawareness.com';

const NO_COORDS_EMPTY_PROJECT = {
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

const REAL_COORDS_EMPTY_PROJECT = {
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

describe('CutSheetApp terrain baseline guard for projects without real coordinates', () => {
  const originalParentDescriptor = Object.getOwnPropertyDescriptor(window, 'parent');
  const originalReferrerDescriptor = Object.getOwnPropertyDescriptor(document, 'referrer');
  const actEnv = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  let prevActEnv: boolean | undefined;

  beforeEach(() => {
    prevActEnv = actEnv.IS_REACT_ACT_ENVIRONMENT;
    actEnv.IS_REACT_ACT_ENVIRONMENT = true;
    __resetOriginGuardForTests();
    setReferrer(`${DESKTOP_ORIGIN_WWW}/computer`);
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

  it('shows a plain "Set the site location first" message, hides the baseline button, and emits zero PROJECT_PATCH when a project omits site coordinates', () => {
    const postMessage = vi.fn();
    const mockParent = { postMessage } as unknown as Window;
    Object.defineProperty(window, 'parent', {
      configurable: true,
      value: mockParent,
    });

    const hostEl = document.createElement('div');
    document.body.appendChild(hostEl);
    const root: Root = createRoot(hostEl);

    try {
      act(() => {
        root.render(createElement(CutSheetApp));
      });

      expect(postMessage).toHaveBeenCalledTimes(1);
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ protocolVersion: '1.0', type: 'APP_READY', appId: 'cutsheet-au' }),
        DESKTOP_ORIGIN_WWW,
      );

      postMessage.mockClear();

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
              project: NO_COORDS_EMPTY_PROJECT,
            },
          }),
        );
      });

      const appRoot = hostEl.querySelector('#app-root');
      expect(appRoot?.getAttribute('data-bridge-status')).toBe('ready');
      expect(appRoot?.getAttribute('data-app-state')).toBe('empty');

      const emptyCard = hostEl.querySelector('#app-empty-state');
      expect(emptyCard).not.toBeNull();
      expect(emptyCard?.textContent).toContain('Set the site location first');
      expect(emptyCard?.textContent).toContain('Draft Western Precinct (No Coords)');

      // Baseline CTA must not be offered when coordinates are only state-capital fallbacks
      expect(hostEl.querySelector('#init-baseline-btn')).toBeNull();

      // Zero PROJECT_PATCH or NOTIFY messages emitted from fallback coordinates
      expect(postMessage).not.toHaveBeenCalled();

      // Once the desktop supplies real site coordinates via OS_PROJECT_SYNC, the baseline CTA appears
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
              project: REAL_COORDS_EMPTY_PROJECT,
            },
          }),
        );
      });

      const initBtn = hostEl.querySelector('#init-baseline-btn');
      expect(initBtn).not.toBeNull();
      expect(hostEl.querySelector('#app-empty-state')?.textContent).toContain(
        'South Brisbane Mixed-Use Terrace',
      );
      expect(postMessage).not.toHaveBeenCalled();
    } finally {
      act(() => {
        root.unmount();
      });
      hostEl.remove();
    }
  });
});
