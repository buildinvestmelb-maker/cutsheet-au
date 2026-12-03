/* ================= Development Awareness · Versioned Bridge Messages =================
 * Canonical 2.x message builders, protocol version negotiation helpers, and inbound/outbound
 * runtime validators for the Lab Computer @development-awareness/lab-contract bridge.
 *
 * Version tolerance rules:
 * - Current protocol major: 2.x (minor versions are additive only).
 * - Previous protocol major: 1.x (accepted by desktop via compat.js).
 * - Anything else (e.g. 3.0, 0.9, non-strings, missing protocolVersion under strict mode)
 *   is dropped and logged as an error with a deterministic single-line message.
 * - Strict unknown-key rejection applies where desktop accepts a PROJECT_PATCH from an app.
 * - App readers (OS_INIT, OS_PROJECT_SYNC and other 2.x desktop -> app messages) ignore
 *   unknown additive fields.
 * - OS_PAYLOAD is removed in protocol 2.x.
 */

import {
  CHILD_TO_HOST_MESSAGE_TYPES,
  CURRENT_PROTOCOL_MAJOR,
  CURRENT_PROTOCOL_VERSION,
  HOST_TO_CHILD_MESSAGE_TYPES,
  MAX_ACTIVITY_META_KEYS,
  MAX_BRIDGE_MESSAGE_BYTES,
  MAX_OPEN_APP_CONTEXT_KEYS,
  OPEN_APP_TARGET_IDS,
  PATCH_REJECT_REASONS,
  PREVIOUS_PROTOCOL_MAJOR,
  REMOVED_V1_MESSAGE_TYPES,
  RENDER_STATE_REASONS,
  SUPPORTED_PROTOCOL_MAJORS,
  SUPPORTED_PROTOCOL_SPEC,
  THEME_MODES,
  TOAST_LEVELS,
  isLabAppId,
  isProjectWriterId,
} from './constants.js';
import {
  findForbiddenKeyPath,
  isIsoTimestamp,
  isPlainObject,
  measureUtf8JsonBytes,
  validateProjectPatchV2,
  validateProjectV2,
} from './schema.js';

const PROTOCOL_VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const HANDOFF_CODE_RE = /^\S{32,128}$/;

const HOST_TYPE_SET = new Set(HOST_TO_CHILD_MESSAGE_TYPES);
const CHILD_TYPE_SET = new Set(CHILD_TO_HOST_MESSAGE_TYPES);
const REMOVED_TYPE_SET = new Set(REMOVED_V1_MESSAGE_TYPES);
const OPEN_APP_TARGET_SET = new Set(OPEN_APP_TARGET_IDS);
const THEME_SET = new Set(THEME_MODES);
const TOAST_LEVEL_SET = new Set(TOAST_LEVELS);
const RENDER_REASON_SET = new Set(RENDER_STATE_REASONS);
const PATCH_REJECT_REASON_SET = new Set(PATCH_REJECT_REASONS);

function sanitiseLogToken(raw, fallback = 'unknown', maxLen = 64) {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.replace(/[\r\n\t\s]+/g, ' ').trim();
  if (!cleaned) return fallback;
  return cleaned.slice(0, maxLen);
}

function sanitiseReceivedVersion(raw) {
  if (raw === undefined) return '<missing>';
  try {
    const encoded = JSON.stringify(raw);
    if (typeof encoded !== 'string') return '<unserialisable>';
    const singleLine = encoded.replace(/[\r\n\t]+/g, ' ');
    return singleLine.length > 34 ? `${singleLine.slice(0, 31)}..."` : singleLine;
  } catch {
    return '<unserialisable>';
  }
}

/**
 * Parses a canonical "<major>.<minor>" protocol version string.
 * Returns { raw, major, minor } or null for any malformed or non-string input.
 */
export function parseProtocolVersion(raw) {
  if (typeof raw !== 'string') return null;
  const match = PROTOCOL_VERSION_RE.exec(raw);
  if (!match) return null;
  return {
    raw,
    major: Number(match[1]),
    minor: Number(match[2]),
  };
}

/**
 * Formats the exact deterministic single-line error logged when the desktop or an app
 * receives an unsupported or missing protocol version.
 */
