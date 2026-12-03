import { useCallback, useEffect, useRef } from 'react';
import {
  useOsBridge,
  type BridgeConnectionStatus,
} from '../apps/shared/useOsBridge';
import type { SiteProject } from './types';
import { useAppStore } from '../store/useAppStore';

function extractRingFromGeoJson(
  geo: SiteProject['geometry']['boundaryGeoJson'],
): [number, number][] | null {
  if (!geo || typeof geo !== 'object') return null;

  let poly: GeoJSON.Polygon | null = null;
  if (geo.type === 'Polygon') {
    poly = geo as GeoJSON.Polygon;
  } else if (geo.type === 'Feature') {
    const feat = geo as GeoJSON.Feature;
    if (feat.geometry?.type === 'Polygon') {
      poly = feat.geometry;
    }
  } else if (geo.type === 'FeatureCollection') {
    const fc = geo as GeoJSON.FeatureCollection;
    const found = fc.features.find((f) => f.geometry?.type === 'Polygon');
    if (found && found.geometry.type === 'Polygon') {
      poly = found.geometry;
    }
  }

  if (!poly || !poly.coordinates?.[0] || poly.coordinates[0].length < 3) {
    return null;
  }

  const rawRing = poly.coordinates[0];
  const ring: [number, number][] = [];
  for (const coord of rawRing) {
    const lng = Number(coord[0]);
    const lat = Number(coord[1]);
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
    ring.push([lng, lat]);
  }

  // Strip duplicate closing vertex if present
  if (ring.length > 3) {
    const first = ring[0];
    const last = ring[ring.length - 1];
    if (Math.abs(first[0] - last[0]) < 1e-9 && Math.abs(first[1] - last[1]) < 1e-9) {
      ring.pop();
    }
  }

  return ring.length >= 3 ? ring : null;
}

export interface UseStudioOsBridgeResult {
  isEmbedded: boolean;
  status: BridgeConnectionStatus;
  project: SiteProject | null;
  hasFallbackCoordinates: boolean;
  errorMessage: string | null;
  retryHandshake: () => void;
  sendToFeasibility: () => Promise<void>;
}

/**
 * Connects the Map Lab. DA studio workspace to the DA-12 hardened @devaware/os-bridge
 * hook (`useOsBridge('cutsheet-au')`):
 * - Enforces exact Lab desktop origin allowlist, window.parent source verification,
 *   size/rate limits, and protocol 1.0 APP_READY -> OS_INIT handshake.
 * - Never calls postMessage(..., '*').
 * - Publishes the Lab project's name and state into Zustand so the UI shows
 *   `<site name> (<STATE>)` immediately after OS_INIT.
 * - Blocks PROJECT_PATCH while the project is on state-capital fallback coordinates
 *   and displays 'Set the site location first'.
 */
