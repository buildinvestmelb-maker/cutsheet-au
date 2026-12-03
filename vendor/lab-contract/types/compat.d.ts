import type {
  AustralianState,
  BushfireAttackLevel,
  LabAppId,
  OpenAppTargetId,
  ProjectWriterId,
  ProtocolVersionV1,
  ProtocolVersionV2,
  RenderStateReason,
  ThemeMode,
  ToastLevel,
  WindRegion,
} from './constants.js';
import type {
  BridgeLogger,
  ChildToHostMessageV2,
  HostToChildMessageV2,
} from './messages.js';
import type {
  AnyProjectPatchV2,
  ProjectV2,
  ValidationIssue,
  ValidationResult,
} from './schema.js';

export interface LegacySiteProjectV1 {
  id?: string;
  projectId: string;
  name: string;
  updatedAt?: string;
  location: {
    address?: string;
    lga?: string;
    state: AustralianState;
    lat?: number;
    lng?: number;
    mgaZone?: number;
    mgaEpsg?: string | null;
  };
  geometry: {
    parcelId?: string;
    grossAreaSqm?: number;
    netDevelopableAreaSqm?: number;
  };
  earthworks?: {
    cutVolumeM3?: number;
    fillVolumeM3?: number;
    netBalanceM3?: number;
    finishedFloorLevelAHD?: number;
  };
  massing?: {
    dwellingYield?: number;
    grossFloorAreaSqm?: number;
    netSaleableAreaSqm?: number;
    siteCoveragePct?: number;
    maxHeightM?: number;
    storeys?: number;
    carBays?: number;
  };
  environment?: {
    bushfireAttackLevel?: BushfireAttackLevel;
    floodOverlay?: boolean;
    windRegion?: WindRegion;
    climateZone?: string;
    solarExposureHrs?: number;
  };
  feasibility?: {
    grossRealisationAud?: number;
    totalDevelopmentCostAud?: number;
    constructionCostPerSqmAud?: number;
    residualLandValueAud?: number;
    devMarginPct?: number;
  };
}

export type LegacyHostToChildMessageV1 =
  | {
      protocolVersion: ProtocolVersionV1;
      type: 'OS_INIT';
      appId: LabAppId;
      windowId: string;
      active: boolean;
      theme: ThemeMode;
      project: LegacySiteProjectV1;
    }
  | {
      protocolVersion: ProtocolVersionV1;
      type: 'OS_PROJECT_SYNC';
      sourceAppId: ProjectWriterId;
      project: LegacySiteProjectV1;
      updatedAt: string;
    }
  | {
      protocolVersion: ProtocolVersionV1;
      type: 'OS_THEME_SYNC';
      theme: ThemeMode;
    }
  | {
      protocolVersion: ProtocolVersionV1;
      type: 'OS_AUTH_HANDOFF';
      appId: LabAppId;
      handoffCode: string;
      expiresAt: string;
    }
  | {
      protocolVersion: ProtocolVersionV1;
      type: 'OS_AUTH_SIGN_OUT';
      appId: LabAppId;
    }
  | {
      protocolVersion: ProtocolVersionV1;
      type: 'OS_RENDER_STATE';
      active: boolean;
      reason?: RenderStateReason;
    };

export type AdaptedLegacyInboundMessage =
  | {
      protocolVersion: ProtocolVersionV1;
      type: 'APP_READY';
      appId: OpenAppTargetId | ProjectWriterId;
      appVersion?: string;
    }
  | {
      protocolVersion: ProtocolVersionV1;
      type: 'APP_FOCUS';
      appId?: OpenAppTargetId | ProjectWriterId;
    }
  | {
      protocolVersion: ProtocolVersionV1;
      type: 'PROJECT_PATCH';
      sourceAppId?: OpenAppTargetId | ProjectWriterId;
      patch: AnyProjectPatchV2;
      skippedLegacyFields: string[];
    }
  | {
      protocolVersion: ProtocolVersionV1;
      type: 'OPEN_APP';
      targetAppId: OpenAppTargetId | ProjectWriterId;
      sourceAppId?: LabAppId;
    }
  | {
      protocolVersion: ProtocolVersionV1;
      type: 'NOTIFY';
      title: string;
      message?: string;
      level: ToastLevel;
    }
  | {
      protocolVersion: ProtocolVersionV1;
      type: 'APP_ACTIVITY';
      event: string;
      appId?: LabAppId;
      target?: string;
      meta?: Record<string, string | number | boolean>;
    }
  | {
      protocolVersion: ProtocolVersionV1;
      type: 'REQUEST_AUTH';
      appId?: LabAppId;
      reason?: string;
    };