export function formatUnsupportedProtocolError({
  received,
  appId = 'unknown',
  type = 'unknown',
  origin = 'unknown',
} = {}) {
  const rec = sanitiseReceivedVersion(received);
  const app = sanitiseLogToken(appId, 'unknown', 48);
  const msgType = sanitiseLogToken(type, 'unknown', 48);
  const orig = sanitiseLogToken(origin, 'unknown', 120);
  return `[os-bridge] unsupported protocol version: received=${rec} supported=${SUPPORTED_PROTOCOL_SPEC} app=${app} type=${msgType} origin=${orig}`;
}

/**
 * Validates a message protocolVersion against supported protocol majors (2.x current, 1.x previous).
 */
export function validateProtocolVersion(raw, context = {}) {
  if (raw === undefined) {
    return {
      ok: false,
      reason: 'missing_protocol_version',
      received: undefined,
      supportedMajors: SUPPORTED_PROTOCOL_MAJORS,
      logLine: formatUnsupportedProtocolError({ received: undefined, ...context }),
    };
  }

  const parsed = parseProtocolVersion(raw);
  if (!parsed) {
    return {
      ok: false,
      reason: 'unsupported_protocol_version',
      received: raw,
      supportedMajors: SUPPORTED_PROTOCOL_MAJORS,
      logLine: formatUnsupportedProtocolError({ received: raw, ...context }),
    };
  }

  if (parsed.major === CURRENT_PROTOCOL_MAJOR) {
    return {
      ok: true,
      status: 'current',
      major: parsed.major,
      minor: parsed.minor,
      version: parsed.raw,
    };
  }

  if (parsed.major === PREVIOUS_PROTOCOL_MAJOR) {
    return {
      ok: true,
      status: 'previous',
      major: parsed.major,
      minor: parsed.minor,
      version: parsed.raw,
    };
  }

  return {
    ok: false,
    reason: 'unsupported_protocol_version',
    received: raw,
    supportedMajors: SUPPORTED_PROTOCOL_MAJORS,
    logLine: formatUnsupportedProtocolError({ received: raw, ...context }),
  };
}

/**
 * Logs an unsupported-protocol-version failure as an error and returns the formatted log line.
 */
export function logUnsupportedProtocolError(resultOrContext, logger = console) {
  const line =
    resultOrContext && typeof resultOrContext.logLine === 'string'
      ? resultOrContext.logLine
      : formatUnsupportedProtocolError(resultOrContext || {});
  if (logger && typeof logger.error === 'function') {
    logger.error(line);
  }
  return line;
}

function failMessage(reason, errors, extras = {}) {
  return { ok: false, reason, errors, ...extras };
}

function checkEnvelopeBasics(raw, maxBytes = MAX_BRIDGE_MESSAGE_BYTES) {
  const forbidden = findForbiddenKeyPath(raw, 'message');
  if (forbidden) {
    return failMessage('forbidden_key', [
      { path: forbidden, code: 'forbidden_key', message: `Forbidden key "${forbidden}" is not permitted.` },
    ]);
  }
  if (!isPlainObject(raw)) {
    return failMessage('invalid_shape', [
      { path: 'message', code: 'invalid_type', message: 'Bridge message must be a plain object.' },
    ]);
  }
  const bytes = measureUtf8JsonBytes(raw);
  if (bytes === null) {
    return failMessage('unserialisable_payload', [
      { path: 'message', code: 'unserialisable_payload', message: 'Bridge message cannot be serialised to JSON.' },
    ]);
  }
  if (bytes > maxBytes) {
    return failMessage('payload_too_large', [
      {
        path: 'message',
        code: 'payload_too_large',
        message: `Bridge message (${bytes} bytes) exceeds the ${maxBytes}-byte limit.`,
      },
    ]);
  }
  if (typeof raw.type !== 'string' || !raw.type.trim()) {
    return failMessage('invalid_shape', [
      { path: 'type', code: 'invalid_type', message: 'Bridge message must specify a string type.' },
    ]);
  }
  return null;
}

function validateTrimmedString(value, path, errors, { minLen = 1, maxLen = 160 } = {}) {
  if (typeof value !== 'string') {
    errors.push({ path, code: 'invalid_type', message: `Field "${path}" must be a string.` });
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed.length < minLen) {
    errors.push({ path, code: 'too_short', message: `Field "${path}" must contain at least ${minLen} character(s).` });
    return undefined;
  }
  if (trimmed.length > maxLen) {
    errors.push({ path, code: 'too_long', message: `Field "${path}" must be at most ${maxLen} characters.` });
    return undefined;
  }
  return trimmed;
}