export function useStudioOsBridge(): UseStudioOsBridgeResult {
  const {
    project,
    status,
    errorMessage,
    hasFallbackCoordinates,
    isEmbedded,
    sendPatch,
    notify,
    retryHandshake,
  } = useOsBridge('cutsheet-au');

  const lastNavKeyRef = useRef<string | null>(null);

  useEffect(() => {
    const store = useAppStore.getState();
    store.setIsEmbeddedOS(isEmbedded);

    if (!isEmbedded) {
      store.setOsSiteMeta(null);
      lastNavKeyRef.current = null;
      return;
    }

    if (status !== 'ready' || !project) {
      store.setOsSiteMeta({
        bridgeStatus: status,
        hasFallbackCoordinates,
      });
      return;
    }

    store.setOsSiteMeta({
      projectId: project.projectId,
      name: project.name,
      state: project.location.state,
      address: project.location.address,
      lga: project.location.lga,
      hasFallbackCoordinates,
      bridgeStatus: status,
    });

    const ring = hasFallbackCoordinates
      ? null
      : extractRingFromGeoJson(project.geometry?.boundaryGeoJson);
    const navKey = [
      project.projectId,
      project.location.state,
      project.location.lat.toFixed(6),
      project.location.lng.toFixed(6),
      hasFallbackCoordinates ? 'fallback' : 'real',
      ring ? ring.length : 0,
    ].join('|');

    if (lastNavKeyRef.current === navKey) {
      return;
    }
    lastNavKeyRef.current = navKey;

    const label = `${project.name} (${project.location.state})`;

    if (ring) {
      let minLng = Infinity;
      let maxLng = -Infinity;
      let minLat = Infinity;
      let maxLat = -Infinity;
      for (const [lng, lat] of ring) {
        if (lng < minLng) minLng = lng;
        if (lng > maxLng) maxLng = lng;
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
      }
      store.requestFlyTo({
        bounds: [
          [minLng, minLat],
          [maxLng, maxLat],
        ],
      });
      void store.analyseSite({ ring, name: label });
    } else if (
      Number.isFinite(project.location.lat) &&
      Number.isFinite(project.location.lng)
    ) {
      store.requestFlyTo({
        center: [project.location.lng, project.location.lat],
        zoom: hasFallbackCoordinates ? 11 : 16,
      });
    }
  }, [hasFallbackCoordinates, isEmbedded, project, status]);

  const sendToFeasibility = useCallback(async () => {
    const {
      cutFillStats,
      slopeBreakdown,
      costEstimate,
      sitePolygon,
      osSiteMeta,
      showToast,
    } = useAppStore.getState();

    if (isEmbedded) {
      if (hasFallbackCoordinates) {
        showToast('Set the site location first.', 'error');
        return;
      }
      if (!cutFillStats) {
        showToast('Run site analysis first to calculate earthworks volumes.', 'error');
        return;
      }

      const sent = sendPatch({
        earthworks: {
          cutVolumeM3: Math.round(cutFillStats.totalCutM3),
          fillVolumeM3: Math.round(cutFillStats.totalFillM3),
          netBalanceM3: Math.round(cutFillStats.netSpoilM3),
          importExportVolumeM3: Math.round(Math.abs(cutFillStats.netSpoilM3)),
          finishedFloorLevelAHD: Number(cutFillStats.planeDatumM.toFixed(2)),
          retainingWallLengthM: Number(cutFillStats.retainingWallLengthM.toFixed(1)),
          retainingWallHeightM: Number(cutFillStats.retainingWallMaxHeightM.toFixed(2)),
          ...(costEstimate
            ? {
                bulkEarthworksCostAud: Math.round(costEstimate.totalSiteworksAud),
                retainingWallCostAud: Math.round(costEstimate.retainingWallAud),
              }
            : {}),
          updatedByApp: 'cutsheet-au',
        },
      });

      if (sent) {
        const siteLabel = project
          ? `${project.name} (${project.location.state})`
          : sitePolygon?.name ?? osSiteMeta?.name ?? 'Map Lab. DA Site';
        notify(
          'Earthworks synced to Lab',
          `${siteLabel}: ${Math.round(cutFillStats.totalCutM3).toLocaleString('en-AU')} m³ cut / ${Math.round(cutFillStats.totalFillM3).toLocaleString('en-AU')} m³ fill`,
          'success',
        );
        showToast('Synced terrain & earthworks to Lab project', 'success');
      } else {
        showToast(
          errorMessage || 'Set the site location first.',
          'error',
        );
      }
      return;
    }

    if (!cutFillStats) {
      showToast('Run site analysis first to calculate earthworks volumes.', 'error');
      return;
    }

    const summaryPayload = {
      siteAreaHa: Number(cutFillStats.siteAreaHa.toFixed(3)),
      usableGradeHa: Number((costEstimate?.usableHa ?? cutFillStats.siteAreaHa).toFixed(3)),
      cutM3: Math.round(cutFillStats.totalCutM3),
      fillM3: Math.round(cutFillStats.totalFillM3),
      netSpoilM3: Math.round(cutFillStats.netSpoilM3),
      avgSlopePct: Number((slopeBreakdown?.avgSlopePct ?? cutFillStats.avgExistingSlopePct).toFixed(2)),
      estimatedEarthworksAud: costEstimate ? Math.round(costEstimate.totalSiteworksAud) : undefined,
      retainingWallCostAud: costEstimate ? Math.round(costEstimate.retainingWallAud) : undefined,
      siteGradingScore: costEstimate?.developability.score,
      parcelSpi: sitePolygon?.parcel?.spi,
      siteName: sitePolygon?.name ?? osSiteMeta?.address ?? 'Map Lab. DA Site',
      lga: osSiteMeta?.lga,
    };

    try {
      await navigator.clipboard.writeText(JSON.stringify(summaryPayload, null, 2));
      showToast('Copied Engineering Summary JSON to clipboard', 'success');
    } catch {
      showToast('Prepared Engineering Summary payload (clipboard unavailable in this context)', 'info');
    }
  }, [errorMessage, hasFallbackCoordinates, isEmbedded, notify, project, sendPatch]);

  return {
    isEmbedded,
    status,
    project,
    hasFallbackCoordinates,
    errorMessage,
    retryHandshake,
    sendToFeasibility,
  };
}
