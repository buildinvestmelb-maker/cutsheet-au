import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  applyProjectPatch,
  createAppFocusMessage,
  createAppReadyMessage,
  createNotifyMessage,
  createOpenAppMessage,
  resolveCanonicalAppId,
  validateProjectPatchV2,
  validateProjectV2,
  type LabAppId,
  type OpenAppTargetId,
  type OsPatchRejectedMessageV2,
  type ProjectV2,
  type ToastLevel,
} from '@development-awareness/lab-contract';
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
  APP_ID,
  APP_VERSION,
  BRIDGE_PROTOCOL_VERSION,
  buildMapLabPatchMessage,
  formatPatchRejectedNotice,
  isSiteLocationUnlockPatch,
  parseInboundHostMessage,
} from '../../bridge/protocol';
import type { MapLabOutboundMessage, MapLabPatch } from '../../bridge/types';
import { DEFAULT_PROJECT } from '../../bridge/defaultProject';

export { BRIDGE_PROTOCOL_VERSION };

export type BridgeConnectionStatus =
  | 'loading'
  | 'ready'
  | 'timeout'
  | 'standalone'
  | 'error';

export interface UseOsBridgeResult {
  project: ProjectV2 | null;
  status: BridgeConnectionStatus;
  errorMessage: string | null;
  renderActive: boolean;
  lastSyncSource: string | null;
  isEmbedded: boolean;
  /** True when the active project has `site.coordinates === null` (camera uses state-capital fallback only). */
  hasFallbackCoordinates: boolean;
  /** Authoritative desktop revision from OS_INIT / OS_PROJECT_SYNC / OS_PATCH_REJECTED. */
  revision: number | null;
  /** True while a PROJECT_PATCH is awaiting desktop OS_PROJECT_SYNC ack or OS_PATCH_REJECTED. */
  isPatchInFlight: boolean;
  /** Monotonic counter incremented ONLY on commit acks (`OS_PROJECT_SYNC` from `cutsheet-au`). */
  commitAckSeq: number;
  /** Monotonic counter incremented on `OS_INIT` and external `OS_PROJECT_SYNC` updates. */
  externalSyncSeq: number;
  /** Most recent OS_PATCH_REJECTED payload, cleared on next successful sync/ack. */
  lastPatchRejection: OsPatchRejectedMessageV2 | null;
  sendPatch: (patch: MapLabPatch) => boolean;
  notify: (title: string, message?: string, level?: ToastLevel) => void;
  openApp: (targetAppId: string, context?: Record<string, string | number | boolean | null>) => void;
  retryHandshake: () => void;
  applyLocalProject: (project: ProjectV2) => void;
}

export interface DirectOsBridgeContextValue {
  project: ProjectV2;
  renderActive: boolean;
  lastSyncSource: string | null;
  sendPatch: (patch: MapLabPatch) => boolean;
  notify: (title: string, message?: string, level?: ToastLevel) => void;
  openApp: (targetAppId: string, context?: Record<string, string | number | boolean | null>) => void;
  applyLocalProject: (project: ProjectV2) => void;
}

export const DirectOsBridgeContext =
  createContext<DirectOsBridgeContextValue | null>(null);

export interface UseOsBridgeOptions {
  /** Timeout in milliseconds to await OS_INIT when embedded (default: 4000ms). */
  handshakeTimeoutMs?: number;
  /** Timeout in milliseconds before an unacknowledged in-flight patch resets so user can retry (default: 8000ms). */
  patchAckTimeoutMs?: number;
  /** Optional callback fired when desktop rejects a PROJECT_PATCH. */
  onPatchRejected?: (rejection: OsPatchRejectedMessageV2) => void;
  /** Optional callback fired when desktop acknowledges our own PROJECT_PATCH via OS_PROJECT_SYNC. */
  onCommitAck?: (project: ProjectV2, revision: number) => void;
}

interface PendingMapLabPatch {
  projectId: string;
  patch: MapLabPatch;
}

const DEFAULT_HANDSHAKE_TIMEOUT_MS = 4000;
const DEFAULT_PATCH_ACK_TIMEOUT_MS = 8000;

function detectIsEmbedded(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.parent !== window;
  } catch {
    return true;
  }
}

function cloneProjectV2(project: ProjectV2): ProjectV2 {
  return JSON.parse(JSON.stringify(project)) as ProjectV2;
}