function validatePrimitiveMap(raw, path, errors, { maxKeys, allowNull, maxStringLen }) {
  if (!isPlainObject(raw)) {
    errors.push({ path, code: 'invalid_type', message: `Field "${path}" must be a plain object.` });
    return undefined;
  }
  const entries = Object.entries(raw);
  if (entries.length > maxKeys) {
    errors.push({
      path,
      code: 'too_many_keys',
      message: `Field "${path}" may contain at most ${maxKeys} entries.`,
    });
    return undefined;
  }
  const clean = {};
  for (const [k, v] of entries) {
    const trimmedKey = k.trim();
    if (!trimmedKey || trimmedKey.length > 48) {
      errors.push({ path: `${path}.${k}`, code: 'invalid_key', message: `Key "${k}" is invalid.` });
      continue;
    }
    if (v === null && allowNull) {
      clean[trimmedKey] = null;
    } else if (typeof v === 'boolean') {
      clean[trimmedKey] = v;
    } else if (typeof v === 'number' && Number.isFinite(v)) {
      clean[trimmedKey] = v;
    } else if (typeof v === 'string') {
      if (v.length > maxStringLen) {
        errors.push({
          path: `${path}.${k}`,
          code: 'too_long',
          message: `Value at "${path}.${k}" must be at most ${maxStringLen} characters.`,
        });
      } else {
        clean[trimmedKey] = v;
      }
    } else {
      errors.push({
        path: `${path}.${k}`,
        code: 'invalid_value',
        message: `Value at "${path}.${k}" must be a primitive${allowNull ? ' or null' : ''}.`,
      });
    }
  }
  return clean;
}

/**
 * Validates a Desktop -> App message for protocol 2.x readers.
 * - Accepts any 2.x protocolVersion (for example 2.0 or 2.1).
 * - Ignores unknown additive fields at the envelope level and inside OS_INIT / OS_PROJECT_SYNC project records.
 * - Rejects OS_PAYLOAD and any non-2.x protocol version (including 3.0).
 */
