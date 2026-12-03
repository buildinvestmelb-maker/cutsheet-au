import {
  AUSTRALIAN_STATES,
  CURRENT_PROTOCOL_MAJOR,
  CURRENT_PROTOCOL_VERSION,
  PREVIOUS_PROTOCOL_MAJOR,
  createProjectPatchMessage,
  getMga2020FromLng,
  logUnsupportedProtocolError,
  projectV1ToV2,
  validateChildToHostMessage,
  validateHostToChildMessage,
  validateProjectPatchV2,
  validateProtocolVersion,
  type AustralianState,
  type FieldProvenance,
  type HostToChildMessageV2,
  type OsPatchRejectedMessageV2,
  type ProjectPatchForWriter,
  type ProjectPatchMessageV2,
  type ProjectV2,
  type SiteCoordinates,
  type ThemeMode,
} from '@development-awareness/lab-contract';
import { computeWgs84PolygonAreaM2 } from '../engine/crs';
import { detectStateForPolygon } from '../engine/stateOverlayRegistry';
import type {
  CutFillStats,
  DemGridData,
  PadSolarAudit,
  SitePolygon,
} from '../types/terrain';
import type {
  MapLabPatch,
  MapLabSyncEnvironmentPreview,
  MapLabSyncPreview,
  MapLabSyncSitePreview,
  MapLabSyncTerrainPreview,
} from './types';

export const APP_ID = 'cutsheet-au' as const;
export const APP_VERSION = '3.0.0' as const;
export const BRIDGE_PROTOCOL_VERSION = CURRENT_PROTOCOL_VERSION;

/**
 * Capital city fallback coordinates matching AU_STATE_SPATIAL_REGISTRY for all 8
 * Australian states and territories. Used strictly to position the map camera when
 * a desktop project has `site.coordinates === null` — NEVER written back to the project.
 */
export const STATE_CAPITAL_COORDS: Readonly<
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

const STATE_SET = new Set<string>(AUSTRALIAN_STATES);

/**
 * Common Victorian LGA codes returned by DataVic Vicmap WFS (`parcel_lga_code`)
 * mapped to canonical LGA names so snapped VIC parcels carry human-readable LGAs.
 */
const VIC_LGA_CODE_MAP: Readonly<Record<string, string>> = {
  '304': 'Bayside City Council',
  '307': 'Boroondara City Council',
  '308': 'Brimbank City Council',
  '311': 'Cardinia Shire Council',
  '312': 'City of Casey',
  '316': 'City of Darebin',
  '320': 'Frankston City Council',
  '322': 'City of Greater Geelong',
  '323': 'Glen Eira City Council',
  '326': 'City of Greater Dandenong',
  '331': 'Hobsons Bay City Council',
  '333': 'Hume City Council',
  '335': 'City of Kingston',
  '336': 'Knox City Council',
  '341': 'Manningham City Council',
  '342': 'Maribyrnong City Council',
  '343': 'City of Melbourne',
  '344': 'City of Melton',
  '348': 'Monash City Council',
  '349': 'Moonee Valley City Council',
  '351': 'Mornington Peninsula Shire',
  '352': 'Merri-bek City Council',
  '356': 'Nillumbik Shire Council',
  '358': 'City of Port Phillip',
  '363': 'City of Stonnington',
  '372': 'City of Whitehorse',
  '373': 'City of Whittlesea',
  '375': 'Wyndham City Council',
  '376': 'City of Yarra',
  '377': 'Yarra Ranges Shire Council',
};

export type NormalizedHostMessage =
  | {
      type: 'OS_INIT';
      protocolMajor: 1 | 2;
      theme: ThemeMode | null;
      project: ProjectV2 | null;
      active: boolean | null;
    }
  | {
      type: 'OS_PROJECT_SYNC';
      protocolMajor: 1 | 2;
      sourceAppId: string | null;
      project: ProjectV2 | null;
      revision: number | null;
    }
  | {
      type: 'OS_THEME_SYNC';
      protocolMajor: 1 | 2;
      theme: ThemeMode;
    }
  | {
      type: 'OS_AUTH_HANDOFF';
      protocolMajor: 1 | 2;
      handoffCode: string;
    }
  | {
      type: 'OS_AUTH_SIGN_OUT';
      protocolMajor: 1 | 2;
      appId: string | null;
    }
  | {
      type: 'OS_RENDER_STATE';
      protocolMajor: 1 | 2;
      active: boolean;
    }
  | {
      type: 'OS_PATCH_REJECTED';
      protocolMajor: 2;
      message: OsPatchRejectedMessageV2;
    };

