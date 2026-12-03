/**
 * Pure 2D metric polygon geometry helpers:
 * - Ray-casting point-in-polygon (supports convex & concave parcels)
 * - Endpoint-preserving Chaikin curve smoothing (preserves upstream -> downstream order)
 * - Exact segment-vs-polygon-edge polyline clipping
 * - Ring normalization (CCW winding + edge densification for watertight 3D skirts)
 */

/**
 * Standard even-odd ray-casting test for a 2D point inside a polygon ring (closed or unclosed).
 */
export function pointInMetricRing(x: number, y: number, ring: [number, number][]): boolean {
  const n = ring.length;
  if (n < 3) return false;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-18) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Applies Chaikin corner-cutting smoothing while keeping endpoints fixed
 * and strictly preserving vertex direction (upstream -> downstream).
 */
export function smoothPolylineChaikin(
  pts: [number, number][],
  iterations = 2,
): [number, number][] {
  if (pts.length < 3 || iterations <= 0) return pts;
  let cur = pts;
  for (let it = 0; it < iterations; it++) {
    if (cur.length < 3) break;
    const next: [number, number][] = [cur[0]];
    for (let i = 0; i < cur.length - 1; i++) {
      const [ax, ay] = cur[i];
      const [bx, by] = cur[i + 1];
      if (i > 0) {
        next.push([0.75 * ax + 0.25 * bx, 0.75 * ay + 0.25 * by]);
      }
      if (i < cur.length - 2) {
        next.push([0.25 * ax + 0.75 * bx, 0.25 * ay + 0.75 * by]);
      }
    }
    next.push(cur[cur.length - 1]);
    cur = next;
  }
  return cur;
}

/**
 * Clips a 2D metric polyline strictly to the interior of a polygon ring (convex or concave),
 * preserving exact vertex ordering (upstream -> downstream) and terminating cleanly on edges.
 */
export function clipPolylineToMetricPolygon(
  pts: [number, number][],
  ring: [number, number][],
): [number, number][][] {
  if (pts.length < 2 || ring.length < 3) return [];

  const nRing = ring.length;
  const out: [number, number][][] = [];
  const state: { active: [number, number][] | null } = { active: null };

  const pushPoint = (p: [number, number]) => {
    if (!state.active) {
      state.active = [p];
      return;
    }
    const last = state.active[state.active.length - 1];
    if (Math.hypot(p[0] - last[0], p[1] - last[1]) > 1e-3) {
      state.active.push(p);
    }
  };

  const flushActive = () => {
    if (state.active && state.active.length >= 2) {
      out.push(state.active);
    }
    state.active = null;
  };

  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, ay] = pts[i];
    const [bx, by] = pts[i + 1];
    const dx = bx - ax;
    const dy = by - ay;
    if (Math.hypot(dx, dy) < 1e-6) continue;

    // Collect all intersection parameters t in (0, 1) against polygon edges
    const ts: number[] = [0, 1];
    for (let j = 0; j < nRing; j++) {
      const [cx, cy] = ring[j];
      const [ex2, ey2] = ring[(j + 1) % nRing];
      const ex = ex2 - cx;
      const ey = ey2 - cy;
      if (Math.hypot(ex, ey) < 1e-9) continue;

      const denom = dx * ey - dy * ex;
      if (Math.abs(denom) < 1e-12) continue;

      const t = ((cx - ax) * ey - (cy - ay) * ex) / denom;
      const u = ((cx - ax) * dy - (cy - ay) * dx) / denom;
      if (t > 1e-7 && t < 1 - 1e-7 && u >= -1e-7 && u <= 1 + 1e-7) {
        ts.push(t);
      }
    }

    ts.sort((a, b) => a - b);

    // Deduplicate near-identical parameters (e.g., passing right through a polygon vertex)
    const uniqueTs: number[] = [ts[0]];
    for (let k = 1; k < ts.length; k++) {
      if (ts[k] - uniqueTs[uniqueTs.length - 1] > 1e-6) {
        uniqueTs.push(ts[k]);
      }
    }

    for (let k = 0; k < uniqueTs.length - 1; k++) {
      const t0 = uniqueTs[k];
      const t1 = uniqueTs[k + 1];
      if (t1 - t0 < 1e-6) continue;

      const tm = 0.5 * (t0 + t1);
      const mx = ax + dx * tm;
      const my = ay + dy * tm;

      if (pointInMetricRing(mx, my, ring)) {
        const p0: [number, number] = [ax + dx * t0, ay + dy * t0];
        const p1: [number, number] = [ax + dx * t1, ay + dy * t1];
        if (state.active) {
          const last = state.active[state.active.length - 1];
          if (Math.hypot(p0[0] - last[0], p0[1] - last[1]) > 0.05) {
            flushActive();
          }
        }
        pushPoint(p0);
        pushPoint(p1);
      } else {
        flushActive();
      }
    }
  }

  flushActive();
  return out;
}