export function validateHostToChildMessage(raw, context = {}) {
  const basicErr = checkEnvelopeBasics(raw, context.maxBytes);
  if (basicErr) return basicErr;

  const msgType = raw.type;
  const ctx = {
    appId: context.appId || (typeof raw.appId === 'string' ? raw.appId : 'unknown'),
    type: msgType,
    origin: context.origin || 'unknown',
  };

  const versionCheck = validateProtocolVersion(raw.protocolVersion, ctx);
  if (!versionCheck.ok || versionCheck.major !== CURRENT_PROTOCOL_MAJOR) {
    const reason = !versionCheck.ok ? versionCheck.reason : 'unsupported_protocol_version';
    const logLine =
      !versionCheck.ok
        ? versionCheck.logLine
        : formatUnsupportedProtocolError({ received: raw.protocolVersion, ...ctx });
    return failMessage(
      reason,
      [{ path: 'protocolVersion', code: reason, message: logLine }],
      { logLine, received: raw.protocolVersion },
    );
  }

  if (REMOVED_TYPE_SET.has(msgType)) {
    return failMessage('removed_message_type', [
      { path: 'type', code: 'removed_message_type', message: `Message type "${msgType}" was removed in protocol 2.0.` },
    ]);
  }

  if (!HOST_TYPE_SET.has(msgType)) {
    return failMessage('unknown_message_type', [
      { path: 'type', code: 'unknown_message_type', message: `Unrecognised Desktop -> App message type "${msgType}".` },
    ]);
  }

  const protocolVersion = versionCheck.version;
  const errors = [];

  switch (msgType) {
    case 'OS_INIT': {
      if (!isLabAppId(raw.appId)) {
        errors.push({ path: 'appId', code: 'invalid_app_id', message: 'OS_INIT requires a canonical Lab appId.' });
      }
      const windowId = validateTrimmedString(raw.windowId, 'windowId', errors, { minLen: 1, maxLen: 40 });
      if (typeof raw.active !== 'boolean') {
        errors.push({ path: 'active', code: 'invalid_type', message: 'OS_INIT requires a boolean active flag.' });
      }
      if (typeof raw.theme !== 'string' || !THEME_SET.has(raw.theme)) {
        errors.push({ path: 'theme', code: 'invalid_enum', message: 'OS_INIT theme must be "dark" or "light".' });
      }
      // App readers ignore unknown additive 2.x fields inside project.
      const projRes = validateProjectV2(raw.project, { strict: false });
      if (!projRes.ok) {
        errors.push(...projRes.errors.map((e) => ({ ...e, path: `project.${e.path}` })));
      }
      if (errors.length) return failMessage('validation_failed', errors);
      return {
        ok: true,
        protocolVersion,
        protocolMajor: versionCheck.major,
        protocolMinor: versionCheck.minor,
        value: {
          protocolVersion,
          type: 'OS_INIT',
          appId: raw.appId,
          windowId,
          active: raw.active,
          theme: raw.theme,
          project: projRes.value,
        },
      };
    }

    case 'OS_PROJECT_SYNC': {
      if (!isProjectWriterId(raw.sourceAppId)) {
        errors.push({
          path: 'sourceAppId',
          code: 'invalid_writer_id',
          message: 'OS_PROJECT_SYNC requires a canonical sourceAppId.',
        });
      }
      if (typeof raw.revision !== 'number' || !Number.isInteger(raw.revision) || raw.revision < 1) {
        errors.push({ path: 'revision', code: 'invalid_integer', message: 'OS_PROJECT_SYNC revision must be an integer >= 1.' });
      }
      if (!isIsoTimestamp(raw.updatedAt)) {
        errors.push({ path: 'updatedAt', code: 'invalid_timestamp', message: 'OS_PROJECT_SYNC updatedAt must be an ISO-8601 timestamp.' });
      }
      // App readers ignore unknown additive 2.x fields inside project.
      const projRes = validateProjectV2(raw.project, { strict: false });
      if (!projRes.ok) {
        errors.push(...projRes.errors.map((e) => ({ ...e, path: `project.${e.path}` })));
      }
      if (errors.length) return failMessage('validation_failed', errors);
      return {
        ok: true,
        protocolVersion,
        protocolMajor: versionCheck.major,
        protocolMinor: versionCheck.minor,
        value: {
          protocolVersion,
          type: 'OS_PROJECT_SYNC',
          sourceAppId: raw.sourceAppId,
          revision: raw.revision,
          updatedAt: raw.updatedAt,
          project: projRes.value,
        },
      };
    }

    case 'OS_THEME_SYNC': {
      if (typeof raw.theme !== 'string' || !THEME_SET.has(raw.theme)) {
        errors.push({ path: 'theme', code: 'invalid_enum', message: 'OS_THEME_SYNC theme must be "dark" or "light".' });
      }
      if (errors.length) return failMessage('validation_failed', errors);
      return {
        ok: true,
        protocolVersion,
        protocolMajor: versionCheck.major,
        protocolMinor: versionCheck.minor,
        value: {
          protocolVersion,
          type: 'OS_THEME_SYNC',
          theme: raw.theme,
        },
      };
    }

    case 'OS_AUTH_HANDOFF': {
      if (!isLabAppId(raw.appId)) {
        errors.push({ path: 'appId', code: 'invalid_app_id', message: 'OS_AUTH_HANDOFF requires a canonical Lab appId.' });
      }
      const code = typeof raw.handoffCode === 'string' ? raw.handoffCode.trim() : '';
      if (!HANDOFF_CODE_RE.test(code)) {
        errors.push({
          path: 'handoffCode',
          code: 'invalid_handoff_code',
          message: 'OS_AUTH_HANDOFF handoffCode must be 32 to 128 non-whitespace characters.',
        });
      }
      if (!isIsoTimestamp(raw.expiresAt)) {
        errors.push({
          path: 'expiresAt',
          code: 'invalid_timestamp',
          message: 'OS_AUTH_HANDOFF expiresAt must be an ISO-8601 timestamp.',
        });
      }
      if (errors.length) return failMessage('validation_failed', errors);
      return {
        ok: true,
        protocolVersion,
        protocolMajor: versionCheck.major,
        protocolMinor: versionCheck.minor,
        value: {
          protocolVersion,
          type: 'OS_AUTH_HANDOFF',
          appId: raw.appId,
          handoffCode: code,
          expiresAt: raw.expiresAt,
        },
      };
    }

    case 'OS_AUTH_SIGN_OUT': {
      if (!isLabAppId(raw.appId)) {
        errors.push({ path: 'appId', code: 'invalid_app_id', message: 'OS_AUTH_SIGN_OUT requires a canonical Lab appId.' });
      }
      if (errors.length) return failMessage('validation_failed', errors);
      return {
        ok: true,
        protocolVersion,
        protocolMajor: versionCheck.major,
        protocolMinor: versionCheck.minor,
        value: {
          protocolVersion,
          type: 'OS_AUTH_SIGN_OUT',
          appId: raw.appId,
        },
      };
    }

    case 'OS_RENDER_STATE': {
      if (typeof raw.active !== 'boolean') {
        errors.push({ path: 'active', code: 'invalid_type', message: 'OS_RENDER_STATE requires a boolean active flag.' });
      }
      let reason;
      if (raw.reason !== undefined) {
        if (typeof raw.reason !== 'string' || !RENDER_REASON_SET.has(raw.reason)) {
          errors.push({ path: 'reason', code: 'invalid_enum', message: 'OS_RENDER_STATE reason is invalid.' });
        } else {
          reason = raw.reason;
        }
      }
      if (errors.length) return failMessage('validation_failed', errors);
      return {
        ok: true,
        protocolVersion,
        protocolMajor: versionCheck.major,
        protocolMinor: versionCheck.minor,
        value: {
          protocolVersion,
          type: 'OS_RENDER_STATE',
          active: raw.active,
          ...(reason !== undefined ? { reason } : {}),
        },
      };
    }

    case 'OS_PATCH_REJECTED': {
      const projectId = validateTrimmedString(raw.projectId, 'projectId', errors, { minLen: 1, maxLen: 80 });
      if (typeof raw.revision !== 'number' || !Number.isInteger(raw.revision) || raw.revision < 1) {
        errors.push({ path: 'revision', code: 'invalid_integer', message: 'OS_PATCH_REJECTED revision must be an integer >= 1.' });
      }
      if (typeof raw.reason !== 'string' || !PATCH_REJECT_REASON_SET.has(raw.reason)) {
        errors.push({ path: 'reason', code: 'invalid_enum', message: 'OS_PATCH_REJECTED reason is invalid.' });
      }
      let rejectedPaths = [];
      if (!Array.isArray(raw.rejectedPaths) || raw.rejectedPaths.length > 64) {
        errors.push({
          path: 'rejectedPaths',
          code: 'invalid_type',
          message: 'OS_PATCH_REJECTED rejectedPaths must be an array of at most 64 field paths.',
        });
      } else {
        rejectedPaths = [];
        for (let i = 0; i < raw.rejectedPaths.length; i += 1) {
          const p = validateTrimmedString(raw.rejectedPaths[i], `rejectedPaths[${i}]`, errors, {
            minLen: 1,
            maxLen: 120,
          });
          if (p !== undefined) rejectedPaths.push(p);
        }
      }
      let message;
      if (raw.message !== undefined) {
        message = validateTrimmedString(raw.message, 'message', errors, { minLen: 1, maxLen: 240 });
      }
      if (errors.length) return failMessage('validation_failed', errors);
      return {
        ok: true,
        protocolVersion,
        protocolMajor: versionCheck.major,
        protocolMinor: versionCheck.minor,
        value: {
          protocolVersion,
          type: 'OS_PATCH_REJECTED',
          projectId,
          revision: raw.revision,
          reason: raw.reason,
          rejectedPaths,
          ...(message !== undefined ? { message } : {}),
        },
      };
    }

    default:
      return failMessage('unknown_message_type', [
        { path: 'type', code: 'unknown_message_type', message: `Unrecognised message type "${msgType}".` },
      ]);
  }
}

