import { getGoldenWoodleaProject, type ProjectV2 } from '@development-awareness/lab-contract';

/**
 * Canonical Schema v2 standalone default project reference used by useOsBridge
 * when running outside the Lab Computer desktop iframe.
 */
export const DEFAULT_PROJECT: ProjectV2 = getGoldenWoodleaProject();