export type PatchV1ToV2Result =
  | { ok: true; patch: AnyProjectPatchV2; skippedLegacyFields: string[] }
  | { ok: false; errors: ValidationIssue[] };

export type DesktopProtocolResolution =
  | {
      ok: true;
      status: 'current';
      major: 2;
      minor: number;
      version: ProtocolVersionV2;
      legacyUnversioned: false;
      warningLine: null;
    }
  | {
      ok: true;
      status: 'previous';
      major: 1;
      minor: number;
      version: ProtocolVersionV1;
      legacyUnversioned: boolean;
      warningLine: string | null;
    }
  | {
      ok: false;
      reason: 'missing_protocol_version' | 'unsupported_protocol_version';
      received: unknown;
      supportedMajors: readonly [2, 1];
      logLine: string;
    };

export type DesktopInboundParseResult =
  | {
      ok: true;
      protocolMajor: 2;
      protocolMinor: number;
      protocolVersion: ProtocolVersionV2;
      legacyUnversioned: false;
      message: ChildToHostMessageV2;
    }
  | {
      ok: true;
      protocolMajor: 1;
      protocolMinor: number;
      protocolVersion: ProtocolVersionV1;
      legacyUnversioned: boolean;
      warningLine: string | null;
      message: AdaptedLegacyInboundMessage;
    }
  | {
      ok: false;
      reason: string;
      errors: ValidationIssue[];
      logLine?: string;
    };

export interface DesktopProtocolAdapter {
  parseInbound(
    rawMessage: unknown,
    context?: {
      senderId?: LabAppId | null;
      origin?: string;
      windowKey?: string | null;
      nowIso?: string;
    },
  ): DesktopInboundParseResult;
  formatOutbound(
    v2Message: HostToChildMessageV2,
    targetProtocolMajor?: 2,
  ): HostToChildMessageV2;
  formatOutbound(
    v2Message: HostToChildMessageV2,
    targetProtocolMajor: 1,
  ): LegacyHostToChildMessageV1 | null;
  formatOutbound(
    v2Message: HostToChildMessageV2,
    targetProtocolMajor: number,
  ): HostToChildMessageV2 | LegacyHostToChildMessageV1 | null;
  clearWindow(windowKey?: string): void;
  hasWarnedWindow(windowKey: string): boolean;
}

export declare function projectV1ToV2(
  v1Project: unknown,
  options?: { nowIso?: string; actorId?: string; source?: string },
): ValidationResult<ProjectV2>;

export declare function projectV2ToV1(v2Project: ProjectV2): LegacySiteProjectV1;

export declare function patchV1ToV2(
  v1Patch: unknown,
  senderId?: ProjectWriterId | string,
  options?: { nowIso?: string; source?: string },
): PatchV1ToV2Result;

export declare function resolveDesktopInboundProtocol(
  rawMessage: unknown,
  options?: {
    allowLegacyUnversionedV1?: boolean;
    windowKey?: string | null;
    warnedWindows?: Set<string> | null;
    appId?: string;
    origin?: string;
  },
): DesktopProtocolResolution;

export declare function createDesktopProtocolAdapter(options?: {
  allowLegacyUnversionedV1?: boolean;
  logger?: BridgeLogger;
  maxBytes?: number;
}): DesktopProtocolAdapter;