/**
 * Validates an App -> Desktop message for protocol 2.x.
 * - Accepts any 2.x protocolVersion (for example 2.0 or 2.1).
 * - Ignores unknown additive fields on the outer message envelope.
 * - Enforces strict unknown-key rejection and writer ownership inside PROJECT_PATCH.patch.
 */
export function validateChildToHostMessage(raw, context = {}) {
  const basicErr = checkEnvelopeBasics(raw, context.maxBytes);
  if (basicErr) return basicErr;

  const msgType = raw.type;
  const senderId = context.senderId || null;
  const ctx = {
    appId: senderId || (typeof raw.appId === 'string' ? raw.appId : typeof raw.sourceAppId === 'string' ? raw.sourceAppId : 'unknown'),
    type: msgType,
    origin: context.origin || 'unknown',
  };

  const versionCheck = validateProtocolVersion(raw.protocolVersion, ctx);
  if (!versionCheck.ok || versionCheck.major !== CURRENT_PROTOCOL_MAJOR) {
    const reason = !versionCheck.ok ? versionCheck.reason : 'unsupported_protocol_version';
    const logLine =
      !versionCheck.ok
        ? versionCheck.logLine
        : formatUnsupportedProtocolError({ received: raw.protocolVersion, ...ctx });
    return failMessage(
      reason,
      [{ path: 'protocolVersion', code: reason, message: logLine }],
      { logLine, received: raw.protocolVersion },
    );
  }

  if (!CHILD_TYPE_SET.has(msgType)) {
    return failMessage('unknown_message_type', [
      { path: 'type', code: 'unknown_message_type', message: `Unrecognised App -> Desktop message type "${msgType}".` },
    ]);
  }

  const protocolVersion = versionCheck.version;
  const errors = [];

  switch (msgType) {
    case 'APP_READY': {
      if (!isLabAppId(raw.appId)) {
        errors.push({ path: 'appId', code: 'invalid_app_id', message: 'APP_READY requires a canonical Lab appId.' });
      }
      let appVersion;
      if (raw.appVersion !== undefined) {
        appVersion = validateTrimmedString(raw.appVersion, 'appVersion', errors, { minLen: 1, maxLen: 40 });
      }
      if (errors.length) return failMessage('validation_failed', errors);
      return {
        ok: true,
        protocolVersion,
        protocolMajor: versionCheck.major,
        protocolMinor: versionCheck.minor,
        value: {
          protocolVersion,
          type: 'APP_READY',
          appId: raw.appId,
          ...(appVersion !== undefined ? { appVersion } : {}),
        },
      };
    }

    case 'PROJECT_PATCH': {
      const projectId = validateTrimmedString(raw.projectId, 'projectId', errors, { minLen: 1, maxLen: 80 });
      let baseRevision;
      if (raw.baseRevision !== undefined) {
        if (typeof raw.baseRevision !== 'number' || !Number.isInteger(raw.baseRevision) || raw.baseRevision < 1) {
          errors.push({
            path: 'baseRevision',
            code: 'invalid_integer',
            message: 'PROJECT_PATCH baseRevision must be an integer >= 1.',
          });
        } else {
          baseRevision = raw.baseRevision;
        }
      }
      let sourceAppId;
      if (raw.sourceAppId !== undefined) {
        if (!isLabAppId(raw.sourceAppId)) {
          errors.push({
            path: 'sourceAppId',
            code: 'invalid_app_id',
            message: 'PROJECT_PATCH sourceAppId must be a canonical Lab appId.',
          });
        } else {
          sourceAppId = raw.sourceAppId;
        }
      }

      // Strict unknown-key rejection applies whenever the desktop accepts a patch from an app.
      const effectiveWriter = senderId || sourceAppId || null;
      const patchRes = validateProjectPatchV2(raw.patch, {
        writerId: effectiveWriter,
        strict: true,
      });
      if (!patchRes.ok) {
        const hasUnauthorised = patchRes.errors.some((e) => e.code === 'unauthorised_section');
        errors.push(...patchRes.errors);
        return failMessage(hasUnauthorised ? 'unauthorised_section' : 'validation_failed', errors);
      }

      if (errors.length) return failMessage('validation_failed', errors);
      return {
        ok: true,
        protocolVersion,
        protocolMajor: versionCheck.major,
        protocolMinor: versionCheck.minor,
        value: {
          protocolVersion,
          type: 'PROJECT_PATCH',
          projectId,
          patch: patchRes.value,
          ...(baseRevision !== undefined ? { baseRevision } : {}),
          ...(sourceAppId !== undefined ? { sourceAppId } : {}),
        },
      };
    }

    case 'OPEN_APP': {
      if (typeof raw.targetAppId !== 'string' || !OPEN_APP_TARGET_SET.has(raw.targetAppId)) {
        errors.push({
          path: 'targetAppId',
          code: 'invalid_app_id',
          message: 'OPEN_APP requires a canonical targetAppId.',
        });
      }
      let sourceAppId;
      if (raw.sourceAppId !== undefined) {
        if (!isLabAppId(raw.sourceAppId)) {
          errors.push({
            path: 'sourceAppId',
            code: 'invalid_app_id',
            message: 'OPEN_APP sourceAppId must be a canonical Lab appId.',
          });
        } else {
          sourceAppId = raw.sourceAppId;
        }
      }
      let openContext;
      if (raw.context !== undefined) {
        openContext = validatePrimitiveMap(raw.context, 'context', errors, {
          maxKeys: MAX_OPEN_APP_CONTEXT_KEYS,
          allowNull: true,
          maxStringLen: 160,
        });
      }
      if (errors.length) return failMessage('validation_failed', errors);
      return {
        ok: true,
        protocolVersion,
        protocolMajor: versionCheck.major,
        protocolMinor: versionCheck.minor,
        value: {
          protocolVersion,
          type: 'OPEN_APP',
          targetAppId: raw.targetAppId,
          ...(sourceAppId !== undefined ? { sourceAppId } : {}),
          ...(openContext !== undefined ? { context: openContext } : {}),
        },
      };
    }

    case 'NOTIFY': {
      const title = validateTrimmedString(raw.title, 'title', errors, { minLen: 1, maxLen: 120 });
      let message;
      if (raw.message !== undefined) {
        message = validateTrimmedString(raw.message, 'message', errors, { minLen: 1, maxLen: 280 });
      }
      let level;
      if (raw.level !== undefined) {
        if (typeof raw.level !== 'string' || !TOAST_LEVEL_SET.has(raw.level)) {
          errors.push({ path: 'level', code: 'invalid_enum', message: 'NOTIFY level must be info, success, warning or error.' });
        } else {
          level = raw.level;
        }
      }
      if (errors.length) return failMessage('validation_failed', errors);
      return {
        ok: true,
        protocolVersion,
        protocolMajor: versionCheck.major,
        protocolMinor: versionCheck.minor,
        value: {
          protocolVersion,
          type: 'NOTIFY',
          title,
          ...(message !== undefined ? { message } : {}),
          ...(level !== undefined ? { level } : {}),
        },
      };
    }

    case 'APP_FOCUS': {
      let appId;
      if (raw.appId !== undefined) {
        if (!isLabAppId(raw.appId)) {
          errors.push({ path: 'appId', code: 'invalid_app_id', message: 'APP_FOCUS appId must be a canonical Lab appId.' });
        } else {
          appId = raw.appId;
        }
      }
      if (errors.length) return failMessage('validation_failed', errors);
      return {
        ok: true,
        protocolVersion,
        protocolMajor: versionCheck.major,
        protocolMinor: versionCheck.minor,
        value: {
          protocolVersion,
          type: 'APP_FOCUS',
          ...(appId !== undefined ? { appId } : {}),
        },
      };
    }

    case 'APP_ACTIVITY': {
      const event = validateTrimmedString(raw.event, 'event', errors, { minLen: 1, maxLen: 48 });
      let appId;
      if (raw.appId !== undefined) {
        if (!isLabAppId(raw.appId)) {
          errors.push({ path: 'appId', code: 'invalid_app_id', message: 'APP_ACTIVITY appId must be a canonical Lab appId.' });
        } else {
          appId = raw.appId;
        }
      }
      let target;
      if (raw.target !== undefined) {
        target = validateTrimmedString(raw.target, 'target', errors, { minLen: 1, maxLen: 80 });
      }
      let meta;
      if (raw.meta !== undefined) {
        meta = validatePrimitiveMap(raw.meta, 'meta', errors, {
          maxKeys: MAX_ACTIVITY_META_KEYS,
          allowNull: false,
          maxStringLen: 80,
        });
      }
      if (errors.length) return failMessage('validation_failed', errors);
      return {
        ok: true,
        protocolVersion,
        protocolMajor: versionCheck.major,
        protocolMinor: versionCheck.minor,
        value: {
          protocolVersion,
          type: 'APP_ACTIVITY',
          event,
          ...(appId !== undefined ? { appId } : {}),
          ...(target !== undefined ? { target } : {}),
          ...(meta !== undefined ? { meta } : {}),
        },
      };
    }

    case 'REQUEST_AUTH': {
      let appId;
      if (raw.appId !== undefined) {
        if (!isLabAppId(raw.appId)) {
          errors.push({ path: 'appId', code: 'invalid_app_id', message: 'REQUEST_AUTH appId must be a canonical Lab appId.' });
        } else {
          appId = raw.appId;
        }
      }
      let reason;
      if (raw.reason !== undefined) {
        reason = validateTrimmedString(raw.reason, 'reason', errors, { minLen: 1, maxLen: 120 });
      }
      if (errors.length) return failMessage('validation_failed', errors);
      return {
        ok: true,
        protocolVersion,
        protocolMajor: versionCheck.major,
        protocolMinor: versionCheck.minor,
        value: {
          protocolVersion,
          type: 'REQUEST_AUTH',
          ...(appId !== undefined ? { appId } : {}),
          ...(reason !== undefined ? { reason } : {}),
        },
      };
    }

    default:
      return failMessage('unknown_message_type', [
        { path: 'type', code: 'unknown_message_type', message: `Unrecognised message type "${msgType}".` },
      ]);
  }
}