/**
 * Computes total metric length (m) of a 2D polyline.
 */
export function polylineMetricLength(pts: [number, number][]): number {
  let len = 0;
  for (let i = 1; i < pts.length; i++) {
    len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  }
  return len;
}

/**
 * Strips trailing closing vertex / duplicate points and ensures counter-clockwise winding
 * in metric (easting, northing) coordinates.
 */
export function normalizeMetricRingCcw(
  ring: [number, number][],
  eps = 1e-4,
): [number, number][] {
  const clean: [number, number][] = [];
  for (const pt of ring) {
    if (
      clean.length === 0 ||
      Math.hypot(pt[0] - clean[clean.length - 1][0], pt[1] - clean[clean.length - 1][1]) > eps
    ) {
      clean.push([pt[0], pt[1]]);
    }
  }
  if (
    clean.length > 2 &&
    Math.hypot(clean[0][0] - clean[clean.length - 1][0], clean[0][1] - clean[clean.length - 1][1]) < eps
  ) {
    clean.pop();
  }
  if (clean.length < 3) return clean;

  // Signed shoelace area: positive = CCW
  let signed2 = 0;
  for (let i = 0; i < clean.length; i++) {
    const [x1, y1] = clean[i];
    const [x2, y2] = clean[(i + 1) % clean.length];
    signed2 += x1 * y2 - x2 * y1;
  }
  if (signed2 < 0) {
    clean.reverse();
  }
  return clean;
}

/**
 * Densifies a metric polygon ring so no edge exceeds `maxStepM` metres (for seamless 3D cutaway skirts).
 */