export type InboundHostParseResult =
  | { ok: true; message: NormalizedHostMessage }
  | {
      ok: false;
      reason:
        | 'invalid_shape'
        | 'unsupported_protocol_version'
        | 'removed_message_type'
        | 'validation_failed'
        | 'unknown_message_type';
      logLine?: string;
    };

function parseTheme(value: unknown): ThemeMode | null {
  return value === 'dark' || value === 'light' ? value : null;
}

function parseHandoffCode(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length < 32 || trimmed.length > 128 || /\s/.test(trimmed)) return null;
  return trimmed;
}

export function isAustralianState(value: unknown): value is AustralianState {
  return typeof value === 'string' && STATE_SET.has(value);
}

/**
 * Checks whether a WGS84 coordinate lies within Australia's mainland/Tasmania/territories
 * spatial bounds (matching Map Lab's 8-state Australian parity rules).
 */
export function isCoordinateInAustralia(lat: number, lng: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -44.5 &&
    lat <= -9.0 &&
    lng >= 112.0 &&
    lng <= 155.0
  );
}

/**
 * Returns the camera coordinates for a Schema v2 project:
 * - Real `project.site.coordinates` when present (`hasFallbackCoordinates: false`)
 * - State-capital fallback coordinates strictly for map camera positioning when `site.coordinates === null`
 */
export function resolveProjectMapCameraCoords(project: ProjectV2): {
  lat: number;
  lng: number;
  hasFallbackCoordinates: boolean;
} {
  if (project.site.coordinates !== null) {
    return {
      lat: project.site.coordinates.lat,
      lng: project.site.coordinates.lng,
      hasFallbackCoordinates: false,
    };
  }
  const fallback = STATE_CAPITAL_COORDS[project.site.state];
  return {
    lat: fallback.lat,
    lng: fallback.lng,
    hasFallbackCoordinates: true,
  };
}

function normalizeLegacyOrV2Project(raw: unknown): ProjectV2 | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const v2Check = validateHostToChildMessage(
    {
      protocolVersion: CURRENT_PROTOCOL_VERSION,
      type: 'OS_PROJECT_SYNC',
      sourceAppId: 'lab-os',
      revision: 1,
      updatedAt: '2026-12-01T00:00:00.000Z',
      project: raw,
    },
    { appId: APP_ID },
  );
  if (v2Check.ok && v2Check.value.type === 'OS_PROJECT_SYNC') {
    return v2Check.value.project;
  }
  const migrated = projectV1ToV2(raw, {
    actorId: 'lab-os',
    source: 'cutsheet-v1-host-compat',
  });
  return migrated.ok ? migrated.value : null;
}

function mapValidatedV2HostMessage(msg: HostToChildMessageV2): NormalizedHostMessage {
  switch (msg.type) {
    case 'OS_INIT':
      return {
        type: 'OS_INIT',
        protocolMajor: 2,
        theme: msg.theme,
        project: msg.project,
        active: msg.active,
      };
    case 'OS_PROJECT_SYNC':
      return {
        type: 'OS_PROJECT_SYNC',
        protocolMajor: 2,
        sourceAppId: msg.sourceAppId,
        project: msg.project,
        revision: msg.revision,
      };
    case 'OS_THEME_SYNC':
      return {
        type: 'OS_THEME_SYNC',
        protocolMajor: 2,
        theme: msg.theme,
      };
    case 'OS_AUTH_HANDOFF':
      return {
        type: 'OS_AUTH_HANDOFF',
        protocolMajor: 2,
        handoffCode: msg.handoffCode,
      };
    case 'OS_AUTH_SIGN_OUT':
      return {
        type: 'OS_AUTH_SIGN_OUT',
        protocolMajor: 2,
        appId: msg.appId,
      };
    case 'OS_RENDER_STATE':
      return {
        type: 'OS_RENDER_STATE',
        protocolMajor: 2,
        active: msg.active,
      };
    case 'OS_PATCH_REJECTED':
      return {
        type: 'OS_PATCH_REJECTED',
        protocolMajor: 2,
        message: msg,
      };
  }
}

