import proj4 from 'proj4';

const registeredCodes = new Set<string>(['EPSG:4326', 'EPSG:3857']);

/**
 * Registers common Australian & global UTM / MGA / VicGrid EPSG codes dynamically in proj4.
 */
export function ensureEpsgRegistered(epsg: number): string {
  const code = `EPSG:${epsg}`;
  if (registeredCodes.has(code)) {
    return code;
  }

  let def: string | null = null;

  // WGS 84 / UTM zone North (EPSG:32601 - 32660)
  if (epsg >= 32601 && epsg <= 32660) {
    const zone = epsg - 32600;
    def = `+proj=utm +zone=${zone} +datum=WGS84 +units=m +no_defs +type=crs`;
  }
  // WGS 84 / UTM zone South (EPSG:32701 - 32760)
  else if (epsg >= 32701 && epsg <= 32760) {
    const zone = epsg - 32700;
    def = `+proj=utm +zone=${zone} +south +datum=WGS84 +units=m +no_defs +type=crs`;
  }
  // GDA94 / MGA zone 48 - 58 (EPSG:28348 - 28358)
  else if (epsg >= 28348 && epsg <= 28358) {
    const zone = epsg - 28300;
    def = `+proj=utm +zone=${zone} +south +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs +type=crs`;
  }
  // GDA2020 / MGA zone 48 - 58 (EPSG:7848 - 7858; mainland Australia + TAS = Zones 49-56, EPSG:7849-7856)
  else if (epsg >= 7848 && epsg <= 7858) {
    const zone = epsg - 7800;
    def = `+proj=utm +zone=${zone} +south +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs +type=crs`;
  }
  // GDA94 / VicGrid (EPSG:3111)
  else if (epsg === 3111) {
    def =
      '+proj=lcc +lat_0=-37 +lon_0=145 +lat_1=-36 +lat_2=-38 +x_0=2500000 +y_0=2500000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs +type=crs';
  }
  // GDA2020 / VicGrid (EPSG:7899)
  else if (epsg === 7899) {
    def =
      '+proj=lcc +lat_0=-37 +lon_0=145 +lat_1=-36 +lat_2=-38 +x_0=2500000 +y_0=2500000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs +type=crs';
  }
  // GDA94 geographic (EPSG:4283) & GDA2020 geographic (EPSG:7844) -> treat equivalent to WGS84 for screening
  else if (epsg === 4283 || epsg === 7844) {
    def = '+proj=longlat +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +no_defs +type=crs';
  }

  if (def) {
    proj4.defs(code, def);
    registeredCodes.add(code);
    return code;
  }

  throw new Error(`Unsupported EPSG code: ${epsg}. Supported: WGS84 UTM, GDA94/GDA2020 MGA, VicGrid, EPSG:4326, EPSG:3857.`);
}

export function getProjString(epsg: number): string {
  const code = ensureEpsgRegistered(epsg);
  if (epsg === 4326) return '+proj=longlat +datum=WGS84 +no_defs';
  if (epsg === 3857)
    return '+proj=merc +a=6378137 +b=6378137 +lat_ts=0 +lon_0=0 +x_0=0 +y_0=0 +k=1 +units=m +nadgrids=@null +wktext +no_defs';
  if (epsg >= 32601 && epsg <= 32660) {
    return `+proj=utm +zone=${epsg - 32600} +datum=WGS84 +units=m +no_defs +type=crs`;
  }
  if (epsg >= 32701 && epsg <= 32760) {
    return `+proj=utm +zone=${epsg - 32700} +south +datum=WGS84 +units=m +no_defs +type=crs`;
  }
  if (epsg >= 28348 && epsg <= 28358) {
    return `+proj=utm +zone=${epsg - 28300} +south +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs +type=crs`;
  }
  if (epsg >= 7848 && epsg <= 7858) {
    return `+proj=utm +zone=${epsg - 7800} +south +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs +type=crs`;
  }
  if (epsg === 3111 || epsg === 7899) {
    return '+proj=lcc +lat_0=-37 +lon_0=145 +lat_1=-36 +lat_2=-38 +x_0=2500000 +y_0=2500000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs +type=crs';
  }
  return code;
}

export function utmEpsgForLngLat(lng: number, lat: number): number {
  const zone = Math.min(60, Math.max(1, Math.floor((lng + 180) / 6) + 1));
  return lat < 0 ? 32700 + zone : 32600 + zone;
}

