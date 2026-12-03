import type {
  LabAppId,
  OpenAppTargetId,
  PatchRejectReason,
  ProjectWriterId,
  ProtocolVersionV2,
  RenderStateReason,
  ThemeMode,
  ToastLevel,
} from './constants.js';
import type {
  AnyProjectPatchV2,
  ProjectPatchForWriter,
  ProjectV2,
  ValidationIssue,
} from './schema.js';

export interface ParsedProtocolVersion {
  raw: string;
  major: number;
  minor: number;
}

export interface ProtocolLogContext {
  received?: unknown;
  appId?: string;
  type?: string;
  origin?: string;
}

export type ProtocolVersionCheckResult =
  | {
      ok: true;
      status: 'current';
      major: 2;
      minor: number;
      version: ProtocolVersionV2;
    }
  | {
      ok: true;
      status: 'previous';
      major: 1;
      minor: number;
      version: `1.${number}`;
    }
  | {
      ok: false;
      reason: 'missing_protocol_version' | 'unsupported_protocol_version';
      received: unknown;
      supportedMajors: readonly [2, 1];
      logLine: string;
    };

export interface BridgeLogger {
  error?: (message: string) => void;
  warn?: (message: string) => void;
}

/* ---------- Desktop -> App Messages (7 types; OS_PAYLOAD removed in v2) ---------- */

export interface OsInitMessageV2 {
  protocolVersion: ProtocolVersionV2;
  type: 'OS_INIT';
  appId: LabAppId;
  windowId: string;
  active: boolean;
  theme: ThemeMode;
  project: ProjectV2;
}

export interface OsProjectSyncMessageV2 {
  protocolVersion: ProtocolVersionV2;
  type: 'OS_PROJECT_SYNC';
  sourceAppId: ProjectWriterId;
  revision: number;
  updatedAt: string;
  project: ProjectV2;
}

export interface OsThemeSyncMessageV2 {
  protocolVersion: ProtocolVersionV2;
  type: 'OS_THEME_SYNC';
  theme: ThemeMode;
}

export interface OsAuthHandoffMessageV2 {
  protocolVersion: ProtocolVersionV2;
  type: 'OS_AUTH_HANDOFF';
  appId: LabAppId;
  handoffCode: string;
  expiresAt: string;
}

export interface OsAuthSignOutMessageV2 {
  protocolVersion: ProtocolVersionV2;
  type: 'OS_AUTH_SIGN_OUT';
  appId: LabAppId;
}

export interface OsRenderStateMessageV2 {
  protocolVersion: ProtocolVersionV2;
  type: 'OS_RENDER_STATE';
  active: boolean;
  reason?: RenderStateReason;
}

export interface OsPatchRejectedMessageV2 {
  protocolVersion: ProtocolVersionV2;
  type: 'OS_PATCH_REJECTED';
  projectId: string;
  revision: number;
  reason: PatchRejectReason;
  rejectedPaths: string[];
  message?: string;
}

export type HostToChildMessageV2 =
  | OsInitMessageV2
  | OsProjectSyncMessageV2
  | OsThemeSyncMessageV2
  | OsAuthHandoffMessageV2
  | OsAuthSignOutMessageV2
  | OsRenderStateMessageV2
  | OsPatchRejectedMessageV2;

/* ---------- App -> Desktop Messages (7 types) ---------- */

export interface AppReadyMessageV2<TApp extends LabAppId = LabAppId> {
  protocolVersion: ProtocolVersionV2;
  type: 'APP_READY';
  appId: TApp;
  appVersion?: string;
}

export interface ProjectPatchMessageV2<TApp extends LabAppId = LabAppId> {
  protocolVersion: ProtocolVersionV2;
  type: 'PROJECT_PATCH';
  projectId: string;
  patch: ProjectPatchForWriter<TApp>;
  baseRevision?: number;
  sourceAppId?: TApp;
}

export interface OpenAppMessageV2<TApp extends LabAppId = LabAppId> {
  protocolVersion: ProtocolVersionV2;
  type: 'OPEN_APP';
  targetAppId: OpenAppTargetId;
  sourceAppId?: TApp;
  context?: Record<string, string | number | boolean | null>;
}

export interface NotifyMessageV2 {
  protocolVersion: ProtocolVersionV2;
  type: 'NOTIFY';
  title: string;
  message?: string;
  level?: ToastLevel;
}

export interface AppFocusMessageV2<TApp extends LabAppId = LabAppId> {
  protocolVersion: ProtocolVersionV2;
  type: 'APP_FOCUS';
  appId?: TApp;
}

export interface AppActivityMessageV2<TApp extends LabAppId = LabAppId> {
  protocolVersion: ProtocolVersionV2;
  type: 'APP_ACTIVITY';
  event: string;
  appId?: TApp;
  target?: string;
  meta?: Record<string, string | number | boolean>;
}

