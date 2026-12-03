/**
 * Exact Australian Southern-Hemisphere Solar Geometry for ResCode / Clause 54-56 overshadowing
 * and physical cast-shadow ray-marching in 3D Site Studio.
 */

export type SolarSeason = 'winter' | 'equinox' | 'summer';

export interface SolarPosition {
  azimuthDeg: number; // Compass bearing clockwise from True North (0°=N, 90°=E, 180°=S, 270°=W)
  altitudeDeg: number; // Degrees above horizon (clamped >= 3° for daylight ray-marching)
  isDaylight: boolean;
  /** Unit vector pointing TOWARD the sun in 3D Studio coordinates (X=East, Y=Up, Z=South) */
  sunDir: [number, number, number];
  seasonLabel: string;
  timeLabel: string;
}

const SEASON_META: Record<SolarSeason, { declDeg: number; label: string }> = {
  winter: { declDeg: 23.44, label: '21 Jun (Winter Solstice)' },
  equinox: { declDeg: 0.0, label: '22 Sep (Spring Equinox)' },
  summer: { declDeg: -23.44, label: '21 Dec (Summer Solstice)' },
};

export function formatSolarTime(hourFloat: number): string {
  const totalMin = Math.round(hourFloat * 60);
  const h24 = Math.floor(totalMin / 60) % 24;
  const m = totalMin % 60;
  const suffix = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${m.toString().padStart(2, '0')} ${suffix}`;
}

/**
 * Computes solar azimuth, altitude, and Three.js directional sun vector for any Australian latitude.
 * Note: At solar noon in southern Australia, the sun lies due North (azimuth 0° -> Z = -1),
 * casting shadows southward onto south-facing terraces and retaining walls.
 */
export function computeSolarPosition(
  latDeg: number,
  season: SolarSeason,
  solarHour: number, // Local solar time 6.0 - 18.0 (12.0 = solar noon)
): SolarPosition {
  const meta = SEASON_META[season];
  const lat = (latDeg * Math.PI) / 180;
  const dec = (meta.declDeg * Math.PI) / 180;
  const hourAngle = ((solarHour - 12.0) * 15.0 * Math.PI) / 180; // negative AM (East), positive PM (West)

  const sinAlt = Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos(hourAngle);
  const clampedSinAlt = Math.max(-1, Math.min(1, sinAlt));
  const rawAltRad = Math.asin(clampedSinAlt);
  const rawAltDeg = (rawAltRad * 180) / Math.PI;
  const isDaylight = rawAltDeg > 1.5;

  const effAltDeg = Math.max(4.0, rawAltDeg);
  const effAltRad = (effAltDeg * Math.PI) / 180;

  const denom = Math.max(1e-6, Math.cos(lat) * Math.cos(rawAltRad));
  const cosAz = Math.max(-1, Math.min(1, (Math.sin(dec) - Math.sin(lat) * clampedSinAlt) / denom));
  let azDeg = (Math.acos(cosAz) * 180) / Math.PI;
  if (hourAngle > 0) {
    azDeg = 360 - azDeg; // Afternoon: West of North
  }

  const azRad = (azDeg * Math.PI) / 180;
  // Studio axes: +X = East, +Y = Up, +Z = South (-Z = North)
  const sx = Math.cos(effAltRad) * Math.sin(azRad);
  const sy = Math.sin(effAltRad);
  const sz = -Math.cos(effAltRad) * Math.cos(azRad);
  const len = Math.hypot(sx, sy, sz) || 1;

  return {
    azimuthDeg: azDeg,
    altitudeDeg: rawAltDeg,
    isDaylight,
    sunDir: [sx / len, sy / len, sz / len],
    seasonLabel: meta.label,
    timeLabel: formatSolarTime(solarHour),
  };
}
