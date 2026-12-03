/* ================= Development Awareness · Section Ownership & Patch Engine =================
 * Enforces single-writer section ownership and provenance path-prefix isolation.
 * Apps propose changes only to sections they own; the desktop applies validated
 * patches immutably, increments identity.revision and updates identity.updatedAt.
 */

import {
  DATA_SECTIONS,
  DESKTOP_WRITER_ID,
  MAX_BRIDGE_MESSAGE_BYTES,
  PROVENANCE_FIELD_PATHS,
  SECTION_OWNERS,
  SECTION_READERS,
  isProjectWriterId,
} from './constants.js';
import { getMga2020FromLng } from './geo.js';
import {
  findForbiddenKeyPath,
  isPlainObject,
  measureUtf8JsonBytes,
  validateProjectPatchV2,
  validateProjectV2,
} from './schema.js';

const DATA_SECTION_SET = new Set(DATA_SECTIONS);
const PROVENANCE_PATH_SET = new Set(PROVENANCE_FIELD_PATHS);
const IMMUTABLE_IDENTITY_FIELDS = new Set([
  'id',
  'revision',
  'schemaVersion',
  'createdAt',
]);

/**
 * Returns the canonical data sections that the given writer is permitted to modify.
 */
export function getOwnedSections(writerId) {
  if (!isProjectWriterId(writerId)) return Object.freeze([]);
  return Object.freeze(
    DATA_SECTIONS.filter((section) => SECTION_OWNERS[section].includes(writerId)),
  );
}

export function canWriteSection(writerId, section) {
  if (!isProjectWriterId(writerId) || !DATA_SECTION_SET.has(section)) {
    return false;
  }
  return SECTION_OWNERS[section].includes(writerId);
}

export function canReadSection(readerId, section) {
  if (!isProjectWriterId(readerId)) return false;
  const readers = SECTION_READERS[section];
  return Array.isArray(readers) ? readers.includes(readerId) : false;
}

export function getSectionFromProvenancePath(fieldPath) {
  if (typeof fieldPath !== 'string' || !PROVENANCE_PATH_SET.has(fieldPath)) {
    return null;
  }
  return fieldPath.split('.')[0];
}

/**
 * Checks that a provenance dot-path is a recognised Schema v2 field path AND belongs
 * to a section that writerId owns.
 */
export function canWriteProvenancePath(writerId, fieldPath) {
  const section = getSectionFromProvenancePath(fieldPath);
  if (!section) return false;
  return canWriteSection(writerId, section);
}

/**
 * Verifies writer ownership for every section and provenance path inside a raw patch.
 */
export function validatePatchOwnership(rawPatch, writerId) {
  const errors = [];
  const rejectedPaths = [];

  if (!isProjectWriterId(writerId)) {
    errors.push({
      path: 'writerId',
      code: 'unauthorised_writer',
      message: `Unknown project writer "${String(writerId)}".`,
    });
    rejectedPaths.push('writerId');
    return { ok: false, errors, rejectedPaths };
  }

  if (!isPlainObject(rawPatch)) {
    errors.push({
      path: 'patch',
      code: 'invalid_type',
      message: 'Patch payload must be a plain object.',
    });
    rejectedPaths.push('patch');
    return { ok: false, errors, rejectedPaths };
  }

  for (const key of Object.keys(rawPatch)) {
    if (key === 'provenance') {
      const prov = rawPatch.provenance;
      if (isPlainObject(prov)) {
        for (const fieldPath of Object.keys(prov)) {
          const section = getSectionFromProvenancePath(fieldPath);
          if (section && !canWriteSection(writerId, section)) {
            const fullPath = `provenance.${fieldPath}`;
            rejectedPaths.push(fullPath);
            errors.push({
              path: fullPath,
              code: 'unauthorised_section',
              message: `Writer "${writerId}" cannot write provenance for section "${section}".`,
            });
          }
        }
      }
      continue;
    }

    if (DATA_SECTION_SET.has(key) && !canWriteSection(writerId, key)) {
      rejectedPaths.push(key);
      errors.push({
        path: key,
        code: 'unauthorised_section',
        message: `Writer "${writerId}" is not permitted to modify section "${key}".`,
      });
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors, rejectedPaths };
  }
  return { ok: true };
}

/**
 * Applies a proposed Schema v2 patch to currentProject on behalf of writerId.
 * Returns a brand-new ProjectV2 with revision incremented by 1 and updatedAt refreshed,
 * or a structured rejection result leaving currentProject untouched.
 */
