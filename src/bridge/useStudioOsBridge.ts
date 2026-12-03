import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  useOsBridge,
  type BridgeConnectionStatus,
} from '../apps/shared/useOsBridge';
import {
  buildMapLabSyncPreview,
  formatPatchRejectedNotice,
  resolveProjectMapCameraCoords,
} from './protocol';
import type {
  MapLabSyncMode,
  MapLabSyncPreview,
  OsPatchRejectedMessageV2,
  ProjectV2,
} from './types';
import { searchAustraliaOnSubmit } from '../engine/auGeocoder';
import { useAppStore } from '../store/useAppStore';

export interface UseStudioOsBridgeResult {
  isEmbedded: boolean;
  status: BridgeConnectionStatus;
  project: ProjectV2 | null;
  revision: number | null;
  hasFallbackCoordinates: boolean;
  isPatchInFlight: boolean;
  errorMessage: string | null;
  syncPreview: MapLabSyncPreview | null;
  isCurrentPreviewSynced: boolean;
  lastSyncedRevision: number | null;
  lastSyncNotice: string | null;
  retryHandshake: () => void;
  snapProjectParcel: () => Promise<void>;
  sendToLabProject: () => Promise<void>;
  /** Backwards-compatible alias kept for tests & earthworks footer button. */
  sendToFeasibility: () => Promise<void>;
}

/**
 * Connects the Map Lab. DA studio workspace to the protocol 2.0
 * `@development-awareness/lab-contract` bridge (`useOsBridge('cutsheet-au')`):
 * - Zero automatic `PROJECT_PATCH` emissions on open, `OS_INIT`, `OS_PROJECT_SYNC`,
 *   parcel snap, analysis, or grading slider edits (DA-19 Decision 3).
 * - Exposes a transparent `syncPreview` for the explicit "Send to Lab project" panel
 *   showing exact `site`, `environment.solarHours`, and `terrain` fields to be written.
 * - Enforces constrained fallback-coordinates protection (DA-19 Decision 2):
 *   when `project.site.coordinates === null`, only a confirmed `site`-only unlock patch
 *   carrying real Australian coordinates may be sent first; `environment` and `terrain`
 *   unlock only after desktop acknowledges that site patch via `OS_PROJECT_SYNC`.
 * - Handles `OS_PROJECT_SYNC` commit acks silently (advancing revision without re-flying
 *   the map, re-running analysis, or echoing another patch).
 */
