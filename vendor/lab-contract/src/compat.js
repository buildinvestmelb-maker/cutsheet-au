/* ================= Development Awareness · Protocol v1 <-> v2 Compatibility =================
 * Bidirectional adapters between legacy v1 SiteProject / 1.x bridge messages and canonical
 * Schema v2 / 2.x protocol messages.
 *
 * Also exposes createDesktopProtocolAdapter() so PR 2 can drop in the temporary
 * unversioned-1.0 shim cleanly (at most one warning per window, while unknown versions
 * such as 3.0 always fail and log an error).
 */

import {
  AUSTRALIAN_STATES,
  BAL_RATINGS,
  CURRENT_PROTOCOL_MAJOR,
  DESKTOP_WRITER_ID,
  MAX_BRIDGE_MESSAGE_BYTES,
  PREVIOUS_PROTOCOL_MAJOR,
  PREVIOUS_PROTOCOL_VERSION,
  SCHEMA_VERSION,
  TOAST_LEVELS,
  WIND_REGIONS,
  resolveCanonicalAppId,
} from './constants.js';
import { getMga2020FromLng, getMgaEpsgFromZone } from './geo.js';
import {
  formatUnsupportedProtocolError,
  logUnsupportedProtocolError,
  validateChildToHostMessage,
  validateProtocolVersion,
} from './messages.js';
import {
  findForbiddenKeyPath,
  isIsoTimestamp,
  isPlainObject,
  measureUtf8JsonBytes,
  validateProjectV2,
} from './schema.js';

const STATE_SET = new Set(AUSTRALIAN_STATES);
const BAL_SET = new Set(BAL_RATINGS);
const WIND_SET = new Set(WIND_REGIONS);
const TOAST_SET = new Set(TOAST_LEVELS);

function cleanString(value, maxLen) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, maxLen) : null;
}

function cleanNumber(value, { integer = false, min = -Infinity, max = Infinity, exclusiveMin = null } = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (integer && !Number.isInteger(value)) return null;
  if (exclusiveMin !== null && value <= exclusiveMin) return null;
  if (value < min || value > max) return null;
  return value;
}

function makeProvenance(actorId, at, source) {
  return {
    actorKind: 'app',
    actorId,
    at,
    source,
    confidence: 'medium',
  };
}

/**
 * Migrates a legacy v1 SiteProject (computer.js localStorage or 1.x wire shape)
 * into a canonical nine-section Schema v2 ProjectV2.
 * Heavy GeoJSON blobs and non-v2 fields (such as equityIrrPct) are omitted.
 */