export function isHostToChildMessage(data: unknown): boolean {
  return parseInboundHostMessage(data, 'validation', { error: () => {}, warn: () => {} }).ok;
}

/**
 * Shared typed @development-awareness/lab-contract (protocol 2.0) React hook for Map Lab. DA (`cutsheet-au`).
 *
 * - Preserves all DA-11 / DA-12 security boundaries: exact Lab desktop origin allowlist
 *   (`https://www.developmentawareness.com`, `https://developmentawareness.com`, plus test-only
 *   `VITE_BRIDGE_EXTRA_ORIGINS` forced empty in `VERCEL_ENV=production`), `event.source === window.parent`,
 *   64 KiB cap, 30 msg/s rate limit, and zero `postMessage(..., '*')`.
 * - Speaks strictly protocol `2.0` outbound and retains a narrow `1.x` inbound compatibility shim
 *   so referrer-stripped / Firefox browsers bootstrap cleanly from the desktop's proactive `1.0` `OS_INIT`.
 * - Tracks desktop revision strictly from authoritative `OS_INIT` / `OS_PROJECT_SYNC` / `OS_PATCH_REJECTED`
 *   messages (never optimistically incrementing on send) and handles `OS_PROJECT_SYNC` commit acks cleanly.
 * - Enforces constrained fallback-coordinates protection (DA-19 Decision 2): while `site.coordinates === null`,
 *   rejects any `environment`, `terrain`, or fallback-derived patch; allows ONLY a `site`-only unlock patch
 *   carrying real Australian coordinates, and unlocks `environment`/`terrain` only after desktop ack.
 */