function parseLegacyV1HostMessage(msg: Record<string, unknown>): InboundHostParseResult {
  switch (msg.type) {
    case 'OS_INIT': {
      const project = msg.project ? normalizeLegacyOrV2Project(msg.project) : null;
      return {
        ok: true,
        message: {
          type: 'OS_INIT',
          protocolMajor: 1,
          theme: parseTheme(msg.theme),
          project,
          active: typeof msg.active === 'boolean' ? msg.active : null,
        },
      };
    }
    case 'OS_PROJECT_SYNC': {
      const project = msg.project ? normalizeLegacyOrV2Project(msg.project) : null;
      return {
        ok: true,
        message: {
          type: 'OS_PROJECT_SYNC',
          protocolMajor: 1,
          sourceAppId: typeof msg.sourceAppId === 'string' ? msg.sourceAppId : null,
          project,
          revision:
            typeof msg.revision === 'number' && Number.isInteger(msg.revision)
              ? msg.revision
              : project?.identity.revision ?? null,
        },
      };
    }
    case 'OS_THEME_SYNC': {
      const theme = parseTheme(msg.theme);
      if (!theme) return { ok: false, reason: 'validation_failed' };
      return { ok: true, message: { type: 'OS_THEME_SYNC', protocolMajor: 1, theme } };
    }
    case 'OS_AUTH_HANDOFF': {
      const handoffCode = parseHandoffCode(msg.handoffCode);
      if (!handoffCode) return { ok: false, reason: 'validation_failed' };
      return { ok: true, message: { type: 'OS_AUTH_HANDOFF', protocolMajor: 1, handoffCode } };
    }
    case 'OS_AUTH_SIGN_OUT':
      return {
        ok: true,
        message: {
          type: 'OS_AUTH_SIGN_OUT',
          protocolMajor: 1,
          appId: typeof msg.appId === 'string' ? msg.appId : null,
        },
      };
    case 'OS_RENDER_STATE':
      if (typeof msg.active !== 'boolean') return { ok: false, reason: 'validation_failed' };
      return {
        ok: true,
        message: { type: 'OS_RENDER_STATE', protocolMajor: 1, active: msg.active },
      };
    default:
      return { ok: false, reason: 'unknown_message_type' };
  }
}

/**
 * Parses and validates an inbound host-to-child bridge message:
 * - Strictly validates protocol 2.x payloads via @development-awareness/lab-contract.
 * - Retains a narrow 1.x inbound compatibility shim solely for the desktop's proactive
 *   1.0 OS_INIT (Firefox / stripped-referrer path) and legacy host fallback.
 * - Drops removed OS_PAYLOAD and rejects unsupported protocol majors (3.0, 0.9, malformed)
 *   with the canonical unsupported-protocol error log line.
 */
export function parseInboundHostMessage(
  raw: unknown,
  origin = 'unknown',
  logger: { error?: (line: string) => void; warn?: (line: string) => void } = console,
): InboundHostParseResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, reason: 'invalid_shape' };
  }
  const msg = raw as Record<string, unknown>;
  const msgType = typeof msg.type === 'string' ? msg.type.trim() : '';
  if (!msgType) return { ok: false, reason: 'invalid_shape' };
  if (msgType === 'OS_PAYLOAD') return { ok: false, reason: 'removed_message_type' };

  if (msg.protocolVersion !== undefined) {
    const versionCheck = validateProtocolVersion(msg.protocolVersion, {
      appId: APP_ID,
      type: msgType,
      origin,
    });
    if (!versionCheck.ok) {
      const logLine = logUnsupportedProtocolError(versionCheck, logger);
      return { ok: false, reason: 'unsupported_protocol_version', logLine };
    }
    if (versionCheck.major === CURRENT_PROTOCOL_MAJOR) {
      const checked = validateHostToChildMessage(raw, { appId: APP_ID, origin });
      if (!checked.ok) {
        return {
          ok: false,
          reason:
            checked.reason === 'unknown_message_type'
              ? 'unknown_message_type'
              : 'validation_failed',
        };
      }
      return { ok: true, message: mapValidatedV2HostMessage(checked.value) };
    }
    if (versionCheck.major !== PREVIOUS_PROTOCOL_MAJOR) {
      const logLine = logUnsupportedProtocolError(
        { received: msg.protocolVersion, appId: APP_ID, type: msgType, origin },
        logger,
      );
      return { ok: false, reason: 'unsupported_protocol_version', logLine };
    }
  }

  return parseLegacyV1HostMessage(msg);
}