export function projectV1ToV2(
  v1Project,
  { nowIso = new Date().toISOString(), actorId = DESKTOP_WRITER_ID, source = 'v1-migration' } = {},
) {
  const forbidden = findForbiddenKeyPath(v1Project, 'v1Project');
  if (forbidden) {
    return {
      ok: false,
      errors: [{ path: forbidden, code: 'forbidden_key', message: `Forbidden key "${forbidden}" is not permitted.` }],
    };
  }
  if (!isPlainObject(v1Project)) {
    return {
      ok: false,
      errors: [{ path: 'v1Project', code: 'invalid_type', message: 'Legacy v1 project must be a plain object.' }],
    };
  }

  const loc = isPlainObject(v1Project.location) ? v1Project.location : {};
  const geo = isPlainObject(v1Project.geometry) ? v1Project.geometry : {};
  const ew = isPlainObject(v1Project.earthworks) ? v1Project.earthworks : {};
  const mass = isPlainObject(v1Project.massing) ? v1Project.massing : {};
  const env = isPlainObject(v1Project.environment) ? v1Project.environment : {};
  const feas = isPlainObject(v1Project.feasibility) ? v1Project.feasibility : {};

  const id = cleanString(v1Project.id || v1Project.projectId, 80);
  const name = cleanString(v1Project.name, 120);
  const state = typeof loc.state === 'string' && STATE_SET.has(loc.state) ? loc.state : null;
  if (!id || !name || !state) {
    return {
      ok: false,
      errors: [
        {
          path: 'v1Project',
          code: 'missing_required_fields',
          message: 'Legacy v1 project requires id/projectId, name and location.state.',
        },
      ],
    };
  }

  const updatedAt = isIsoTimestamp(v1Project.updatedAt) ? v1Project.updatedAt : nowIso;
  const lat = cleanNumber(loc.lat, { min: -90, max: 90 });
  const lng = cleanNumber(loc.lng, { min: -180, max: 180 });
  const coordinates = lat !== null && lng !== null ? { lat, lng } : null;
  let mgaZone = cleanNumber(loc.mgaZone, { integer: true, min: 49, max: 56 });
  if (mgaZone === null && coordinates) {
    mgaZone = getMga2020FromLng(coordinates.lng)?.mgaZone ?? null;
  }

  const grossAreaSqm = cleanNumber(geo.grossAreaSqm, { exclusiveMin: 0 });
  let netAreaSqm = cleanNumber(geo.netDevelopableAreaSqm, { exclusiveMin: 0 });
  if (grossAreaSqm !== null && netAreaSqm !== null && netAreaSqm > grossAreaSqm) {
    netAreaSqm = null;
  }

  const yieldRaw = mass.dwellingYield ?? mass.lotYield;
  const yieldVal = cleanNumber(yieldRaw, { integer: true, min: 0 });
  const carBaysRaw = mass.carBays ?? mass.parkingBays;
  const carBays = cleanNumber(carBaysRaw, { integer: true, min: 0 });

  const project = {
    identity: {
      id,
      name,
      owner: null,
      revision: 1,
      schemaVersion: SCHEMA_VERSION,
      createdAt: updatedAt,
      updatedAt,
    },
    site: {
      address: cleanString(loc.address, 240),
      lga: cleanString(loc.lga, 120),
      state,
      coordinates,
      mgaZone,
      lotPlan: cleanString(geo.parcelId, 80),
      grossAreaSqm,
      netAreaSqm,
    },
    environment: {
      bal: typeof env.bushfireAttackLevel === 'string' && BAL_SET.has(env.bushfireAttackLevel)
        ? env.bushfireAttackLevel
        : null,
      floodOverlay: typeof env.floodOverlay === 'boolean' ? env.floodOverlay : null,
      windRegion: typeof env.windRegion === 'string' && WIND_SET.has(env.windRegion)
        ? env.windRegion
        : null,
      climateZone: cleanString(env.climateZone, 80),
      solarHours: cleanNumber(env.solarExposureHrs, { min: 0, max: 24 }),
    },
    terrain: {
      cutM3: cleanNumber(ew.cutVolumeM3, { min: 0 }),
      fillM3: cleanNumber(ew.fillVolumeM3, { min: 0 }),
      netBalanceM3: cleanNumber(ew.netBalanceM3),
      fflAhdM: cleanNumber(ew.finishedFloorLevelAHD),
    },
    design: {
      yield: yieldVal,
      gfaSqm: cleanNumber(mass.grossFloorAreaSqm, { min: 0 }),
      nsaSqm: cleanNumber(mass.netSaleableAreaSqm, { min: 0 }),
      siteCoveragePct: cleanNumber(mass.siteCoveragePct, { min: 0, max: 100 }),
      heightM: cleanNumber(mass.maxHeightM, { min: 0 }),
      storeys: cleanNumber(mass.storeys, { integer: true, min: 1 }),
      carBays,
      chosenOption: null,
    },
    feasibility: {
      grvAud: cleanNumber(feas.grossRealisationAud, { min: 0 }),
      tdcAud: cleanNumber(feas.totalDevelopmentCostAud, { min: 0 }),
      buildCostPerSqmAud: cleanNumber(feas.constructionCostPerSqmAud, { min: 0 }),
      rlvAud: cleanNumber(feas.residualLandValueAud),
      marginPct: cleanNumber(feas.devMarginPct),
    },
    documents: {
      items: [],
    },
    learning: {
      completedSkills: [],
    },
    provenance: {},
  };

  for (const section of ['identity', 'site', 'environment', 'terrain', 'design', 'feasibility']) {
    for (const [field, val] of Object.entries(project[section])) {
      if (val !== null) {
        project.provenance[`${section}.${field}`] = makeProvenance(actorId, updatedAt, source);
      }
    }
  }

  return validateProjectV2(project, { strict: true });
}

/**
 * Projects a canonical Schema v2 ProjectV2 into the legacy v1 SiteProject wire shape
 * consumed by 1.x apps during rolling migration.
 */
