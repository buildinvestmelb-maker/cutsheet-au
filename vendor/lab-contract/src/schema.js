/* ================= Development Awareness · Schema v2 Validators =================
 * Zero-dependency runtime validators for all nine Schema v2 project sections.
 * - Strict mode (strict: true): rejects unknown keys (used for canonical fixtures and
 *   all desktop-accepted PROJECT_PATCH payloads from apps).
 * - Tolerant mode (strict: false): ignores unknown additive keys so 2.x app readers
 *   (OS_INIT, OS_PROJECT_SYNC) handle additive minor versions gracefully.
 * - Prototype-pollution keys (__proto__, constructor, prototype) are always rejected.
 */

import {
  AUSTRALIAN_STATES,
  BAL_RATINGS,
  DATA_SECTIONS,
  DOCUMENT_STATUSES,
  FORBIDDEN_KEYS,
  MAX_DOCUMENT_ITEMS,
  MAX_LEARNING_SKILLS,
  PROJECT_SECTIONS,
  PROVENANCE_ACTOR_KINDS,
  PROVENANCE_CONFIDENCE_LEVELS,
  PROVENANCE_FIELD_PATHS,
  SCHEMA_VERSION,
  SECTION_FIELD_NAMES,
  SECTION_OWNERS,
  WIND_REGIONS,
} from './constants.js';
import { MAX_MGA_ZONE, MIN_MGA_ZONE } from './geo.js';

const FORBIDDEN_KEY_SET = new Set(FORBIDDEN_KEYS);
const STATE_SET = new Set(AUSTRALIAN_STATES);
const BAL_SET = new Set(BAL_RATINGS);
const WIND_SET = new Set(WIND_REGIONS);
const DOC_STATUS_SET = new Set(DOCUMENT_STATUSES);
const ACTOR_KIND_SET = new Set(PROVENANCE_ACTOR_KINDS);
const CONFIDENCE_SET = new Set(PROVENANCE_CONFIDENCE_LEVELS);
const PROVENANCE_PATH_SET = new Set(PROVENANCE_FIELD_PATHS);
const PROJECT_SECTION_SET = new Set(PROJECT_SECTIONS);
const DATA_SECTION_SET = new Set(DATA_SECTIONS);

const ISO_TIMESTAMP_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;

const COORDINATE_KEYS = new Set(['lat', 'lng']);
const DOCUMENT_ITEM_KEYS = new Set([
  'id',
  'title',
  'kind',
  'status',
  'signedPdfSha256',
  'updatedAt',
]);
const LEARNING_SKILL_KEYS = new Set([
  'skillId',
  'title',
  'discipline',
  'completedAt',
]);
const PROVENANCE_ENTRY_KEYS = new Set([
  'actorKind',
  'actorId',
  'at',
  'source',
  'confidence',
]);

const SECTION_KEY_SETS = Object.fromEntries(
  DATA_SECTIONS.map((sec) => [sec, new Set(SECTION_FIELD_NAMES[sec])]),
);

export function isPlainObject(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Scans an arbitrary value recursively for forbidden prototype-pollution keys
 * (__proto__, constructor, prototype) and returns the first offending path or null.
 */
export function findForbiddenKeyPath(value, basePath = '', seen = new WeakSet()) {
  if (typeof value !== 'object' || value === null) return null;
  if (seen.has(value)) return null;
  seen.add(value);

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const hit = findForbiddenKeyPath(value[i], `${basePath}[${i}]`, seen);
      if (hit) return hit;
    }
    return null;
  }

  for (const key of Object.getOwnPropertyNames(value)) {
    const nextPath = basePath ? `${basePath}.${key}` : key;
    if (FORBIDDEN_KEY_SET.has(key)) {
      return nextPath;
    }
    const hit = findForbiddenKeyPath(value[key], nextPath, seen);
    if (hit) return hit;
  }
  return null;
}

/**
 * Returns the UTF-8 byte length of a JSON-serialised payload, or null if it cannot
 * be serialised (for example circular structures or BigInt values).
 */
