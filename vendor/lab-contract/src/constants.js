/* ================= Development Awareness · Lab Contract Constants =================
 * Canonical protocol versions, Schema v2 section metadata, writer ownership matrix,
 * app identifiers, enumerations and payload size bounds.
 * Zero runtime dependencies; safe in browsers and Node.js.
 */

export const PACKAGE_NAME = '@development-awareness/lab-contract';
export const PACKAGE_VERSION = '2.0.0';

export const SCHEMA_VERSION = 2;

export const CURRENT_PROTOCOL_MAJOR = 2;
export const PREVIOUS_PROTOCOL_MAJOR = 1;
export const CURRENT_PROTOCOL_VERSION = '2.0';
export const PREVIOUS_PROTOCOL_VERSION = '1.0';
export const SUPPORTED_PROTOCOL_MAJORS = Object.freeze([
  CURRENT_PROTOCOL_MAJOR,
  PREVIOUS_PROTOCOL_MAJOR,
]);
export const SUPPORTED_PROTOCOL_SPEC = '2.x,1.x';

/** Matches DA-11 bridge-guard.js UTF-8 JSON message byte cap (64 KiB). */
export const MAX_BRIDGE_MESSAGE_BYTES = 65_536;

export const MAX_DOCUMENT_ITEMS = 100;
export const MAX_LEARNING_SKILLS = 100;
export const MAX_OPEN_APP_CONTEXT_KEYS = 16;
export const MAX_ACTIVITY_META_KEYS = 12;

export const DESKTOP_WRITER_ID = 'lab-os';

export const LAB_APP_IDS = Object.freeze([
  'feasolab-au',
  'homelab-au',
  'cutsheet-au',
  'property-ai-academy',
  'signcraft',
]);

export const SYSTEM_APP_IDS = Object.freeze([
  'charter',
  'mail',
  'site-hub',
  'terminal',
]);

export const OPEN_APP_TARGET_IDS = Object.freeze([
  ...LAB_APP_IDS,
  ...SYSTEM_APP_IDS,
]);

export const PROJECT_WRITER_IDS = Object.freeze([
  DESKTOP_WRITER_ID,
  ...LAB_APP_IDS,
]);

export const APP_ALIASES = Object.freeze({
  'feaso-os': 'feasolab-au',
  feaso: 'feasolab-au',
  feasolab: 'feasolab-au',
  'feaso.lab': 'feasolab-au',
  home: 'homelab-au',
  homelab: 'homelab-au',
  'home.lab': 'homelab-au',
  cutsheet: 'cutsheet-au',
  cutsheetlab: 'cutsheet-au',
  maplab: 'cutsheet-au',
  'cutsheet.lab': 'cutsheet-au',
  academy: 'property-ai-academy',
  academylab: 'property-ai-academy',
  'academy.lab': 'property-ai-academy',
  sign: 'signcraft',
  'sign-lab': 'signcraft',
  signlab: 'signcraft',
  'sign.lab': 'signcraft',
  hub: 'site-hub',
  'site-hub': 'site-hub',
  charter: 'charter',
  mail: 'mail',
  'mail.lab': 'mail',
  contact: 'mail',
  terminal: 'terminal',
  'devaware-os': DESKTOP_WRITER_ID,
  'lab-os': DESKTOP_WRITER_ID,
});

const CANONICAL_TARGET_SET = new Set(OPEN_APP_TARGET_IDS);
const LAB_APP_ID_SET = new Set(LAB_APP_IDS);
const PROJECT_WRITER_ID_SET = new Set(PROJECT_WRITER_IDS);

/**
 * Resolves a canonical Lab or system app ID (or desktop writer ID) from a raw string,
 * accepting legacy aliases only when allowAliases is true.
 */
export function resolveCanonicalAppId(raw, { allowAliases = true } = {}) {
  if (typeof raw !== 'string') return null;
  const key = raw.trim().toLowerCase();
  if (!key) return null;
  if (CANONICAL_TARGET_SET.has(key) || key === DESKTOP_WRITER_ID) {
    return key;
  }
  if (!allowAliases) return null;
  return Object.prototype.hasOwnProperty.call(APP_ALIASES, key)
    ? APP_ALIASES[key]
    : null;
}

export function isLabAppId(value) {
  return typeof value === 'string' && LAB_APP_ID_SET.has(value);
}

export function isProjectWriterId(value) {
  return typeof value === 'string' && PROJECT_WRITER_ID_SET.has(value);
}

export const DATA_SECTIONS = Object.freeze([
  'identity',
  'site',
  'environment',
  'terrain',
  'design',
  'feasibility',
  'documents',
  'learning',
]);

export const PROJECT_SECTIONS = Object.freeze([
  ...DATA_SECTIONS,
  'provenance',
]);

/**
 * Single-writer section ownership table.
 * Each app may propose changes only to the sections it owns; desktop ('lab-os')
 * is the sole writer of the canonical project record and owns identity/preset writes.
 */
export const SECTION_OWNERS = Object.freeze({
  identity: Object.freeze([DESKTOP_WRITER_ID]),
  site: Object.freeze(['cutsheet-au', DESKTOP_WRITER_ID]),
  environment: Object.freeze(['cutsheet-au', DESKTOP_WRITER_ID]),
  terrain: Object.freeze(['cutsheet-au', DESKTOP_WRITER_ID]),
  design: Object.freeze(['homelab-au', DESKTOP_WRITER_ID]),
  feasibility: Object.freeze(['feasolab-au', DESKTOP_WRITER_ID]),
  documents: Object.freeze(['signcraft', DESKTOP_WRITER_ID]),
  learning: Object.freeze(['property-ai-academy', DESKTOP_WRITER_ID]),
});

