export type {
  AppActivityMessageV2,
  AppFocusMessageV2,
  AppReadyMessageV2,
  AustralianState,
  BushfireAttackLevel,
  ChildToHostMessageV2,
  FieldProvenance,
  HostToChildMessageV2,
  LabAppId,
  NotifyMessageV2,
  OpenAppMessageV2,
  OpenAppTargetId,
  OsPatchRejectedMessageV2,
  PatchRejectReason,
  ProjectDesign,
  ProjectEnvironment,
  ProjectFeasibility,
  ProjectIdentity,
  ProjectPatchForWriter,
  ProjectPatchMessageV2,
  ProjectSite,
  ProjectTerrain,
  ProjectV2,
  ProvenanceActorKind,
  ProvenanceConfidence,
  RenderStateReason,
  SiteCoordinates,
  ThemeMode,
  ToastLevel,
  WindRegion,
} from '@development-awareness/lab-contract';

import type {
  AustralianState,
  ChildToHostMessageV2,
  ProjectPatchForWriter,
  SiteCoordinates,
} from '@development-awareness/lab-contract';

export type MapLabPatch = ProjectPatchForWriter<'cutsheet-au'>;
export type MapLabOutboundMessage = ChildToHostMessageV2;

export type MapLabSyncMode = 'site-only-unlock' | 'full-owned';

export interface MapLabSyncSitePreview {
  address: string | null;
  lga: string | null;
  state: AustralianState;
  coordinates: SiteCoordinates;
  mgaZone: number;
  lotPlan: string | null;
  grossAreaSqm: number;
  /** True when existing project.site.netAreaSqm exceeds grossAreaSqm and must be cleared to null. */
  clearsNetAreaSqm: boolean;
  priorNetAreaSqm: number | null;
}

export interface MapLabSyncEnvironmentPreview {
  solarHours: number;
}

export interface MapLabSyncTerrainPreview {
  cutM3: number;
  fillM3: number;
  netBalanceM3: number;
  /** Numeric AHD level when elevation source is AHD; strictly null for GEM-15 / EGM96 / non-AHD. */
  fflAhdM: number | null;
  verticalDatumLabel: string;
  isAhd: boolean;
}

export interface MapLabSyncPreview {
  mode: MapLabSyncMode;
  projectId: string;
  patch: MapLabPatch;
  site: MapLabSyncSitePreview;
  environment: MapLabSyncEnvironmentPreview | null;
  terrain: MapLabSyncTerrainPreview | null;
  /** True on fallback-coords projects when solar/terrain analysis exists but waits for site-only ack first. */
  deferredEnvironmentAndTerrain: boolean;
  /** Stable fingerprint of the pending write payload for duplicate/already-synced detection. */
  digest: string;
}
