import * as THREE from 'three';
import { normalizeMetricRingCcw, resampleMetricRing } from './polygonClip';
import type { DemGridData } from '../types/terrain';

export type StudioTextureMode =
  | 'sat-cutfill'
  | 'satellite'
  | 'hillshade'
  | 'slope'
  | 'aspect'
  | 'elevation'
  | 'sweetspot'
  | 'cutfill'
  | 'canopy';

export const STUDIO_MODE_INDEX: Record<StudioTextureMode, number> = {
  'sat-cutfill': 0,
  satellite: 1,
  hillshade: 2,
  slope: 3,
  aspect: 4,
  elevation: 5,
  cutfill: 6,
  canopy: 7,
  sweetspot: 8,
};

export interface SiteStudioLayout {
  worldW: number;
  worldH: number;
  uMin: number;
  uMax: number;
  vMin: number;
  vMax: number;
  uCenter: number;
  vCenter: number;
  centroidUv: [number, number];
  siteWorldW: number;
  siteWorldH: number;
  sceneScale: number;
  subPlaneW: number;
  subPlaneH: number;
  baseDepth: number;
}

/**
 * Converts a native metric coordinate (easting, northing) into exact full-grid UV [u, v] in [0..1],
 * matching `sampleBicubicWithDeriv` pixel-center sampling (`u=0 -> col 0`, `v=1 -> row 0`).
 */
export function metricToGridUv(grid: DemGridData, ex: number, ny: number): [number, number] {
  const worldW = Math.max(1e-6, (grid.width - 1) * grid.cellSizeX);
  const worldH = Math.max(1e-6, (grid.height - 1) * grid.cellSizeY);
  const u = (ex - (grid.originX + 0.5 * grid.cellSizeX)) / worldW;
  const v = 1 - (grid.originY - 0.5 * grid.cellSizeY - ny) / worldH;
  return [Math.max(0, Math.min(1, u)), Math.max(0, Math.min(1, v))];
}

/**
 * Computes tight 3D Studio framing and UV bounds strictly around the selected site polygon
 * so the 3D diorama fills the viewport cleanly without rendering surrounding buffer land.
 */
export function computeSiteStudioLayout(grid: DemGridData): SiteStudioLayout {
  const worldW = Math.max(1, (grid.width - 1) * grid.cellSizeX);
  const worldH = Math.max(1, (grid.height - 1) * grid.cellSizeY);

  let uMin = 0;
  let uMax = 1;
  let vMin = 0;
  let vMax = 1;
  let centU = 0.5;
  let centV = 0.5;

  const ring = normalizeMetricRingCcw(grid.siteRingMetric);
  if (ring.length >= 3) {
    let rawUMin = Infinity;
    let rawUMax = -Infinity;
    let rawVMin = Infinity;
    let rawVMax = -Infinity;
    let sumU = 0;
    let sumV = 0;
    for (const [ex, ny] of ring) {
      const [u, v] = metricToGridUv(grid, ex, ny);
      if (u < rawUMin) rawUMin = u;
      if (u > rawUMax) rawUMax = u;
      if (v < rawVMin) rawVMin = v;
      if (v > rawVMax) rawVMax = v;
      sumU += u;
      sumV += v;
    }
    const spanU = Math.max(0.01, rawUMax - rawUMin);
    const spanV = Math.max(0.01, rawVMax - rawVMin);
    const padU = Math.min(0.025, spanU * 0.035);
    const padV = Math.min(0.025, spanV * 0.035);

    uMin = Math.max(0, rawUMin - padU);
    uMax = Math.min(1, rawUMax + padU);
    vMin = Math.max(0, rawVMin - padV);
    vMax = Math.min(1, rawVMax + padV);
    centU = sumU / ring.length;
    centV = sumV / ring.length;
  }

  const uCenter = (uMin + uMax) * 0.5;
  const vCenter = (vMin + vMax) * 0.5;
  const siteWorldW = Math.max(1, (uMax - uMin) * worldW);
  const siteWorldH = Math.max(1, (vMax - vMin) * worldH);
  const maxSiteWorld = Math.max(1, siteWorldW, siteWorldH);
  const sceneScale = 11.2 / maxSiteWorld;
  const subPlaneW = siteWorldW * sceneScale;
  const subPlaneH = siteWorldH * sceneScale;
  const baseDepth = 0.62;

  return {
    worldW,
    worldH,
    uMin,
    uMax,
    vMin,
    vMax,
    uCenter,
    vCenter,
    centroidUv: [centU, centV],
    siteWorldW,
    siteWorldH,
    sceneScale,
    subPlaneW,
    subPlaneH,
    baseDepth,
  };
}

/**
 * Projects a full-grid UV [u, v] into centered 3D Studio world [x, z] coordinates.
 */
export function gridUvToStudioXZ(
  layout: SiteStudioLayout,
  u: number,
  v: number,
): [number, number] {
  const x = (u - layout.uCenter) * layout.worldW * layout.sceneScale;
  const z = -(v - layout.vCenter) * layout.worldH * layout.sceneScale;
  return [x, z];
}

/**
 * Builds a PlaneGeometry covering strictly the selected site's tight bounding box
 * while storing exact full-grid UVs [uMin..uMax] x [vMin..vMax] for all textures & ray-marchers.
 */
export function buildSiteSubPlaneGeometry(
  layout: SiteStudioLayout,
  segments: number,
): THREE.PlaneGeometry {
  const geom = new THREE.PlaneGeometry(layout.subPlaneW, layout.subPlaneH, segments, segments);
  geom.rotateX(-Math.PI / 2);

  const uvAttr = geom.attributes.uv as THREE.BufferAttribute;
  const uSpan = layout.uMax - layout.uMin;
  const vSpan = layout.vMax - layout.vMin;
  for (let i = 0; i < uvAttr.count; i++) {
    const lu = uvAttr.getX(i);
    const lv = uvAttr.getY(i);
    uvAttr.setXY(i, layout.uMin + lu * uSpan, layout.vMin + lv * vSpan);
  }
  uvAttr.needsUpdate = true;
  return geom;
}