export function measureUtf8JsonBytes(value) {
  try {
    const serialised = JSON.stringify(value);
    if (typeof serialised !== 'string') return null;
    if (typeof TextEncoder !== 'undefined') {
      return new TextEncoder().encode(serialised).byteLength;
    }
    // Pure UTF-8 byte-length fallback for environments without TextEncoder.
    let bytes = 0;
    for (let i = 0; i < serialised.length; i += 1) {
      const code = serialised.charCodeAt(i);
      if (code < 0x80) bytes += 1;
      else if (code < 0x800) bytes += 2;
      else if (code >= 0xd800 && code <= 0xdbff) {
        bytes += 4;
        i += 1;
      } else bytes += 3;
    }
    return bytes;
  } catch {
    return null;
  }
}

export function isIsoTimestamp(value) {
  if (typeof value !== 'string' || !ISO_TIMESTAMP_RE.test(value)) return false;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return false;
  // Guard against calendar overflows such as 2026-02-31.
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

export function isSha256Hex(value) {
  return typeof value === 'string' && SHA256_HEX_RE.test(value);
}

function addError(errors, path, code, message) {
  errors.push({ path, code, message });
}

function checkUnknownKeys(obj, allowedSet, basePath, strict, errors) {
  if (!strict) return;
  for (const key of Object.keys(obj)) {
    if (!allowedSet.has(key)) {
      const path = basePath ? `${basePath}.${key}` : key;
      addError(errors, path, 'unknown_key', `Unknown field "${path}" is not part of Schema v2.`);
    }
  }
}

function validateStringField(value, path, errors, { nullable = false, minLen = 1, maxLen = 200 } = {}) {
  if (value === null) {
    if (nullable) return null;
    addError(errors, path, 'invalid_type', `Field "${path}" must be a non-empty string.`);
    return undefined;
  }
  if (typeof value !== 'string') {
    addError(errors, path, 'invalid_type', `Field "${path}" must be a string${nullable ? ' or null' : ''}.`);
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed.length < minLen) {
    addError(errors, path, 'too_short', `Field "${path}" must contain at least ${minLen} character(s).`);
    return undefined;
  }
  if (trimmed.length > maxLen) {
    addError(errors, path, 'too_long', `Field "${path}" must be at most ${maxLen} characters.`);
    return undefined;
  }
  return trimmed;
}

function validateNumberField(
  value,
  path,
  errors,
  { nullable = false, integer = false, min = -Infinity, max = Infinity, exclusiveMin = null } = {},
) {
  if (value === null) {
    if (nullable) return null;
    addError(errors, path, 'invalid_type', `Field "${path}" must be a finite number.`);
    return undefined;
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    addError(errors, path, 'invalid_number', `Field "${path}" must be a finite number${nullable ? ' or null' : ''}.`);
    return undefined;
  }
  if (integer && !Number.isInteger(value)) {
    addError(errors, path, 'invalid_integer', `Field "${path}" must be an integer.`);
    return undefined;
  }
  if (exclusiveMin !== null && value <= exclusiveMin) {
    addError(errors, path, 'out_of_range', `Field "${path}" must be greater than ${exclusiveMin}.`);
    return undefined;
  }
  if (value < min || value > max) {
    addError(errors, path, 'out_of_range', `Field "${path}" is outside allowed bounds.`);
    return undefined;
  }
  return value;
}

function validateBooleanField(value, path, errors, { nullable = false } = {}) {
  if (value === null) {
    if (nullable) return null;
    addError(errors, path, 'invalid_type', `Field "${path}" must be a boolean.`);
    return undefined;
  }
  if (typeof value !== 'boolean') {
    addError(errors, path, 'invalid_type', `Field "${path}" must be a boolean${nullable ? ' or null' : ''}.`);
    return undefined;
  }
  return value;
}

function validateEnumField(value, allowedSet, path, errors, { nullable = false, label = 'value' } = {}) {
  if (value === null) {
    if (nullable) return null;
    addError(errors, path, 'invalid_enum', `Field "${path}" must be a valid ${label}.`);
    return undefined;
  }
  if (typeof value !== 'string' || !allowedSet.has(value)) {
    addError(errors, path, 'invalid_enum', `Field "${path}" must be a valid ${label}${nullable ? ' or null' : ''}.`);
    return undefined;
  }
  return value;
}

function validateTimestampField(value, path, errors) {
  if (!isIsoTimestamp(value)) {
    addError(errors, path, 'invalid_timestamp', `Field "${path}" must be a valid ISO-8601 timestamp.`);
    return undefined;
  }
  return value;
}

function validateCoordinates(value, path, errors, strict) {
  if (value === null) return null;
  if (!isPlainObject(value)) {
    addError(errors, path, 'invalid_type', `Field "${path}" must be an object with lat and lng, or null.`);
    return undefined;
  }
  checkUnknownKeys(value, COORDINATE_KEYS, path, strict, errors);
  const lat = validateNumberField(value.lat, `${path}.lat`, errors, { min: -90, max: 90 });
  const lng = validateNumberField(value.lng, `${path}.lng`, errors, { min: -180, max: 180 });
  if (lat === undefined || lng === undefined) return undefined;
  return { lat, lng };
}

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function guardRootObject(raw, basePath) {
  const forbidden = findForbiddenKeyPath(raw, basePath);
  if (forbidden) {
    return {
      ok: false,
      errors: [
        {
          path: forbidden,
          code: 'forbidden_key',
          message: `Forbidden key "${forbidden}" is not permitted.`,
        },
      ],
    };
  }
  if (!isPlainObject(raw)) {
    return {
      ok: false,
      errors: [
        {
          path: basePath || 'root',
          code: 'invalid_type',
          message: `Expected an object at "${basePath || 'root'}".`,
        },
      ],
    };
  }
  return null;
}

export function validateIdentity(raw, { partial = false, strict = true, basePath = 'identity' } = {}) {
  const guard = guardRootObject(raw, basePath);
  if (guard) return guard;

  const errors = [];
  checkUnknownKeys(raw, SECTION_KEY_SETS.identity, basePath, strict, errors);
  const out = {};

  if (!partial || hasOwn(raw, 'id')) {
    const v = validateStringField(raw.id, `${basePath}.id`, errors, { minLen: 1, maxLen: 80 });
    if (v !== undefined) out.id = v;
  }
  if (!partial || hasOwn(raw, 'name')) {
    const v = validateStringField(raw.name, `${basePath}.name`, errors, { minLen: 1, maxLen: 120 });
    if (v !== undefined) out.name = v;
  }
  if (!partial || hasOwn(raw, 'owner')) {
    const v = validateStringField(raw.owner, `${basePath}.owner`, errors, { nullable: true, minLen: 1, maxLen: 80 });
    if (v !== undefined) out.owner = v;
  }
  if (!partial || hasOwn(raw, 'revision')) {
    const v = validateNumberField(raw.revision, `${basePath}.revision`, errors, { integer: true, min: 1 });
    if (v !== undefined) out.revision = v;
  }
  if (!partial || hasOwn(raw, 'schemaVersion')) {
    if (raw.schemaVersion !== SCHEMA_VERSION) {
      addError(
        errors,
        `${basePath}.schemaVersion`,
        'invalid_schema_version',
        `Field "${basePath}.schemaVersion" must equal ${SCHEMA_VERSION}.`,
      );
    } else {
      out.schemaVersion = SCHEMA_VERSION;
    }
  }
  if (!partial || hasOwn(raw, 'createdAt')) {
    const v = validateTimestampField(raw.createdAt, `${basePath}.createdAt`, errors);
    if (v !== undefined) out.createdAt = v;
  }
  if (!partial || hasOwn(raw, 'updatedAt')) {
    const v = validateTimestampField(raw.updatedAt, `${basePath}.updatedAt`, errors);
    if (v !== undefined) out.updatedAt = v;
  }

  return errors.length ? { ok: false, errors } : { ok: true, value: out };
}

export function validateSite(raw, { partial = false, strict = true, basePath = 'site' } = {}) {
  const guard = guardRootObject(raw, basePath);
  if (guard) return guard;

  const errors = [];
  checkUnknownKeys(raw, SECTION_KEY_SETS.site, basePath, strict, errors);
  const out = {};

  if (!partial || hasOwn(raw, 'address')) {
    const v = validateStringField(raw.address, `${basePath}.address`, errors, { nullable: true, minLen: 1, maxLen: 240 });
    if (v !== undefined) out.address = v;
  }
  if (!partial || hasOwn(raw, 'lga')) {
    const v = validateStringField(raw.lga, `${basePath}.lga`, errors, { nullable: true, minLen: 1, maxLen: 120 });
    if (v !== undefined) out.lga = v;
  }
  if (!partial || hasOwn(raw, 'state')) {
    const v = validateEnumField(raw.state, STATE_SET, `${basePath}.state`, errors, {
      nullable: false,
      label: 'Australian state or territory',
    });
    if (v !== undefined) out.state = v;
  }
  if (!partial || hasOwn(raw, 'coordinates')) {
    const v = validateCoordinates(raw.coordinates, `${basePath}.coordinates`, errors, strict);
    if (v !== undefined) out.coordinates = v;
  }
  if (!partial || hasOwn(raw, 'mgaZone')) {
    const v = validateNumberField(raw.mgaZone, `${basePath}.mgaZone`, errors, {
      nullable: true,
      integer: true,
      min: MIN_MGA_ZONE,
      max: MAX_MGA_ZONE,
    });
    if (v !== undefined) out.mgaZone = v;
  }
  if (!partial || hasOwn(raw, 'lotPlan')) {
    const v = validateStringField(raw.lotPlan, `${basePath}.lotPlan`, errors, { nullable: true, minLen: 1, maxLen: 80 });
    if (v !== undefined) out.lotPlan = v;
  }
  if (!partial || hasOwn(raw, 'grossAreaSqm')) {
    const v = validateNumberField(raw.grossAreaSqm, `${basePath}.grossAreaSqm`, errors, {
      nullable: true,
      exclusiveMin: 0,
    });
    if (v !== undefined) out.grossAreaSqm = v;
  }
  if (!partial || hasOwn(raw, 'netAreaSqm')) {
    const v = validateNumberField(raw.netAreaSqm, `${basePath}.netAreaSqm`, errors, {
      nullable: true,
      exclusiveMin: 0,
    });
    if (v !== undefined) out.netAreaSqm = v;
  }

  if (
    typeof out.grossAreaSqm === 'number' &&
    typeof out.netAreaSqm === 'number' &&
    out.netAreaSqm > out.grossAreaSqm
  ) {
    addError(
      errors,
      `${basePath}.netAreaSqm`,
      'area_exceeds_gross',
      'Net site area cannot exceed gross site area.',
    );
  }

  return errors.length ? { ok: false, errors } : { ok: true, value: out };
}

export function validateEnvironment(raw, { partial = false, strict = true, basePath = 'environment' } = {}) {
  const guard = guardRootObject(raw, basePath);
  if (guard) return guard;

  const errors = [];
  checkUnknownKeys(raw, SECTION_KEY_SETS.environment, basePath, strict, errors);
  const out = {};

  if (!partial || hasOwn(raw, 'bal')) {
    const v = validateEnumField(raw.bal, BAL_SET, `${basePath}.bal`, errors, {
      nullable: true,
      label: 'bushfire attack level',
    });
    if (v !== undefined) out.bal = v;
  }
  if (!partial || hasOwn(raw, 'floodOverlay')) {
    const v = validateBooleanField(raw.floodOverlay, `${basePath}.floodOverlay`, errors, { nullable: true });
    if (v !== undefined) out.floodOverlay = v;
  }
  if (!partial || hasOwn(raw, 'windRegion')) {
    const v = validateEnumField(raw.windRegion, WIND_SET, `${basePath}.windRegion`, errors, {
      nullable: true,
      label: 'wind region',
    });
    if (v !== undefined) out.windRegion = v;
  }
  if (!partial || hasOwn(raw, 'climateZone')) {
    const v = validateStringField(raw.climateZone, `${basePath}.climateZone`, errors, {
      nullable: true,
      minLen: 1,
      maxLen: 80,
    });
    if (v !== undefined) out.climateZone = v;
  }
  if (!partial || hasOwn(raw, 'solarHours')) {
    const v = validateNumberField(raw.solarHours, `${basePath}.solarHours`, errors, {
      nullable: true,
      min: 0,
      max: 24,
    });
    if (v !== undefined) out.solarHours = v;
  }

  return errors.length ? { ok: false, errors } : { ok: true, value: out };
}

export function validateTerrain(raw, { partial = false, strict = true, basePath = 'terrain' } = {}) {
  const guard = guardRootObject(raw, basePath);
  if (guard) return guard;

  const errors = [];
  checkUnknownKeys(raw, SECTION_KEY_SETS.terrain, basePath, strict, errors);
  const out = {};

  if (!partial || hasOwn(raw, 'cutM3')) {
    const v = validateNumberField(raw.cutM3, `${basePath}.cutM3`, errors, { nullable: true, min: 0 });
    if (v !== undefined) out.cutM3 = v;
  }
  if (!partial || hasOwn(raw, 'fillM3')) {
    const v = validateNumberField(raw.fillM3, `${basePath}.fillM3`, errors, { nullable: true, min: 0 });
    if (v !== undefined) out.fillM3 = v;
  }
  if (!partial || hasOwn(raw, 'netBalanceM3')) {
    const v = validateNumberField(raw.netBalanceM3, `${basePath}.netBalanceM3`, errors, { nullable: true });
    if (v !== undefined) out.netBalanceM3 = v;
  }
  if (!partial || hasOwn(raw, 'fflAhdM')) {
    const v = validateNumberField(raw.fflAhdM, `${basePath}.fflAhdM`, errors, { nullable: true });
    if (v !== undefined) out.fflAhdM = v;
  }

  return errors.length ? { ok: false, errors } : { ok: true, value: out };
}

export function validateDesign(raw, { partial = false, strict = true, basePath = 'design' } = {}) {
  const guard = guardRootObject(raw, basePath);
  if (guard) return guard;

  const errors = [];
  checkUnknownKeys(raw, SECTION_KEY_SETS.design, basePath, strict, errors);
  const out = {};

  if (!partial || hasOwn(raw, 'yield')) {
    const v = validateNumberField(raw.yield, `${basePath}.yield`, errors, { nullable: true, integer: true, min: 0 });
    if (v !== undefined) out.yield = v;
  }
  if (!partial || hasOwn(raw, 'gfaSqm')) {
    const v = validateNumberField(raw.gfaSqm, `${basePath}.gfaSqm`, errors, { nullable: true, min: 0 });
    if (v !== undefined) out.gfaSqm = v;
  }
  if (!partial || hasOwn(raw, 'nsaSqm')) {
    const v = validateNumberField(raw.nsaSqm, `${basePath}.nsaSqm`, errors, { nullable: true, min: 0 });
    if (v !== undefined) out.nsaSqm = v;
  }
  if (!partial || hasOwn(raw, 'siteCoveragePct')) {
    const v = validateNumberField(raw.siteCoveragePct, `${basePath}.siteCoveragePct`, errors, {
      nullable: true,
      min: 0,
      max: 100,
    });
    if (v !== undefined) out.siteCoveragePct = v;
  }
  if (!partial || hasOwn(raw, 'heightM')) {
    const v = validateNumberField(raw.heightM, `${basePath}.heightM`, errors, { nullable: true, min: 0 });
    if (v !== undefined) out.heightM = v;
  }
  if (!partial || hasOwn(raw, 'storeys')) {
    const v = validateNumberField(raw.storeys, `${basePath}.storeys`, errors, {
      nullable: true,
      integer: true,
      min: 1,
    });
    if (v !== undefined) out.storeys = v;
  }
  if (!partial || hasOwn(raw, 'carBays')) {
    const v = validateNumberField(raw.carBays, `${basePath}.carBays`, errors, {
      nullable: true,
      integer: true,
      min: 0,
    });
    if (v !== undefined) out.carBays = v;
  }
  if (!partial || hasOwn(raw, 'chosenOption')) {
    const v = validateStringField(raw.chosenOption, `${basePath}.chosenOption`, errors, {
      nullable: true,
      minLen: 1,
      maxLen: 120,
    });
    if (v !== undefined) out.chosenOption = v;
  }

  return errors.length ? { ok: false, errors } : { ok: true, value: out };
}

export function validateFeasibility(raw, { partial = false, strict = true, basePath = 'feasibility' } = {}) {
  const guard = guardRootObject(raw, basePath);
  if (guard) return guard;

  const errors = [];
  checkUnknownKeys(raw, SECTION_KEY_SETS.feasibility, basePath, strict, errors);
  const out = {};

  if (!partial || hasOwn(raw, 'grvAud')) {
    const v = validateNumberField(raw.grvAud, `${basePath}.grvAud`, errors, { nullable: true, min: 0 });
    if (v !== undefined) out.grvAud = v;
  }
  if (!partial || hasOwn(raw, 'tdcAud')) {
    const v = validateNumberField(raw.tdcAud, `${basePath}.tdcAud`, errors, { nullable: true, min: 0 });
    if (v !== undefined) out.tdcAud = v;
  }
  if (!partial || hasOwn(raw, 'buildCostPerSqmAud')) {
    const v = validateNumberField(raw.buildCostPerSqmAud, `${basePath}.buildCostPerSqmAud`, errors, {
      nullable: true,
      min: 0,
    });
    if (v !== undefined) out.buildCostPerSqmAud = v;
  }
  if (!partial || hasOwn(raw, 'rlvAud')) {
    const v = validateNumberField(raw.rlvAud, `${basePath}.rlvAud`, errors, { nullable: true });
    if (v !== undefined) out.rlvAud = v;
  }
  if (!partial || hasOwn(raw, 'marginPct')) {
    const v = validateNumberField(raw.marginPct, `${basePath}.marginPct`, errors, { nullable: true });
    if (v !== undefined) out.marginPct = v;
  }

  return errors.length ? { ok: false, errors } : { ok: true, value: out };
}

export function validateDocuments(raw, { partial = false, strict = true, basePath = 'documents' } = {}) {
  const guard = guardRootObject(raw, basePath);
  if (guard) return guard;

  const errors = [];
  checkUnknownKeys(raw, SECTION_KEY_SETS.documents, basePath, strict, errors);
  const out = {};

  if (!partial || hasOwn(raw, 'items')) {
    if (!Array.isArray(raw.items)) {
      addError(errors, `${basePath}.items`, 'invalid_type', `Field "${basePath}.items" must be an array.`);
    } else if (raw.items.length > MAX_DOCUMENT_ITEMS) {
      addError(
        errors,
        `${basePath}.items`,
        'too_many_items',
        `Field "${basePath}.items" may contain at most ${MAX_DOCUMENT_ITEMS} records.`,
      );
    } else {
      const items = [];
      for (let i = 0; i < raw.items.length; i += 1) {
        const item = raw.items[i];
        const itemPath = `${basePath}.items[${i}]`;
        if (!isPlainObject(item)) {
          addError(errors, itemPath, 'invalid_type', `Document record at "${itemPath}" must be an object.`);
          continue;
        }
        checkUnknownKeys(item, DOCUMENT_ITEM_KEYS, itemPath, strict, errors);
        const id = validateStringField(item.id, `${itemPath}.id`, errors, { minLen: 1, maxLen: 80 });
        const title = validateStringField(item.title, `${itemPath}.title`, errors, { minLen: 1, maxLen: 160 });
        const kind = validateStringField(item.kind, `${itemPath}.kind`, errors, {
          nullable: true,
          minLen: 1,
          maxLen: 64,
        });
        const status = validateEnumField(item.status, DOC_STATUS_SET, `${itemPath}.status`, errors, {
          nullable: false,
          label: 'document status',
        });
        const updatedAt = validateTimestampField(item.updatedAt, `${itemPath}.updatedAt`, errors);

        let signedPdfSha256;
        if (item.signedPdfSha256 === null) {
          if (status === 'signed') {
            addError(
              errors,
              `${itemPath}.signedPdfSha256`,
              'missing_fingerprint',
              'A signed document must include a 64-character lowercase SHA-256 hex fingerprint.',
            );
          } else {
            signedPdfSha256 = null;
          }
        } else if (isSha256Hex(item.signedPdfSha256)) {
          signedPdfSha256 = item.signedPdfSha256;
        } else {
          addError(
            errors,
            `${itemPath}.signedPdfSha256`,
            'invalid_sha256',
            `Field "${itemPath}.signedPdfSha256" must be a 64-character lowercase hexadecimal SHA-256 digest or null.`,
          );
        }

        if (
          id !== undefined &&
          title !== undefined &&
          kind !== undefined &&
          status !== undefined &&
          signedPdfSha256 !== undefined &&
          updatedAt !== undefined
        ) {
          items.push({ id, title, kind, status, signedPdfSha256, updatedAt });
        }
      }
      out.items = items;
    }
  }

  return errors.length ? { ok: false, errors } : { ok: true, value: out };
}

export function validateLearning(raw, { partial = false, strict = true, basePath = 'learning' } = {}) {
  const guard = guardRootObject(raw, basePath);
  if (guard) return guard;

  const errors = [];
  checkUnknownKeys(raw, SECTION_KEY_SETS.learning, basePath, strict, errors);
  const out = {};

  if (!partial || hasOwn(raw, 'completedSkills')) {
    if (!Array.isArray(raw.completedSkills)) {
      addError(
        errors,
        `${basePath}.completedSkills`,
        'invalid_type',
        `Field "${basePath}.completedSkills" must be an array.`,
      );
    } else if (raw.completedSkills.length > MAX_LEARNING_SKILLS) {
      addError(
        errors,
        `${basePath}.completedSkills`,
        'too_many_items',
        `Field "${basePath}.completedSkills" may contain at most ${MAX_LEARNING_SKILLS} entries.`,
      );
    } else {
      const completedSkills = [];
      for (let i = 0; i < raw.completedSkills.length; i += 1) {
        const entry = raw.completedSkills[i];
        const entryPath = `${basePath}.completedSkills[${i}]`;
        if (!isPlainObject(entry)) {
          addError(errors, entryPath, 'invalid_type', `Completed skill record at "${entryPath}" must be an object.`);
          continue;
        }
        checkUnknownKeys(entry, LEARNING_SKILL_KEYS, entryPath, strict, errors);
        const skillId = validateStringField(entry.skillId, `${entryPath}.skillId`, errors, {
          minLen: 1,
          maxLen: 80,
        });
        const title = validateStringField(entry.title, `${entryPath}.title`, errors, {
          minLen: 1,
          maxLen: 160,
        });
        const discipline = validateStringField(entry.discipline, `${entryPath}.discipline`, errors, {
          nullable: true,
          minLen: 1,
          maxLen: 80,
        });
        const completedAt = validateTimestampField(entry.completedAt, `${entryPath}.completedAt`, errors);

        if (
          skillId !== undefined &&
          title !== undefined &&
          discipline !== undefined &&
          completedAt !== undefined
        ) {
          completedSkills.push({ skillId, title, discipline, completedAt });
        }
      }
      out.completedSkills = completedSkills;
    }
  }

  return errors.length ? { ok: false, errors } : { ok: true, value: out };
}

export function validateFieldProvenance(raw, { strict = true, basePath = 'provenance' } = {}) {
  const guard = guardRootObject(raw, basePath);
  if (guard) return guard;

  const errors = [];
  checkUnknownKeys(raw, PROVENANCE_ENTRY_KEYS, basePath, strict, errors);

  const actorKind = validateEnumField(raw.actorKind, ACTOR_KIND_SET, `${basePath}.actorKind`, errors, {
    nullable: false,
    label: 'provenance actor kind',
  });
  const actorId = validateStringField(raw.actorId, `${basePath}.actorId`, errors, { minLen: 1, maxLen: 80 });
  const at = validateTimestampField(raw.at, `${basePath}.at`, errors);
  const source = validateStringField(raw.source, `${basePath}.source`, errors, { minLen: 1, maxLen: 200 });
  const confidence = validateEnumField(raw.confidence, CONFIDENCE_SET, `${basePath}.confidence`, errors, {
    nullable: false,
    label: 'provenance confidence level',
  });

  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    value: { actorKind, actorId, at, source, confidence },
  };
}

