import type { ProjectV2 } from './schema.js';

export declare const GOLDEN_WOODLEA_ID: 'da-site-woodlea-vic';
export declare const GOLDEN_BAYSIDE_ID: 'da-site-bayside-vic';

export declare function getGoldenWoodleaProject(): ProjectV2;
export declare function getGoldenBaysideProject(): ProjectV2;
export declare function getGoldenProjects(): ProjectV2[];
export declare function getGoldenProjectById(id: string): ProjectV2 | null;