/**
 * Builds a high-resolution (512x512) anti-aliased binary polygon mask texture tightly spanning
 * `[layout.uMin..layout.uMax] x [layout.vMin..layout.vMax]` so the 3D terrain, water, canopy,
 * and proposed grade meshes clip razor-cleanly right along the exact selected polygon edges.
 */
export function buildSiteMaskTexture(
  grid: DemGridData,
  layout: SiteStudioLayout,
): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, size, size);
    const ring = normalizeMetricRingCcw(grid.siteRingMetric);
    if (ring.length >= 3) {
      const uSpan = Math.max(1e-6, layout.uMax - layout.uMin);
      const vSpan = Math.max(1e-6, layout.vMax - layout.vMin);
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      for (let i = 0; i < ring.length; i++) {
        const [u, v] = metricToGridUv(grid, ring[i][0], ring[i][1]);
        const px = ((u - layout.uMin) / uSpan) * size;
        const py = (1 - (v - layout.vMin) / vSpan) * size;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
    } else {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, size, size);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.flipY = true;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Packs DTM (relative to minDtm), nDSM canopy height, Proposed grade (relative to minDtm),
 * and siteMask (0/1) into a single RGBA Float32 DataTexture with NearestFilter (100% WebGL2 safe).
 */
export function buildElevationDataTexture(
  grid: DemGridData,
  proposedGrid: Float32Array | null,
): THREE.DataTexture {
  const { width, height, dtm, ndsm, siteMask, minDtm } = grid;
  const base = Number.isFinite(minDtm) ? minDtm : 0;
  const data = new Float32Array(width * height * 4);

  for (let r = 0; r < height; r++) {
    for (let c = 0; c < width; c++) {
      const srcIdx = r * width + c;
      const dstIdx = srcIdx * 4;
      const z = dtm[srcIdx];
      const relZ = Number.isFinite(z) ? z - base : 0;
      const ch = Number.isFinite(ndsm[srcIdx]) ? ndsm[srcIdx] : 0;
      const pz =
        proposedGrid && Number.isFinite(proposedGrid[srcIdx])
          ? proposedGrid[srcIdx] - base
          : relZ;

      data[dstIdx] = relZ;
      data[dstIdx + 1] = ch;
      data[dstIdx + 2] = pz;
      data[dstIdx + 3] = siteMask[srcIdx] === 1 ? 1.0 : 0.0;
    }
  }

  const tex = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.FloatType);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.flipY = false;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Packs deterministic 0..100 physical suitability ("Sweet-Spot") scores into a WebGL2-safe CanvasTexture
 * with smooth linear filtering across the full site grid.
 */
export function buildSuitabilityTexture(
  grid: DemGridData,
  suitabilityGrid: Float32Array | null,
): THREE.CanvasTexture {
  const { width, height } = grid;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(2, width);
  canvas.height = Math.max(2, height);
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const img = ctx.createImageData(canvas.width, canvas.height);
    const out = img.data;
    for (let r = 0; r < height; r++) {
      for (let c = 0; c < width; c++) {
        const srcIdx = r * width + c;
        const sc = suitabilityGrid && Number.isFinite(suitabilityGrid[srcIdx]) ? suitabilityGrid[srcIdx] : 50;
        const byte = Math.max(0, Math.min(255, Math.round((sc / 100) * 255)));
        const dst = srcIdx * 4;
        out[dst] = byte;
        out[dst + 1] = byte;
        out[dst + 2] = byte;
        out[dst + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.flipY = true;
  tex.needsUpdate = true;
  return tex;
}

// Fast Catmull-Rom bicubic sampler & exact analytical derivative for BOTH Existing DTM and Proposed Grade
const BICUBIC_VERTEX_GLSL = /* glsl */ `
uniform sampler2D uElevTex;
uniform vec2 uGridSize;
uniform float uMorph;

vec4 fetchCell(vec2 ij) {
  vec2 clamped = clamp(ij, vec2(0.0), uGridSize - 1.0);
  return texture2D(uElevTex, (clamped + 0.5) / uGridSize);
}

vec4 catmullRom4(vec4 p0, vec4 p1, vec4 p2, vec4 p3, float t) {
  float t2 = t * t;
  float t3 = t2 * t;
  return 0.5 * (
    (2.0 * p1) +
    (-p0 + p2) * t +
    (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * t2 +
    (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * t3
  );
}

float catmullRomDeriv(float p0, float p1, float p2, float p3, float t) {
  float t2 = t * t;
  return 0.5 * (
    (-p0 + p2) +
    2.0 * (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * t +
    3.0 * (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * t2
  );
}

void sampleBicubicWithDeriv(
  vec2 uv,
  float morphWeight,
  out vec4 val,
  out float dZ_dCol,
  out float dZ_dRow,
  out float laplacian
) {
  vec2 gridPos = vec2(uv.x, 1.0 - uv.y) * (uGridSize - 1.0);
  vec2 i0 = floor(gridPos);
  vec2 f = fract(gridPos);

  vec4 rows[4];
  float dRowX[4];
  for (int r = -1; r <= 2; r++) {
    float y = i0.y + float(r);
    vec4 c0 = fetchCell(vec2(i0.x - 1.0, y));
    vec4 c1 = fetchCell(vec2(i0.x,       y));
    vec4 c2 = fetchCell(vec2(i0.x + 1.0, y));
    vec4 c3 = fetchCell(vec2(i0.x + 2.0, y));
    rows[r + 1] = catmullRom4(c0, c1, c2, c3, f.x);
    float m0 = mix(c0.r, c0.b, morphWeight);
    float m1 = mix(c1.r, c1.b, morphWeight);
    float m2 = mix(c2.r, c2.b, morphWeight);
    float m3 = mix(c3.r, c3.b, morphWeight);
    dRowX[r + 1] = catmullRomDeriv(m0, m1, m2, m3, f.x);
  }

  val = catmullRom4(rows[0], rows[1], rows[2], rows[3], f.y);
  val.g = max(0.0, val.g);
  val.a = clamp(val.a, 0.0, 1.0);

  dZ_dCol = catmullRom4(
    vec4(dRowX[0], 0.0, 0.0, 0.0),
    vec4(dRowX[1], 0.0, 0.0, 0.0),
    vec4(dRowX[2], 0.0, 0.0, 0.0),
    vec4(dRowX[3], 0.0, 0.0, 0.0),
    f.y
  ).x;
  dZ_dRow = catmullRomDeriv(
    mix(rows[0].r, rows[0].b, morphWeight),
    mix(rows[1].r, rows[1].b, morphWeight),
    mix(rows[2].r, rows[2].b, morphWeight),
    mix(rows[3].r, rows[3].b, morphWeight),
    f.y
  );

  vec4 cC = fetchCell(i0);
  float zC = mix(cC.r, cC.b, morphWeight);
  vec4 cE = fetchCell(i0 + vec2(1.0, 0.0));
  vec4 cW = fetchCell(i0 - vec2(1.0, 0.0));
  vec4 cS = fetchCell(i0 + vec2(0.0, 1.0));
  vec4 cN = fetchCell(i0 - vec2(0.0, 1.0));
  float avgN = 0.25 * (
    mix(cE.r, cE.b, morphWeight) +
    mix(cW.r, cW.b, morphWeight) +
    mix(cS.r, cS.b, morphWeight) +
    mix(cN.r, cN.b, morphWeight)
  );
  laplacian = avgN - zC;
}
`;

export const TERRAIN_VERTEX_SHADER = /* glsl */ `
${BICUBIC_VERTEX_GLSL}

uniform sampler2D uWaterTex;
uniform vec2 uWaterSize;
uniform float uUseSculpt;
uniform float uSceneScale;
uniform float uExaggeration;
uniform float uCellSizeX;
uniform float uCellSizeY;
uniform vec2 uMaskOrigin;
uniform vec2 uMaskSpan;
uniform float uWipeActive;
uniform float uWipePos;

varying vec2 vUv;
varying float vElevRel;
varying float vDtmRel;
varying float vNdsm;
varying float vPropRel;
varying float vSiteMask;
varying vec2 vGradMetric;
varying float vLaplacian;
varying float vSculpt;

vec4 sampleWaterBilinear(vec2 uv) {
  vec2 pos = vec2(uv.x, 1.0 - uv.y) * (uWaterSize - 1.0);
  vec2 i0 = floor(pos);
  vec2 f = fract(pos);
  vec2 c00 = clamp(i0, vec2(0.0), uWaterSize - 1.0);
  vec2 c10 = clamp(i0 + vec2(1.0, 0.0), vec2(0.0), uWaterSize - 1.0);
  vec2 c01 = clamp(i0 + vec2(0.0, 1.0), vec2(0.0), uWaterSize - 1.0);
  vec2 c11 = clamp(i0 + vec2(1.0, 1.0), vec2(0.0), uWaterSize - 1.0);
  vec4 w00 = texture2D(uWaterTex, (c00 + 0.5) / uWaterSize);
  vec4 w10 = texture2D(uWaterTex, (c10 + 0.5) / uWaterSize);
  vec4 w01 = texture2D(uWaterTex, (c01 + 0.5) / uWaterSize);
  vec4 w11 = texture2D(uWaterTex, (c11 + 0.5) / uWaterSize);
  return mix(mix(w00, w10, f.x), mix(w01, w11, f.x), f.y);
}

void main() {
  vUv = uv;
  vec2 maskUv = (uv - uMaskOrigin) / max(uMaskSpan, vec2(0.0001));
  float effMorph = uWipeActive > 0.5
    ? smoothstep(uWipePos - 0.008, uWipePos + 0.008, maskUv.x)
    : uMorph;

  vec4 data;
  float dZ_dCol;
  float dZ_dRow;
  float lap;
  sampleBicubicWithDeriv(uv, effMorph, data, dZ_dCol, dZ_dRow, lap);

  float sculpt = uUseSculpt > 0.5 ? sampleWaterBilinear(uv).a : 0.0;
  vSculpt = sculpt;
  vDtmRel = data.r + sculpt;
  vPropRel = data.b;
  vElevRel = mix(data.r, data.b, effMorph) + sculpt;
  vNdsm = data.g;
  vSiteMask = data.a;
  vGradMetric = vec2(dZ_dCol / max(0.001, uCellSizeX), -dZ_dRow / max(0.001, uCellSizeY));
  vLaplacian = lap;

  vec3 displaced = position;
  displaced.y = vElevRel * uSceneScale * uExaggeration;

  gl_Position = projectionMatrix * modelViewMatrix * vec4(displaced, 1.0);
}
`;

export const TERRAIN_FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D uElevTex;
uniform sampler2D uSatTex;
uniform sampler2D uMaskTex;
uniform sampler2D uSuitTex;
uniform vec2 uMaskOrigin;
uniform vec2 uMaskSpan;
uniform float uHasSat;
uniform float uMinDtm;
uniform float uElevSpan;
uniform float uExaggeration;
uniform float uOverlayBlend;
uniform float uMaxCutFill;
uniform int uMode;
uniform vec3 uSunDir;
uniform vec2 uWorldSizeM;
uniform float uShowContours;
uniform float uContourInterval;
uniform float uCastShadows;
uniform float uIncludeCanopyShadow;
uniform float uViewshedActive;
uniform vec2 uObserverUv;
uniform float uObserverElevRel;
// Interactive 3D Cross-Section Slicer
uniform float uSliceActive;
uniform vec2 uSliceNormal;
uniform float uSliceOffset;
// Live 3D Before/After Split-Curtain Wipe
uniform float uWipeActive;
uniform float uWipePos;
// Live 3D Laser Probe Reticle
uniform float uProbeActive;
uniform vec2 uProbeUv;

varying vec2 vUv;
varying float vElevRel;
varying float vDtmRel;
varying float vNdsm;
varying float vPropRel;
varying float vSiteMask;
varying vec2 vGradMetric;
varying float vLaplacian;
varying float vSculpt;

vec3 slopeBandColor(float slopePct) {
  if (slopePct < 5.0) return vec3(0.133, 0.773, 0.369);
  if (slopePct < 10.0) return vec3(0.918, 0.702, 0.031);
  if (slopePct < 15.0) return vec3(0.976, 0.451, 0.086);
  return vec3(0.937, 0.267, 0.267);
}

vec3 aspectWheelColor(vec2 gradMetric, float slopePct) {
  if (slopePct < 1.5) return vec3(0.52, 0.56, 0.62);
  float az = mod(degrees(atan(-gradMetric.x, -gradMetric.y)) + 360.0, 360.0);
  float sector = floor(mod(az + 22.5, 360.0) / 45.0);
  if (sector < 0.5) return vec3(0.96, 0.75, 0.16);      // N  (warm gold)
  if (sector < 1.5) return vec3(0.64, 0.85, 0.27);      // NE (lime)
  if (sector < 2.5) return vec3(0.18, 0.78, 0.70);      // E  (teal)
  if (sector < 3.5) return vec3(0.22, 0.60, 0.91);      // SE (sky)
  if (sector < 4.5) return vec3(0.31, 0.38, 0.84);      // S  (indigo)
  if (sector < 5.5) return vec3(0.59, 0.36, 0.88);      // SW (violet)
  if (sector < 6.5) return vec3(0.94, 0.42, 0.28);      // W  (coral)
  return vec3(0.98, 0.61, 0.20);                        // NW (amber)
}

vec3 hypsometricRampColor(float t) {
  vec3 c0 = vec3(0.086, 0.447, 0.463); // valley teal
  vec3 c1 = vec3(0.282, 0.659, 0.424); // low emerald
  vec3 c2 = vec3(0.839, 0.776, 0.376); // mid ochre
  vec3 c3 = vec3(0.847, 0.502, 0.259); // ridge sienna
  vec3 c4 = vec3(0.941, 0.910, 0.855); // crest cream
  if (t < 0.25) return mix(c0, c1, t * 4.0);
  if (t < 0.50) return mix(c1, c2, (t - 0.25) * 4.0);
  if (t < 0.75) return mix(c2, c3, (t - 0.50) * 4.0);
  return mix(c3, c4, clamp((t - 0.75) * 4.0, 0.0, 1.0));
}

vec3 sweetSpotColor(float t) {
  vec3 c0 = vec3(0.843, 0.227, 0.286); // constrained crimson
  vec3 c1 = vec3(0.961, 0.620, 0.043); // caution amber
  vec3 c2 = vec3(0.918, 0.831, 0.290); // workable gold
  vec3 c3 = vec3(0.133, 0.773, 0.369); // strong emerald
  vec3 c4 = vec3(0.078, 0.910, 0.776); // peak sweet-spot mint-cyan
  if (t < 0.25) return mix(c0, c1, t * 4.0);
  if (t < 0.50) return mix(c1, c2, (t - 0.25) * 4.0);
  if (t < 0.75) return mix(c2, c3, (t - 0.50) * 4.0);
  return mix(c3, c4, clamp((t - 0.75) * 4.0, 0.0, 1.0));
}

vec3 cutFillColor(float cf, float maxAbs) {
  if (abs(cf) < 0.15) {
    return vec3(0.84, 0.88, 0.91);
  }
  if (cf > 0.0) {
    float t = clamp(cf / maxAbs, 0.0, 1.0);
    return mix(vec3(0.96, 0.56, 0.42), vec3(0.88, 0.14, 0.16), pow(t, 0.75));
  } else {
    float t = clamp(-cf / maxAbs, 0.0, 1.0);
    return mix(vec3(0.45, 0.72, 0.96), vec3(0.12, 0.36, 0.92), pow(t, 0.75));
  }
}

float computeCastShadow(vec2 startUv, float startElevM, vec3 sunDir) {
  vec2 horiz = vec2(sunDir.x, -sunDir.z);
  float hLen = length(horiz);
  if (hLen < 0.001 || sunDir.y <= 0.02) return 0.35;

  vec2 dirM = horiz / hLen;
  float tanAlt = sunDir.y / hLen;
  float maxRayDistM = min(max(uWorldSizeM.x, uWorldSizeM.y) * 0.55, 650.0);
  float stepM = maxRayDistM / 16.0;

  float shadow = 1.0;
  for (int i = 1; i <= 16; i++) {
    float distM = float(i) * stepM;
    vec2 sampleUv = startUv + (dirM * distM) / max(uWorldSizeM, vec2(1.0));
    if (sampleUv.x < 0.0 || sampleUv.x > 1.0 || sampleUv.y < 0.0 || sampleUv.y > 1.0) break;

    vec4 d = texture2D(uElevTex, vec2(sampleUv.x, 1.0 - sampleUv.y));
    float occElev = d.r + (uIncludeCanopyShadow > 0.5 ? max(0.0, d.g) : 0.0);
    float rayElev = startElevM + distM * tanAlt;
    float diff = occElev - rayElev;
    if (diff > 0.0) {
      shadow = min(shadow, 1.0 - smoothstep(0.0, 2.2, diff) * 0.68);
      if (shadow < 0.34) break;
    }
  }
  return shadow;
}

float computeViewshedVisibility(vec2 fragUv, float fragElevM) {
  vec2 deltaUv = fragUv - uObserverUv;
  float distM = length(deltaUv * uWorldSizeM);
  if (distM < 18.0) return 1.0;

  float targetElev = fragElevM + 1.2;
  for (int i = 1; i < 20; i++) {
    float t = float(i) / 20.0;
    vec2 pUv = mix(uObserverUv, fragUv, t);
    vec4 d = texture2D(uElevTex, vec2(pUv.x, 1.0 - pUv.y));
    float stepDistM = distM * t;
    float canopyBlock = stepDistM > 40.0 ? max(0.0, d.g - 2.0) * 0.65 : 0.0;
    float occElev = d.r + canopyBlock;
    float rayElev = mix(uObserverElevRel, targetElev, t);
    if (occElev > rayElev + 0.45) {
      return 0.0;
    }
  }
  return 1.0;
}

void main() {
  vec2 maskUv = (vUv - uMaskOrigin) / max(uMaskSpan, vec2(0.0001));
  if (maskUv.x < 0.0 || maskUv.x > 1.0 || maskUv.y < 0.0 || maskUv.y > 1.0) discard;
  float polyMask = texture2D(uMaskTex, maskUv).r;
  if (polyMask < 0.48) discard;

  // Interactive 3D Cross-Section Slicer
  float sliceDist = -1.0;
  if (uSliceActive > 0.5) {
    vec2 localP = maskUv - 0.5;
    sliceDist = dot(localP, uSliceNormal) - uSliceOffset;
    if (sliceDist > 0.0) discard;
  }

  float elevAbs = uMinDtm + vElevRel;
  float cf = vDtmRel - vPropRel;
  float slopePct = length(vGradMetric) * 100.0;

  vec3 normal = normalize(vec3(-vGradMetric.x * uExaggeration * 0.58, 1.0, vGradMetric.y * uExaggeration * 0.58));
  vec3 sDir = normalize(uSunDir);
  float ndotl = max(0.0, dot(normal, sDir));
  float hemi = 0.5 + 0.5 * normal.y;
  float microAo = clamp(1.0 - vLaplacian * 0.16, 0.72, 1.12);

  float castShadow = uCastShadows > 0.5 ? computeCastShadow(vUv, vElevRel, sDir) : 1.0;
  float lightFactor = (0.34 * hemi + 0.80 * ndotl * castShadow) * microAo;

  vec3 satRgb = uHasSat > 0.5 ? texture2D(uSatTex, vUv).rgb : vec3(0.24, 0.29, 0.35);

  float elevT = clamp(vElevRel / max(1.0, uElevSpan), 0.0, 1.0);
  vec3 hypsoSubtle = mix(vec3(0.28, 0.39, 0.44), vec3(0.74, 0.71, 0.60), elevT);

  vec3 baseColor = satRgb;

  if (uMode == 0) {
    // Satellite + Cut/Fill Overlay (during Split Wipe, left side shows pure natural Existing DTM!)
    vec3 satShaded = satRgb * mix(0.74, 1.22, clamp(lightFactor, 0.0, 1.25));
    if (uWipeActive > 0.5 && maskUv.x < uWipePos) {
      baseColor = satShaded;
    } else {
      vec3 cfCol = cutFillColor(cf, uMaxCutFill);
      float cfAlpha = uOverlayBlend * (abs(cf) < 0.15 ? 0.32 : 0.72);
      vec3 cfShaded = cfCol * clamp(lightFactor * 1.12, 0.35, 1.2);
      baseColor = mix(satShaded, cfShaded, cfAlpha);
    }
  } else if (uMode == 1) {
    // Pure Satellite + micro relief shading
    baseColor = satRgb * mix(0.68, 1.24, clamp(lightFactor, 0.0, 1.25));
  } else if (uMode == 2) {
    // Architectural Hillshade
    baseColor = hypsoSubtle * clamp(lightFactor * 1.18, 0.22, 1.32);
  } else if (uMode == 3) {
    // Civil Slope Bands
    vec3 sCol = slopeBandColor(slopePct) * clamp(lightFactor * 1.08, 0.38, 1.2);
    vec3 satShaded = satRgb * mix(0.65, 1.1, clamp(lightFactor, 0.0, 1.2));
    baseColor = mix(satShaded, sCol, uOverlayBlend);
  } else if (uMode == 4) {
    // Solar Aspect Wheel
    vec3 aCol = aspectWheelColor(vGradMetric, slopePct) * clamp(lightFactor * 1.08, 0.4, 1.22);
    vec3 satShaded = satRgb * mix(0.65, 1.1, clamp(lightFactor, 0.0, 1.2));
    baseColor = mix(satShaded, aCol, uOverlayBlend);
  } else if (uMode == 5) {
    // Precision Hypsometric Elevation Ramp
    baseColor = hypsometricRampColor(elevT) * clamp(lightFactor * 1.12, 0.34, 1.26);
  } else if (uMode == 6) {
    // Pure Cut / Fill Heatmap
    baseColor = cutFillColor(cf, uMaxCutFill) * clamp(lightFactor * 1.1, 0.35, 1.2);
  } else if (uMode == 8) {
    // Physical Building Suitability ("Sweet-Spot") Drape
    float suitT = texture2D(uSuitTex, vUv).r;
    vec3 swCol = sweetSpotColor(suitT) * clamp(lightFactor * 1.08, 0.38, 1.22);
    vec3 satShaded = satRgb * mix(0.66, 1.12, clamp(lightFactor, 0.0, 1.2));
    baseColor = mix(satShaded, swCol, uOverlayBlend);
  } else {
    // Canopy & Structures (nDSM)
    if (vNdsm < 2.0) {
      baseColor = mix(satRgb * 0.65, hypsoSubtle * 0.55, 0.5) * clamp(lightFactor, 0.3, 1.1);
    } else if (vNdsm < 5.0) {
      baseColor = vec3(0.08, 0.72, 0.65) * clamp(lightFactor * 1.1, 0.45, 1.2);
    } else if (vNdsm < 12.0) {
      baseColor = vec3(0.96, 0.62, 0.05) * clamp(lightFactor * 1.1, 0.45, 1.2);
    } else {
      baseColor = vec3(0.95, 0.25, 0.37) * clamp(lightFactor * 1.1, 0.45, 1.2);
    }
  }

  if (abs(vSculpt) > 0.08) {
    vec3 scCol = vSculpt > 0.0 ? vec3(0.85, 0.64, 0.28) : vec3(0.32, 0.52, 0.72);
    baseColor = mix(baseColor, scCol, clamp(abs(vSculpt) * 0.22, 0.0, 0.55));
  }

  if (uCastShadows > 0.5 && castShadow < 0.95) {
    float shStrength = clamp((1.0 - castShadow) * 1.25, 0.0, 0.78);
    baseColor = mix(baseColor, baseColor * vec3(0.34, 0.44, 0.62), shStrength);
  }

  if (uViewshedActive > 0.5) {
    float vis = computeViewshedVisibility(vUv, vElevRel);
    vec3 visTint = mix(baseColor * vec3(0.36, 0.40, 0.48), mix(baseColor, vec3(0.10, 0.85, 0.60), 0.42), vis);
    baseColor = visTint;
    float obsDistM = length((vUv - uObserverUv) * uWorldSizeM);
    float ring = smoothstep(18.0, 12.0, obsDistM) * smoothstep(5.0, 9.0, obsDistM);
    baseColor = mix(baseColor, vec3(0.22, 0.95, 1.0), ring * 0.9);
  }

  // Screen-space anti-aliased GPU procedural contour lines
  if (uShowContours > 0.5) {
    float iv = max(0.25, uContourInterval);
    float coord = elevAbs / iv;
    float fw = max(fwidth(coord), 0.0005);
    float minorDist = abs(fract(coord - 0.5) - 0.5) / fw;
    float minorLine = 1.0 - smoothstep(0.45, 1.35, minorDist);

    float majorCoord = elevAbs / (iv * 5.0);
    float majorFw = max(fwidth(majorCoord), 0.0005);
    float majorDist = abs(fract(majorCoord - 0.5) - 0.5) / majorFw;
    float majorLine = 1.0 - smoothstep(0.65, 1.65, majorDist);

    vec3 contourCol = vec3(0.95, 0.98, 1.0);
    baseColor = mix(baseColor, contourCol, minorLine * 0.26);
    baseColor = mix(baseColor, contourCol, majorLine * 0.64);
  }

  // Live 3D Laser Survey Probe Reticle
  if (uProbeActive > 0.5) {
    vec2 pDelta = (vUv - uProbeUv) / max(uMaskSpan, vec2(0.0001));
    float pDist = length(pDelta);
    float outerRing = smoothstep(0.022, 0.017, pDist) * smoothstep(0.011, 0.015, pDist);
    float dotCenter = smoothstep(0.006, 0.002, pDist);
    baseColor = mix(baseColor, vec3(0.22, 0.94, 1.0), clamp(outerRing * 0.9 + dotCenter, 0.0, 1.0));
  }

  // Luminous golden split-curtain wipe divider (Existing Left <-> Proposed Right)
  if (uWipeActive > 0.5) {
    float wDist = abs(maskUv.x - uWipePos);
    float seam = 1.0 - smoothstep(0.0025, 0.009, wDist);
    baseColor = mix(baseColor, vec3(0.99, 0.80, 0.24), seam * 0.96);
  }

  // Crisp glowing section-cut edge highlight along active 3D slicer
  if (uSliceActive > 0.5 && sliceDist > -0.014) {
    float edgeGlow = smoothstep(-0.014, -0.002, sliceDist);
    baseColor = mix(baseColor, vec3(0.35, 0.95, 1.0), edgeGlow * 0.92);
  }

  // Crisp glowing cyan perimeter rim along the selected parcel boundary
  float rim = 1.0 - smoothstep(0.48, 0.88, polyMask);
  baseColor = mix(baseColor, vec3(0.22, 0.82, 0.99), rim * 0.82);

  gl_FragColor = vec4(baseColor, 1.0);
}
`;

/**
 * Physical Shallow-Water surface shader rendering real-time Virtual-Pipe SWE depth,
 * velocity ripples, Fresnel reflections, ARR H1–H6 flood hazard highlighting, and 3D slicer clipping.
 */
export const WATER_VERTEX_SHADER = /* glsl */ `
uniform sampler2D uElevTex;
uniform sampler2D uWaterTex;
uniform vec2 uWaterSize;
uniform float uSceneScale;
uniform float uExaggeration;
uniform float uUseProposedBed;

varying vec2 vUv;
varying float vDepth;
varying float vSpeed;
varying float vHazard;
varying vec3 vWorldPos;

vec4 sampleWaterBilinear(vec2 uv) {
  vec2 pos = vec2(uv.x, 1.0 - uv.y) * (uWaterSize - 1.0);
  vec2 i0 = floor(pos);
  vec2 f = fract(pos);
  vec2 c00 = clamp(i0, vec2(0.0), uWaterSize - 1.0);
  vec2 c10 = clamp(i0 + vec2(1.0, 0.0), vec2(0.0), uWaterSize - 1.0);
  vec2 c01 = clamp(i0 + vec2(0.0, 1.0), vec2(0.0), uWaterSize - 1.0);
  vec2 c11 = clamp(i0 + vec2(1.0, 1.0), vec2(0.0), uWaterSize - 1.0);
  vec4 w00 = texture2D(uWaterTex, (c00 + 0.5) / uWaterSize);
  vec4 w10 = texture2D(uWaterTex, (c10 + 0.5) / uWaterSize);
  vec4 w01 = texture2D(uWaterTex, (c01 + 0.5) / uWaterSize);
  vec4 w11 = texture2D(uWaterTex, (c11 + 0.5) / uWaterSize);
  return mix(mix(w00, w10, f.x), mix(w01, w11, f.x), f.y);
}

void main() {
  vUv = uv;
  vec4 elev = texture2D(uElevTex, vec2(uv.x, 1.0 - uv.y));
  vec4 w = sampleWaterBilinear(uv);
  vDepth = w.r;
  vSpeed = w.g;
  vHazard = w.b;

  float bedRel = (uUseProposedBed > 0.5 && elev.a > 0.5) ? elev.b : elev.r;
  float surfaceRel = bedRel + w.a + max(0.0, w.r);

  vec3 pos = position;
  pos.y = surfaceRel * uSceneScale * uExaggeration + (w.r > 0.01 ? 0.018 : -0.02);
  vec4 wp = modelMatrix * vec4(pos, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

export const WATER_FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D uMaskTex;
uniform vec2 uMaskOrigin;
uniform vec2 uMaskSpan;
uniform float uTime;
uniform float uShowHazardColors;
uniform float uSliceActive;
uniform vec2 uSliceNormal;
uniform float uSliceOffset;

varying vec2 vUv;
varying float vDepth;
varying float vSpeed;
varying float vHazard;
varying vec3 vWorldPos;

void main() {
  vec2 maskUv = (vUv - uMaskOrigin) / max(uMaskSpan, vec2(0.0001));
  if (maskUv.x < 0.0 || maskUv.x > 1.0 || maskUv.y < 0.0 || maskUv.y > 1.0) discard;
  if (texture2D(uMaskTex, maskUv).r < 0.48) discard;
  if (uSliceActive > 0.5 && dot(maskUv - 0.5, uSliceNormal) - uSliceOffset > 0.0) discard;
  if (vDepth < 0.018) discard;

  float depthT = clamp(vDepth / 1.4, 0.0, 1.0);
  vec3 shallowCol = vec3(0.14, 0.80, 0.94);
  vec3 deepCol = vec3(0.04, 0.25, 0.58);
  vec3 waterCol = mix(shallowCol, deepCol, pow(depthT, 0.72));

  if (uShowHazardColors > 0.5) {
    if (vHazard > 1.0 || vDepth > 1.2) {
      waterCol = mix(waterCol, vec3(0.95, 0.22, 0.24), 0.72);
    } else if (vHazard > 0.6 || vDepth > 0.5) {
      waterCol = mix(waterCol, vec3(0.98, 0.64, 0.10), 0.62);
    }
  }

  float wave = 0.5 + 0.5 * sin(vUv.x * 160.0 + vUv.y * 140.0 - uTime * 4.5);
  float foam = smoothstep(0.35, 1.6, vSpeed) * (0.25 + 0.35 * wave);
  waterCol = mix(waterCol, vec3(0.88, 0.98, 1.0), clamp(foam, 0.0, 0.55));

  vec3 viewDir = normalize(cameraPosition - vWorldPos);
  float fresnel = pow(1.0 - clamp(viewDir.y, 0.0, 1.0), 3.0);
  waterCol = mix(waterCol, vec3(0.68, 0.90, 1.0), fresnel * 0.32);

  float alpha = clamp(smoothstep(0.018, 0.14, vDepth) * (0.48 + 0.36 * depthT), 0.18, 0.86);
  gl_FragColor = vec4(waterCol, alpha);
}
`;

export const SKIRT_VERTEX_SHADER = /* glsl */ `
${BICUBIC_VERTEX_GLSL}

attribute vec2 aGridUv;
attribute float aIsTop;

uniform sampler2D uWaterTex;
uniform vec2 uWaterSize;
uniform float uUseSculpt;
uniform float uSceneScale;
uniform float uExaggeration;
uniform float uBaseDepth;
uniform vec2 uMaskOrigin;
uniform vec2 uMaskSpan;
uniform float uWipeActive;
uniform float uWipePos;

varying float vHeightM;
varying float vIsTop;
varying vec3 vNormal;
varying vec2 vGridUv;

vec4 sampleSkirtWaterBilinear(vec2 uv) {
  vec2 pos = vec2(uv.x, 1.0 - uv.y) * (uWaterSize - 1.0);
  vec2 i0 = floor(pos);
  vec2 f = fract(pos);
  vec2 c00 = clamp(i0, vec2(0.0), uWaterSize - 1.0);
  vec2 c10 = clamp(i0 + vec2(1.0, 0.0), vec2(0.0), uWaterSize - 1.0);
  vec2 c01 = clamp(i0 + vec2(0.0, 1.0), vec2(0.0), uWaterSize - 1.0);
  vec2 c11 = clamp(i0 + vec2(1.0, 1.0), vec2(0.0), uWaterSize - 1.0);
  vec4 w00 = texture2D(uWaterTex, (c00 + 0.5) / uWaterSize);
  vec4 w10 = texture2D(uWaterTex, (c10 + 0.5) / uWaterSize);
  vec4 w01 = texture2D(uWaterTex, (c01 + 0.5) / uWaterSize);
  vec4 w11 = texture2D(uWaterTex, (c11 + 0.5) / uWaterSize);
  return mix(mix(w00, w10, f.x), mix(w01, w11, f.x), f.y);
}

void main() {
  vNormal = normal;
  vIsTop = aIsTop;
  vGridUv = aGridUv;
  vec3 pos = position;
  if (aIsTop > 0.5) {
    vec2 maskUv = (aGridUv - uMaskOrigin) / max(uMaskSpan, vec2(0.0001));
    float effMorph = uWipeActive > 0.5
      ? smoothstep(uWipePos - 0.008, uWipePos + 0.008, maskUv.x)
      : uMorph;
    vec4 data;
    float dx;
    float dy;
    float lap;
    sampleBicubicWithDeriv(aGridUv, effMorph, data, dx, dy, lap);
    float sculpt = uUseSculpt > 0.5 ? sampleSkirtWaterBilinear(aGridUv).a : 0.0;
    float hRel = mix(data.r, data.b, effMorph) + sculpt;
    vHeightM = hRel;
    pos.y = hRel * uSceneScale * uExaggeration;
  } else {
    vHeightM = -uBaseDepth / max(0.0001, uSceneScale * uExaggeration);
    pos.y = -uBaseDepth;
  }
  gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
}
`;

export const SKIRT_FRAGMENT_SHADER = /* glsl */ `
uniform float uContourInterval;
uniform vec2 uMaskOrigin;
uniform vec2 uMaskSpan;
uniform float uSliceActive;
uniform vec2 uSliceNormal;
uniform float uSliceOffset;

varying float vHeightM;
varying float vIsTop;
varying vec3 vNormal;
varying vec2 vGridUv;

void main() {
  if (uSliceActive > 0.5) {
    vec2 maskUv = (vGridUv - uMaskOrigin) / max(uMaskSpan, vec2(0.0001));
    if (dot(maskUv - 0.5, uSliceNormal) - uSliceOffset > 0.0) discard;
  }

  float shade = 0.62 + 0.38 * abs(dot(normalize(vNormal), normalize(vec3(0.5, 0.4, 0.7))));
  vec3 topCol = vec3(0.15, 0.21, 0.29);
  vec3 botCol = vec3(0.06, 0.09, 0.13);
  vec3 col = mix(botCol, topCol, clamp(vIsTop, 0.0, 1.0)) * shade;

  float stepM = max(2.0, uContourInterval * 5.0);
  float c = vHeightM / stepM;
  float fw = max(fwidth(c), 0.002);
  float line = 1.0 - smoothstep(0.35, 1.2, abs(fract(c - 0.5) - 0.5) / fw);
  col = mix(col, vec3(0.28, 0.42, 0.56), line * 0.28 * smoothstep(0.05, 0.25, vIsTop));

  gl_FragColor = vec4(col, 1.0);
}
`;

/**
 * Builds a watertight geological cutaway skirt tracing the exact selected site polygon perimeter,
 * densified along every edge so its top matches the bicubic displaced terrain seamlessly.
 */
export function buildPolygonDioramaSkirtGeometry(
  grid: DemGridData,
  layout: SiteStudioLayout,
): THREE.BufferGeometry {
  const maxStepM = Math.max(3, Math.min(10, Math.max(layout.siteWorldW, layout.siteWorldH) / 64));
  const densified = resampleMetricRing(grid.siteRingMetric, maxStepM);

  const positions: number[] = [];
  const normals: number[] = [];
  const gridUvs: number[] = [];
  const isTops: number[] = [];
  const indices: number[] = [];
  let vOffset = 0;

  if (densified.length >= 3) {
    const m = densified.length;
    for (let i = 0; i < m; i++) {
      const aM = densified[i];
      const bM = densified[(i + 1) % m];
      const [u0, v0] = metricToGridUv(grid, aM[0], aM[1]);
      const [u1, v1] = metricToGridUv(grid, bM[0], bM[1]);
      const [x0, z0] = gridUvToStudioXZ(layout, u0, v0);
      const [x1, z1] = gridUvToStudioXZ(layout, u1, v1);

      const dx = x1 - x0;
      const dz = z1 - z0;
      const len = Math.max(1e-6, Math.hypot(dx, dz));
      const nx = -dz / len;
      const nz = dx / len;

      positions.push(x0, 0, z0, x0, 0, z0, x1, 0, z1, x1, 0, z1);
      normals.push(nx, 0, nz, nx, 0, nz, nx, 0, nz, nx, 0, nz);
      gridUvs.push(u0, v0, u0, v0, u1, v1, u1, v1);
      isTops.push(1.0, 0.0, 1.0, 0.0);

      indices.push(vOffset, vOffset + 1, vOffset + 2, vOffset + 1, vOffset + 3, vOffset + 2);
      vOffset += 4;
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geom.setAttribute('aGridUv', new THREE.Float32BufferAttribute(gridUvs, 2));
  geom.setAttribute('aIsTop', new THREE.Float32BufferAttribute(isTops, 1));
  geom.setIndex(indices);
  return geom;
}

/**
 * Builds a watertight solid baseplate matching the exact selected site polygon shape.
 */
export function buildPolygonFloorGeometry(
  grid: DemGridData,
  layout: SiteStudioLayout,
): THREE.BufferGeometry {
  const ring = normalizeMetricRingCcw(grid.siteRingMetric);
  if (ring.length < 3) {
    const fallback = new THREE.PlaneGeometry(layout.subPlaneW, layout.subPlaneH, 1, 1);
    fallback.rotateX(Math.PI / 2);
    return fallback;
  }

  const shape = new THREE.Shape();
  for (let i = 0; i < ring.length; i++) {
    const [u, v] = metricToGridUv(grid, ring[i][0], ring[i][1]);
    const [x, z] = gridUvToStudioXZ(layout, u, v);
    if (i === 0) shape.moveTo(x, -z);
    else shape.lineTo(x, -z);
  }
  shape.closePath();

  const geom = new THREE.ShapeGeometry(shape);
  geom.rotateX(-Math.PI / 2);
  return geom;
}