export function projectV2ToV1(v2Project) {
  const location = {
    state: v2Project.site.state,
    ...(v2Project.site.address !== null ? { address: v2Project.site.address } : {}),
    ...(v2Project.site.lga !== null ? { lga: v2Project.site.lga } : {}),
    ...(v2Project.site.coordinates !== null
      ? {
          lat: v2Project.site.coordinates.lat,
          lng: v2Project.site.coordinates.lng,
        }
      : {}),
    ...(v2Project.site.mgaZone !== null
      ? {
          mgaZone: v2Project.site.mgaZone,
          mgaEpsg: getMgaEpsgFromZone(v2Project.site.mgaZone),
        }
      : {}),
  };

  const geometry = {
    ...(v2Project.site.lotPlan !== null ? { parcelId: v2Project.site.lotPlan } : {}),
    ...(v2Project.site.grossAreaSqm !== null ? { grossAreaSqm: v2Project.site.grossAreaSqm } : {}),
    ...(v2Project.site.netAreaSqm !== null ? { netDevelopableAreaSqm: v2Project.site.netAreaSqm } : {}),
  };

  const earthworks = {
    ...(v2Project.terrain.cutM3 !== null ? { cutVolumeM3: v2Project.terrain.cutM3 } : {}),
    ...(v2Project.terrain.fillM3 !== null ? { fillVolumeM3: v2Project.terrain.fillM3 } : {}),
    ...(v2Project.terrain.netBalanceM3 !== null ? { netBalanceM3: v2Project.terrain.netBalanceM3 } : {}),
    ...(v2Project.terrain.fflAhdM !== null ? { finishedFloorLevelAHD: v2Project.terrain.fflAhdM } : {}),
  };

  const massing = {
    ...(v2Project.design.yield !== null ? { dwellingYield: v2Project.design.yield } : {}),
    ...(v2Project.design.gfaSqm !== null ? { grossFloorAreaSqm: v2Project.design.gfaSqm } : {}),
    ...(v2Project.design.nsaSqm !== null ? { netSaleableAreaSqm: v2Project.design.nsaSqm } : {}),
    ...(v2Project.design.siteCoveragePct !== null ? { siteCoveragePct: v2Project.design.siteCoveragePct } : {}),
    ...(v2Project.design.heightM !== null ? { maxHeightM: v2Project.design.heightM } : {}),
    ...(v2Project.design.storeys !== null ? { storeys: v2Project.design.storeys } : {}),
    ...(v2Project.design.carBays !== null ? { carBays: v2Project.design.carBays } : {}),
  };

  const environment = {
    ...(v2Project.environment.bal !== null ? { bushfireAttackLevel: v2Project.environment.bal } : {}),
    ...(v2Project.environment.floodOverlay !== null ? { floodOverlay: v2Project.environment.floodOverlay } : {}),
    ...(v2Project.environment.windRegion !== null ? { windRegion: v2Project.environment.windRegion } : {}),
    ...(v2Project.environment.climateZone !== null ? { climateZone: v2Project.environment.climateZone } : {}),
    ...(v2Project.environment.solarHours !== null ? { solarExposureHrs: v2Project.environment.solarHours } : {}),
  };

  const feasibility = {
    ...(v2Project.feasibility.grvAud !== null ? { grossRealisationAud: v2Project.feasibility.grvAud } : {}),
    ...(v2Project.feasibility.tdcAud !== null ? { totalDevelopmentCostAud: v2Project.feasibility.tdcAud } : {}),
    ...(v2Project.feasibility.buildCostPerSqmAud !== null
      ? { constructionCostPerSqmAud: v2Project.feasibility.buildCostPerSqmAud }
      : {}),
    ...(v2Project.feasibility.rlvAud !== null ? { residualLandValueAud: v2Project.feasibility.rlvAud } : {}),
    ...(v2Project.feasibility.marginPct !== null ? { devMarginPct: v2Project.feasibility.marginPct } : {}),
  };

  return {
    id: v2Project.identity.id,
    projectId: v2Project.identity.id,
    name: v2Project.identity.name,
    updatedAt: v2Project.identity.updatedAt,
    location,
    geometry,
    ...(Object.keys(earthworks).length ? { earthworks } : {}),
    ...(Object.keys(massing).length ? { massing } : {}),
    ...(Object.keys(environment).length ? { environment } : {}),
    ...(Object.keys(feasibility).length ? { feasibility } : {}),
  };
}

/**
 * Translates a legacy 1.x PROJECT_PATCH payload into a Schema v2 patch plus provenance.
 * Heavy detail (such as GeoJSON boundaries) and dropped v1 fields (such as equityIrrPct)
 * are recorded in skippedLegacyFields and omitted from the v2 patch.
 */
