/**
 * Single canonical @devaware/os-bridge origin, CSP, size-cap, and rate-limit guard for CutSheet.lab.
 * Update ALLOWED_DESKTOP_ORIGINS here if the desktop moves to new domains.
 *
 * Intentionally avoids direct DOM or Node global type references so this module compiles cleanly
 * under both tsconfig.app.json (browser + vite/client) and tsconfig.node.json (vite.config.ts).
 */

export const ALLOWED_DESKTOP_ORIGINS = [
  'https://www.developmentawareness.com',
  'https://developmentawareness.com',
] as const;

// Largest measured legitimate payload today is ~7.5 KiB (OS_PROJECT_SYNC with a 250-vertex parcel boundary).
// 64 KiB provides > 8x headroom while rejecting oversized payloads.
export const MAX_BRIDGE_MESSAGE_BYTES = 65_536;
export const BRIDGE_RATE_LIMIT_MAX = 30;
export const BRIDGE_RATE_LIMIT_WINDOW_MS = 1_000;
export const APP_FOCUS_THROTTLE_MS = 250;

declare const __DA_VERCEL_ENV__: string | undefined;
declare const __DA_BRIDGE_EXTRA_ORIGINS__: string | undefined;

export interface BridgeEnvOptions {
  extraOriginsRaw?: string;
  vercelEnv?: string;
}

interface EnvOverride {
  extraOriginsRaw?: string;
  vercelEnv?: string;
}

interface ProcessLike {
  env?: Record<string, string | undefined>;
}

interface BrowserGlobalsLike {
  window?: {
    parent?: unknown;
    location?: { ancestorOrigins?: ArrayLike<string> };
  };
  document?: { referrer?: string };
  process?: ProcessLike;
}

let testEnvOverride: EnvOverride | null = null;
let verifiedHostOrigin: string | null = null;

export function __setBridgeEnvOverrideForTests(override: EnvOverride | null): void {
  testEnvOverride = override;
}

export function __resetOriginGuardForTests(): void {
  testEnvOverride = null;
  verifiedHostOrigin = null;
}

function getRuntimeGlobals(): BrowserGlobalsLike {
  return globalThis as unknown as BrowserGlobalsLike;
}

function readDefaultVercelEnv(): string {
  if (testEnvOverride && testEnvOverride.vercelEnv !== undefined) {
    return testEnvOverride.vercelEnv;
  }
  if (typeof __DA_VERCEL_ENV__ === 'string' && __DA_VERCEL_ENV__.trim()) {
    return __DA_VERCEL_ENV__;
  }
  const procEnv = getRuntimeGlobals().process?.env;
  if (procEnv) {
    const fromProc = procEnv.VERCEL_ENV || procEnv.VITE_VERCEL_ENV;
    if (typeof fromProc === 'string' && fromProc.trim()) return fromProc;
  }
  return '';
}

function readDefaultExtraOriginsRaw(): string {
  if (testEnvOverride && testEnvOverride.extraOriginsRaw !== undefined) {
    return testEnvOverride.extraOriginsRaw;
  }
  if (typeof __DA_BRIDGE_EXTRA_ORIGINS__ === 'string' && __DA_BRIDGE_EXTRA_ORIGINS__.trim()) {
    return __DA_BRIDGE_EXTRA_ORIGINS__;
  }
  const fromProc = getRuntimeGlobals().process?.env?.VITE_BRIDGE_EXTRA_ORIGINS;
  if (typeof fromProc === 'string' && fromProc.trim()) {
    return fromProc;
  }
  return '';
}

export function isVercelProduction(vercelEnv?: string): boolean {
  const effective = vercelEnv !== undefined ? vercelEnv : readDefaultVercelEnv();
  return effective.trim().toLowerCase() === 'production';
}

export function normalizeExactOrigin(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('*')) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (parsed.username || parsed.password) return null;
    if (parsed.origin !== trimmed.replace(/\/+$/, '')) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function parseExtraOrigins(options?: BridgeEnvOptions): string[] {
  if (isVercelProduction(options?.vercelEnv)) {
    return [];
  }
  const raw =
    options?.extraOriginsRaw !== undefined
      ? options.extraOriginsRaw
      : readDefaultExtraOriginsRaw();
  if (!raw || !raw.trim()) return [];
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const origin = normalizeExactOrigin(part);
    if (origin && !out.includes(origin)) {
      out.push(origin);
    }
  }
  return out;
}

export function getAllowedHostOrigins(options?: BridgeEnvOptions): Set<string> {
  const allowed = new Set<string>(ALLOWED_DESKTOP_ORIGINS);
  for (const extra of parseExtraOrigins(options)) {
    allowed.add(extra);
  }
  return allowed;
}

export function isAllowedHostOrigin(
  origin: string | null | undefined,
  options?: BridgeEnvOptions,
): boolean {
  if (!origin || origin === 'null') return false;
  return getAllowedHostOrigins(options).has(origin);
}

export function buildFrameAncestorsCsp(options?: BridgeEnvOptions): string {
  const sources = ["'self'", ...ALLOWED_DESKTOP_ORIGINS, ...parseExtraOrigins(options)];
  return `frame-ancestors ${sources.join(' ')}`;
}

export function resolveInitialHostOrigin(options?: BridgeEnvOptions): string | null {
  const g = getRuntimeGlobals();
  if (!g.window) return null;
  const ancestor = g.window.location?.ancestorOrigins?.[0];
  if (ancestor && isAllowedHostOrigin(ancestor, options)) {
    return ancestor;
  }
  const ref = g.document?.referrer;
  if (ref) {
    try {
      const refOrigin = new URL(ref).origin;
      if (isAllowedHostOrigin(refOrigin, options)) {
        return refOrigin;
      }
    } catch {
      // Ignore malformed referrer
    }
  }
  return null;
}

