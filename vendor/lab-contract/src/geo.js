/* ================= Development Awareness · GDA2020 / MGA2020 Helpers =================
 * Pure deterministic conversion between WGS84 / GDA2020 longitude and
 * Australian Map Grid of Australia 2020 zones (Zones 49-56 / EPSG:7849-EPSG:7856).
 */

export const MIN_MGA_ZONE = 49;
export const MAX_MGA_ZONE = 56;

/**
 * Returns the EPSG identifier (EPSG:7849 to EPSG:7856) for a valid MGA2020 zone,
 * or null if the zone is outside Australia's mainland and Tasmanian zones.
 */
export function getMgaEpsgFromZone(mgaZone) {
  if (
    typeof mgaZone !== 'number' ||
    !Number.isInteger(mgaZone) ||
    mgaZone < MIN_MGA_ZONE ||
    mgaZone > MAX_MGA_ZONE
  ) {
    return null;
  }
  return `EPSG:${7800 + mgaZone}`;
}

/**
 * Computes the GDA2020 / MGA2020 zone (49-56) and EPSG code from decimal longitude.
 * Returns null for non-finite or out-of-range longitudes.
 */
export function getMga2020FromLng(lng) {
  if (typeof lng !== 'number' || !Number.isFinite(lng) || lng < -180 || lng > 180) {
    return null;
  }
  const rawZone = Math.floor((lng + 180) / 6) + 1;
  const mgaZone = Math.min(MAX_MGA_ZONE, Math.max(MIN_MGA_ZONE, rawZone));
  return {
    mgaZone,
    mgaEpsg: `EPSG:${7800 + mgaZone}`,
  };
}