export function patchV1ToV2(
  v1Patch,
  senderId = DESKTOP_WRITER_ID,
  { nowIso = new Date().toISOString(), source = 'legacy-v1-patch' } = {},
) {
  const forbidden = findForbiddenKeyPath(v1Patch, 'patch');
  if (forbidden) {
    return {
      ok: false,
      errors: [{ path: forbidden, code: 'forbidden_key', message: `Forbidden key "${forbidden}" is not permitted.` }],
    };
  }
  if (!isPlainObject(v1Patch)) {
    return {
      ok: false,
      errors: [{ path: 'patch', code: 'invalid_type', message: 'Legacy v1 patch must be a plain object.' }],
    };
  }

  const patch = {};
  const provenance = {};
  const skippedLegacyFields = [];

  const setField = (section, field, value) => {
    if (!patch[section]) patch[section] = {};
    patch[section][field] = value;
    provenance[`${section}.${field}`] = makeProvenance(senderId, nowIso, source);
  };

  if (typeof v1Patch.name === 'string') {
    const cleanName = cleanString(v1Patch.name, 120);
    if (cleanName) setField('identity', 'name', cleanName);
  }

  if (isPlainObject(v1Patch.location)) {
    const loc = v1Patch.location;
    if (loc.address !== undefined) {
      const v = cleanString(loc.address, 240);
      if (v) setField('site', 'address', v);
    }
    if (loc.lga !== undefined) {
      const v = cleanString(loc.lga, 120);
      if (v) setField('site', 'lga', v);
    }
    if (typeof loc.state === 'string' && STATE_SET.has(loc.state)) {
      setField('site', 'state', loc.state);
    }
    const lat = cleanNumber(loc.lat, { min: -90, max: 90 });
    const lng = cleanNumber(loc.lng, { min: -180, max: 180 });
    if (lat !== null && lng !== null) {
      setField('site', 'coordinates', { lat, lng });
      const mga = cleanNumber(loc.mgaZone, { integer: true, min: 49, max: 56 }) ??
        getMga2020FromLng(lng)?.mgaZone ?? null;
      if (mga !== null) setField('site', 'mgaZone', mga);
    } else if (loc.mgaZone !== undefined) {
      const mga = cleanNumber(loc.mgaZone, { integer: true, min: 49, max: 56 });
      if (mga !== null) setField('site', 'mgaZone', mga);
    }
  }

  if (isPlainObject(v1Patch.geometry)) {
    const geo = v1Patch.geometry;
    if (geo.parcelId !== undefined) {
      const v = cleanString(geo.parcelId, 80);
      if (v) setField('site', 'lotPlan', v);
    }
    if (geo.grossAreaSqm !== undefined) {
      const v = cleanNumber(geo.grossAreaSqm, { exclusiveMin: 0 });
      if (v !== null) setField('site', 'grossAreaSqm', v);
    }
    if (geo.netDevelopableAreaSqm !== undefined) {
      const v = cleanNumber(geo.netDevelopableAreaSqm, { exclusiveMin: 0 });
      if (v !== null) setField('site', 'netAreaSqm', v);
    }
    for (const heavyKey of ['boundaryGeoJson', 'exclusionMasksGeoJson']) {
      if (geo[heavyKey] !== undefined) skippedLegacyFields.push(`geometry.${heavyKey}`);
    }
  }

  if (isPlainObject(v1Patch.earthworks)) {
    const ew = v1Patch.earthworks;
    if (ew.cutVolumeM3 !== undefined) {
      const v = cleanNumber(ew.cutVolumeM3, { min: 0 });
      if (v !== null) setField('terrain', 'cutM3', v);
    }
    if (ew.fillVolumeM3 !== undefined) {
      const v = cleanNumber(ew.fillVolumeM3, { min: 0 });
      if (v !== null) setField('terrain', 'fillM3', v);
    }
    if (ew.netBalanceM3 !== undefined) {
      const v = cleanNumber(ew.netBalanceM3);
      if (v !== null) setField('terrain', 'netBalanceM3', v);
    }
    if (ew.finishedFloorLevelAHD !== undefined) {
      const v = cleanNumber(ew.finishedFloorLevelAHD);
      if (v !== null) setField('terrain', 'fflAhdM', v);
    }
  }

  if (isPlainObject(v1Patch.massing)) {
    const m = v1Patch.massing;
    const yieldRaw = m.dwellingYield ?? m.lotYield;
    if (yieldRaw !== undefined) {
      const v = cleanNumber(yieldRaw, { integer: true, min: 0 });
      if (v !== null) setField('design', 'yield', v);
    }
    if (m.grossFloorAreaSqm !== undefined) {
      const v = cleanNumber(m.grossFloorAreaSqm, { min: 0 });
      if (v !== null) setField('design', 'gfaSqm', v);
    }
    if (m.netSaleableAreaSqm !== undefined) {
      const v = cleanNumber(m.netSaleableAreaSqm, { min: 0 });
      if (v !== null) setField('design', 'nsaSqm', v);
    }
    if (m.siteCoveragePct !== undefined) {
      const v = cleanNumber(m.siteCoveragePct, { min: 0, max: 100 });
      if (v !== null) setField('design', 'siteCoveragePct', v);
    }
    if (m.maxHeightM !== undefined) {
      const v = cleanNumber(m.maxHeightM, { min: 0 });
      if (v !== null) setField('design', 'heightM', v);
    }
    if (m.storeys !== undefined) {
      const v = cleanNumber(m.storeys, { integer: true, min: 1 });
      if (v !== null) setField('design', 'storeys', v);
    }
    const baysRaw = m.carBays ?? m.parkingBays;
    if (baysRaw !== undefined) {
      const v = cleanNumber(baysRaw, { integer: true, min: 0 });
      if (v !== null) setField('design', 'carBays', v);
    }
    for (const heavyKey of ['footprintsGeoJson', 'generatedLotsGeoJson', 'buildingEnvelopesGeoJson']) {
      if (m[heavyKey] !== undefined) skippedLegacyFields.push(`massing.${heavyKey}`);
    }
  }

  if (isPlainObject(v1Patch.environment)) {
    const e = v1Patch.environment;
    if (typeof e.bushfireAttackLevel === 'string' && BAL_SET.has(e.bushfireAttackLevel)) {
      setField('environment', 'bal', e.bushfireAttackLevel);
    }
    if (typeof e.floodOverlay === 'boolean') {
      setField('environment', 'floodOverlay', e.floodOverlay);
    }
    if (typeof e.windRegion === 'string' && WIND_SET.has(e.windRegion)) {
      setField('environment', 'windRegion', e.windRegion);
    }
    if (e.climateZone !== undefined) {
      const v = cleanString(e.climateZone, 80);
      if (v) setField('environment', 'climateZone', v);
    }
    if (e.solarExposureHrs !== undefined) {
      const v = cleanNumber(e.solarExposureHrs, { min: 0, max: 24 });
      if (v !== null) setField('environment', 'solarHours', v);
    }
  }

  if (isPlainObject(v1Patch.feasibility)) {
    const f = v1Patch.feasibility;
    if (f.grossRealisationAud !== undefined) {
      const v = cleanNumber(f.grossRealisationAud, { min: 0 });
      if (v !== null) setField('feasibility', 'grvAud', v);
    }
    if (f.totalDevelopmentCostAud !== undefined) {
      const v = cleanNumber(f.totalDevelopmentCostAud, { min: 0 });
      if (v !== null) setField('feasibility', 'tdcAud', v);
    }
    if (f.constructionCostPerSqmAud !== undefined) {
      const v = cleanNumber(f.constructionCostPerSqmAud, { min: 0 });
      if (v !== null) setField('feasibility', 'buildCostPerSqmAud', v);
    }
    if (f.residualLandValueAud !== undefined) {
      const v = cleanNumber(f.residualLandValueAud);
      if (v !== null) setField('feasibility', 'rlvAud', v);
    }
    if (f.devMarginPct !== undefined) {
      const v = cleanNumber(f.devMarginPct);
      if (v !== null) setField('feasibility', 'marginPct', v);
    }
    if (f.equityIrrPct !== undefined) {
      skippedLegacyFields.push('feasibility.equityIrrPct');
    }
  }

  if (Object.keys(provenance).length > 0) {
    patch.provenance = provenance;
  }

  return { ok: true, patch, skippedLegacyFields };
}