/**
 * Checks whether a patch is strictly a site-only unlock patch carrying real Australian
 * coordinates (allowed on a fallback-coords project before desktop acknowledgement).
 * Rejects any patch touching environment, terrain, or lacking real AU coordinates.
 */
export function isSiteLocationUnlockPatch(patch: MapLabPatch): boolean {
  const topKeys = Object.keys(patch);
  if (topKeys.length === 0) return false;
  for (const key of topKeys) {
    if (key !== 'site' && key !== 'provenance') {
      return false;
    }
  }
  const coords = patch.site?.coordinates;
  if (!coords || !isCoordinateInAustralia(coords.lat, coords.lng)) {
    return false;
  }
  if (patch.provenance) {
    for (const path of Object.keys(patch.provenance)) {
      if (!path.startsWith('site.')) {
        return false;
      }
    }
  }
  return true;
}

/**
 * True only when the loaded elevation grid is genuinely referenced to Australian Height
 * Datum (QLD/NSW Public LiDAR or an AHD survey). GEM-15 (EGM96) and local datums return false.
 */
export function isAhdElevationSource(demGrid: DemGridData | null): boolean {
  return (
    demGrid !== null &&
    demGrid.verticalDatum === 'AHD' &&
    demGrid.sourceType !== 'gem15'
  );
}

export function resolveVicLgaName(lgaCode: string | null | undefined): string | null {
  if (!lgaCode) return null;
  const trimmed = lgaCode.trim();
  if (!trimmed) return null;
  if (Object.prototype.hasOwnProperty.call(VIC_LGA_CODE_MAP, trimmed)) {
    return VIC_LGA_CODE_MAP[trimmed];
  }
  // If already a human-readable non-numeric LGA name (e.g. QLD/WA/ACT/NT), return as-is.
  if (!/^\d+$/.test(trimmed)) {
    return trimmed.slice(0, 120);
  }
  return null;
}

function computeRingCentroid(ring: [number, number][]): SiteCoordinates | null {
  if (!ring || ring.length < 3) return null;
  let sumLng = 0;
  let sumLat = 0;
  let count = 0;
  for (const pt of ring) {
    const lng = Number(pt[0]);
    const lat = Number(pt[1]);
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
    sumLng += lng;
    sumLat += lat;
    count += 1;
  }
  if (count < 3) return null;
  return {
    lat: Number((sumLat / count).toFixed(6)),
    lng: Number((sumLng / count).toFixed(6)),
  };
}

function approxDistanceKm(a: SiteCoordinates, b: SiteCoordinates): number {
  const meanLatRad = (((a.lat + b.lat) * 0.5) * Math.PI) / 180;
  const dLatKm = (a.lat - b.lat) * 111.32;
  const dLngKm = (a.lng - b.lng) * 111.32 * Math.cos(meanLatRad);
  return Math.hypot(dLatKm, dLngKm);
}

export interface SearchedLocationHint {
  address: string;
  lga: string | null;
  stateCode: AustralianState | null;
  lat: number;
  lng: number;
}

export interface BuildMapLabSyncParams {
  project: ProjectV2;
  hasFallbackCoordinates: boolean;
  sitePolygon: SitePolygon | null;
  demGrid: DemGridData | null;
  cutFillStats: CutFillStats | null;
  padSolarAudits: PadSolarAudit[];
  lastSearchHint?: SearchedLocationHint | null;
  nowIso?: string;
}

function computeSolarHoursValue(padSolarAudits: PadSolarAudit[]): number | null {
  const finite = padSolarAudits
    .map((a) => a.winterSunHours)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  if (finite.length === 0) return null;
  const mean = finite.reduce((acc, v) => acc + v, 0) / finite.length;
  const clamped = Math.max(0, Math.min(24, mean));
  return Math.round(clamped * 10) / 10;
}

function makeProv(
  actorKind: 'app' | 'person',
  at: string,
  source: string,
  confidence: 'verified' | 'high' | 'medium' | 'low',
): FieldProvenance {
  return {
    actorKind,
    actorId: APP_ID,
    at,
    source: source.slice(0, 200),
    confidence,
  };
}