export function useStudioOsBridge(): UseStudioOsBridgeResult {
  const sitePolygon = useAppStore((s) => s.sitePolygon);
  const demGrid = useAppStore((s) => s.demGrid);
  const cutFillStats = useAppStore((s) => s.cutFillStats);
  const padSolarAudits = useAppStore((s) => s.padSolarAudits);
  const lastSearchHint = useAppStore((s) => s.lastSearchHint);

  const pendingDigestRef = useRef<string | null>(null);
  const pendingModeRef = useRef<MapLabSyncMode | null>(null);
  const lastNavKeyRef = useRef<string | null>(null);
  const lastExternalSyncHandledRef = useRef<number>(0);

  const [lastAckedDigest, setLastAckedDigest] = useState<string | null>(null);
  const [lastSyncedRevision, setLastSyncedRevision] = useState<number | null>(null);
  const [lastSyncNotice, setLastSyncNotice] = useState<string | null>(null);

  const notifyRef = useRef<
    ((title: string, message?: string, level?: 'info' | 'success' | 'warning' | 'error') => void) | null
  >(null);

  const handleCommitAck = useCallback((ackedProject: ProjectV2, ackedRevision: number) => {
    const cam = resolveProjectMapCameraCoords(ackedProject);
    lastNavKeyRef.current = [
      ackedProject.identity.id,
      ackedProject.site.state,
      cam.lat.toFixed(6),
      cam.lng.toFixed(6),
      cam.hasFallbackCoordinates ? 'fallback' : 'real',
    ].join('|');

    const ackedDigest = pendingDigestRef.current;
    const ackedMode = pendingModeRef.current;
    pendingDigestRef.current = null;
    pendingModeRef.current = null;

    if (ackedDigest) {
      setLastAckedDigest(ackedDigest);
    }
    setLastSyncedRevision(ackedRevision);

    const store = useAppStore.getState();
    const siteLabel = `${ackedProject.identity.name} (${ackedProject.site.state})`;
    if (ackedMode === 'site-only-unlock') {
      const msg = `Site location confirmed (rev ${ackedRevision}). Solar hours and terrain are now ready to send.`;
      setLastSyncNotice(msg);
      store.showToast(msg, 'success');
      notifyRef.current?.('Site location saved to Lab', `${siteLabel} (rev ${ackedRevision})`, 'success');
    } else {
      const msg = `Sent Map Lab update to Lab project (rev ${ackedRevision}).`;
      setLastSyncNotice(msg);
      store.showToast(msg, 'success');
      notifyRef.current?.('Map Lab synced to project', `${siteLabel} (rev ${ackedRevision})`, 'success');
    }
  }, []);

  const handlePatchRejected = useCallback((rejection: OsPatchRejectedMessageV2) => {
    pendingDigestRef.current = null;
    pendingModeRef.current = null;
    const notice = formatPatchRejectedNotice(rejection);
    setLastSyncNotice(notice);
    useAppStore.getState().showToast(notice, 'error');
  }, []);

  const {
    project,
    status,
    errorMessage,
    hasFallbackCoordinates,
    isEmbedded,
    revision,
    isPatchInFlight,
    externalSyncSeq,
    sendPatch,
    notify,
    retryHandshake,
  } = useOsBridge('cutsheet-au', {
    onCommitAck: handleCommitAck,
    onPatchRejected: handlePatchRejected,
  });

  useEffect(() => {
    notifyRef.current = notify;
  }, [notify]);

  // Keep Zustand osSiteMeta strictly aligned with the latest Schema v2 project (including commit acks).
  useEffect(() => {
    const store = useAppStore.getState();
    store.setIsEmbeddedOS(isEmbedded);

    if (!isEmbedded) {
      store.setOsSiteMeta(null);
      lastNavKeyRef.current = null;
      lastExternalSyncHandledRef.current = 0;
      return;
    }

    if (status !== 'ready' || !project) {
      store.setOsSiteMeta({
        bridgeStatus: status,
        hasFallbackCoordinates,
        revision,
      });
      return;
    }

    store.setOsSiteMeta({
      projectId: project.identity.id,
      name: project.identity.name,
      state: project.site.state,
      address: project.site.address,
      lga: project.site.lga,
      coordinates: project.site.coordinates,
      lotPlan: project.site.lotPlan,
      grossAreaSqm: project.site.grossAreaSqm,
      netAreaSqm: project.site.netAreaSqm,
      bal: project.environment.bal,
      revision: project.identity.revision,
      hasFallbackCoordinates,
      bridgeStatus: status,
    });
  }, [hasFallbackCoordinates, isEmbedded, project, revision, status]);

  // Camera navigation runs ONLY on OS_INIT and external OS_PROJECT_SYNC updates
  // when projectId or coordinates actually changed — NEVER on our own commit acks
  // and NEVER when peer apps (Home.lab / Feaso.lab) update design or feasibility.
  useEffect(() => {
    if (!isEmbedded || status !== 'ready' || !project) return;
    if (externalSyncSeq === lastExternalSyncHandledRef.current) return;
    lastExternalSyncHandledRef.current = externalSyncSeq;

    const cam = resolveProjectMapCameraCoords(project);
    const navKey = [
      project.identity.id,
      project.site.state,
      cam.lat.toFixed(6),
      cam.lng.toFixed(6),
      cam.hasFallbackCoordinates ? 'fallback' : 'real',
    ].join('|');

    if (lastNavKeyRef.current === navKey) {
      return;
    }
    lastNavKeyRef.current = navKey;

    setLastAckedDigest(null);
    setLastSyncNotice(null);

    if (Number.isFinite(cam.lat) && Number.isFinite(cam.lng)) {
      useAppStore.getState().requestFlyTo({
        center: [cam.lng, cam.lat],
        zoom: cam.hasFallbackCoordinates ? 11 : 16,
      });
    }
  }, [externalSyncSeq, isEmbedded, project, status]);

  const syncPreview = useMemo<MapLabSyncPreview | null>(() => {
    if (!isEmbedded || status !== 'ready' || !project) {
      return null;
    }
    return buildMapLabSyncPreview({
      project,
      hasFallbackCoordinates,
      sitePolygon,
      demGrid,
      cutFillStats,
      padSolarAudits,
      lastSearchHint,
    });
  }, [
    cutFillStats,
    demGrid,
    hasFallbackCoordinates,
    isEmbedded,
    lastSearchHint,
    padSolarAudits,
    project,
    sitePolygon,
    status,
  ]);

  const isCurrentPreviewSynced = Boolean(
    syncPreview && lastAckedDigest !== null && syncPreview.digest === lastAckedDigest,
  );

  const snapProjectParcel = useCallback(async () => {
    const store = useAppStore.getState();
    if (store.isSnappingParcel || store.isAnalysing) return;

    if (!project) {
      store.showToast('Wait for Lab project details to load before snapping the parcel.', 'info');
      return;
    }

    if (project.site.coordinates !== null) {
      const { lat, lng } = project.site.coordinates;
      store.setShowCadastreLines(true);
      await store.snapParcelAtPoint(lng, lat);
      return;
    }

    // Project has an address but coordinates === null: geocode address first, then snap parcel.
    if (project.site.address) {
      try {
        store.showToast(`Locating "${project.site.address}"...`, 'info');
        const hits = await searchAustraliaOnSubmit(project.site.address);
        if (hits.length === 0) {
          store.showToast(
            'Could not geocode the project address automatically. Search above or draw the site boundary on the map.',
            'info',
          );
          return;
        }
        const hit = hits[0];
        store.setLastSearchHint({
          address: project.site.address,
          lga: hit.lga ?? project.site.lga ?? null,
          stateCode: project.site.state,
          lat: hit.lat,
          lng: hit.lng,
        });
        store.setShowCadastreLines(true);
        store.requestFlyTo({ center: [hit.lng, hit.lat], zoom: 17 });
        await store.snapParcelAtPoint(hit.lng, hit.lat);
      } catch {
        store.showToast(
          'Address lookup unavailable. Search coordinates or draw the site boundary manually.',
          'error',
        );
      }
      return;
    }

    store.showToast('Set the site location first by searching, snapping a parcel, or drawing a boundary.', 'info');
  }, [project]);

  const sendToLabProject = useCallback(async () => {
    const {
      cutFillStats: latestCutFill,
      slopeBreakdown,
      costEstimate,
      sitePolygon: latestPolygon,
      osSiteMeta,
      showToast,
    } = useAppStore.getState();

    if (isEmbedded) {
      if (isPatchInFlight) {
        return;
      }

      if (!project || status !== 'ready') {
        showToast('Lab Computer bridge is still connecting. Try again once ready.', 'info');
        return;
      }

      const freshPreview = buildMapLabSyncPreview({
        project,
        hasFallbackCoordinates,
        sitePolygon: latestPolygon,
        demGrid: useAppStore.getState().demGrid,
        cutFillStats: latestCutFill,
        padSolarAudits: useAppStore.getState().padSolarAudits,
        lastSearchHint: useAppStore.getState().lastSearchHint,
      });

      if (!freshPreview) {
        if (hasFallbackCoordinates) {
          showToast(
            'Set the site location first — snap a real cadastral parcel or draw a boundary inside Australia.',
            'error',
          );
        } else {
          showToast(
            'Snap a cadastral parcel or draw a site boundary inside Australia first.',
            'error',
          );
        }
        return;
      }

      pendingDigestRef.current = freshPreview.digest;
      pendingModeRef.current = freshPreview.mode;

      const sent = sendPatch(freshPreview.patch);
      if (!sent) {
        pendingDigestRef.current = null;
        pendingModeRef.current = null;
        showToast(
          errorMessage || 'Set the site location first.',
          'error',
        );
      }
      return;
    }

    // Standalone mode: copy Engineering Summary JSON to clipboard (zero postMessage traffic).
    if (!latestCutFill) {
      showToast('Run site analysis first to calculate earthworks volumes.', 'error');
      return;
    }

    const summaryPayload = {
      siteAreaHa: Number(latestCutFill.siteAreaHa.toFixed(3)),
      usableGradeHa: Number((costEstimate?.usableHa ?? latestCutFill.siteAreaHa).toFixed(3)),
      cutM3: Math.round(latestCutFill.totalCutM3),
      fillM3: Math.round(latestCutFill.totalFillM3),
      netSpoilM3: Math.round(latestCutFill.netSpoilM3),
      avgSlopePct: Number((slopeBreakdown?.avgSlopePct ?? latestCutFill.avgExistingSlopePct).toFixed(2)),
      estimatedEarthworksAud: costEstimate ? Math.round(costEstimate.totalSiteworksAud) : undefined,
      retainingWallCostAud: costEstimate ? Math.round(costEstimate.retainingWallAud) : undefined,
      siteGradingScore: costEstimate?.developability.score,
      parcelSpi: latestPolygon?.parcel?.spi,
      siteName: latestPolygon?.name ?? osSiteMeta?.address ?? 'Map Lab. DA Site',
      lga: osSiteMeta?.lga,
    };

    try {
      await navigator.clipboard.writeText(JSON.stringify(summaryPayload, null, 2));
      showToast('Copied Engineering Summary JSON to clipboard', 'success');
    } catch {
      showToast('Prepared Engineering Summary payload (clipboard unavailable in this context)', 'info');
    }
  }, [
    errorMessage,
    hasFallbackCoordinates,
    isEmbedded,
    isPatchInFlight,
    project,
    sendPatch,
    status,
  ]);

  return {
    isEmbedded,
    status,
    project,
    revision,
    hasFallbackCoordinates,
    isPatchInFlight,
    errorMessage,
    syncPreview,
    isCurrentPreviewSynced,
    lastSyncedRevision,
    lastSyncNotice,
    retryHandshake,
    snapProjectParcel,
    sendToLabProject,
    sendToFeasibility: sendToLabProject,
  };
}