export function isHostToChildMessageV2(raw) {
  return validateHostToChildMessage(raw).ok;
}

export function isChildToHostMessageV2(raw) {
  return validateChildToHostMessage(raw).ok;
}

/* ---------- Canonical Protocol 2.0 Message Builders ---------- */

export function createOsInitMessage({ appId, windowId, active, theme, project }) {
  return {
    protocolVersion: CURRENT_PROTOCOL_VERSION,
    type: 'OS_INIT',
    appId,
    windowId,
    active,
    theme,
    project,
  };
}

export function createOsProjectSyncMessage({ sourceAppId, project, revision, updatedAt }) {
  return {
    protocolVersion: CURRENT_PROTOCOL_VERSION,
    type: 'OS_PROJECT_SYNC',
    sourceAppId,
    project,
    revision: revision ?? project.identity.revision,
    updatedAt: updatedAt ?? project.identity.updatedAt,
  };
}

export function createOsThemeSyncMessage({ theme }) {
  return {
    protocolVersion: CURRENT_PROTOCOL_VERSION,
    type: 'OS_THEME_SYNC',
    theme,
  };
}

export function createOsAuthHandoffMessage({ appId, handoffCode, expiresAt }) {
  return {
    protocolVersion: CURRENT_PROTOCOL_VERSION,
    type: 'OS_AUTH_HANDOFF',
    appId,
    handoffCode,
    expiresAt,
  };
}