function formatLegacyUnversionedWarning({ appId = 'unknown', type = 'unknown', origin = 'unknown' }) {
  const safeApp = String(appId || 'unknown').replace(/[\r\n\t\s]+/g, ' ').trim().slice(0, 48);
  const safeType = String(type || 'unknown').replace(/[\r\n\t\s]+/g, ' ').trim().slice(0, 48);
  const safeOrigin = String(origin || 'unknown').replace(/[\r\n\t\s]+/g, ' ').trim().slice(0, 120);
  return `[os-bridge] deprecated unversioned message: treating as protocol ${PREVIOUS_PROTOCOL_VERSION} app=${safeApp} type=${safeType} origin=${safeOrigin}`;
}

/**
 * Resolves the protocol version of an inbound desktop message.
 * - Accepts any 2.x (current) or 1.x (previous).
 * - Rejects unknown versions (such as 3.0 or 0.9) unconditionally with a formatted error log line.
 * - When allowLegacyUnversionedV1 is true (for PR 2's temporary rollout shim), treats an
 *   omitted protocolVersion as 1.0 and emits at most one warning per windowKey.
 */
export function resolveDesktopInboundProtocol(
  rawMessage,
  {
    allowLegacyUnversionedV1 = false,
    windowKey = null,
    warnedWindows = null,
    appId = 'unknown',
    origin = 'unknown',
  } = {},
) {
  const type = isPlainObject(rawMessage) && typeof rawMessage.type === 'string'
    ? rawMessage.type
    : 'unknown';

  if (isPlainObject(rawMessage) && rawMessage.protocolVersion === undefined && allowLegacyUnversionedV1) {
    let warningLine = null;
    const trackKey = windowKey || appId;
    if (!warnedWindows || !warnedWindows.has(trackKey)) {
      if (warnedWindows) warnedWindows.add(trackKey);
      warningLine = formatLegacyUnversionedWarning({ appId, type, origin });
    }
    return {
      ok: true,
      status: 'previous',
      major: PREVIOUS_PROTOCOL_MAJOR,
      minor: 0,
      version: PREVIOUS_PROTOCOL_VERSION,
      legacyUnversioned: true,
      warningLine,
    };
  }

  const check = validateProtocolVersion(
    isPlainObject(rawMessage) ? rawMessage.protocolVersion : undefined,
    { appId, type, origin },
  );
  if (!check.ok) {
    return check;
  }
  return {
    ...check,
    legacyUnversioned: false,
    warningLine: null,
  };
}

