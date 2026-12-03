import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  APP_FOCUS_THROTTLE_MS,
  createWindowRateLimiter,
  isAllowedHostOrigin,
  logBridgeDrop,
  resolveInitialHostOrigin,
  setVerifiedHostOrigin,
  validateInboundHostMessage,
} from '../../bridge/originGuard';
import {
  getMga2020FromLng,
  isForbiddenObjectKey,
  mergeSiteProject,
  type AustralianState,
  type ChildToHostMessage,
  type DeepPartial,
  type HostToChildMessage,
  type SiteProject,
  type ToastLevel,
} from '../../bridge/types';
import { DEFAULT_PROJECT } from '../../data/starterDeals';
import type { AppId } from '../../registry/apps';

export type BridgeConnectionStatus =
  | 'loading'
  | 'ready'
  | 'timeout'
  | 'standalone'
  | 'error';

export interface UseOsBridgeResult {
  project: SiteProject | null;
  status: BridgeConnectionStatus;
  errorMessage: string | null;
  renderActive: boolean;
  lastSyncSource: string | null;
  isEmbedded: boolean;
  /** True when the active project omitted lat/lng and uses state-capital coordinates solely to position the map. */
  hasFallbackCoordinates: boolean;
  sendPatch: (patch: DeepPartial<SiteProject>) => boolean;
  notify: (title: string, message?: string, level?: ToastLevel) => void;
  openApp: (targetAppId: AppId, payload?: Record<string, unknown>) => void;
  retryHandshake: () => void;
  applyLocalProject: (project: SiteProject) => void;
}

export interface DirectOsBridgeContextValue {
  project: SiteProject;
  renderActive: boolean;
  lastSyncSource: string | null;
  sendPatch: (patch: DeepPartial<SiteProject>) => boolean;
  notify: (title: string, message?: string, level?: ToastLevel) => void;
  openApp: (targetAppId: AppId, payload?: Record<string, unknown>) => void;
  applyLocalProject: (project: SiteProject) => void;
}

export const DirectOsBridgeContext =
  createContext<DirectOsBridgeContextValue | null>(null);

export interface UseOsBridgeOptions {
  /** Timeout in milliseconds to await OS_INIT when embedded (default: 4000ms). */
  handshakeTimeoutMs?: number;
}

const DEFAULT_HANDSHAKE_TIMEOUT_MS = 4000;
const BRIDGE_APP_VERSION = '3.0.0';
export const BRIDGE_PROTOCOL_VERSION = '1.0';
const PROTOCOL_V1_RE = /^1\.(0|[1-9]\d*)$/;

/**
 * Capital city fallback coordinates matching AU_STATE_SPATIAL_REGISTRY for all 8
 * Australian states and territories. Used when a desktop project (such as the
 * default Bayside preset) omits site coordinates on the 1.x wire shape.
 */
const STATE_CAPITAL_COORDS: Readonly<
  Record<AustralianState, { lat: number; lng: number }>
> = {
  NSW: { lat: -33.8688, lng: 151.2093 },
  VIC: { lat: -37.8136, lng: 144.9631 },
  QLD: { lat: -27.4698, lng: 153.0251 },
  WA: { lat: -31.9505, lng: 115.8605 },
  SA: { lat: -34.9285, lng: 138.6007 },
  TAS: { lat: -42.8821, lng: 147.3272 },
  ACT: { lat: -35.2809, lng: 149.13 },
  NT: { lat: -12.4634, lng: 130.8456 },
};

function isAustralianState(value: unknown): value is AustralianState {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(STATE_CAPITAL_COORDS, value)
  );
}