export const SECTION_READERS = Object.freeze({
  identity: Object.freeze([...PROJECT_WRITER_IDS]),
  site: Object.freeze([...PROJECT_WRITER_IDS]),
  environment: Object.freeze([
    DESKTOP_WRITER_ID,
    'cutsheet-au',
    'homelab-au',
    'feasolab-au',
    'property-ai-academy',
  ]),
  terrain: Object.freeze([
    DESKTOP_WRITER_ID,
    'cutsheet-au',
    'homelab-au',
    'feasolab-au',
  ]),
  design: Object.freeze([
    DESKTOP_WRITER_ID,
    'homelab-au',
    'feasolab-au',
    'signcraft',
    'property-ai-academy',
  ]),
  feasibility: Object.freeze([
    DESKTOP_WRITER_ID,
    'feasolab-au',
    'homelab-au',
    'signcraft',
    'property-ai-academy',
  ]),
  documents: Object.freeze([...PROJECT_WRITER_IDS]),
  learning: Object.freeze([DESKTOP_WRITER_ID, 'property-ai-academy']),
  provenance: Object.freeze([...PROJECT_WRITER_IDS]),
});

export const SECTION_FIELD_NAMES = Object.freeze({
  identity: Object.freeze([
    'id',
    'name',
    'owner',
    'revision',
    'schemaVersion',
    'createdAt',
    'updatedAt',
  ]),
  site: Object.freeze([
    'address',
    'lga',
    'state',
    'coordinates',
    'mgaZone',
    'lotPlan',
    'grossAreaSqm',
    'netAreaSqm',
  ]),
  environment: Object.freeze([
    'bal',
    'floodOverlay',
    'windRegion',
    'climateZone',
    'solarHours',
  ]),
  terrain: Object.freeze([
    'cutM3',
    'fillM3',
    'netBalanceM3',
    'fflAhdM',
  ]),
  design: Object.freeze([
    'yield',
    'gfaSqm',
    'nsaSqm',
    'siteCoveragePct',
    'heightM',
    'storeys',
    'carBays',
    'chosenOption',
  ]),
  feasibility: Object.freeze([
    'grvAud',
    'tdcAud',
    'buildCostPerSqmAud',
    'rlvAud',
    'marginPct',
  ]),
  documents: Object.freeze(['items']),
  learning: Object.freeze(['completedSkills']),
});

export const PROVENANCE_FIELD_PATHS = Object.freeze(
  DATA_SECTIONS.flatMap((section) =>
    SECTION_FIELD_NAMES[section].map((field) => `${section}.${field}`),
  ),
);

export const AUSTRALIAN_STATES = Object.freeze([
  'NSW',
  'VIC',
  'QLD',
  'WA',
  'SA',
  'TAS',
  'ACT',
  'NT',
]);

export const BAL_RATINGS = Object.freeze([
  'BAL-LOW',
  'BAL-12.5',
  'BAL-19',
  'BAL-29',
  'BAL-40',
  'BAL-FZ',
]);

export const WIND_REGIONS = Object.freeze(['A', 'B', 'C', 'D']);

export const DOCUMENT_STATUSES = Object.freeze([
  'draft',
  'sent',
  'partially-signed',
  'signed',
  'voided',
  'expired',
]);

export const PROVENANCE_ACTOR_KINDS = Object.freeze(['app', 'person', 'ai']);

export const PROVENANCE_CONFIDENCE_LEVELS = Object.freeze([
  'verified',
  'high',
  'medium',
  'low',
]);

export const THEME_MODES = Object.freeze(['dark', 'light']);

export const TOAST_LEVELS = Object.freeze([
  'info',
  'success',
  'warning',
  'error',
]);

export const RENDER_STATE_REASONS = Object.freeze([
  'focus',
  'blur',
  'minimize',
  'restore',
  'init',
]);

export const PATCH_REJECT_REASONS = Object.freeze([
  'unauthorised_section',
  'validation_failed',
  'stale_revision',
]);

/** Seven canonical Desktop -> App message types (OS_PAYLOAD removed in v2). */
export const HOST_TO_CHILD_MESSAGE_TYPES = Object.freeze([
  'OS_INIT',
  'OS_PROJECT_SYNC',
  'OS_THEME_SYNC',
  'OS_AUTH_HANDOFF',
  'OS_AUTH_SIGN_OUT',
  'OS_RENDER_STATE',
  'OS_PATCH_REJECTED',
]);

/** Seven canonical App -> Desktop message types. */
export const CHILD_TO_HOST_MESSAGE_TYPES = Object.freeze([
  'APP_READY',
  'PROJECT_PATCH',
  'OPEN_APP',
  'NOTIFY',
  'APP_FOCUS',
  'APP_ACTIVITY',
  'REQUEST_AUTH',
]);

export const REMOVED_V1_MESSAGE_TYPES = Object.freeze(['OS_PAYLOAD']);

export const FORBIDDEN_KEYS = Object.freeze([
  '__proto__',
  'constructor',
  'prototype',
]);