function validateLegacyV1Inbound(raw, { senderId, protocolVersion, nowIso }) {
  const type = raw.type;
  switch (type) {
    case 'APP_READY': {
      const resolvedAppId = resolveCanonicalAppId(raw.appId || senderId);
      if (!resolvedAppId) {
        return {
          ok: false,
          reason: 'validation_failed',
          errors: [{ path: 'appId', code: 'invalid_app_id', message: 'Legacy APP_READY requires a recognisable appId.' }],
        };
      }
      return {
        ok: true,
        message: {
          protocolVersion,
          type: 'APP_READY',
          appId: resolvedAppId,
          ...(typeof raw.version === 'string' && raw.version.trim()
            ? { appVersion: raw.version.trim().slice(0, 40) }
            : {}),
        },
      };
    }

    case 'APP_FOCUS': {
      const resolvedAppId = resolveCanonicalAppId(raw.appId || senderId);
      return {
        ok: true,
        message: {
          protocolVersion,
          type: 'APP_FOCUS',
          ...(resolvedAppId ? { appId: resolvedAppId } : {}),
        },
      };
    }

    case 'PROJECT_PATCH': {
      if (!isPlainObject(raw.patch)) {
        return {
          ok: false,
          reason: 'validation_failed',
          errors: [{ path: 'patch', code: 'invalid_type', message: 'Legacy PROJECT_PATCH requires a patch object.' }],
        };
      }
      const adapted = patchV1ToV2(raw.patch, senderId || DESKTOP_WRITER_ID, {
        nowIso,
        source: `legacy-v1-patch (${protocolVersion})`,
      });
      if (!adapted.ok) {
        return { ok: false, reason: 'validation_failed', errors: adapted.errors };
      }
      return {
        ok: true,
        message: {
          protocolVersion,
          type: 'PROJECT_PATCH',
          sourceAppId: resolveCanonicalAppId(raw.sourceAppId || senderId) || senderId || undefined,
          patch: adapted.patch,
          skippedLegacyFields: adapted.skippedLegacyFields,
        },
      };
    }

    case 'OPEN_APP': {
      const targetAppId = resolveCanonicalAppId(raw.targetAppId || raw.appId);
      if (!targetAppId) {
        return {
          ok: false,
          reason: 'validation_failed',
          errors: [{ path: 'targetAppId', code: 'invalid_app_id', message: 'Legacy OPEN_APP requires a recognisable target app.' }],
        };
      }
      return {
        ok: true,
        message: {
          protocolVersion,
          type: 'OPEN_APP',
          targetAppId,
          ...(senderId ? { sourceAppId: senderId } : {}),
        },
      };
    }

    case 'NOTIFY': {
      const title = cleanString(raw.title, 120);
      if (!title) {
        return {
          ok: false,
          reason: 'validation_failed',
          errors: [{ path: 'title', code: 'too_short', message: 'Legacy NOTIFY requires a title.' }],
        };
      }
      const message = cleanString(raw.message, 280);
      const level = typeof raw.level === 'string' && TOAST_SET.has(raw.level) ? raw.level : 'info';
      return {
        ok: true,
        message: {
          protocolVersion,
          type: 'NOTIFY',
          title,
          ...(message ? { message } : {}),
          level,
        },
      };
    }

    case 'APP_ACTIVITY': {
      const event = cleanString(raw.event, 48);
      if (!event) {
        return {
          ok: false,
          reason: 'validation_failed',
          errors: [{ path: 'event', code: 'too_short', message: 'Legacy APP_ACTIVITY requires an event name.' }],
        };
      }
      const target = cleanString(raw.target, 80);
      const meta = {};
      if (isPlainObject(raw.meta)) {
        for (const [k, v] of Object.entries(raw.meta).slice(0, 12)) {
          if (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) {
            meta[k] = v;
          } else if (typeof v === 'string') {
            meta[k] = v.slice(0, 80);
          }
        }
      }
      return {
        ok: true,
        message: {
          protocolVersion,
          type: 'APP_ACTIVITY',
          event,
          ...(senderId ? { appId: senderId } : {}),
          ...(target ? { target } : {}),
          ...(Object.keys(meta).length ? { meta } : {}),
        },
      };
    }

    case 'REQUEST_AUTH': {
      const reason = cleanString(raw.reason, 120);
      return {
        ok: true,
        message: {
          protocolVersion,
          type: 'REQUEST_AUTH',
          ...(senderId ? { appId: senderId } : {}),
          ...(reason ? { reason } : {}),
        },
      };
    }

    default:
      return {
        ok: false,
        reason: 'unknown_message_type',
        errors: [{ path: 'type', code: 'unknown_message_type', message: `Unrecognised legacy message type "${String(type)}".` }],
      };
  }
}