/**
 * Computes the official Australian GDA2020 / MGA2020 projected EPSG code (Zones 49–56, EPSG:7849–7856)
 * directly from any polygon centroid longitude/latitude in Australia; falls back to WGS84 UTM outside Zones 49–56.
 */
export function mga2020EpsgForLngLat(lng: number, lat: number): number {
  const zone = Math.min(60, Math.max(1, Math.floor((lng + 180) / 6) + 1));
  if (lat < 0 && zone >= 49 && zone <= 56) {
    return 7800 + zone;
  }
  return utmEpsgForLngLat(lng, lat);
}

export function wgs84ToMetric(lng: number, lat: number, epsg: number): [number, number] {
  const code = ensureEpsgRegistered(epsg);
  const [x, y] = proj4('EPSG:4326', code, [lng, lat]);
  return [x, y];
}

export function metricToWgs84(x: number, y: number, epsg: number): [number, number] {
  const code = ensureEpsgRegistered(epsg);
  const [lng, lat] = proj4(code, 'EPSG:4326', [x, y]);
  return [lng, lat];
}

export function transformCoord(x: number, y: number, fromEpsg: number, toEpsg: number): [number, number] {
  if (fromEpsg === toEpsg) return [x, y];
  const fromCode = ensureEpsgRegistered(fromEpsg);
  const toCode = ensureEpsgRegistered(toEpsg);
  const [nx, ny] = proj4(fromCode, toCode, [x, y]);
  return [nx, ny];
}

/**
 * Computes exact polygon area in m² from a ring of [easting, northing] metric coordinates using Shoelace formula.
 */
export function computeMetricPolygonAreaM2(ring: [number, number][]): number {
  if (ring.length < 3) return 0;
  let sum = 0;
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[(i + 1) % n];
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum) * 0.5;
}

/**
 * Computes exact metric area (m²) directly from a WGS84 polygon ring by projecting into local MGA2020 / UTM.
 */
export function computeWgs84PolygonAreaM2(ring: [number, number][]): number {
  if (ring.length < 3) return 0;
  let sumLng = 0;
  let sumLat = 0;
  for (const [lng, lat] of ring) {
    sumLng += lng;
    sumLat += lat;
  }
  const epsg = mga2020EpsgForLngLat(sumLng / ring.length, sumLat / ring.length);
  const metricRing = ring.map(([lng, lat]) => wgs84ToMetric(lng, lat, epsg));
  return computeMetricPolygonAreaM2(metricRing);
}

/**
 * Ray-casting point-in-polygon check in 2D planar metric coordinates.
 */
export function pointInPolygon2D(px: number, py: number, ring: [number, number][]): boolean {
  let inside = false;
  const n = ring.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-15) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export interface PolygonValidationResult {
  valid: boolean;
  reason: string | null;
  areaM2: number;
}

function segmentsProperlyIntersect(
  a: [number, number],
  b: [number, number],
  c: [number, number],
  d: [number, number],
): boolean {
  const ccw = (p1: [number, number], p2: [number, number], p3: [number, number]) =>
    (p3[1] - p1[1]) * (p2[0] - p1[0]) - (p2[1] - p1[1]) * (p3[0] - p1[0]);
  const d1 = ccw(a, b, c);
  const d2 = ccw(a, b, d);
  const d3 = ccw(c, d, a);
  const d4 = ccw(c, d, b);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/**
 * Validates that a WGS84 ring has valid coordinates, >= 3 distinct vertices, non-self-intersecting
 * edges (rejecting bowties), and at least 25 m² of planar metric area.
 */
export function validateSimplePolygonWgs84(ring: [number, number][]): PolygonValidationResult {
  if (!Array.isArray(ring) || ring.length < 3) {
    return { valid: false, reason: 'Polygon requires at least 3 vertices.', areaM2: 0 };
  }
  if (ring.length > 512) {
    return { valid: false, reason: 'Polygon exceeds maximum 512 vertices.', areaM2: 0 };
  }
  for (const pt of ring) {
    if (
      !Array.isArray(pt) ||
      pt.length < 2 ||
      !Number.isFinite(pt[0]) ||
      !Number.isFinite(pt[1]) ||
      pt[0] < -180 ||
      pt[0] > 180 ||
      pt[1] < -85 ||
      pt[1] > 85
    ) {
      return {
        valid: false,
        reason: 'Invalid WGS84 coordinates (longitude must be -180..180, latitude -85..85).',
        areaM2: 0,
      };
    }
  }

  // Strip trailing duplicate closing point if present
  const pts =
    ring.length > 3 &&
    Math.hypot(ring[0][0] - ring[ring.length - 1][0], ring[0][1] - ring[ring.length - 1][1]) < 1e-7
      ? ring.slice(0, -1)
      : ring;

  if (pts.length < 3) {
    return { valid: false, reason: 'Polygon requires at least 3 distinct vertices.', areaM2: 0 };
  }

  // Check for self-intersecting edges (bowtie / figure-eight rejection)
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue; // Adjacent closing edge
      const c = pts[j];
      const d = pts[(j + 1) % n];
      if (segmentsProperlyIntersect(a, b, c, d)) {
        return {
          valid: false,
          reason: 'Site polygon edges cross each other (self-intersecting boundary). Please redraw a simple closed boundary.',
          areaM2: 0,
        };
      }
    }
  }

  const areaM2 = computeWgs84PolygonAreaM2(pts);
  if (!Number.isFinite(areaM2) || areaM2 < 25) {
    return {
      valid: false,
      reason: 'Site polygon has near-zero area (< 25 m²). Draw or snap a valid land parcel.',
      areaM2: Number.isFinite(areaM2) ? areaM2 : 0,
    };
  }
  return { valid: true, reason: null, areaM2 };
}

