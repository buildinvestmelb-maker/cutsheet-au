export declare const PACKAGE_NAME: '@development-awareness/lab-contract';
export declare const PACKAGE_VERSION: '2.0.0';

export declare const SCHEMA_VERSION: 2;

export declare const CURRENT_PROTOCOL_MAJOR: 2;
export declare const PREVIOUS_PROTOCOL_MAJOR: 1;
export declare const CURRENT_PROTOCOL_VERSION: '2.0';
export declare const PREVIOUS_PROTOCOL_VERSION: '1.0';
export declare const SUPPORTED_PROTOCOL_MAJORS: readonly [2, 1];
export declare const SUPPORTED_PROTOCOL_SPEC: '2.x,1.x';

export type ProtocolVersionV2 = `2.${number}`;
export type ProtocolVersionV1 = `1.${number}`;
export type SupportedProtocolVersion = ProtocolVersionV2 | ProtocolVersionV1;

export declare const MAX_BRIDGE_MESSAGE_BYTES: 65536;
export declare const MAX_DOCUMENT_ITEMS: 100;
export declare const MAX_LEARNING_SKILLS: 100;
export declare const MAX_OPEN_APP_CONTEXT_KEYS: 16;
export declare const MAX_ACTIVITY_META_KEYS: 12;

export declare const DESKTOP_WRITER_ID: 'lab-os';

export type LabAppId =
  | 'feasolab-au'
  | 'homelab-au'
  | 'cutsheet-au'
  | 'property-ai-academy'
  | 'signcraft';

export type SystemAppId = 'charter' | 'mail' | 'site-hub' | 'terminal';
export type OpenAppTargetId = LabAppId | SystemAppId;
export type ProjectWriterId = typeof DESKTOP_WRITER_ID | LabAppId;

export declare const LAB_APP_IDS: readonly LabAppId[];
export declare const SYSTEM_APP_IDS: readonly SystemAppId[];
export declare const OPEN_APP_TARGET_IDS: readonly OpenAppTargetId[];
export declare const PROJECT_WRITER_IDS: readonly ProjectWriterId[];
export declare const APP_ALIASES: Readonly<Record<string, OpenAppTargetId | typeof DESKTOP_WRITER_ID>>;

export declare function resolveCanonicalAppId(
  raw: unknown,
  options?: { allowAliases?: boolean },
): OpenAppTargetId | typeof DESKTOP_WRITER_ID | null;

export declare function isLabAppId(value: unknown): value is LabAppId;
export declare function isProjectWriterId(value: unknown): value is ProjectWriterId;

export type DataSectionName =
  | 'identity'
  | 'site'
  | 'environment'
  | 'terrain'
  | 'design'
  | 'feasibility'
  | 'documents'
  | 'learning';

export type ProjectSectionName = DataSectionName | 'provenance';

export declare const DATA_SECTIONS: readonly DataSectionName[];
export declare const PROJECT_SECTIONS: readonly ProjectSectionName[];

export declare const SECTION_OWNERS: Readonly<Record<DataSectionName, readonly ProjectWriterId[]>>;
export declare const SECTION_READERS: Readonly<Record<ProjectSectionName, readonly ProjectWriterId[]>>;
export declare const SECTION_FIELD_NAMES: Readonly<Record<DataSectionName, readonly string[]>>;

export type IdentityFieldName =
  | 'id'
  | 'name'
  | 'owner'
  | 'revision'
  | 'schemaVersion'
  | 'createdAt'
  | 'updatedAt';

export type SiteFieldName =
  | 'address'
  | 'lga'
  | 'state'
  | 'coordinates'
  | 'mgaZone'
  | 'lotPlan'
  | 'grossAreaSqm'
  | 'netAreaSqm';

export type EnvironmentFieldName =
  | 'bal'
  | 'floodOverlay'
  | 'windRegion'
  | 'climateZone'
  | 'solarHours';

export type TerrainFieldName = 'cutM3' | 'fillM3' | 'netBalanceM3' | 'fflAhdM';