export function applyProjectPatch(
  currentProject,
  rawPatch,
  writerId,
  { baseRevision, nowIso = new Date().toISOString() } = {},
) {
  const currentCheck = validateProjectV2(currentProject, { strict: true });
  if (!currentCheck.ok) {
    return {
      ok: false,
      reason: 'validation_failed',
      revision:
        isPlainObject(currentProject?.identity) &&
        typeof currentProject.identity.revision === 'number'
          ? currentProject.identity.revision
          : 1,
      rejectedPaths: currentCheck.errors.map((e) => e.path),
      errors: currentCheck.errors,
    };
  }

  const validCurrent = currentCheck.value;
  const currentRevision = validCurrent.identity.revision;

  const forbiddenPath = findForbiddenKeyPath(rawPatch, 'patch');
  if (forbiddenPath) {
    return {
      ok: false,
      reason: 'validation_failed',
      revision: currentRevision,
      rejectedPaths: [forbiddenPath],
      errors: [
        {
          path: forbiddenPath,
          code: 'forbidden_key',
          message: `Forbidden key "${forbiddenPath}" is not permitted.`,
        },
      ],
    };
  }

  if (baseRevision !== undefined) {
    if (
      typeof baseRevision !== 'number' ||
      !Number.isInteger(baseRevision) ||
      baseRevision !== currentRevision
    ) {
      return {
        ok: false,
        reason: 'stale_revision',
        revision: currentRevision,
        rejectedPaths: ['identity.revision'],
        errors: [
          {
            path: 'identity.revision',
            code: 'stale_revision',
            message: `Expected base revision ${currentRevision}, received ${String(baseRevision)}.`,
          },
        ],
      };
    }
  }

  const ownership = validatePatchOwnership(rawPatch, writerId);
  if (!ownership.ok) {
    return {
      ok: false,
      reason: 'unauthorised_section',
      revision: currentRevision,
      rejectedPaths: ownership.rejectedPaths,
      errors: ownership.errors,
    };
  }

  const patchCheck = validateProjectPatchV2(rawPatch, {
    writerId,
    strict: true,
  });
  if (!patchCheck.ok) {
    return {
      ok: false,
      reason: 'validation_failed',
      revision: currentRevision,
      rejectedPaths: patchCheck.errors.map((e) => e.path),
      errors: patchCheck.errors,
    };
  }

  const validPatch = patchCheck.value;

  // Desktop cannot mutate immutable identity fields via patch (revision and updatedAt are system-managed).
  if (validPatch.identity) {
    const immutableErrors = [];
    for (const key of Object.keys(validPatch.identity)) {
      if (
        IMMUTABLE_IDENTITY_FIELDS.has(key) &&
        validPatch.identity[key] !== validCurrent.identity[key]
      ) {
        immutableErrors.push({
          path: `identity.${key}`,
          code: 'immutable_field',
          message: `Field "identity.${key}" cannot be changed by a patch.`,
        });
      }
    }
    if (immutableErrors.length > 0) {
      return {
        ok: false,
        reason: 'validation_failed',
        revision: currentRevision,
        rejectedPaths: immutableErrors.map((e) => e.path),
        errors: immutableErrors,
      };
    }
  }

  const nextProject = structuredClone(validCurrent);
  const changedPaths = [];

  for (const section of DATA_SECTIONS) {
    const sectionPatch = validPatch[section];
    if (!sectionPatch) continue;

    for (const [field, value] of Object.entries(sectionPatch)) {
      if (section === 'identity' && (IMMUTABLE_IDENTITY_FIELDS.has(field) || field === 'updatedAt')) {
        continue;
      }
      nextProject[section][field] = structuredClone(value);
      changedPaths.push(`${section}.${field}`);
    }

    // Recompute GDA2020 / MGA2020 zone if coordinates changed without an explicit mgaZone override.
    if (
      section === 'site' &&
      Object.prototype.hasOwnProperty.call(sectionPatch, 'coordinates') &&
      !Object.prototype.hasOwnProperty.call(sectionPatch, 'mgaZone')
    ) {
      if (sectionPatch.coordinates === null) {
        nextProject.site.mgaZone = null;
      } else {
        const derived = getMga2020FromLng(sectionPatch.coordinates.lng);
        nextProject.site.mgaZone = derived ? derived.mgaZone : null;
      }
      changedPaths.push('site.mgaZone');
    }
  }

  if (validPatch.provenance) {
    for (const [fieldPath, entry] of Object.entries(validPatch.provenance)) {
      nextProject.provenance[fieldPath] = structuredClone(entry);
      changedPaths.push(`provenance.${fieldPath}`);
    }
  }

  nextProject.identity.revision = currentRevision + 1;
  nextProject.identity.updatedAt = nowIso;

  const finalCheck = validateProjectV2(nextProject, { strict: true });
  if (!finalCheck.ok) {
    return {
      ok: false,
      reason: 'validation_failed',
      revision: currentRevision,
      rejectedPaths: finalCheck.errors.map((e) => e.path),
      errors: finalCheck.errors,
    };
  }

  const bytes = measureUtf8JsonBytes(finalCheck.value);
  if (bytes === null || bytes > MAX_BRIDGE_MESSAGE_BYTES) {
    return {
      ok: false,
      reason: 'validation_failed',
      revision: currentRevision,
      rejectedPaths: ['project'],
      errors: [
        {
          path: 'project',
          code: 'payload_too_large',
          message: `Updated project exceeds the ${MAX_BRIDGE_MESSAGE_BYTES}-byte bridge limit.`,
        },
      ],
    };
  }

  return {
    ok: true,
    project: finalCheck.value,
    revision: finalCheck.value.identity.revision,
    changedPaths,
    appliedBy: DESKTOP_WRITER_ID,
  };
}