export function validateProvenance(raw, { strict = true, basePath = 'provenance' } = {}) {
  const guard = guardRootObject(raw, basePath);
  if (guard) return guard;

  const errors = [];
  const out = {};

  for (const [fieldPath, entry] of Object.entries(raw)) {
    if (!PROVENANCE_PATH_SET.has(fieldPath)) {
      if (strict) {
        addError(
          errors,
          `${basePath}.${fieldPath}`,
          'unknown_provenance_path',
          `Provenance key "${fieldPath}" is not a recognised Schema v2 field path.`,
        );
      }
      continue;
    }
    const res = validateFieldProvenance(entry, {
      strict,
      basePath: `${basePath}.${fieldPath}`,
    });
    if (!res.ok) {
      errors.push(...res.errors);
    } else {
      out[fieldPath] = res.value;
    }
  }

  return errors.length ? { ok: false, errors } : { ok: true, value: out };
}

const SECTION_VALIDATORS = Object.freeze({
  identity: validateIdentity,
  site: validateSite,
  environment: validateEnvironment,
  terrain: validateTerrain,
  design: validateDesign,
  feasibility: validateFeasibility,
  documents: validateDocuments,
  learning: validateLearning,
});

/**
 * Validates a complete nine-section Schema v2 project record.
 * - strict: true (default) rejects unknown keys (used for canonical records and golden fixtures).
 * - strict: false ignores unknown additive keys (used when 2.x apps read OS_INIT / OS_PROJECT_SYNC).
 */