export function resampleMetricRing(
  ring: [number, number][],
  maxStepM: number,
): [number, number][] {
  const ccw = normalizeMetricRingCcw(ring);
  if (ccw.length < 3) return ccw;
  const step = Math.max(1, maxStepM);
  const out: [number, number][] = [];

  for (let i = 0; i < ccw.length; i++) {
    const a = ccw[i];
    const b = ccw[(i + 1) % ccw.length];
    const dist = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const subs = Math.max(1, Math.min(80, Math.ceil(dist / step)));
    for (let s = 0; s < subs; s++) {
      const t = s / subs;
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return out;
}

function cross2D(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

/**
 * Returns true if a normalized CCW polygon ring is convex.
 */
function isConvexCcwRing(ccw: [number, number][]): boolean {
  const n = ccw.length;
  if (n < 3) return false;
  for (let i = 0; i < n; i++) {
    const a = ccw[i];
    const b = ccw[(i + 1) % n];
    const c = ccw[(i + 2) % n];
    if (cross2D(a[0], a[1], b[0], b[1], c[0], c[1]) < -1e-12) {
      return false;
    }
  }
  return true;
}

/**
 * Sutherland-Hodgman clipping of a subject ring against a CCW convex clip polygon.
 */
function clipRingToConvexCcw(
  subject: [number, number][],
  clipCcw: [number, number][],
): [number, number][] {
  let output = subject;
  const m = clipCcw.length;
  if (m < 3 || output.length < 3) return [];

  for (let i = 0; i < m; i++) {
    const [ax, ay] = clipCcw[i];
    const [bx, by] = clipCcw[(i + 1) % m];
    const input = output;
    output = [];
    if (input.length === 0) break;

    const isInside = (p: [number, number]) => cross2D(ax, ay, bx, by, p[0], p[1]) >= -1e-12;
    const intersect = (s: [number, number], e: [number, number]): [number, number] => {
      const dx = e[0] - s[0];
      const dy = e[1] - s[1];
      const ex = bx - ax;
      const ey = by - ay;
      const denom = dx * ey - dy * ex;
      if (Math.abs(denom) < 1e-18) return e;
      const t = ((ax - s[0]) * ey - (ay - s[1]) * ex) / denom;
      return [s[0] + t * dx, s[1] + t * dy];
    };

    let s = input[input.length - 1];
    let sIn = isInside(s);
    for (let j = 0; j < input.length; j++) {
      const e = input[j];
      const eIn = isInside(e);
      if (eIn) {
        if (!sIn) output.push(intersect(s, e));
        output.push(e);
      } else if (sIn) {
        output.push(intersect(s, e));
      }
      s = e;
      sIn = eIn;
    }
  }
  return output;
}

/**
 * Simple ear-clipping triangulation of a CCW simple polygon (for clipping overlays to concave parcels).
 */
function earClipCcw(ccw: [number, number][]): [number, number][][] {
  const idx = ccw.map((_, i) => i);
  const tris: [number, number][][] = [];
  let guard = 0;
  const maxIter = ccw.length * ccw.length + 10;

  while (idx.length > 3 && guard++ < maxIter) {
    let clipped = false;
    const len = idx.length;
    for (let i = 0; i < len; i++) {
      const a = ccw[idx[(i + len - 1) % len]];
      const b = ccw[idx[i]];
      const c = ccw[idx[(i + 1) % len]];
      if (cross2D(a[0], a[1], b[0], b[1], c[0], c[1]) <= 1e-12) continue;

      let containsOther = false;
      for (let j = 0; j < len; j++) {
        if (j === i || j === (i + len - 1) % len || j === (i + 1) % len) continue;
        const p = ccw[idx[j]];
        const c1 = cross2D(a[0], a[1], b[0], b[1], p[0], p[1]);
        const c2 = cross2D(b[0], b[1], c[0], c[1], p[0], p[1]);
        const c3 = cross2D(c[0], c[1], a[0], a[1], p[0], p[1]);
        if (c1 >= -1e-12 && c2 >= -1e-12 && c3 >= -1e-12) {
          containsOther = true;
          break;
        }
      }
      if (!containsOther) {
        tris.push([a, b, c]);
        idx.splice(i, 1);
        clipped = true;
        break;
      }
    }
    if (!clipped) break;
  }
  if (idx.length === 3) {
    tris.push([ccw[idx[0]], ccw[idx[1]], ccw[idx[2]]]);
  }
  return tris;
}

/**
 * Clips a GeoJSON Polygon or MultiPolygon strictly to the selected site ring (in WGS84 or metric coords)
 * so council-wide planning/flood overlays never bleed into surrounding areas.
 */
export function clipGeoJsonPolygonToRing(
  geom: GeoJSON.Polygon | GeoJSON.MultiPolygon,
  siteRing: [number, number][],
): GeoJSON.Polygon | GeoJSON.MultiPolygon | null {
  const clipCcw = normalizeMetricRingCcw(siteRing, 1e-9);
  if (clipCcw.length < 3) return null;

  const convexPieces: [number, number][][] = isConvexCcwRing(clipCcw)
    ? [clipCcw]
    : earClipCcw(clipCcw);
  if (convexPieces.length === 0) return null;

  const subjectOuterRings: [number, number][][] = [];
  if (geom.type === 'Polygon' && geom.coordinates.length > 0) {
    subjectOuterRings.push(
      geom.coordinates[0].map((c) => [c[0], c[1]] as [number, number]),
    );
  } else if (geom.type === 'MultiPolygon') {
    for (const poly of geom.coordinates) {
      if (poly.length > 0) {
        subjectOuterRings.push(poly[0].map((c) => [c[0], c[1]] as [number, number]));
      }
    }
  }

  const clippedPolys: [number, number][][][] = [];
  for (const subj of subjectOuterRings) {
    const cleanSubj =
      subj.length > 2 &&
      Math.hypot(subj[0][0] - subj[subj.length - 1][0], subj[0][1] - subj[subj.length - 1][1]) <
        1e-10
        ? subj.slice(0, -1)
        : subj;
    if (cleanSubj.length < 3) continue;

    for (const piece of convexPieces) {
      const res = clipRingToConvexCcw(cleanSubj, piece);
      if (res.length >= 3) {
        const closed: [number, number][] = [...res, res[0]];
        clippedPolys.push([closed]);
      }
    }
  }

  if (clippedPolys.length === 0) return null;
  if (clippedPolys.length === 1) {
    return { type: 'Polygon', coordinates: clippedPolys[0] };
  }
  return { type: 'MultiPolygon', coordinates: clippedPolys };
}