export type DesignFieldName =
  | 'yield'
  | 'gfaSqm'
  | 'nsaSqm'
  | 'siteCoveragePct'
  | 'heightM'
  | 'storeys'
  | 'carBays'
  | 'chosenOption';

export type FeasibilityFieldName =
  | 'grvAud'
  | 'tdcAud'
  | 'buildCostPerSqmAud'
  | 'rlvAud'
  | 'marginPct';

export type DocumentsFieldName = 'items';
export type LearningFieldName = 'completedSkills';

export type ProvenanceFieldPath =
  | `identity.${IdentityFieldName}`
  | `site.${SiteFieldName}`
  | `environment.${EnvironmentFieldName}`
  | `terrain.${TerrainFieldName}`
  | `design.${DesignFieldName}`
  | `feasibility.${FeasibilityFieldName}`
  | `documents.${DocumentsFieldName}`
  | `learning.${LearningFieldName}`;

export declare const PROVENANCE_FIELD_PATHS: readonly ProvenanceFieldPath[];

export type AustralianState = 'NSW' | 'VIC' | 'QLD' | 'WA' | 'SA' | 'TAS' | 'ACT' | 'NT';
export type BushfireAttackLevel =
  | 'BAL-LOW'
  | 'BAL-12.5'
  | 'BAL-19'
  | 'BAL-29'
  | 'BAL-40'
  | 'BAL-FZ';
export type WindRegion = 'A' | 'B' | 'C' | 'D';
export type DocumentStatus =
  | 'draft'
  | 'sent'
  | 'partially-signed'
  | 'signed'
  | 'voided'
  | 'expired';
export type ProvenanceActorKind = 'app' | 'person' | 'ai';
export type ProvenanceConfidence = 'verified' | 'high' | 'medium' | 'low';
export type ThemeMode = 'dark' | 'light';
export type ToastLevel = 'info' | 'success' | 'warning' | 'error';
export type RenderStateReason = 'focus' | 'blur' | 'minimize' | 'restore' | 'init';
export type PatchRejectReason = 'unauthorised_section' | 'validation_failed' | 'stale_revision';

export type HostToChildMessageType =
  | 'OS_INIT'
  | 'OS_PROJECT_SYNC'
  | 'OS_THEME_SYNC'
  | 'OS_AUTH_HANDOFF'
  | 'OS_AUTH_SIGN_OUT'
  | 'OS_RENDER_STATE'
  | 'OS_PATCH_REJECTED';

export type ChildToHostMessageType =
  | 'APP_READY'
  | 'PROJECT_PATCH'
  | 'OPEN_APP'
  | 'NOTIFY'
  | 'APP_FOCUS'
  | 'APP_ACTIVITY'
  | 'REQUEST_AUTH';

export declare const AUSTRALIAN_STATES: readonly AustralianState[];
export declare const BAL_RATINGS: readonly BushfireAttackLevel[];
export declare const WIND_REGIONS: readonly WindRegion[];
export declare const DOCUMENT_STATUSES: readonly DocumentStatus[];
export declare const PROVENANCE_ACTOR_KINDS: readonly ProvenanceActorKind[];
export declare const PROVENANCE_CONFIDENCE_LEVELS: readonly ProvenanceConfidence[];
export declare const THEME_MODES: readonly ThemeMode[];
export declare const TOAST_LEVELS: readonly ToastLevel[];
export declare const RENDER_STATE_REASONS: readonly RenderStateReason[];
export declare const PATCH_REJECT_REASONS: readonly PatchRejectReason[];
export declare const HOST_TO_CHILD_MESSAGE_TYPES: readonly HostToChildMessageType[];
export declare const CHILD_TO_HOST_MESSAGE_TYPES: readonly ChildToHostMessageType[];
export declare const REMOVED_V1_MESSAGE_TYPES: readonly ['OS_PAYLOAD'];
export declare const FORBIDDEN_KEYS: readonly ['__proto__', 'constructor', 'prototype'];