export function createOsAuthSignOutMessage({ appId }) {
  return {
    protocolVersion: CURRENT_PROTOCOL_VERSION,
    type: 'OS_AUTH_SIGN_OUT',
    appId,
  };
}

export function createOsRenderStateMessage({ active, reason }) {
  return {
    protocolVersion: CURRENT_PROTOCOL_VERSION,
    type: 'OS_RENDER_STATE',
    active,
    ...(reason !== undefined ? { reason } : {}),
  };
}

export function createOsPatchRejectedMessage({
  projectId,
  revision,
  reason,
  rejectedPaths,
  message,
}) {
  return {
    protocolVersion: CURRENT_PROTOCOL_VERSION,
    type: 'OS_PATCH_REJECTED',
    projectId,
    revision,
    reason,
    rejectedPaths,
    ...(message !== undefined ? { message } : {}),
  };
}

export function createAppReadyMessage({ appId, appVersion }) {
  return {
    protocolVersion: CURRENT_PROTOCOL_VERSION,
    type: 'APP_READY',
    appId,
    ...(appVersion !== undefined ? { appVersion } : {}),
  };
}

export function createProjectPatchMessage({ projectId, patch, baseRevision, sourceAppId }) {
  return {
    protocolVersion: CURRENT_PROTOCOL_VERSION,
    type: 'PROJECT_PATCH',
    projectId,
    patch,
    ...(baseRevision !== undefined ? { baseRevision } : {}),
    ...(sourceAppId !== undefined ? { sourceAppId } : {}),
  };
}