/**
 * True perpendicular inward edge-normal polygon offsetting (miter-clamped) in metric coordinates.
 * Replaces radial centroid scaling so narrow strips (e.g. 28x160m) and concave L/U parcels receive
 * uniform perpendicular setback distance on every edge.
 */
export function offsetPolygonInwardMetric(
  ring: [number, number][],
  insetM: number,
): [number, number][] {
  if (ring.length < 3 || insetM <= 0.05) return ring;

  // Deduplicate adjacent identical vertices
  const pts: [number, number][] = [];
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i];
    const prev = pts[pts.length - 1];
    if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) > 1e-4) {
      pts.push(p);
    }
  }
  if (pts.length > 2 && Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) < 1e-4) {
    pts.pop();
  }
  const n = pts.length;
  if (n < 3) return ring;

  // Signed area determines CW vs CCW winding so inward normal always points inside the polygon
  let signed2 = 0;
  for (let i = 0; i < n; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % n];
    signed2 += x1 * y2 - x2 * y1;
  }
  const ccw = signed2 > 0;

  // Compute inward unit normal for each edge i -> (i+1)%n
  const normals: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.max(1e-6, Math.hypot(dx, dy));
    // For CCW, inward normal is left (-dy, dx); for CW, right (dy, -dx)
    normals.push(ccw ? [-dy / len, dx / len] : [dy / len, -dx / len]);
  }

  const out: [number, number][] = [];
  const maxMiter = 2.6;
  for (let i = 0; i < n; i++) {
    const nPrev = normals[(i - 1 + n) % n];
    const nCurr = normals[i];
    const bx = nPrev[0] + nCurr[0];
    const by = nPrev[1] + nCurr[1];
    const bLen = Math.hypot(bx, by);
    if (bLen < 1e-5) {
      out.push([pts[i][0] + nCurr[0] * insetM, pts[i][1] + nCurr[1] * insetM]);
      continue;
    }
    const ux = bx / bLen;
    const uy = by / bLen;
    const dot = ux * nCurr[0] + uy * nCurr[1];
    const dist = Math.min(insetM * maxMiter, insetM / Math.max(0.35, Math.abs(dot)));
    out.push([pts[i][0] + ux * dist, pts[i][1] + uy * dist]);
  }
  return out;
}

export function formatEpsgName(epsg: number): string {
  if (epsg >= 32701 && epsg <= 32760) return `WGS 84 / UTM ${epsg - 32700}S (EPSG:${epsg})`;
  if (epsg >= 32601 && epsg <= 32660) return `WGS 84 / UTM ${epsg - 32600}N (EPSG:${epsg})`;
  if (epsg >= 7848 && epsg <= 7858) return `GDA2020 / MGA Zone ${epsg - 7800} (EPSG:${epsg})`;
  if (epsg >= 28348 && epsg <= 28358) return `GDA94 / MGA Zone ${epsg - 28300} (EPSG:${epsg})`;
  if (epsg === 7899) return 'GDA2020 / VicGrid (EPSG:7899)';
  if (epsg === 3111) return 'GDA94 / VicGrid (EPSG:3111)';
  return `EPSG:${epsg}`;
}