export function useOsBridge(
  appId: LabAppId = APP_ID,
  options: UseOsBridgeOptions = {},
): UseOsBridgeResult {
  const directBridge = useContext(DirectOsBridgeContext);
  const handshakeTimeoutMs =
    options.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS;
  const patchAckTimeoutMs =
    options.patchAckTimeoutMs ?? DEFAULT_PATCH_ACK_TIMEOUT_MS;

  const [isEmbedded] = useState<boolean>(() => detectIsEmbedded());
  const [project, setProject] = useState<ProjectV2 | null>(() =>
    detectIsEmbedded() ? null : cloneProjectV2(DEFAULT_PROJECT),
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
  const [revision, setRevision] = useState<number | null>(() =>
    detectIsEmbedded() ? null : DEFAULT_PROJECT.identity.revision,
  );
  const [isPatchInFlight, setIsPatchInFlight] = useState<boolean>(false);
  const [commitAckSeq, setCommitAckSeq] = useState<number>(0);
  const [externalSyncSeq, setExternalSyncSeq] = useState<number>(0);
  const [lastPatchRejection, setLastPatchRejection] =
    useState<OsPatchRejectedMessageV2 | null>(null);

  const [handshakeAttempt, setHandshakeAttempt] = useState<number>(0);

  const timeoutRef = useRef<number | null>(null);
  const patchAckTimerRef = useRef<number | null>(null);
  const hostOriginRef = useRef<string | null>(null);
  const readySentRef = useRef<boolean>(false);
  const lastFocusSentAtRef = useRef<number>(0);
  const hasFallbackCoordinatesRef = useRef<boolean>(false);
  const osProjectIdRef = useRef<string | null>(
    detectIsEmbedded() ? null : DEFAULT_PROJECT.identity.id,
  );
  const osRevisionRef = useRef<number | null>(
    detectIsEmbedded() ? null : DEFAULT_PROJECT.identity.revision,
  );
  const pendingPatchRef = useRef<PendingMapLabPatch | null>(null);
  const staleRetryCountRef = useRef<number>(0);

  const onPatchRejectedRef = useRef(options.onPatchRejected);
  const onCommitAckRef = useRef(options.onCommitAck);
  useEffect(() => {
    onPatchRejectedRef.current = options.onPatchRejected;
    onCommitAckRef.current = options.onCommitAck;
  }, [options.onCommitAck, options.onPatchRejected]);

  const clearHandshakeTimer = useCallback(() => {
    if (timeoutRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
  }, []);

  const clearPatchAckTimer = useCallback(() => {
    if (patchAckTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(patchAckTimerRef.current);
      patchAckTimerRef.current = null;
    }
  }, []);

  const postToParent = useCallback(
    (
      message: MapLabOutboundMessage,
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

      try {
        window.parent.postMessage(message, targetOrigin);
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

      const parsed = parseInboundHostMessage(verdict.data, verdict.origin);
      if (!parsed.ok) {
        if (parsed.reason !== 'unsupported_protocol_version') {
          logBridgeDrop(parsed.reason, { origin: verdict.origin });
        }
        return;
      }

      hostOriginRef.current = verdict.origin;
      setVerifiedHostOrigin(verdict.origin);

      const msg = parsed.message;

      switch (msg.type) {
        case 'OS_INIT': {
          clearHandshakeTimer();
          if (!readySentRef.current) {
            const replyResult = postToParent(
              createAppReadyMessage({
                appId,
                appVersion: APP_VERSION,
              }),
            );
            readySentRef.current = replyResult.ok;
          }
          if (!msg.project) {
            setStatus('error');
            setErrorMessage(
              'Received a malformed or unsafe project payload from devaware-os during OS_INIT.',
            );
            return;
          }
          const fallbackCoords = msg.project.site.coordinates === null;
          osProjectIdRef.current = msg.project.identity.id;
          osRevisionRef.current = msg.project.identity.revision;
          hasFallbackCoordinatesRef.current = fallbackCoords;
          pendingPatchRef.current = null;
          staleRetryCountRef.current = 0;
          clearPatchAckTimer();
          setIsPatchInFlight(false);
          setHasFallbackCoordinates(fallbackCoords);
          setRevision(msg.project.identity.revision);
          setProject(msg.project);
          setRenderActive(msg.active !== false);
          setLastSyncSource('OS_INIT');
          setLastPatchRejection(null);
          setErrorMessage(null);
          setStatus('ready');
          setExternalSyncSeq((seq) => seq + 1);
          break;
        }

        case 'OS_PROJECT_SYNC': {
          clearHandshakeTimer();
          const source =
            typeof msg.sourceAppId === 'string' && msg.sourceAppId.trim().length > 0
              ? msg.sourceAppId.trim()
              : 'lab-os';

          const isSelfCommitAck =
            source === appId || resolveCanonicalAppId(source) === appId;

          if (isSelfCommitAck) {
            // Commit ack from desktop for our own patch: update authoritative revision,
            // cached project, and fallback-coords lock only — never re-fly or re-emit.
            clearPatchAckTimer();
            pendingPatchRef.current = null;
            staleRetryCountRef.current = 0;
            setIsPatchInFlight(false);
            setLastPatchRejection(null);
            setErrorMessage(null);

            const ackRev = msg.revision ?? msg.project?.identity.revision ?? null;
            if (ackRev !== null) {
              osRevisionRef.current = ackRev;
              setRevision(ackRev);
            }
            if (msg.project) {
              const fallbackCoords = msg.project.site.coordinates === null;
              osProjectIdRef.current = msg.project.identity.id;
              hasFallbackCoordinatesRef.current = fallbackCoords;
              setHasFallbackCoordinates(fallbackCoords);
              setProject(msg.project);
              if (ackRev !== null) {
                onCommitAckRef.current?.(msg.project, ackRev);
              }
            }
            setLastSyncSource(appId);
            setStatus('ready');
            setCommitAckSeq((seq) => seq + 1);
            return;
          }

          if (!msg.project) {
            if (msg.revision !== null) {
              osRevisionRef.current = msg.revision;
              setRevision(msg.revision);
            }
            return;
          }

          const switchedProject = osProjectIdRef.current !== msg.project.identity.id;
          const nextRev = msg.revision ?? msg.project.identity.revision;
          const fallbackCoords = msg.project.site.coordinates === null;
          osProjectIdRef.current = msg.project.identity.id;
          osRevisionRef.current = nextRev;
          hasFallbackCoordinatesRef.current = fallbackCoords;
          if (switchedProject) {
            clearPatchAckTimer();
            pendingPatchRef.current = null;
            staleRetryCountRef.current = 0;
            setIsPatchInFlight(false);
            setLastPatchRejection(null);
          }
          setHasFallbackCoordinates(fallbackCoords);
          setRevision(nextRev);
          setProject(msg.project);
          setLastSyncSource(source);
          setErrorMessage(null);
          setStatus('ready');
          setExternalSyncSeq((seq) => seq + 1);
          break;
        }

        case 'OS_PATCH_REJECTED': {
          const rej = msg.message;
          osRevisionRef.current = rej.revision;
          setRevision(rej.revision);

          const pending = pendingPatchRef.current;
          if (
            rej.reason === 'stale_revision' &&
            pending &&
            staleRetryCountRef.current < 1
          ) {
            staleRetryCountRef.current = 1;
            const retryMsg = buildMapLabPatchMessage({
              projectId: pending.projectId,
              patch: pending.patch,
              baseRevision: rej.revision,
            });
            if (retryMsg) {
              const retryRes = postToParent(retryMsg);
              if (retryRes.ok) {
                return;
              }
            }
          }

          clearPatchAckTimer();
          pendingPatchRef.current = null;
          staleRetryCountRef.current = 0;
          setIsPatchInFlight(false);
          setLastPatchRejection(rej);
          setErrorMessage(formatPatchRejectedNotice(rej));
          onPatchRejectedRef.current?.(rej);
          break;
        }

        case 'OS_RENDER_STATE': {
          setRenderActive(Boolean(msg.active));
          break;
        }

        case 'OS_THEME_SYNC':
        case 'OS_AUTH_HANDOFF':
        case 'OS_AUTH_SIGN_OUT': {
          // Valid protocol 2.x messages acknowledged without dropping or erroring.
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
      postToParent(createAppFocusMessage({ appId }));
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
      const readyResult = postToParent(
        createAppReadyMessage({
          appId,
          appVersion: APP_VERSION,
        }),
      );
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
      clearPatchAckTimer();
      window.removeEventListener('message', handleMessage);
      window.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [
    appId,
    clearHandshakeTimer,
    clearPatchAckTimer,
    directBridge,
    handshakeAttempt,
    handshakeTimeoutMs,
    isEmbedded,
    postToParent,
  ]);

  const sendPatch = useCallback(
    (patch: MapLabPatch): boolean => {
      const patchCheck = validateProjectPatchV2(patch, {
        writerId: APP_ID,
        strict: true,
      });
      if (!patchCheck.ok) {
        setErrorMessage(
          'Rejected invalid or unauthorised Map Lab project patch before transmission.',
        );
        return false;
      }
      const cleanPatch = patchCheck.value as MapLabPatch;

      // Constrained fallback-coordinates guard (DA-12 / DA-19 Decision 2):
      // While site.coordinates is null, NEVER send environment, terrain, or fallback-derived data.
      // Allow ONLY a site-only patch carrying real Australian coordinates; environment and terrain
      // remain blocked until the desktop acknowledges that site patch via OS_PROJECT_SYNC.
      if (hasFallbackCoordinatesRef.current && !isSiteLocationUnlockPatch(cleanPatch)) {
        setErrorMessage(
          'Set the site location first before syncing changes to the project.',
        );
        return false;
      }

      if (!isEmbedded) {
        setProject((prev) => {
          if (!prev) return prev;
          const applied = applyProjectPatch(prev, cleanPatch, APP_ID);
          if (!applied.ok) return prev;
          osRevisionRef.current = applied.revision;
          setRevision(applied.revision);
          const nextFallback = applied.project.site.coordinates === null;
          hasFallbackCoordinatesRef.current = nextFallback;
          setHasFallbackCoordinates(nextFallback);
          return applied.project;
        });
        setLastSyncSource('standalone');
        return false;
      }

      // Single-flight idempotency guard: prevent duplicate rapid submissions while awaiting ack.
      if (pendingPatchRef.current !== null) {
        return false;
      }

      const projectId = osProjectIdRef.current;
      if (!projectId) {
        setErrorMessage(
          'Cannot sync to Lab Computer before a project has been initialised.',
        );
        return false;
      }

      const message = buildMapLabPatchMessage({
        projectId,
        patch: cleanPatch,
        ...(osRevisionRef.current !== null ? { baseRevision: osRevisionRef.current } : {}),
      });
      if (!message) {
        setErrorMessage(
          'Rejected invalid Map Lab protocol 2.0 patch envelope before transmission.',
        );
        return false;
      }

      const result = postToParent(message);
      if (!result.ok) {
        setErrorMessage(result.error);
        return false;
      }

      // Authoritative revision tracking: never optimistically mutate project/revision here.
      pendingPatchRef.current = { projectId, patch: cleanPatch };
      staleRetryCountRef.current = 0;
      setIsPatchInFlight(true);
      setLastPatchRejection(null);
      setErrorMessage(null);

      clearPatchAckTimer();
      if (patchAckTimeoutMs > 0 && typeof window !== 'undefined') {
        patchAckTimerRef.current = window.setTimeout(() => {
          patchAckTimerRef.current = null;
          if (pendingPatchRef.current !== null) {
            pendingPatchRef.current = null;
            staleRetryCountRef.current = 0;
            setIsPatchInFlight(false);
            setErrorMessage(
              'Lab Computer did not confirm the project update in time. Your local work is intact — try sending again.',
            );
          }
        }, patchAckTimeoutMs);
      }

      return true;
    },
    [clearPatchAckTimer, isEmbedded, patchAckTimeoutMs, postToParent],
  );

  const notify = useCallback(
    (title: string, message?: string, level: ToastLevel = 'info'): void => {
      const trimmedTitle = title.trim();
      if (!trimmedTitle || !isEmbedded) return;

      const wireMsg = createNotifyMessage({
        level,
        title: trimmedTitle.slice(0, 120),
        ...(message !== undefined ? { message: message.slice(0, 400) } : {}),
      });
      const result = postToParent(wireMsg);
      if (!result.ok) {
        setErrorMessage(result.error);
      }
    },
    [isEmbedded, postToParent],
  );

  const openApp = useCallback(
    (
      targetAppId: string,
      context?: Record<string, string | number | boolean | null>,
    ): void => {
      if (!isEmbedded) return;
      const canonical = resolveCanonicalAppId(targetAppId, { allowAliases: true });
      if (!canonical || canonical === 'lab-os') {
        setErrorMessage(
          `Unsupported target app "${targetAppId}" for Lab Computer OPEN_APP request.`,
        );
        return;
      }

      const result = postToParent(
        createOpenAppMessage({
          targetAppId: canonical as OpenAppTargetId,
          sourceAppId: appId,
          ...(context && Object.keys(context).length > 0 ? { context } : {}),
        }),
      );

      if (!result.ok) {
        setErrorMessage(result.error);
      }
    },
    [appId, isEmbedded, postToParent],
  );

  const retryHandshake = useCallback(() => {
    clearHandshakeTimer();
    clearPatchAckTimer();
    pendingPatchRef.current = null;
    staleRetryCountRef.current = 0;
    setIsPatchInFlight(false);

    if (!isEmbedded) {
      hasFallbackCoordinatesRef.current = false;
      osProjectIdRef.current = DEFAULT_PROJECT.identity.id;
      osRevisionRef.current = DEFAULT_PROJECT.identity.revision;
      setHasFallbackCoordinates(false);
      setRevision(DEFAULT_PROJECT.identity.revision);
      setProject((prev) => prev ?? cloneProjectV2(DEFAULT_PROJECT));
      setStatus('standalone');
      setErrorMessage(null);
      setRenderActive(true);
      setLastSyncSource((prev) => prev ?? 'standalone');
      return;
    }

    setStatus('loading');
    setErrorMessage(null);
    setHandshakeAttempt((attempt) => attempt + 1);
  }, [clearHandshakeTimer, clearPatchAckTimer, isEmbedded]);

  const applyLocalProject = useCallback(
    (nextProject: ProjectV2) => {
      const checked = validateProjectV2(nextProject, { strict: true });
      if (!checked.ok) {
        setErrorMessage(
          'Cannot apply malformed or unsafe Schema v2 project locally.',
        );
        return;
      }

      clearHandshakeTimer();
      const fallbackCoords = checked.value.site.coordinates === null;
      osProjectIdRef.current = checked.value.identity.id;
      osRevisionRef.current = checked.value.identity.revision;
      hasFallbackCoordinatesRef.current = fallbackCoords;
      setHasFallbackCoordinates(fallbackCoords);
      setRevision(checked.value.identity.revision);
      setProject(checked.value);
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
      hasFallbackCoordinates: directBridge.project.site.coordinates === null,
      revision: directBridge.project.identity.revision,
      isPatchInFlight: false,
      commitAckSeq: 0,
      externalSyncSeq: 0,
      lastPatchRejection: null,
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
    revision,
    isPatchInFlight,
    commitAckSeq,
    externalSyncSeq,
    lastPatchRejection,
    sendPatch,
    notify,
    openApp,
    retryHandshake,
    applyLocalProject,
  };
}