/**
 * Creates a stateful desktop protocol adapter ready for PR 2 integration in computer.js.
 * - Accepts 2.x (current) and 1.x (previous).
 * - Drops unknown versions (e.g. 3.0) and logs them with logger.error().
 * - Optionally accepts unversioned 1.0 messages (allowLegacyUnversionedV1: true) with
 *   at most one console.warn() per windowKey until all five apps send protocolVersion.
 */
export function createDesktopProtocolAdapter({
  allowLegacyUnversionedV1 = false,
  logger = console,
  maxBytes = MAX_BRIDGE_MESSAGE_BYTES,
} = {}) {
  const warnedWindows = new Set();

  return {
    parseInbound(rawMessage, { senderId = null, origin = 'unknown', windowKey = null, nowIso } = {}) {
      const forbidden = findForbiddenKeyPath(rawMessage, 'message');
      if (forbidden) {
        return {
          ok: false,
          reason: 'forbidden_key',
          errors: [{ path: forbidden, code: 'forbidden_key', message: `Forbidden key "${forbidden}" is not permitted.` }],
        };
      }
      if (!isPlainObject(rawMessage) || typeof rawMessage.type !== 'string') {
        return {
          ok: false,
          reason: 'invalid_shape',
          errors: [{ path: 'message', code: 'invalid_shape', message: 'Bridge message must be an object with a string type.' }],
        };
      }
      const bytes = measureUtf8JsonBytes(rawMessage);
      if (bytes === null || bytes > maxBytes) {
        return {
          ok: false,
          reason: bytes === null ? 'unserialisable_payload' : 'payload_too_large',
          errors: [
            {
              path: 'message',
              code: bytes === null ? 'unserialisable_payload' : 'payload_too_large',
              message: `Bridge message exceeds the ${maxBytes}-byte limit or cannot be serialised.`,
            },
          ],
        };
      }

      const appId = senderId || resolveCanonicalAppId(rawMessage.appId || rawMessage.sourceAppId) || 'unknown';
      const proto = resolveDesktopInboundProtocol(rawMessage, {
        allowLegacyUnversionedV1,
        windowKey: windowKey || appId,
        warnedWindows,
        appId,
        origin,
      });

      if (!proto.ok) {
        const logLine = logUnsupportedProtocolError(proto, logger);
        return {
          ok: false,
          reason: proto.reason,
          logLine,
          errors: [{ path: 'protocolVersion', code: proto.reason, message: logLine }],
        };
      }

      if (proto.warningLine && logger && typeof logger.warn === 'function') {
        logger.warn(proto.warningLine);
      }

      if (proto.major === CURRENT_PROTOCOL_MAJOR) {
        const res = validateChildToHostMessage(rawMessage, { senderId, origin, maxBytes });
        if (!res.ok) return res;
        return {
          ok: true,
          protocolMajor: CURRENT_PROTOCOL_MAJOR,
          protocolMinor: proto.minor,
          protocolVersion: proto.version,
          legacyUnversioned: false,
          message: res.value,
        };
      }

      const v1Res = validateLegacyV1Inbound(rawMessage, {
        senderId,
        protocolVersion: proto.version,
        nowIso: nowIso || new Date().toISOString(),
      });
      if (!v1Res.ok) return v1Res;
      return {
        ok: true,
        protocolMajor: PREVIOUS_PROTOCOL_MAJOR,
        protocolMinor: proto.minor,
        protocolVersion: proto.version,
        legacyUnversioned: proto.legacyUnversioned,
        warningLine: proto.warningLine,
        message: v1Res.message,
      };
    },

    formatOutbound(v2Message, targetProtocolMajor = CURRENT_PROTOCOL_MAJOR) {
      if (targetProtocolMajor === CURRENT_PROTOCOL_MAJOR) {
        return structuredClone(v2Message);
      }
      if (targetProtocolMajor !== PREVIOUS_PROTOCOL_MAJOR) {
        const logLine = formatUnsupportedProtocolError({
          received: targetProtocolMajor,
          appId: v2Message?.appId || 'unknown',
          type: v2Message?.type || 'unknown',
          origin: 'desktop',
        });
        logUnsupportedProtocolError({ logLine }, logger);
        return null;
      }

      switch (v2Message.type) {
        case 'OS_INIT':
          return {
            protocolVersion: PREVIOUS_PROTOCOL_VERSION,
            type: 'OS_INIT',
            appId: v2Message.appId,
            windowId: v2Message.windowId,
            active: v2Message.active,
            theme: v2Message.theme,
            project: projectV2ToV1(v2Message.project),
          };
        case 'OS_PROJECT_SYNC':
          return {
            protocolVersion: PREVIOUS_PROTOCOL_VERSION,
            type: 'OS_PROJECT_SYNC',
            sourceAppId: v2Message.sourceAppId,
            project: projectV2ToV1(v2Message.project),
            updatedAt: v2Message.updatedAt,
          };
        case 'OS_THEME_SYNC':
          return {
            protocolVersion: PREVIOUS_PROTOCOL_VERSION,
            type: 'OS_THEME_SYNC',
            theme: v2Message.theme,
          };
        case 'OS_AUTH_HANDOFF':
          return {
            protocolVersion: PREVIOUS_PROTOCOL_VERSION,
            type: 'OS_AUTH_HANDOFF',
            appId: v2Message.appId,
            handoffCode: v2Message.handoffCode,
            expiresAt: v2Message.expiresAt,
          };
        case 'OS_AUTH_SIGN_OUT':
          return {
            protocolVersion: PREVIOUS_PROTOCOL_VERSION,
            type: 'OS_AUTH_SIGN_OUT',
            appId: v2Message.appId,
          };
        case 'OS_RENDER_STATE':
          return {
            protocolVersion: PREVIOUS_PROTOCOL_VERSION,
            type: 'OS_RENDER_STATE',
            active: v2Message.active,
            ...(v2Message.reason !== undefined ? { reason: v2Message.reason } : {}),
          };
        case 'OS_PATCH_REJECTED':
          // 1.x apps do not implement OS_PATCH_REJECTED.
          return null;
        default:
          return null;
      }
    },

    clearWindow(windowKey) {
      if (windowKey === undefined) warnedWindows.clear();
      else warnedWindows.delete(windowKey);
    },

    hasWarnedWindow(windowKey) {
      return warnedWindows.has(windowKey);
    },
  };
}