export function validateProjectV2(raw, { strict = true } = {}) {
  const guard = guardRootObject(raw, '');
  if (guard) return guard;

  const errors = [];
  checkUnknownKeys(raw, PROJECT_SECTION_SET, '', strict, errors);
  const out = {};

  for (const section of DATA_SECTIONS) {
    const res = SECTION_VALIDATORS[section](raw[section], {
      partial: false,
      strict,
      basePath: section,
    });
    if (!res.ok) {
      errors.push(...res.errors);
    } else {
      out[section] = res.value;
    }
  }

  const provRes = validateProvenance(raw.provenance, { strict, basePath: 'provenance' });
  if (!provRes.ok) {
    errors.push(...provRes.errors);
  } else {
    out.provenance = provRes.value;
  }

  return errors.length ? { ok: false, errors } : { ok: true, value: out };
}

/**
 * Validates a Schema v2 PROJECT_PATCH payload proposed by a writer.
 * Strict unknown-key rejection is always enforced by default where the desktop
 * accepts a patch from an app.
 */
export function validateProjectPatchV2(raw, { writerId = null, strict = true } = {}) {
  const guard = guardRootObject(raw, 'patch');
  if (guard) return guard;

  const errors = [];
  const keys = Object.keys(raw);
  if (keys.length === 0) {
    addError(errors, 'patch', 'empty_patch', 'Patch must include at least one section to update.');
    return { ok: false, errors };
  }

  const out = {};
  for (const key of keys) {
    if (!PROJECT_SECTION_SET.has(key)) {
      if (strict) {
        addError(errors, `patch.${key}`, 'unknown_key', `Unknown section "${key}" is not part of Schema v2.`);
      }
      continue;
    }

    if (key === 'provenance') {
      const provRes = validateProvenance(raw.provenance, {
        strict,
        basePath: 'patch.provenance',
      });
      if (!provRes.ok) {
        errors.push(...provRes.errors);
      } else {
        if (writerId) {
          for (const fieldPath of Object.keys(provRes.value)) {
            const section = fieldPath.split('.')[0];
            const owners = SECTION_OWNERS[section] || [];
            if (!owners.includes(writerId)) {
              addError(
                errors,
                `patch.provenance.${fieldPath}`,
                'unauthorised_section',
                `Writer "${writerId}" is not permitted to record provenance for section "${section}".`,
              );
            }
          }
        }
        out.provenance = provRes.value;
      }
      continue;
    }

    if (DATA_SECTION_SET.has(key)) {
      if (writerId) {
        const owners = SECTION_OWNERS[key] || [];
        if (!owners.includes(writerId)) {
          addError(
            errors,
            `patch.${key}`,
            'unauthorised_section',
            `Writer "${writerId}" is not permitted to modify section "${key}".`,
          );
          continue;
        }
      }
      if (!isPlainObject(raw[key])) {
        addError(errors, `patch.${key}`, 'invalid_type', `Section "${key}" in patch must be an object.`);
        continue;
      }
      if (Object.keys(raw[key]).length === 0) {
        addError(errors, `patch.${key}`, 'empty_section', `Section "${key}" in patch cannot be empty.`);
        continue;
      }
      const res = SECTION_VALIDATORS[key](raw[key], {
        partial: true,
        strict,
        basePath: `patch.${key}`,
      });
      if (!res.ok) {
        errors.push(...res.errors);
      } else {
        out[key] = res.value;
      }
    }
  }

  return errors.length ? { ok: false, errors } : { ok: true, value: out };
}
