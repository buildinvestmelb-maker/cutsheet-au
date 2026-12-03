import type {
  AustralianState,
  BushfireAttackLevel,
  DataSectionName,
  DocumentStatus,
  ProjectWriterId,
  ProvenanceActorKind,
  ProvenanceConfidence,
  ProvenanceFieldPath,
  WindRegion,
} from './constants.js';

export interface ValidationIssue {
  path: string;
  code: string;
  message: string;
}

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; errors: ValidationIssue[] };

export interface SiteCoordinates {
  lat: number;
  lng: number;
}

export interface ProjectIdentity {
  id: string;
  name: string;
  owner: string | null;
  revision: number;
  schemaVersion: 2;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectSite {
  address: string | null;
  lga: string | null;
  state: AustralianState;
  coordinates: SiteCoordinates | null;
  mgaZone: number | null;
  lotPlan: string | null;
  grossAreaSqm: number | null;
  netAreaSqm: number | null;
}

export interface ProjectEnvironment {
  bal: BushfireAttackLevel | null;
  floodOverlay: boolean | null;
  windRegion: WindRegion | null;
  climateZone: string | null;
  solarHours: number | null;
}

export interface ProjectTerrain {
  cutM3: number | null;
  fillM3: number | null;
  netBalanceM3: number | null;
  fflAhdM: number | null;
}

export interface ProjectDesign {
  yield: number | null;
  gfaSqm: number | null;
  nsaSqm: number | null;
  siteCoveragePct: number | null;
  heightM: number | null;
  storeys: number | null;
  carBays: number | null;
  chosenOption: string | null;
}

export interface ProjectFeasibility {
  grvAud: number | null;
  tdcAud: number | null;
  buildCostPerSqmAud: number | null;
  rlvAud: number | null;
  marginPct: number | null;
}

export interface ProjectDocumentRecord {
  id: string;
  title: string;
  kind: string | null;
  status: DocumentStatus;
  signedPdfSha256: string | null;
  updatedAt: string;
}

export interface ProjectDocuments {
  items: ProjectDocumentRecord[];
}

export interface ProjectCompletedSkill {
  skillId: string;
  title: string;
  discipline: string | null;
  completedAt: string;
}

export interface ProjectLearning {
  completedSkills: ProjectCompletedSkill[];
}

export interface FieldProvenance {
  actorKind: ProvenanceActorKind;
  actorId: string;
  at: string;
  source: string;
  confidence: ProvenanceConfidence;
}

export type ProjectProvenance = Partial<Record<ProvenanceFieldPath, FieldProvenance>>;

export interface ProjectV2 {
  identity: ProjectIdentity;
  site: ProjectSite;
  environment: ProjectEnvironment;
  terrain: ProjectTerrain;
  design: ProjectDesign;
  feasibility: ProjectFeasibility;
  documents: ProjectDocuments;
  learning: ProjectLearning;
  provenance: ProjectProvenance;
}

export interface OwnedSectionsByWriter {
  'lab-os': DataSectionName;
  'cutsheet-au': 'site' | 'environment' | 'terrain';
  'homelab-au': 'design';
  'feasolab-au': 'feasibility';
  signcraft: 'documents';
  'property-ai-academy': 'learning';
}

export type ProvenancePathForSection<S extends DataSectionName> = Extract<
  ProvenanceFieldPath,
  `${S}.${string}`
>;

export type ProvenancePathForWriter<W extends ProjectWriterId> = ProvenancePathForSection<
  OwnedSectionsByWriter[W]
>;

export type ProjectPatchForWriter<W extends ProjectWriterId> = {
  [S in OwnedSectionsByWriter[W]]?: Partial<ProjectV2[S]>;
} & {
  provenance?: Partial<Record<ProvenancePathForWriter<W>, FieldProvenance>>;
};

export type AnyProjectPatchV2 = {
  [S in DataSectionName]?: Partial<ProjectV2[S]>;
} & {
  provenance?: ProjectProvenance;
};

export interface SectionValidationOptions {
  partial?: boolean;
  strict?: boolean;
  basePath?: string;
}

export declare function isPlainObject(value: unknown): value is Record<string, unknown>;
export declare function findForbiddenKeyPath(value: unknown, basePath?: string): string | null;
export declare function measureUtf8JsonBytes(value: unknown): number | null;
export declare function isIsoTimestamp(value: unknown): value is string;
export declare function isSha256Hex(value: unknown): value is string;

export declare function validateIdentity(
  raw: unknown,
  options?: { partial?: false; strict?: boolean; basePath?: string },
): ValidationResult<ProjectIdentity>;
export declare function validateIdentity(
  raw: unknown,
  options: { partial: true; strict?: boolean; basePath?: string },
): ValidationResult<Partial<ProjectIdentity>>;

export declare function validateSite(
  raw: unknown,
  options?: { partial?: false; strict?: boolean; basePath?: string },
): ValidationResult<ProjectSite>;
export declare function validateSite(
  raw: unknown,
  options: { partial: true; strict?: boolean; basePath?: string },
): ValidationResult<Partial<ProjectSite>>;

export declare function validateEnvironment(
  raw: unknown,
  options?: { partial?: false; strict?: boolean; basePath?: string },
): ValidationResult<ProjectEnvironment>;
export declare function validateEnvironment(
  raw: unknown,
  options: { partial: true; strict?: boolean; basePath?: string },
): ValidationResult<Partial<ProjectEnvironment>>;

export declare function validateTerrain(
  raw: unknown,
  options?: { partial?: false; strict?: boolean; basePath?: string },
): ValidationResult<ProjectTerrain>;
export declare function validateTerrain(
  raw: unknown,
  options: { partial: true; strict?: boolean; basePath?: string },
): ValidationResult<Partial<ProjectTerrain>>;

export declare function validateDesign(
  raw: unknown,
  options?: { partial?: false; strict?: boolean; basePath?: string },
): ValidationResult<ProjectDesign>;
export declare function validateDesign(
  raw: unknown,
  options: { partial: true; strict?: boolean; basePath?: string },
): ValidationResult<Partial<ProjectDesign>>;

export declare function validateFeasibility(
  raw: unknown,
  options?: { partial?: false; strict?: boolean; basePath?: string },
): ValidationResult<ProjectFeasibility>;
export declare function validateFeasibility(
  raw: unknown,
  options: { partial: true; strict?: boolean; basePath?: string },
): ValidationResult<Partial<ProjectFeasibility>>;

export declare function validateDocuments(
  raw: unknown,
  options?: { partial?: false; strict?: boolean; basePath?: string },
): ValidationResult<ProjectDocuments>;
export declare function validateDocuments(
  raw: unknown,
  options: { partial: true; strict?: boolean; basePath?: string },
): ValidationResult<Partial<ProjectDocuments>>;

export declare function validateLearning(
  raw: unknown,
  options?: { partial?: false; strict?: boolean; basePath?: string },
): ValidationResult<ProjectLearning>;
export declare function validateLearning(
  raw: unknown,
  options: { partial: true; strict?: boolean; basePath?: string },
): ValidationResult<Partial<ProjectLearning>>;

export declare function validateFieldProvenance(
  raw: unknown,
  options?: { strict?: boolean; basePath?: string },
): ValidationResult<FieldProvenance>;

export declare function validateProvenance(
  raw: unknown,
  options?: { strict?: boolean; basePath?: string },
): ValidationResult<ProjectProvenance>;

export declare function validateProjectV2(
  raw: unknown,
  options?: { strict?: boolean },
): ValidationResult<ProjectV2>;

export declare function validateProjectPatchV2<W extends ProjectWriterId = ProjectWriterId>(
  raw: unknown,
  options?: { writerId?: W | null; strict?: boolean },
): ValidationResult<ProjectPatchForWriter<W>>;