/**
 * Builds the exact, strictly validated Schema v2 patch and transparent review preview
 * for Map Lab's explicit "Send to Lab project" panel.
 *
 * Non-negotiable DA-19 step 2 rules:
 * - Owns and writes ONLY `site`, `environment`, `terrain` (+ matching `provenance`).
 *   Never writes `identity`, `design`, `feasibility`, `documents`, or `learning`.
 * - `environment`: writes ONLY `solarHours` (21 June DEM shadow raymarch). Never writes
 *   `floodOverlay`, `windRegion`, `climateZone`, or `bal`.
 * - `site.netAreaSqm`: never derived from slope; omitted/untouched unless existing
 *   `project.site.netAreaSqm > grossAreaSqm`, in which case set to `null`.
 * - `terrain.fflAhdM`: numeric only when elevation source is AHD (QLD/NSW LiDAR or AHD survey);
 *   strictly `null` for GEM-15 / EGM96 or non-AHD surveys.
 * - Fallback-coordinates guard (Decision 2): when `hasFallbackCoordinates` is true
 *   (`project.site.coordinates === null`), produces a `site`-only unlock patch carrying real
 *   Australian coordinates; `environment` and `terrain` are withheld until acknowledged.
 */
export function buildMapLabSyncPreview(
  params: BuildMapLabSyncParams,
): MapLabSyncPreview | null {
  const {
    project,
    hasFallbackCoordinates,
    sitePolygon,
    demGrid,
    cutFillStats,
    padSolarAudits,
    lastSearchHint = null,
    nowIso = new Date().toISOString(),
  } = params;

  if (!sitePolygon || sitePolygon.ring.length < 3) {
    return null;
  }

  const centroid = computeRingCentroid(sitePolygon.ring);
  if (!centroid || !isCoordinateInAustralia(centroid.lat, centroid.lng)) {
    return null;
  }

  const detectedState =
    sitePolygon.parcel?.state ?? detectStateForPolygon(sitePolygon.ring) ?? project.site.state;
  if (!isAustralianState(detectedState)) {
    return null;
  }

  const rawAreaM2 =
    demGrid && Number.isFinite(demGrid.polygonAreaM2) && demGrid.polygonAreaM2 > 0
      ? demGrid.polygonAreaM2
      : computeWgs84PolygonAreaM2(sitePolygon.ring);
  if (!Number.isFinite(rawAreaM2) || rawAreaM2 <= 0) {
    return null;
  }
  const grossAreaSqm = Math.max(0.1, Math.round(rawAreaM2 * 10) / 10);

  const mgaDerived = getMga2020FromLng(centroid.lng);
  const mgaZone = mgaDerived ? mgaDerived.mgaZone : 55;

  const isNearProject =
    project.site.coordinates !== null &&
    approxDistanceKm(centroid, project.site.coordinates) <= 5;
  const isNearSearch =
    lastSearchHint !== null &&
    approxDistanceKm(centroid, { lat: lastSearchHint.lat, lng: lastSearchHint.lng }) <= 3;

  const parcelAddr =
    typeof sitePolygon.parcel?.address === 'string' && sitePolygon.parcel.address.trim()
      ? sitePolygon.parcel.address.trim().slice(0, 240)
      : null;
  const resolvedAddress =
    parcelAddr ??
    (isNearSearch && lastSearchHint?.address.trim()
      ? lastSearchHint.address.trim().slice(0, 240)
      : null) ??
    ((isNearProject || hasFallbackCoordinates) && project.site.address
      ? project.site.address
      : null);

  const parcelLga = resolveVicLgaName(sitePolygon.parcel?.lgaCode);
  const resolvedLga =
    parcelLga ??
    (isNearSearch && lastSearchHint?.lga?.trim()
      ? lastSearchHint.lga.trim().slice(0, 120)
      : null) ??
    ((isNearProject || hasFallbackCoordinates) && project.site.lga
      ? project.site.lga
      : null);

  const snappedLotPlan =
    typeof sitePolygon.parcel?.spi === 'string' && sitePolygon.parcel.spi.trim()
      ? sitePolygon.parcel.spi.trim().slice(0, 80)
      : null;

  const priorNetAreaSqm = project.site.netAreaSqm;
  const clearsNetAreaSqm =
    typeof priorNetAreaSqm === 'number' &&
    Number.isFinite(priorNetAreaSqm) &&
    priorNetAreaSqm > grossAreaSqm;

  const parcelSourceLabel = sitePolygon.parcel?.agency
    ? `${sitePolygon.parcel.agency} parcel snap`
    : 'Map Lab user-drawn Australian site boundary';

  const sitePatch: NonNullable<MapLabPatch['site']> = {
    state: detectedState,
    coordinates: centroid,
    mgaZone,
    grossAreaSqm,
  };
  const provenance: Record<string, FieldProvenance> = {
    'site.state': makeProv('app', nowIso, parcelSourceLabel, 'verified'),
    'site.coordinates': makeProv(
      sitePolygon.parcel ? 'app' : 'person',
      nowIso,
      `${parcelSourceLabel} centroid`,
      'verified',
    ),
    'site.mgaZone': makeProv(
      'app',
      nowIso,
      `Derived via getMga2020FromLng(${centroid.lng})`,
      'verified',
    ),
    'site.grossAreaSqm': makeProv('app', nowIso, `${parcelSourceLabel} polygon area`, 'verified'),
  };

  if (resolvedAddress !== null) {
    sitePatch.address = resolvedAddress;
    provenance['site.address'] = makeProv(
      parcelAddr ? 'app' : 'person',
      nowIso,
      parcelAddr
        ? parcelSourceLabel
        : isNearSearch
          ? 'Map Lab address search'
          : 'Preserved active Lab project address',
      parcelAddr ? 'verified' : 'high',
    );
  }
  if (resolvedLga !== null) {
    sitePatch.lga = resolvedLga;
    provenance['site.lga'] = makeProv(
      'app',
      nowIso,
      parcelLga
        ? parcelSourceLabel
        : isNearSearch
          ? 'Map Lab address search LGA'
          : 'Preserved active Lab project LGA',
      parcelLga ? 'verified' : 'high',
    );
  }
  if (snappedLotPlan !== null) {
    sitePatch.lotPlan = snappedLotPlan;
    provenance['site.lotPlan'] = makeProv('app', nowIso, parcelSourceLabel, 'verified');
  }
  if (clearsNetAreaSqm) {
    sitePatch.netAreaSqm = null;
    provenance['site.netAreaSqm'] = makeProv(
      'app',
      nowIso,
      'Cleared because prior net developable area exceeded updated gross parcel area; Feaso.lab keeps its own NDA',
      'verified',
    );
  }

  const sitePreview: MapLabSyncSitePreview = {
    address: resolvedAddress,
    lga: resolvedLga,
    state: detectedState,
    coordinates: centroid,
    mgaZone,
    lotPlan: snappedLotPlan,
    grossAreaSqm,
    clearsNetAreaSqm,
    priorNetAreaSqm,
  };

  const solarHours = computeSolarHoursValue(padSolarAudits);
  const hasAnalysisReady = cutFillStats !== null || solarHours !== null;

  // Decision 2 (constrained): on a fallback-coords project (site.coordinates === null),
  // write ONLY `site` first; hold back `environment` and `terrain` until acknowledged.
  if (hasFallbackCoordinates) {
    const unlockPatch: MapLabPatch = {
      site: sitePatch,
      provenance,
    };
    const check = validateProjectPatchV2(unlockPatch, { writerId: APP_ID, strict: true });
    if (!check.ok) return null;

    const digest = JSON.stringify({
      mode: 'site-only-unlock',
      projectId: project.identity.id,
      site: check.value.site,
    });

    return {
      mode: 'site-only-unlock',
      projectId: project.identity.id,
      patch: check.value as MapLabPatch,
      site: sitePreview,
      environment: null,
      terrain: null,
      deferredEnvironmentAndTerrain: hasAnalysisReady,
      digest,
    };
  }

  // Full owned sections (site + environment.solarHours + terrain) once site coordinates are set.
  const patch: MapLabPatch = {
    site: sitePatch,
    provenance,
  };

  let environmentPreview: MapLabSyncEnvironmentPreview | null = null;
  if (solarHours !== null) {
    // Decision 1: write ONLY environment.solarHours (never floodOverlay, windRegion, climateZone, bal).
    patch.environment = { solarHours };
    provenance['environment.solarHours'] = makeProv(
      'app',
      nowIso,
      'Map Lab 21 June winter solstice DEM shadow raymarch',
      'high',
    );
    environmentPreview = { solarHours };
  }

  let terrainPreview: MapLabSyncTerrainPreview | null = null;
  if (cutFillStats !== null) {
    const cutM3 = Math.max(0, Math.round(cutFillStats.totalCutM3));
    const fillM3 = Math.max(0, Math.round(cutFillStats.totalFillM3));
    const netBalanceM3 = Math.round(cutFillStats.netSpoilM3);
    const isAhd = isAhdElevationSource(demGrid);
    // Extra change (b): numeric fflAhdM ONLY for AHD elevation sources; strictly null for GEM-15/EGM96.
    const fflAhdM =
      isAhd && Number.isFinite(cutFillStats.planeDatumM)
        ? Number(cutFillStats.planeDatumM.toFixed(2))
        : null;
    const verticalDatumLabel = demGrid
      ? `${demGrid.sourceLabel} (${demGrid.verticalDatum ?? (demGrid.sourceType === 'gem15' ? 'EGM96' : 'LOCAL')})`
      : 'Google GEM-15 (EGM96)';
    const terrainConfidence = isAhd ? 'high' : 'medium';
    const terrainSource = `Map Lab bulk earthworks solver (${verticalDatumLabel})`;

    patch.terrain = {
      cutM3,
      fillM3,
      netBalanceM3,
      fflAhdM,
    };
    provenance['terrain.cutM3'] = makeProv('app', nowIso, terrainSource, terrainConfidence);
    provenance['terrain.fillM3'] = makeProv('app', nowIso, terrainSource, terrainConfidence);
    provenance['terrain.netBalanceM3'] = makeProv('app', nowIso, terrainSource, terrainConfidence);
    provenance['terrain.fflAhdM'] = makeProv(
      'app',
      nowIso,
      isAhd
        ? `Map Lab balanced grading datum (${verticalDatumLabel})`
        : `Set to null because active elevation source (${verticalDatumLabel}) is not referenced to AHD`,
      isAhd ? 'high' : 'verified',
    );

    terrainPreview = {
      cutM3,
      fillM3,
      netBalanceM3,
      fflAhdM,
      verticalDatumLabel,
      isAhd,
    };
  }

  const check = validateProjectPatchV2(patch, { writerId: APP_ID, strict: true });
  if (!check.ok) return null;

  const digest = JSON.stringify({
    mode: 'full-owned',
    projectId: project.identity.id,
    site: check.value.site,
    environment: check.value.environment ?? null,
    terrain: check.value.terrain ?? null,
  });

  return {
    mode: 'full-owned',
    projectId: project.identity.id,
    patch: check.value as MapLabPatch,
    site: sitePreview,
    environment: environmentPreview,
    terrain: terrainPreview,
    deferredEnvironmentAndTerrain: false,
    digest,
  };
}