export interface RequestAuthMessageV2<TApp extends LabAppId = LabAppId> {
  protocolVersion: ProtocolVersionV2;
  type: 'REQUEST_AUTH';
  appId?: TApp;
  reason?: string;
}

export type ChildToHostMessageV2<TApp extends LabAppId = LabAppId> =
  | AppReadyMessageV2<TApp>
  | ProjectPatchMessageV2<TApp>
  | OpenAppMessageV2<TApp>
  | NotifyMessageV2
  | AppFocusMessageV2<TApp>
  | AppActivityMessageV2<TApp>
  | RequestAuthMessageV2<TApp>;

export type MessageValidationResult<T> =
  | {
      ok: true;
      protocolVersion: ProtocolVersionV2;
      protocolMajor: 2;
      protocolMinor: number;
      value: T;
    }
  | {
      ok: false;
      reason: string;
      errors: ValidationIssue[];
      logLine?: string;
      received?: unknown;
    };

export interface MessageValidationContext {
  appId?: string;
  senderId?: LabAppId | null;
  origin?: string;
  maxBytes?: number;
}

export declare function parseProtocolVersion(raw: unknown): ParsedProtocolVersion | null;
export declare function formatUnsupportedProtocolError(context?: ProtocolLogContext): string;
export declare function validateProtocolVersion(
  raw: unknown,
  context?: Omit<ProtocolLogContext, 'received'>,
): ProtocolVersionCheckResult;
export declare function logUnsupportedProtocolError(
  resultOrContext: { logLine?: string } & ProtocolLogContext,
  logger?: BridgeLogger,
): string;

export declare function validateHostToChildMessage(
  raw: unknown,
  context?: MessageValidationContext,
): MessageValidationResult<HostToChildMessageV2>;

export declare function validateChildToHostMessage(
  raw: unknown,
  context?: MessageValidationContext,
): MessageValidationResult<ChildToHostMessageV2>;

export declare function isHostToChildMessageV2(raw: unknown): raw is HostToChildMessageV2;
export declare function isChildToHostMessageV2(raw: unknown): raw is ChildToHostMessageV2;

export declare function createOsInitMessage(params: {
  appId: LabAppId;
  windowId: string;
  active: boolean;
  theme: ThemeMode;
  project: ProjectV2;
}): OsInitMessageV2;

export declare function createOsProjectSyncMessage(params: {
  sourceAppId: ProjectWriterId;
  project: ProjectV2;
  revision?: number;
  updatedAt?: string;
}): OsProjectSyncMessageV2;

export declare function createOsThemeSyncMessage(params: { theme: ThemeMode }): OsThemeSyncMessageV2;

export declare function createOsAuthHandoffMessage(params: {
  appId: LabAppId;
  handoffCode: string;
  expiresAt: string;
}): OsAuthHandoffMessageV2;

export declare function createOsAuthSignOutMessage(params: { appId: LabAppId }): OsAuthSignOutMessageV2;

export declare function createOsRenderStateMessage(params: {
  active: boolean;
  reason?: RenderStateReason;
}): OsRenderStateMessageV2;

export declare function createOsPatchRejectedMessage(params: {
  projectId: string;
  revision: number;
  reason: PatchRejectReason;
  rejectedPaths: string[];
  message?: string;
}): OsPatchRejectedMessageV2;

export declare function createAppReadyMessage<TApp extends LabAppId>(params: {
  appId: TApp;
  appVersion?: string;
}): AppReadyMessageV2<TApp>;

export declare function createProjectPatchMessage<TApp extends LabAppId>(params: {
  projectId: string;
  patch: ProjectPatchForWriter<TApp>;
  baseRevision?: number;
  sourceAppId?: TApp;
}): ProjectPatchMessageV2<TApp>;

export declare function createOpenAppMessage<TApp extends LabAppId = LabAppId>(params: {
  targetAppId: OpenAppTargetId;
  sourceAppId?: TApp;
  context?: Record<string, string | number | boolean | null>;
}): OpenAppMessageV2<TApp>;

export declare function createNotifyMessage(params: {
  title: string;
  message?: string;
  level?: ToastLevel;
}): NotifyMessageV2;

export declare function createAppFocusMessage<TApp extends LabAppId = LabAppId>(params?: {
  appId?: TApp;
}): AppFocusMessageV2<TApp>;

export declare function createAppActivityMessage<TApp extends LabAppId = LabAppId>(params: {
  event: string;
  appId?: TApp;
  target?: string;
  meta?: Record<string, string | number | boolean>;
}): AppActivityMessageV2<TApp>;

export declare function createRequestAuthMessage<TApp extends LabAppId = LabAppId>(params?: {
  appId?: TApp;
  reason?: string;
}): RequestAuthMessageV2<TApp>;

export type { AnyProjectPatchV2 };
