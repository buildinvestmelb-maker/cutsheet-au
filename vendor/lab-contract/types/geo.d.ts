export declare const MIN_MGA_ZONE: 49;
export declare const MAX_MGA_ZONE: 56;

export interface Mga2020Zone {
  mgaZone: number;
  mgaEpsg: string;
}

export declare function getMgaEpsgFromZone(mgaZone: number): string | null;
export declare function getMga2020FromLng(lng: number): Mga2020Zone | null;