export function createOpenAppMessage({ targetAppId, sourceAppId, context }) {
  return {
    protocolVersion: CURRENT_PROTOCOL_VERSION,
    type: 'OPEN_APP',
    targetAppId,
    ...(sourceAppId !== undefined ? { sourceAppId } : {}),
    ...(context !== undefined ? { context } : {}),
  };
}

export function createNotifyMessage({ title, message, level }) {
  return {
    protocolVersion: CURRENT_PROTOCOL_VERSION,
    type: 'NOTIFY',
    title,
    ...(message !== undefined ? { message } : {}),
    ...(level !== undefined ? { level } : {}),
  };
}

export function createAppFocusMessage({ appId } = {}) {
  return {
    protocolVersion: CURRENT_PROTOCOL_VERSION,
    type: 'APP_FOCUS',
    ...(appId !== undefined ? { appId } : {}),
  };
}

export function createAppActivityMessage({ event, appId, target, meta }) {
  return {
    protocolVersion: CURRENT_PROTOCOL_VERSION,
    type: 'APP_ACTIVITY',
    event,
    ...(appId !== undefined ? { appId } : {}),
    ...(target !== undefined ? { target } : {}),
    ...(meta !== undefined ? { meta } : {}),
  };
}

export function createRequestAuthMessage({ appId, reason } = {}) {
  return {
    protocolVersion: CURRENT_PROTOCOL_VERSION,
    type: 'REQUEST_AUTH',
    ...(appId !== undefined ? { appId } : {}),
    ...(reason !== undefined ? { reason } : {}),
  };
}