/**
 * Wraps a validated Map Lab Schema v2 patch in a strict protocol 2.0 PROJECT_PATCH envelope.
 */
export function buildMapLabPatchMessage(params: {
  projectId: string;
  patch: ProjectPatchForWriter<typeof APP_ID>;
  baseRevision?: number;
}): ProjectPatchMessageV2<typeof APP_ID> | null {
  const patchCheck = validateProjectPatchV2(params.patch, {
    writerId: APP_ID,
    strict: true,
  });
  if (!patchCheck.ok) return null;

  const message = createProjectPatchMessage({
    projectId: params.projectId,
    patch: patchCheck.value as ProjectPatchForWriter<typeof APP_ID>,
    ...(params.baseRevision !== undefined ? { baseRevision: params.baseRevision } : {}),
    sourceAppId: APP_ID,
  });

  const msgCheck = validateChildToHostMessage(message, { senderId: APP_ID });
  return msgCheck.ok && msgCheck.value.type === 'PROJECT_PATCH'
    ? (msgCheck.value as ProjectPatchMessageV2<typeof APP_ID>)
    : null;
}

export function formatPatchRejectedNotice(msg: OsPatchRejectedMessageV2): string {
  const paths = msg.rejectedPaths.length > 0 ? msg.rejectedPaths.join(', ') : 'site';
  if (msg.reason === 'stale_revision') {
    return `Lab Computer updated the project to revision ${msg.revision} in another window. Revision re-synced; send again to push your Map Lab update. Your local work remains intact.`;
  }
  if (msg.reason === 'unauthorised_section') {
    return `Lab Computer declined an update to ${paths} because Map Lab can only update site, environment and terrain. Your local work remains intact.`;
  }
  return `Lab Computer could not apply the Map Lab update (${paths}). Your local work remains intact.`;
}
