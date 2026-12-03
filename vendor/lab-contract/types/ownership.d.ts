import type {
  DataSectionName,
  DESKTOP_WRITER_ID,
  PatchRejectReason,
  ProjectSectionName,
  ProjectWriterId,
  ProvenanceFieldPath,
} from './constants.js';
import type {
  AnyProjectPatchV2,
  ProjectPatchForWriter,
  ProjectV2,
  ValidationIssue,
} from './schema.js';

export type OwnershipValidationResult =
  | { ok: true }
  | { ok: false; errors: ValidationIssue[]; rejectedPaths: string[] };

export interface ApplyPatchOptions {
  baseRevision?: number;
  nowIso?: string;
}

export type ApplyPatchResult =
  | {
      ok: true;
      project: ProjectV2;
      revision: number;
      changedPaths: string[];
      appliedBy: typeof DESKTOP_WRITER_ID;
    }
  | {
      ok: false;
      reason: PatchRejectReason;
      revision: number;
      rejectedPaths: string[];
      errors: ValidationIssue[];
    };

export declare function getOwnedSections(writerId: ProjectWriterId | string): readonly DataSectionName[];
export declare function canWriteSection(writerId: string, section: string): boolean;
export declare function canReadSection(readerId: string, section: ProjectSectionName | string): boolean;
export declare function getSectionFromProvenancePath(fieldPath: string): DataSectionName | null;
export declare function canWriteProvenancePath(
  writerId: string,
  fieldPath: ProvenanceFieldPath | string,
): boolean;
export declare function validatePatchOwnership(
  rawPatch: unknown,
  writerId: ProjectWriterId | string,
): OwnershipValidationResult;
export declare function applyProjectPatch<W extends ProjectWriterId>(
  currentProject: ProjectV2,
  rawPatch: ProjectPatchForWriter<W> | AnyProjectPatchV2,
  writerId: W,
  options?: ApplyPatchOptions,
): ApplyPatchResult;