function detectIsEmbedded(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.parent !== window;
  } catch {
    return true;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasForbiddenKeys(
  value: unknown,
  seen = new WeakSet<object>(),
): boolean {
  if (typeof value !== 'object' || value === null) return false;
  if (seen.has(value)) return false;
  seen.add(value);

  if (Array.isArray(value)) {
    return value.some((item) => hasForbiddenKeys(item, seen));
  }

  for (const key of Object.getOwnPropertyNames(value)) {
    if (isForbiddenObjectKey(key)) {
      return true;
    }
    if (hasForbiddenKeys((value as Record<string, unknown>)[key], seen)) {
      return true;
    }
  }

  return false;
}

export interface NormalizedIncomingSiteProject {
  project: SiteProject;
  /** True when location.lat/lng were omitted and capital fallback coordinates were applied solely to position the map. */
  hasFallbackCoordinates: boolean;
}

/**
 * Validates and normalises an incoming 1.x SiteProject payload from devaware-os,
 * returning both the normalised project and whether state-capital fallback coordinates
 * were used. Fallback coordinates are strictly for positioning the map — CutSheet.lab
 * never sends a PROJECT_PATCH computed from fallback coordinates.
 */
export function normalizeIncomingSiteProjectWithMeta(
  value: unknown,
): NormalizedIncomingSiteProject | null {
  if (!isPlainObject(value) || hasForbiddenKeys(value)) {
    return null;
  }

  const rawProjectId =
    typeof value.projectId === 'string' && value.projectId.trim().length > 0
      ? value.projectId.trim()
      : typeof value.id === 'string' && value.id.trim().length > 0
        ? value.id.trim()
        : '';

  const rawName =
    typeof value.name === 'string' && value.name.trim().length > 0
      ? value.name.trim()
      : '';

  if (!rawProjectId || !rawName) {
    return null;
  }

  if (!isPlainObject(value.location)) {
    return null;
  }

  const loc = value.location;
  if (!isAustralianState(loc.state)) {
    return null;
  }
  const state: AustralianState = loc.state;

  const hasLat = loc.lat !== undefined && loc.lat !== null;
  const hasLng = loc.lng !== undefined && loc.lng !== null;
  if (hasLat !== hasLng) {
    return null;
  }

  let lat: number;
  let lng: number;
  let hasFallbackCoordinates = false;
  if (hasLat && hasLng) {
    if (
      typeof loc.lat !== 'number' ||
      !Number.isFinite(loc.lat) ||
      loc.lat < -90 ||
      loc.lat > 90 ||
      typeof loc.lng !== 'number' ||
      !Number.isFinite(loc.lng) ||
      loc.lng < -180 ||
      loc.lng > 180
    ) {
      return null;
    }
    lat = loc.lat;
    lng = loc.lng;
  } else {
    const fallback = STATE_CAPITAL_COORDS[state];
    lat = fallback.lat;
    lng = fallback.lng;
    hasFallbackCoordinates = true;
  }

  const computedMga = getMga2020FromLng(lng);
  const hasMgaZone = loc.mgaZone !== undefined && loc.mgaZone !== null;
  let mgaZone: number;
  if (hasMgaZone) {
    if (
      typeof loc.mgaZone !== 'number' ||
      !Number.isFinite(loc.mgaZone) ||
      !Number.isInteger(loc.mgaZone) ||
      loc.mgaZone < 49 ||
      loc.mgaZone > 56
    ) {
      return null;
    }
    mgaZone = loc.mgaZone;
  } else {
    mgaZone = computedMga.mgaZone;
  }

  const hasMgaEpsg = loc.mgaEpsg !== undefined && loc.mgaEpsg !== null;
  let mgaEpsg: string;
  if (hasMgaEpsg) {
    if (typeof loc.mgaEpsg !== 'string' || loc.mgaEpsg.trim().length === 0) {
      return null;
    }
    mgaEpsg = loc.mgaEpsg.trim();
  } else {
    mgaEpsg = `EPSG:${7800 + mgaZone}`;
  }

  if (
    value.geometry !== undefined &&
    value.geometry !== null &&
    !isPlainObject(value.geometry)
  ) {
    return null;
  }

  const updatedAt =
    typeof value.updatedAt === 'string' && value.updatedAt.trim().length > 0
      ? value.updatedAt.trim()
      : new Date().toISOString();

  const cloned = JSON.parse(JSON.stringify(value)) as SiteProject;
  cloned.projectId = rawProjectId;
  cloned.name = rawName;
  cloned.updatedAt = updatedAt;
  cloned.location = {
    ...cloned.location,
    state,
    lat,
    lng,
    mgaZone,
    mgaEpsg,
  };
  if (!cloned.geometry || typeof cloned.geometry !== 'object') {
    cloned.geometry = {};
  }

  return { project: cloned, hasFallbackCoordinates };
}

export function normalizeIncomingSiteProject(
  value: unknown,
): SiteProject | null {
  return normalizeIncomingSiteProjectWithMeta(value)?.project ?? null;
}

function cloneSiteProject(project: SiteProject): SiteProject {
  const cloned = JSON.parse(JSON.stringify(project)) as SiteProject;
  if (!cloned.geometry || typeof cloned.geometry !== 'object') {
    cloned.geometry = {};
  }
  return cloned;
}

export function isHostToChildMessage(
  data: unknown,
): data is HostToChildMessage {
  if (!isPlainObject(data) || typeof data.type !== 'string') {
    return false;
  }
  if (
    data.type !== 'OS_INIT' &&
    data.type !== 'OS_PROJECT_SYNC' &&
    data.type !== 'OS_RENDER_STATE'
  ) {
    return false;
  }
  if (data.protocolVersion !== undefined) {
    if (
      typeof data.protocolVersion !== 'string' ||
      !PROTOCOL_V1_RE.test(data.protocolVersion)
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Shared typed @devaware/os-bridge (1.x protocol) React hook for CutSheet.lab.
 *
 * Enforces the DA-11 exact desktop origin allowlist (`https://www.developmentawareness.com`,
 * `https://developmentawareness.com`, plus test-only `VITE_BRIDGE_EXTRA_ORIGINS` ignored in
 * Vercel production), `event.source === window.parent`, 64 KiB cap, and 30 msg/s rate limit.
 * Posts exclusively to the verified desktop origin, handles referrer-stripped / Firefox
 * handshakes via the desktop's proactive `OS_INIT`, and preserves standalone mode.
 */
export function useOsBridge(
  appId: AppId,
  options: UseOsBridgeOptions = {},
): UseOsBridgeResult {
  const directBridge = useContext(DirectOsBridgeContext);
  const handshakeTimeoutMs =
    options.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS;

  const [isEmbedded] = useState<boolean>(() => detectIsEmbedded());
  const [project, setProject] = useState<SiteProject | null>(() =>
    detectIsEmbedded() ? null : cloneSiteProject(DEFAULT_PROJECT),
  );
  const [status, setStatus] = useState<BridgeConnectionStatus>(() =>
    detectIsEmbedded() ? 'loading' : 'standalone',
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [renderActive, setRenderActive] = useState<boolean>(true);
  const [lastSyncSource, setLastSyncSource] = useState<string | null>(() =>
    detectIsEmbedded() ? null : 'standalone',
  );
  const [hasFallbackCoordinates, setHasFallbackCoordinates] =
    useState<boolean>(false);

  const [handshakeAttempt, setHandshakeAttempt] = useState<number>(0);

  const timeoutRef = useRef<number | null>(null);
  const hostOriginRef = useRef<string | null>(null);
  const readySentRef = useRef<boolean>(false);
  const lastFocusSentAtRef = useRef<number>(0);
  const hasFallbackCoordinatesRef = useRef<boolean>(false);

  const clearHandshakeTimer = useCallback(() => {
    if (timeoutRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
  }, []);

  const postToParent = useCallback(
    (
      message: ChildToHostMessage,
    ): { ok: true } | { ok: false; error: string } => {
      if (typeof window === 'undefined' || !detectIsEmbedded()) {
        return {
          ok: false,
          error: 'Application is running in standalone mode outside devaware-os.',
        };
      }

      const targetOrigin = hostOriginRef.current;
      if (!targetOrigin || !isAllowedHostOrigin(targetOrigin)) {
        return {
          ok: false,
          error:
            'Cannot communicate with devaware-os until an allowlisted desktop origin is verified.',
        };
      }

      const wireMessage: ChildToHostMessage = {
        protocolVersion: BRIDGE_PROTOCOL_VERSION,
        ...message,
      };

      try {
        window.parent.postMessage(wireMessage, targetOrigin);
        return { ok: true };
      } catch (err) {
        const detail =
          err instanceof Error
            ? err.message
            : 'Unexpected postMessage delivery failure.';
        return {
          ok: false,
          error: `Bridge message "${message.type}" failed: ${detail}`,
        };
      }
    },
    [],
  );

  useEffect(() => {
    if (directBridge || typeof window === 'undefined' || !isEmbedded) {
      return;
    }

    let cancelled = false;

    const initialOrigin = resolveInitialHostOrigin();
    if (initialOrigin) {
      hostOriginRef.current = initialOrigin;
      setVerifiedHostOrigin(initialOrigin);
    } else if (
      hostOriginRef.current &&
      isAllowedHostOrigin(hostOriginRef.current)
    ) {
      setVerifiedHostOrigin(hostOriginRef.current);
    } else {
      hostOriginRef.current = null;
    }
    readySentRef.current = false;

    const rateLimiter = createWindowRateLimiter();

    const handleMessage = (event: MessageEvent) => {
      const verdict = validateInboundHostMessage({ event, rateLimiter });
      if (!verdict.ok) {
        if (!verdict.silent) {
          logBridgeDrop(verdict.reason, verdict.detail);
        }
        return;
      }

      if (!isHostToChildMessage(verdict.data)) {
        return;
      }

      hostOriginRef.current = verdict.origin;
      setVerifiedHostOrigin(verdict.origin);

      const msg = verdict.data;

      switch (msg.type) {
        case 'OS_INIT': {
          clearHandshakeTimer();
          if (!readySentRef.current) {
            const replyResult = postToParent({
              type: 'APP_READY',
              appId,
              version: BRIDGE_APP_VERSION,
            });
            readySentRef.current = replyResult.ok;
          }
          const normalized = normalizeIncomingSiteProjectWithMeta(msg.project);
          if (!normalized) {
            setStatus('error');
            setErrorMessage(
              'Received a malformed or unsafe SiteProject payload from devaware-os during OS_INIT.',
            );
            return;
          }
          hasFallbackCoordinatesRef.current = normalized.hasFallbackCoordinates;
          setHasFallbackCoordinates(normalized.hasFallbackCoordinates);
          setProject(normalized.project);
          setRenderActive(msg.active !== false);
          setLastSyncSource('OS_INIT');
          setErrorMessage(null);
          setStatus('ready');
          break;
        }

        case 'OS_PROJECT_SYNC': {
          clearHandshakeTimer();
          const normalized = normalizeIncomingSiteProjectWithMeta(msg.project);
          if (!normalized) {
            setStatus('error');
            setErrorMessage(
              'Received a malformed or unsafe SiteProject payload during OS_PROJECT_SYNC.',
            );
            return;
          }
          const source =
            typeof msg.sourceAppId === 'string' &&
            msg.sourceAppId.trim().length > 0
              ? msg.sourceAppId.trim()
              : 'OS_PROJECT_SYNC';
          hasFallbackCoordinatesRef.current = normalized.hasFallbackCoordinates;
          setHasFallbackCoordinates(normalized.hasFallbackCoordinates);
          setProject(normalized.project);
          setLastSyncSource(source);
          setErrorMessage(null);
          setStatus('ready');
          break;
        }

        case 'OS_RENDER_STATE': {
          setRenderActive(Boolean(msg.active));
          break;
        }
      }
    };

    const handlePointerDown = () => {
      const targetOrigin = hostOriginRef.current;
      if (!targetOrigin || !isAllowedHostOrigin(targetOrigin)) {
        return;
      }
      const now = Date.now();
      if (now - lastFocusSentAtRef.current < APP_FOCUS_THROTTLE_MS) {
        return;
      }
      lastFocusSentAtRef.current = now;
      postToParent({
        type: 'APP_FOCUS',
        appId,
      });
    };

    window.addEventListener('message', handleMessage);
    window.addEventListener('pointerdown', handlePointerDown, {
      passive: true,
    });

    clearHandshakeTimer();
    if (handshakeTimeoutMs > 0) {
      const timeoutSeconds = Math.max(1, Math.round(handshakeTimeoutMs / 1000));
      timeoutRef.current = window.setTimeout(() => {
        timeoutRef.current = null;
        if (cancelled) return;
        setStatus('timeout');
        setErrorMessage(
          `OS_INIT did not arrive from devaware-os within ${timeoutSeconds} seconds. Ensure this app is hosted inside devaware-os or click Retry Handshake.`,
        );
      }, handshakeTimeoutMs);
    }

    if (hostOriginRef.current) {
      const readyResult = postToParent({
        type: 'APP_READY',
        appId,
        version: BRIDGE_APP_VERSION,
      });
      readySentRef.current = readyResult.ok;

      if (!readyResult.ok) {
        clearHandshakeTimer();
        queueMicrotask(() => {
          if (cancelled) return;
          setStatus('error');
          setErrorMessage(readyResult.error);
        });
      }
    }

    return () => {
      cancelled = true;
      clearHandshakeTimer();
      window.removeEventListener('message', handleMessage);
      window.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [
    appId,
    clearHandshakeTimer,
    directBridge,
    handshakeAttempt,
    handshakeTimeoutMs,
    isEmbedded,
    postToParent,
  ]);

  const sendPatch = useCallback(
    (patch: DeepPartial<SiteProject>): boolean => {
      if (!isPlainObject(patch) || hasForbiddenKeys(patch)) {
        setErrorMessage(
          'Rejected invalid or unsafe SiteProject patch before transmission.',
        );
        return false;
      }

      // Never emit PROJECT_PATCH (terrain or anything else) computed from state-capital fallback coordinates.
      if (hasFallbackCoordinatesRef.current) {
        setErrorMessage(
          'Set the site location first before syncing changes to the project.',
        );
        return false;
      }

      setProject((prev) => (prev ? mergeSiteProject(prev, patch) : prev));

      if (!isEmbedded) {
        setLastSyncSource('standalone');
        return false;
      }

      const result = postToParent({
        type: 'PROJECT_PATCH',
        patch,
        sourceAppId: appId,
      });

      if (!result.ok) {
        setErrorMessage(result.error);
        return false;
      }

      setLastSyncSource(appId);
      setErrorMessage(null);
      return true;
    },
    [appId, isEmbedded, postToParent],
  );

  const notify = useCallback(
    (title: string, message?: string, level: ToastLevel = 'info'): void => {
      const trimmedTitle = title.trim();
      if (!trimmedTitle || !isEmbedded) return;

      const result = postToParent({
        type: 'NOTIFY',
        level,
        title: trimmedTitle,
        ...(message !== undefined ? { message } : {}),
      });

      if (!result.ok) {
        setErrorMessage(result.error);
      }
    },
    [isEmbedded, postToParent],
  );

  const openApp = useCallback(
    (targetAppId: AppId, payload?: Record<string, unknown>): void => {
      if (!isEmbedded) return;
      if (
        payload !== undefined &&
        (!isPlainObject(payload) || hasForbiddenKeys(payload))
      ) {
        setErrorMessage(
          'Rejected unsafe payload when requesting OPEN_APP across bridge.',
        );
        return;
      }

      const result = postToParent({
        type: 'OPEN_APP',
        appId: targetAppId,
        ...(payload !== undefined ? { payload } : {}),
      });

      if (!result.ok) {
        setErrorMessage(result.error);
      }
    },
    [isEmbedded, postToParent],
  );

  const retryHandshake = useCallback(() => {
    clearHandshakeTimer();

    if (!isEmbedded) {
      hasFallbackCoordinatesRef.current = false;
      setHasFallbackCoordinates(false);
      setProject((prev) => prev ?? cloneSiteProject(DEFAULT_PROJECT));
      setStatus('standalone');
      setErrorMessage(null);
      setRenderActive(true);
      setLastSyncSource((prev) => prev ?? 'standalone');
      return;
    }

    setStatus('loading');
    setErrorMessage(null);
    setHandshakeAttempt((attempt) => attempt + 1);
  }, [clearHandshakeTimer, isEmbedded]);

  const applyLocalProject = useCallback(
    (nextProject: SiteProject) => {
      const normalized = normalizeIncomingSiteProjectWithMeta(nextProject);
      if (!normalized) {
        setErrorMessage(
          'Cannot apply malformed or unsafe SiteProject locally.',
        );
        return;
      }

      clearHandshakeTimer();
      hasFallbackCoordinatesRef.current = normalized.hasFallbackCoordinates;
      setHasFallbackCoordinates(normalized.hasFallbackCoordinates);
      setProject(normalized.project);
      setLastSyncSource('local');
      setErrorMessage(null);
      setStatus((prev) =>
        prev === 'ready' || prev === 'standalone'
          ? prev
          : isEmbedded
            ? 'ready'
            : 'standalone',
      );
    },
    [clearHandshakeTimer, isEmbedded],
  );

  if (directBridge) {
    return {
      project: directBridge.project,
      status: 'ready',
      errorMessage: null,
      renderActive: directBridge.renderActive,
      lastSyncSource: directBridge.lastSyncSource,
      isEmbedded: true,
      hasFallbackCoordinates: false,
      sendPatch: directBridge.sendPatch,
      notify: directBridge.notify,
      openApp: directBridge.openApp,
      retryHandshake: () => {},
      applyLocalProject: directBridge.applyLocalProject,
    };
  }

  return {
    project,
    status,
    errorMessage,
    renderActive,
    lastSyncSource,
    isEmbedded,
    hasFallbackCoordinates,
    sendPatch,
    notify,
    openApp,
    retryHandshake,
    applyLocalProject,
  };
}