export function getVerifiedHostOrigin(options?: BridgeEnvOptions): string | null {
  if (verifiedHostOrigin && isAllowedHostOrigin(verifiedHostOrigin, options)) {
    return verifiedHostOrigin;
  }
  const initial = resolveInitialHostOrigin(options);
  if (initial) {
    verifiedHostOrigin = initial;
    return initial;
  }
  return null;
}

export function setVerifiedHostOrigin(
  origin: string | null | undefined,
  options?: BridgeEnvOptions,
): boolean {
  if (!origin || !isAllowedHostOrigin(origin, options)) {
    return false;
  }
  verifiedHostOrigin = origin;
  return true;
}

export function measurePayloadBytes(data: unknown): number | null {
  try {
    const serialized = JSON.stringify(data);
    if (typeof serialized !== 'string') return null;
    if (typeof TextEncoder !== 'undefined') {
      return new TextEncoder().encode(serialized).byteLength;
    }
    return serialized.length * 2;
  } catch {
    return null;
  }
}

export interface WindowRateLimiter {
  allow: (sourceKey: object | string) => {
    allowed: boolean;
    count: number;
    limit: number;
    windowMs: number;
  };
  reset: () => void;
}

export function createWindowRateLimiter(params?: {
  limit?: number;
  windowMs?: number;
  now?: () => number;
}): WindowRateLimiter {
  const limit = params?.limit ?? BRIDGE_RATE_LIMIT_MAX;
  const windowMs = params?.windowMs ?? BRIDGE_RATE_LIMIT_WINDOW_MS;
  const now = params?.now ?? (() => Date.now());
  const objectBuckets = new WeakMap<object, { windowStartMs: number; count: number }>();
  const stringBuckets = new Map<string, { windowStartMs: number; count: number }>();

  return {
    allow(sourceKey) {
      const ts = now();
      if (typeof sourceKey === 'string') {
        const entry = stringBuckets.get(sourceKey);
        if (!entry || ts - entry.windowStartMs >= windowMs) {
          stringBuckets.set(sourceKey, { windowStartMs: ts, count: 1 });
          return { allowed: true, count: 1, limit, windowMs };
        }
        entry.count += 1;
        return { allowed: entry.count <= limit, count: entry.count, limit, windowMs };
      }
      const entry = objectBuckets.get(sourceKey);
      if (!entry || ts - entry.windowStartMs >= windowMs) {
        objectBuckets.set(sourceKey, { windowStartMs: ts, count: 1 });
        return { allowed: true, count: 1, limit, windowMs };
      }
      entry.count += 1;
      return { allowed: entry.count <= limit, count: entry.count, limit, windowMs };
    },
    reset() {
      stringBuckets.clear();
    },
  };
}

export function logBridgeDrop(reason: string, detail: Record<string, unknown> = {}): void {
  if (typeof console !== 'undefined' && typeof console.warn === 'function') {
    console.warn('[os-bridge] dropped message:', reason, detail);
  }
}

export interface BridgeMessageEventLike {
  origin: string;
  source: unknown;
  data: unknown;
}

export type InboundHostVerdict =
  | { ok: true; origin: string; data: unknown; bytes: number }
  | { ok: false; silent?: boolean; reason: string; detail: Record<string, unknown> };

export function validateInboundHostMessage(params: {
  event: BridgeMessageEventLike;
  rateLimiter: WindowRateLimiter;
  maxBytes?: number;
  envOptions?: BridgeEnvOptions;
}): InboundHostVerdict {
  const { event, rateLimiter, maxBytes = MAX_BRIDGE_MESSAGE_BYTES, envOptions } = params;
  const win = getRuntimeGlobals().window;
  if (!win) {
    return { ok: false, silent: true, reason: 'no_window', detail: {} };
  }
  if (event.source === win) {
    return { ok: false, silent: true, reason: 'self_source', detail: {} };
  }

  const rawType =
    event.data &&
    typeof event.data === 'object' &&
    typeof (event.data as Record<string, unknown>).type === 'string'
      ? String((event.data as Record<string, unknown>).type)
      : 'unknown';

  if (win.parent === win || event.source !== win.parent) {
    return {
      ok: false,
      reason: 'untrusted_source',
      detail: { origin: event.origin || 'null', type: rawType },
    };
  }

  if (!isAllowedHostOrigin(event.origin, envOptions)) {
    return {
      ok: false,
      reason: 'untrusted_origin',
      detail: { origin: event.origin || 'null', type: rawType },
    };
  }

  const rl = rateLimiter.allow((event.source as object | null) ?? event.origin);
  if (!rl.allowed) {
    return {
      ok: false,
      reason: 'rate_limit_exceeded',
      detail: {
        origin: event.origin,
        count: rl.count,
        limit: rl.limit,
        windowMs: rl.windowMs,
        type: rawType,
      },
    };
  }

  const bytes = measurePayloadBytes(event.data);
  if (bytes === null) {
    return {
      ok: false,
      reason: 'unserializable_payload',
      detail: { origin: event.origin, type: rawType },
    };
  }
  if (bytes > maxBytes) {
    return {
      ok: false,
      reason: 'payload_too_large',
      detail: { origin: event.origin, bytes, maxBytes, type: rawType },
    };
  }

  return { ok: true, origin: event.origin, data: event.data, bytes };
}
