import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import * as THREE from 'three';
import {
  Box,
  Camera,
  CloudRain,
  Compass,
  Download,
  Droplets,
  Eye,
  Grid3X3,
  Layers,
  Loader2,
  MapPin,
  Mountain,
  MousePointer2,
  Pause,
  Play,
  PlusSquare,
  RotateCcw,
  Ruler,
  Scale,
  Scissors,
  Sparkles,
  SplitSquareHorizontal,
  Square,
  Sun,
  Trash2,
  Trees,
  Video,
  X,
} from 'lucide-react';
import { buildSatelliteDrapeCanvas } from '../engine/satelliteDrape';
import {
  ShallowWaterSim,
  type StormSurfaceMode,
  type StormTelemetry,
} from '../engine/shallowWater';
import { computeFloodMitigationProof } from '../engine/siteOptimizer';
import {
  computeSolarPosition,
  formatSolarTime,
  type SolarSeason,
} from '../engine/solarMath';
import { detectStateForPolygon } from '../engine/stateOverlayRegistry';
import { exportTerrainGlb, exportTerrainStl } from '../engine/terrain3DExport';
import {
  buildElevationDataTexture,
  buildPolygonDioramaSkirtGeometry,
  buildPolygonFloorGeometry,
  buildSiteMaskTexture,
  buildSiteSubPlaneGeometry,
  buildSuitabilityTexture,
  computeSiteStudioLayout,
  gridUvToStudioXZ,
  metricToGridUv,
  SKIRT_FRAGMENT_SHADER,
  SKIRT_VERTEX_SHADER,
  STUDIO_MODE_INDEX,
  TERRAIN_FRAGMENT_SHADER,
  TERRAIN_VERTEX_SHADER,
  WATER_FRAGMENT_SHADER,
  WATER_VERTEX_SHADER,
  type SiteStudioLayout,
  type StudioTextureMode,
} from '../engine/terrainShader';
import { useAppStore } from '../store/useAppStore';
import type {
  AwarenessCallout3D,
  ContourInterval,
  DemGridData,
  DesignPad,
  ExternalCatchmentSummary,
  FloodMitigationProof,
  GeotechBorehole,
  GradingSculptFeature,
  HillshadeParams,
  LensMode,
  RetainingWallSegment,
  SubsurfaceStrataSummary,
} from '../types/terrain';

type PhysicsMode = 'none' | 'storm' | 'solar' | 'viewshed';
type StormBrush = 'orbit' | 'bund' | 'basin' | 'benched-pit' | 'flatten' | 'smooth';
type StudioTool = 'orbit' | 'measure' | 'pad' | 'slice';
type CameraPreset = 'iso' | 'top' | 'north' | 'east' | 'low';

/**
 * Relief-aware smart Z-Scale default so steep ridges (e.g. 38m QLD LiDAR) and 3D pins
 * frame cleanly inside the frustum on both desktop and mobile without vertical cropping.
 */
function computeSmartExaggeration(grid: DemGridData, layout: SiteStudioLayout): number {
  const reliefM = Math.max(0.5, grid.maxDtm - grid.minDtm);
  const siteSpanM = Math.max(layout.siteWorldW, layout.siteWorldH);
  const ideal = (siteSpanM * 0.22) / reliefM;
  const clamped = Math.max(1.0, Math.min(4.0, ideal));
  return Math.round(clamped * 2) / 2;
}

interface ProbeTelemetry {
  u: number;
  v: number;
  easting: number;
  northing: number;
  dtmM: number;
  proposedM: number;
  cutFillM: number;
  slopePct: number;
  aspectLabel: string;
  ndsmM: number;
}

interface MeasurePoint {
  u: number;
  v: number;
  easting: number;
  northing: number;
  elevM: number;
}

interface SliceSample {
  distM: number;
  dtmM: number;
  proposedM: number;
}

interface StudioSceneProps {
  grid: DemGridData;
  layout: SiteStudioLayout;
  proposedGrid: Float32Array | null;
  suitabilityGrid: Float32Array | null;
  awarenessCallouts: AwarenessCallout3D[];
  showAwarenessPins: boolean;
  satelliteCanvas: HTMLCanvasElement | null;
  textureMode: StudioTextureMode;
  exaggeration: number;
  morph: number;
  wipeActive: boolean;
  wipePos: number;
  flythroughActive: boolean;
  flythroughStartMs: number;
  overlayBlend: number;
  hillshadeParams: HillshadeParams;
  contourInterval: ContourInterval;
  showContours: boolean;
  showWireframe: boolean;
  showDesignPlane: boolean;
  showCanopy3D: boolean;
  showWaterFlow: boolean;
  maxCutFillM: number;
  // Interactive 3D Engineering Tools
  studioTool: StudioTool;
  sliceAngleDeg: number;
  sliceOffset: number;
  measurePoints: MeasurePoint[];
  retainingSegments: RetainingWallSegment[];
  showRetainingWalls3D: boolean;
  designPads: DesignPad[];
  selectedPadId: string | null;
  subsurfaceStrata: SubsurfaceStrataSummary | null;
  geotechBoreholes: GeotechBorehole[];
  showRockStrata3D: boolean;
  externalCatchment: ExternalCatchmentSummary | null;
  showContextCollar3D: boolean;
  onProbeChange: (probe: ProbeTelemetry | null) => void;
  onMeasureClick: (pt: MeasurePoint) => void;
  onPadPlaceClick: (u: number, v: number) => void;
  onSelectPad: (padId: string) => void;
  onUpdatePad: (padId: string, patch: Partial<DesignPad>) => void;
  cameraPresetReq: { preset: CameraPreset; nonce: number } | null;
  onCompassDeg: (deg: number) => void;
  // Physics Lab Props
  physicsMode: PhysicsMode;
  stormSim: ShallowWaterSim;
  stormRunning: boolean;
  stormRaining: boolean;
  stormRainMmHr: number;
  stormSurface: StormSurfaceMode;
  stormHazardColors: boolean;
  stormBrush: StormBrush;
  onStormTelemetry: (t: StormTelemetry) => void;
  onSculptStroke: (
    u: number,
    v: number,
    deltaM: number,
    radiusM: number,
    meta?: {
      kind: 'bund' | 'basin' | 'benched-pit' | 'flatten' | 'smooth';
      stepHeightM?: number;
      targetRlM?: number;
    },
  ) => void;
  solarSunDir: [number, number, number] | null;
  solarIncludeCanopy: boolean;
  observerUv: [number, number];
  observerEyeHeightM: number;
  onObserverPick: (uv: [number, number]) => void;
}

const CANOPY_VERTEX_SHADER = /* glsl */ `
uniform sampler2D uElevTex;
uniform float uSceneScale;
uniform float uExaggeration;

varying vec2 vUv;
varying float vNdsm;

void main() {
  vUv = uv;
  vec2 gridUv = vec2(uv.x, 1.0 - uv.y);
  vec4 d = texture2D(uElevTex, gridUv);
  vNdsm = d.g;
  vec3 pos = position;
  float h = (d.r + max(0.0, d.g)) * uSceneScale * uExaggeration;
  pos.y = h;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
}
`;

const CANOPY_FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D uMaskTex;
uniform vec2 uMaskOrigin;
uniform vec2 uMaskSpan;
uniform float uSliceActive;
uniform vec2 uSliceNormal;
uniform float uSliceOffset;

varying vec2 vUv;
varying float vNdsm;

void main() {
  vec2 maskUv = (vUv - uMaskOrigin) / max(uMaskSpan, vec2(0.0001));
  if (maskUv.x < 0.0 || maskUv.x > 1.0 || maskUv.y < 0.0 || maskUv.y > 1.0) discard;
  if (texture2D(uMaskTex, maskUv).r < 0.48) discard;
  if (uSliceActive > 0.5 && dot(maskUv - 0.5, uSliceNormal) - uSliceOffset > 0.0) discard;
  if (vNdsm < 2.0) discard;
  vec3 col = vNdsm < 5.0
    ? vec3(0.09, 0.72, 0.56)
    : vNdsm < 12.0
      ? vec3(0.18, 0.62, 0.34)
      : vec3(0.92, 0.54, 0.16);
  float alpha = mix(0.32, 0.68, clamp((vNdsm - 2.0) / 10.0, 0.0, 1.0));
  gl_FragColor = vec4(col, alpha);
}
`;

const DESIGN_VERTEX_SHADER = /* glsl */ `
uniform sampler2D uElevTex;
uniform float uSceneScale;
uniform float uExaggeration;

varying vec2 vUv;

void main() {
  vUv = uv;
  vec4 d = texture2D(uElevTex, vec2(uv.x, 1.0 - uv.y));
  vec3 pos = position;
  pos.y = d.b * uSceneScale * uExaggeration + 0.014;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
}
`;

const DESIGN_FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D uMaskTex;
uniform vec2 uMaskOrigin;
uniform vec2 uMaskSpan;
uniform float uSliceActive;
uniform vec2 uSliceNormal;
uniform float uSliceOffset;

varying vec2 vUv;

void main() {
  vec2 maskUv = (vUv - uMaskOrigin) / max(uMaskSpan, vec2(0.0001));
  if (maskUv.x < 0.0 || maskUv.x > 1.0 || maskUv.y < 0.0 || maskUv.y > 1.0) discard;
  if (texture2D(uMaskTex, maskUv).r < 0.48) discard;
  if (uSliceActive > 0.5 && dot(maskUv - 0.5, uSliceNormal) - uSliceOffset > 0.0) discard;
  vec2 g = abs(fract(maskUv * 16.0 - 0.5) - 0.5) / max(fwidth(maskUv * 16.0), vec2(0.001));
  float gridLine = 1.0 - min(min(g.x, g.y), 1.0);
  vec3 col = mix(vec3(0.96, 0.66, 0.12), vec3(1.0, 0.90, 0.58), gridLine * 0.65);
  float alpha = 0.22 + gridLine * 0.24;
  gl_FragColor = vec4(col, alpha);
}
`;

/**
 * Sample bilinear elevation & engineering telemetry from the DEM + Proposed surface at grid UV [u, v].
 */
function sampleProbeAtUv(
  grid: DemGridData,
  proposedGrid: Float32Array | null,
  u: number,
  v: number,
): ProbeTelemetry {
  const cu = Math.max(0, Math.min(1, u));
  const cv = Math.max(0, Math.min(1, v));
  const fx = cu * (grid.width - 1);
  const fy = (1 - cv) * (grid.height - 1);
  const c0 = Math.max(0, Math.min(grid.width - 2, Math.floor(fx)));
  const r0 = Math.max(0, Math.min(grid.height - 2, Math.floor(fy)));
  const tx = fx - c0;
  const ty = fy - r0;

  const bilerp = (arr: Float32Array, fallback: number): number => {
    const z00 = arr[r0 * grid.width + c0];
    const z10 = arr[r0 * grid.width + c0 + 1];
    const z01 = arr[(r0 + 1) * grid.width + c0];
    const z11 = arr[(r0 + 1) * grid.width + c0 + 1];
    if (!Number.isFinite(z00) || !Number.isFinite(z10) || !Number.isFinite(z01) || !Number.isFinite(z11)) {
      return Number.isFinite(z00) ? z00 : fallback;
    }
    return (z00 * (1 - tx) + z10 * tx) * (1 - ty) + (z01 * (1 - tx) + z11 * tx) * ty;
  };

  const base = Number.isFinite(grid.minDtm) ? grid.minDtm : 0;
  const dtmM = bilerp(grid.dtm, base);
  const proposedM = proposedGrid ? bilerp(proposedGrid, dtmM) : dtmM;
  const ndsmM = Math.max(0, bilerp(grid.ndsm, 0));

  const easting = grid.originX + (fx + 0.5) * grid.cellSizeX;
  const northing = grid.originY - (fy + 0.5) * grid.cellSizeY;

  const col = Math.max(1, Math.min(grid.width - 2, Math.round(fx)));
  const row = Math.max(1, Math.min(grid.height - 2, Math.round(fy)));
  const zL = grid.dtm[row * grid.width + (col - 1)];
  const zR = grid.dtm[row * grid.width + (col + 1)];
  const zN = grid.dtm[(row - 1) * grid.width + col];
  const zS = grid.dtm[(row + 1) * grid.width + col];
  const gx = Number.isFinite(zL) && Number.isFinite(zR) ? (zR - zL) / (2 * grid.cellSizeX) : 0;
  const gy = Number.isFinite(zN) && Number.isFinite(zS) ? (zN - zS) / (2 * grid.cellSizeY) : 0;
  const slopePct = Math.hypot(gx, gy) * 100;

  let aspectLabel = 'Flat';
  if (slopePct >= 1.5) {
    const az = ((Math.atan2(-gx, -gy) * 180) / Math.PI + 360) % 360;
    const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    aspectLabel = `${dirs[Math.floor(((az + 22.5) % 360) / 45)]} (${Math.round(az)}°)`;
  }

  return {
    u: cu,
    v: cv,
    easting,
    northing,
    dtmM,
    proposedM,
    cutFillM: dtmM - proposedM,
    slopePct,
    aspectLabel,
    ndsmM,
  };
}

function sampleGridRelDtmAtUv(grid: DemGridData, u: number, v: number): number {
  const base = Number.isFinite(grid.minDtm) ? grid.minDtm : 0;
  const col = Math.max(0, Math.min(grid.width - 1, Math.round(u * (grid.width - 1))));
  const row = Math.max(0, Math.min(grid.height - 1, Math.round((1 - v) * (grid.height - 1))));
  const z = grid.dtm[row * grid.width + col];
  return Number.isFinite(z) ? z - base : 0;
}

/**
 * Samples a synchronized 2D cross-section profile right along the active 3D GPU slicer plane!
 */
function computeSliceProfile(
  grid: DemGridData,
  layout: SiteStudioLayout,
  proposedGrid: Float32Array | null,
  angleDeg: number,
  offset: number,
): SliceSample[] {
  const rad = (angleDeg * Math.PI) / 180;
  const nx = Math.cos(rad);
  const ny = Math.sin(rad);
  // Tangent vector along the slice cut line
  const tx = -ny;
  const ty = nx;

  const uSpan = Math.max(1e-5, layout.uMax - layout.uMin);
  const vSpan = Math.max(1e-5, layout.vMax - layout.vMin);
  const samples: SliceSample[] = [];
  const N = 84;

  let firstE = 0;
  let firstN = 0;
  let started = false;

  for (let i = 0; i <= N; i++) {
    const s = -0.58 + (i / N) * 1.16;
    const lx = nx * offset + tx * s;
    const ly = ny * offset + ty * s;
    const maskU = lx + 0.5;
    const maskV = ly + 0.5;
    if (maskU < 0 || maskU > 1 || maskV < 0 || maskV > 1) continue;

    const u = layout.uMin + maskU * uSpan;
    const v = layout.vMin + maskV * vSpan;
    const col = Math.max(0, Math.min(grid.width - 1, Math.round(u * (grid.width - 1))));
    const row = Math.max(0, Math.min(grid.height - 1, Math.round((1 - v) * (grid.height - 1))));
    if (grid.siteMask[row * grid.width + col] !== 1) continue;

    const p = sampleProbeAtUv(grid, proposedGrid, u, v);
    if (!started) {
      firstE = p.easting;
      firstN = p.northing;
      started = true;
    }
    const distM = Math.hypot(p.easting - firstE, p.northing - firstN);
    samples.push({ distM, dtmM: p.dtmM, proposedM: p.proposedM });
  }

  return samples;
}

/**
 * Animated 3D overland water-flow droplets advecting downhill strictly inside the selected site polygon.
 */
function StudioRunoffParticles({
  grid,
  layout,
  exaggeration,
  visible,
}: {
  grid: DemGridData;
  layout: SiteStudioLayout;
  exaggeration: number;
  visible: boolean;
}) {
  const sim = useMemo(() => {
    const { width, height, dtm, siteMask } = grid;
    const gradX = new Float32Array(width * height);
    const gradY = new Float32Array(width * height);
    const siteCellList: number[] = [];

    for (let r = 1; r < height - 1; r++) {
      for (let c = 1; c < width - 1; c++) {
        const idx = r * width + c;
        if (siteMask[idx] === 1) siteCellList.push(idx);
        const zL = dtm[idx - 1];
        const zR = dtm[idx + 1];
        const zU = dtm[idx - width];
        const zD = dtm[idx + width];
        if (Number.isFinite(zL) && Number.isFinite(zR) && Number.isFinite(zU) && Number.isFinite(zD)) {
          gradX[idx] = (zL - zR) / (2 * grid.cellSizeX);
          gradY[idx] = (zU - zD) / (2 * grid.cellSizeY);
        }
      }
    }

    const siteCells = Int32Array.from(siteCellList);
    const count = siteCells.length > 0 ? Math.min(1200, Math.max(160, siteCells.length * 6)) : 0;
    const px = new Float32Array(count);
    const py = new Float32Array(count);
    const age = new Float32Array(count);
    const maxAge = new Float32Array(count);
    const positions = new Float32Array(count * 3);

    for (let i = 0; i < count; i++) {
      const cellIdx = siteCells[Math.floor(Math.random() * siteCells.length)];
      const cr = (cellIdx / width) | 0;
      const cc = cellIdx - cr * width;
      px[i] = cc + (Math.random() - 0.5) * 0.8;
      py[i] = cr + (Math.random() - 0.5) * 0.8;
      maxAge[i] = 1.8 + Math.random() * 3.4;
      age[i] = Math.random() * maxAge[i];
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));

    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        void main() {
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mvPosition;
          gl_PointSize = clamp(32.0 / max(1.0, -mvPosition.z), 2.5, 6.2);
        }
      `,
      fragmentShader: /* glsl */ `
        void main() {
          vec2 c = gl_PointCoord - 0.5;
          float d = length(c);
          if (d > 0.5) discard;
          float alpha = smoothstep(0.5, 0.05, d) * 0.92;
          gl_FragColor = vec4(0.22, 0.91, 1.0, alpha);
        }
      `,
    });

    return { count, px, py, age, maxAge, positions, gradX, gradY, siteCells, geom, mat };
  }, [grid]);

  useEffect(() => {
    return () => {
      sim.geom.dispose();
      sim.mat.dispose();
    };
  }, [sim]);

  useFrame((_state, delta) => {
    if (!visible || sim.count === 0 || sim.siteCells.length === 0) return;
    const dt = Math.min(0.05, delta);
    const { width, height, dtm, siteMask, minDtm } = grid;
    const base = Number.isFinite(minDtm) ? minDtm : 0;

    const respawn = (i: number): [number, number] => {
      const cellIdx = sim.siteCells[Math.floor(Math.random() * sim.siteCells.length)];
      const cr = (cellIdx / width) | 0;
      const cc = cellIdx - cr * width;
      sim.age[i] = 0;
      return [cc + (Math.random() - 0.5) * 0.8, cr + (Math.random() - 0.5) * 0.8];
    };

    for (let i = 0; i < sim.count; i++) {
      sim.age[i] += dt;
      let cx = sim.px[i];
      let cy = sim.py[i];

      const ix = Math.max(1, Math.min(width - 2, Math.round(cx)));
      const iy = Math.max(1, Math.min(height - 2, Math.round(cy)));
      const idx = iy * width + ix;
      const gx = sim.gradX[idx];
      const gy = sim.gradY[idx];
      const mag = Math.hypot(gx, gy);

      if (
        siteMask[idx] !== 1 ||
        sim.age[i] > sim.maxAge[i] ||
        mag < 0.0015 ||
        cx < 1 ||
        cy < 1 ||
        cx > width - 2 ||
        cy > height - 2
      ) {
        [cx, cy] = respawn(i);
      } else {
        const speed = Math.min(7.5, 1.4 + mag * 42.0);
        const nx = cx + (gx / mag) * speed * dt;
        const ny = cy + (gy / mag) * speed * dt;
        const nix = Math.max(0, Math.min(width - 1, Math.round(nx)));
        const niy = Math.max(0, Math.min(height - 1, Math.round(ny)));
        if (siteMask[niy * width + nix] !== 1) {
          [cx, cy] = respawn(i);
        } else {
          cx = nx;
          cy = ny;
        }
      }

      sim.px[i] = cx;
      sim.py[i] = cy;

      const x0 = Math.max(0, Math.min(width - 2, Math.floor(cx)));
      const y0 = Math.max(0, Math.min(height - 2, Math.floor(cy)));
      const fx = cx - x0;
      const fy = cy - y0;
      const z00 = dtm[y0 * width + x0];
      const z10 = dtm[y0 * width + x0 + 1];
      const z01 = dtm[(y0 + 1) * width + x0];
      const z11 = dtm[(y0 + 1) * width + x0 + 1];
      const h =
        Number.isFinite(z00) && Number.isFinite(z10) && Number.isFinite(z01) && Number.isFinite(z11)
          ? (z00 * (1 - fx) + z10 * fx) * (1 - fy) + (z01 * (1 - fx) + z11 * fx) * fy
          : base;

      const u = cx / Math.max(1, width - 1);
      const v = 1 - cy / Math.max(1, height - 1);
      const [wx, wz] = gridUvToStudioXZ(layout, u, v);
      const o = i * 3;
      sim.positions[o] = wx;
      sim.positions[o + 1] = Math.max(0, h - base) * layout.sceneScale * exaggeration + 0.05;
      sim.positions[o + 2] = wz;
    }

    (sim.geom.attributes.position as THREE.BufferAttribute).needsUpdate = true;
  });

  if (!visible || sim.count === 0) return null;
  return <points geometry={sim.geom} material={sim.mat} frustumCulled={false} />;
}

/**
 * 3D Draped Geodesic Survey Tape & Survey Stakes for Interactive 3D Measurement.
 */
function StudioMeasureOverlay({
  grid,
  layout,
  proposedGrid,
  morph,
  exaggeration,
  points,
}: {
  grid: DemGridData;
  layout: SiteStudioLayout;
  proposedGrid: Float32Array | null;
  morph: number;
  exaggeration: number;
  points: MeasurePoint[];
}) {
  const lineGeom = useMemo(() => {
    const geom = new THREE.BufferGeometry();
    if (points.length < 2) return geom;

    const base = Number.isFinite(grid.minDtm) ? grid.minDtm : 0;
    const verts: number[] = [];
    const stepsPerSeg = 28;

    for (let s = 0; s < points.length - 1; s++) {
      const a = points[s];
      const b = points[s + 1];
      for (let i = 0; i <= stepsPerSeg; i++) {
        const t = i / stepsPerSeg;
        const u = a.u + (b.u - a.u) * t;
        const v = a.v + (b.v - a.v) * t;
        const p = sampleProbeAtUv(grid, proposedGrid, u, v);
        const zRel = (p.dtmM * (1 - morph) + p.proposedM * morph) - base;
        const [x, z] = gridUvToStudioXZ(layout, u, v);
        verts.push(x, zRel * layout.sceneScale * exaggeration + 0.07, z);
      }
    }

    geom.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    return geom;
  }, [grid, layout, proposedGrid, morph, exaggeration, points]);

  useEffect(() => () => lineGeom.dispose(), [lineGeom]);

  const base = Number.isFinite(grid.minDtm) ? grid.minDtm : 0;

  if (points.length === 0) return null;

  return (
    <group>
      {points.map((pt, idx) => {
        const p = sampleProbeAtUv(grid, proposedGrid, pt.u, pt.v);
        const zRel = p.dtmM * (1 - morph) + p.proposedM * morph - base;
        const [x, z] = gridUvToStudioXZ(layout, pt.u, pt.v);
        const y = zRel * layout.sceneScale * exaggeration;
        return (
          <group key={idx} position={[x, y, z]}>
            <mesh position={[0, 0.22, 0]}>
              <cylinderGeometry args={[0.025, 0.025, 0.44, 10]} />
              <meshBasicMaterial color="#e0f2fe" />
            </mesh>
            <mesh position={[0, 0.46, 0]}>
              <sphereGeometry args={[0.09, 14, 14]} />
              <meshBasicMaterial color="#22d3ee" />
            </mesh>
          </group>
        );
      })}
      {points.length >= 2 && (
        <line>
          <primitive object={lineGeom} attach="geometry" />
          <lineBasicMaterial color="#38bdf8" linewidth={2} />
        </line>
      )}
    </group>
  );
}

const NOOP_RAYCAST = () => undefined;

/**
 * 3D Architectural Graded Building Pad Slabs with Interactive On-Terrain Transform Gizmos:
 * - Cyan XY Slide Disc (drag across terrain at 60 FPS)
 * - Emerald Vertical Z Elevation Arrow (drag up/down to lift/lower Finished RL)
 * - Violet Rotation Handle (drag to rotate pad azimuth in 5° steps)
 */
function StudioDesignPads3D({
  grid,
  layout,
  exaggeration,
  pads,
  selectedPadId,
  interactive,
  onSelectPad,
  onUpdatePad,
  onGizmoDragChange,
}: {
  grid: DemGridData;
  layout: SiteStudioLayout;
  exaggeration: number;
  pads: DesignPad[];
  selectedPadId: string | null;
  interactive: boolean;
  onSelectPad: (padId: string) => void;
  onUpdatePad: (padId: string, patch: Partial<DesignPad>) => void;
  onGizmoDragChange: (dragging: boolean) => void;
}) {
  const { camera, gl } = useThree();
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
    };
  }, []);

  const startGizmoDrag = (
    e: ThreeEvent<PointerEvent>,
    pad: DesignPad,
    mode: 'xy' | 'z' | 'rot',
    padTopY: number,
  ) => {
    e.stopPropagation();
    onSelectPad(pad.id);
    onGizmoDragChange(true);
    dragCleanupRef.current?.();

    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const startRl = pad.targetElevationM;
    const startRot = pad.rotationDeg;
    const startE = pad.centerEasting;
    const startN = pad.centerNorthing;

    const dom = gl.domElement;
    const raycaster = new THREE.Raycaster();
    const dragPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -padTopY);
    const startHit = new THREE.Vector3();
    const curHit = new THREE.Vector3();

    const clientToPlane = (cx: number, cy: number, out: THREE.Vector3): boolean => {
      const rect = dom.getBoundingClientRect();
      const ndc = new THREE.Vector2(
        ((cx - rect.left) / Math.max(1, rect.width)) * 2 - 1,
        -((cy - rect.top) / Math.max(1, rect.height)) * 2 + 1,
      );
      raycaster.setFromCamera(ndc, camera);
      return raycaster.ray.intersectPlane(dragPlane, out) !== null;
    };

    const hasStartHit = clientToPlane(startClientX, startClientY, startHit);
    let lastEmitMs = 0;

    const onMove = (ev: PointerEvent) => {
      const now = performance.now();
      if (now - lastEmitMs < 24) return;
      lastEmitMs = now;

      if (mode === 'z') {
        const dyPx = startClientY - ev.clientY;
        const deltaM = dyPx * 0.045;
        const nextRl = Number((startRl + deltaM).toFixed(1));
        onUpdatePad(pad.id, { targetElevationM: nextRl });
      } else if (mode === 'rot') {
        const dxPx = ev.clientX - startClientX;
        let nextRot = Math.round((startRot + dxPx * 0.75) / 5) * 5;
        while (nextRot > 180) nextRot -= 360;
        while (nextRot < -180) nextRot += 360;
        onUpdatePad(pad.id, { rotationDeg: nextRot });
      } else if (mode === 'xy' && hasStartHit && clientToPlane(ev.clientX, ev.clientY, curHit)) {
        const dStudioX = curHit.x - startHit.x;
        const dStudioZ = curHit.z - startHit.z;
        // Studio +X = East, +Z = South (so Northing decreases with +Z)
        const dEast = dStudioX / Math.max(1e-5, layout.sceneScale);
        const dNorth = -dStudioZ / Math.max(1e-5, layout.sceneScale);
        const nextE = Math.max(
          grid.originX + grid.cellSizeX,
          Math.min(grid.maxX - grid.cellSizeX, startE + dEast),
        );
        const nextN = Math.max(
          grid.minY + grid.cellSizeY,
          Math.min(grid.originY - grid.cellSizeY, startN + dNorth),
        );
        const [nu, nv] = metricToGridUv(grid, nextE, nextN);
        onUpdatePad(pad.id, {
          centerEasting: nextE,
          centerNorthing: nextN,
          u: nu,
          v: nv,
        });
      }
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      dragCleanupRef.current = null;
      onGizmoDragChange(false);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    dragCleanupRef.current = onUp;
  };

  if (pads.length === 0) return null;
  const base = Number.isFinite(grid.minDtm) ? grid.minDtm : 0;

  return (
    <group>
      {pads.map((pad) => {
        const [u, v] = metricToGridUv(grid, pad.centerEasting, pad.centerNorthing);
        const [cx, cz] = gridUvToStudioXZ(layout, u, v);
        const padW = pad.widthM * layout.sceneScale;
        const padD = pad.depthM * layout.sceneScale;
        const padTopY = (pad.targetElevationM - base) * layout.sceneScale * exaggeration + 0.022;
        const slabH = 0.055;
        const isSel = pad.id === selectedPadId;

        return (
          <group
            key={pad.id}
            position={[cx, padTopY, cz]}
            rotation={[0, (pad.rotationDeg * Math.PI) / 180, 0]}
            onPointerDown={
              interactive
                ? (e) => {
                    e.stopPropagation();
                    onSelectPad(pad.id);
                  }
                : undefined
            }
          >
            {/* Engineered concrete/gravel pad bench */}
            <mesh
              position={[0, -slabH * 0.5, 0]}
              raycast={interactive ? THREE.Mesh.prototype.raycast : NOOP_RAYCAST}
            >
              <boxGeometry args={[padW, slabH, padD]} />
              <meshStandardMaterial
                color={isSel ? '#38bdf8' : '#f59e0b'}
                roughness={0.55}
                metalness={0.12}
                transparent
                opacity={isSel ? 0.58 : 0.44}
              />
            </mesh>
            {/* Crisp outer CAD outline frame */}
            <lineSegments
              position={[0, 0.008, 0]}
              raycast={interactive ? THREE.LineSegments.prototype.raycast : NOOP_RAYCAST}
            >
              <edgesGeometry args={[new THREE.BoxGeometry(padW, slabH * 0.4, padD)]} />
              <lineBasicMaterial color={isSel ? '#7dd3fc' : '#fcd34d'} />
            </lineSegments>

            {/* Interactive 3D Transform Gizmo on Selected Pad */}
            {isSel && interactive && (
              <group>
                {/* XY Ground Slide Ring */}
                <mesh
                  position={[0, 0.05, 0]}
                  rotation={[-Math.PI / 2, 0, 0]}
                  onPointerDown={(e) => startGizmoDrag(e, pad, 'xy', padTopY)}
                >
                  <ringGeometry args={[Math.min(0.28, Math.max(0.14, padW * 0.2)), Math.min(0.42, Math.max(0.22, padW * 0.3)), 28]} />
                  <meshBasicMaterial color="#38bdf8" side={THREE.DoubleSide} transparent opacity={0.85} />
                </mesh>

                {/* Vertical Z RL Lift Arrow */}
                <group
                  position={[0, 0.05, 0]}
                  onPointerDown={(e) => startGizmoDrag(e, pad, 'z', padTopY)}
                >
                  <mesh position={[0, 0.32, 0]}>
                    <cylinderGeometry args={[0.032, 0.032, 0.64, 10]} />
                    <meshBasicMaterial color="#10b981" />
                  </mesh>
                  <mesh position={[0, 0.7, 0]}>
                    <coneGeometry args={[0.1, 0.22, 12]} />
                    <meshBasicMaterial color="#34d399" />
                  </mesh>
                </group>

                {/* Rotation Handle Orb */}
                <mesh
                  position={[padW * 0.5 + 0.18, 0.12, 0]}
                  onPointerDown={(e) => startGizmoDrag(e, pad, 'rot', padTopY)}
                >
                  <sphereGeometry args={[0.095, 14, 14]} />
                  <meshBasicMaterial color="#c084fc" />
                </mesh>
              </group>
            )}
          </group>
        );
      })}
    </group>
  );
}

/**
 * 3D Subsurface Hard Rock Horizon Mesh + Geotechnical Borehole Drill Rods (BH-1, BH-2, ...).
 */
function StudioSubsurfaceStrata3D({
  grid,
  layout,
  exaggeration,
  strata,
  boreholes,
  visible,
}: {
  grid: DemGridData;
  layout: SiteStudioLayout;
  exaggeration: number;
  strata: SubsurfaceStrataSummary | null;
  boreholes: GeotechBorehole[];
  visible: boolean;
}) {
  const rockGeom = useMemo(() => {
    const geom = new THREE.BufferGeometry();
    if (!visible || !strata) return geom;

    const base = Number.isFinite(grid.minDtm) ? grid.minDtm : 0;
    const step = Math.max(1, Math.ceil(Math.max(grid.width, grid.height) / 56));
    const pos: number[] = [];

    const toPt = (r: number, c: number): [number, number, number] => {
      const idx = r * grid.width + c;
      const u = (c + 0.5) / grid.width;
      const v = 1 - (r + 0.5) / grid.height;
      const [x, z] = gridUvToStudioXZ(layout, u, v);
      const rockZ = strata.hardRockSurfaceGrid[idx];
      const y = (Number.isFinite(rockZ) ? rockZ - base : -2.5) * layout.sceneScale * exaggeration;
      return [x, y, z];
    };

    for (let r = 0; r < grid.height - step; r += step) {
      for (let c = 0; c < grid.width - step; c += step) {
        const i00 = r * grid.width + c;
        const i10 = r * grid.width + (c + step);
        const i01 = (r + step) * grid.width + c;
        const i11 = (r + step) * grid.width + (c + step);
        if (
          grid.siteMask[i00] !== 1 &&
          grid.siteMask[i10] !== 1 &&
          grid.siteMask[i01] !== 1 &&
          grid.siteMask[i11] !== 1
        ) {
          continue;
        }
        const p00 = toPt(r, c);
        const p10 = toPt(r, c + step);
        const p01 = toPt(r + step, c);
        const p11 = toPt(r + step, c + step);
        pos.push(...p00, ...p10, ...p11, ...p00, ...p11, ...p01);
      }
    }

    geom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geom.computeVertexNormals();
    return geom;
  }, [grid, layout, exaggeration, strata, visible]);

  useEffect(() => () => rockGeom.dispose(), [rockGeom]);

  if (!visible || !strata) return null;
  const base = Number.isFinite(grid.minDtm) ? grid.minDtm : 0;

  return (
    <group>
      <mesh geometry={rockGeom} raycast={NOOP_RAYCAST}>
        <meshBasicMaterial
          color="#d946ef"
          transparent
          opacity={0.34}
          side={THREE.DoubleSide}
          depthWrite={false}
        />
      </mesh>
      <mesh geometry={rockGeom} raycast={NOOP_RAYCAST}>
        <meshBasicMaterial
          color="#f0abfc"
          wireframe
          transparent
          opacity={0.28}
          depthWrite={false}
        />
      </mesh>

      {/* Geotechnical Borehole Drill Rods */}
      {boreholes.map((bh) => {
        const [u, v] = metricToGridUv(grid, bh.easting, bh.northing);
        const [x, z] = gridUvToStudioXZ(layout, u, v);
        const col = Math.max(0, Math.min(grid.width - 1, Math.round(u * (grid.width - 1))));
        const row = Math.max(0, Math.min(grid.height - 1, Math.round((1 - v) * (grid.height - 1))));
        const surfZ = grid.dtm[row * grid.width + col];
        const topY = (Number.isFinite(surfZ) ? surfZ - base : 0) * layout.sceneScale * exaggeration;
        const rodLen = Math.max(0.25, bh.hardRockDepthM * layout.sceneScale * exaggeration + 0.25);
        return (
          <group key={bh.id} position={[x, topY, z]}>
            <mesh position={[0, -rodLen * 0.5 + 0.15, 0]} raycast={NOOP_RAYCAST}>
              <cylinderGeometry args={[0.032, 0.032, rodLen, 10]} />
              <meshBasicMaterial color="#e879f9" />
            </mesh>
            <mesh position={[0, 0.24, 0]} raycast={NOOP_RAYCAST}>
              <sphereGeometry args={[0.085, 12, 12]} />
              <meshBasicMaterial color="#f5d0fe" />
            </mesh>
          </group>
        );
      })}
    </group>
  );
}

/**
 * 3D Surrounding Off-Site Terrain Context Collar (outside the site cutaway skirt)
 * plus glowing cyan External Catchment Inflow Arrows pointing across the perimeter.
 */
function StudioContextCollar3D({
  grid,
  layout,
  exaggeration,
  externalCatchment,
  visible,
}: {
  grid: DemGridData;
  layout: SiteStudioLayout;
  exaggeration: number;
  externalCatchment: ExternalCatchmentSummary | null;
  visible: boolean;
}) {
  const collarGeom = useMemo(() => {
    const geom = new THREE.BufferGeometry();
    if (!visible) return geom;

    const base = Number.isFinite(grid.minDtm) ? grid.minDtm : 0;
    const step = Math.max(1, Math.ceil(Math.max(grid.width, grid.height) / 56));
    const pos: number[] = [];

    const toPt = (r: number, c: number): [number, number, number] => {
      const idx = r * grid.width + c;
      const u = (c + 0.5) / grid.width;
      const v = 1 - (r + 0.5) / grid.height;
      const [x, z] = gridUvToStudioXZ(layout, u, v);
      const elev = grid.dtm[idx];
      const y = (Number.isFinite(elev) ? elev - base : 0) * layout.sceneScale * exaggeration - 0.02;
      return [x, y, z];
    };

    for (let r = 0; r < grid.height - step; r += step) {
      for (let c = 0; c < grid.width - step; c += step) {
        const i00 = r * grid.width + c;
        const i10 = r * grid.width + (c + step);
        const i01 = (r + step) * grid.width + c;
        const i11 = (r + step) * grid.width + (c + step);
        // Only render surrounding exterior context cells (leave clipped site diorama untouched)
        if (
          grid.siteMask[i00] === 1 &&
          grid.siteMask[i10] === 1 &&
          grid.siteMask[i01] === 1 &&
          grid.siteMask[i11] === 1
        ) {
          continue;
        }
        const p00 = toPt(r, c);
        const p10 = toPt(r, c + step);
        const p01 = toPt(r + step, c);
        const p11 = toPt(r + step, c + step);
        pos.push(...p00, ...p10, ...p11, ...p00, ...p11, ...p01);
      }
    }

    geom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geom.computeVertexNormals();
    return geom;
  }, [grid, layout, exaggeration, visible]);

  useEffect(() => () => collarGeom.dispose(), [collarGeom]);

  if (!visible) return null;
  const base = Number.isFinite(grid.minDtm) ? grid.minDtm : 0;

  return (
    <group>
      <mesh geometry={collarGeom} raycast={NOOP_RAYCAST}>
        <meshStandardMaterial
          color="#334155"
          roughness={0.85}
          metalness={0.05}
          transparent
          opacity={0.42}
          side={THREE.DoubleSide}
        />
      </mesh>
      <mesh geometry={collarGeom} raycast={NOOP_RAYCAST}>
        <meshBasicMaterial color="#475569" wireframe transparent opacity={0.18} />
      </mesh>

      {/* External Upslope Catchment Inflow Portals */}
      {externalCatchment?.inflows.map((inf) => {
        const [u, v] = metricToGridUv(grid, inf.easting, inf.northing);
        const [x, z] = gridUvToStudioXZ(layout, u, v);
        const y = Math.max(0, inf.elevM - base) * layout.sceneScale * exaggeration + 0.18;
        const yaw = (-inf.inflowBearingDeg * Math.PI) / 180;
        return (
          <group key={inf.id} position={[x, y, z]} rotation={[0, yaw, 0]}>
            <mesh rotation={[-Math.PI / 2, 0, 0]} raycast={NOOP_RAYCAST}>
              <coneGeometry args={[0.14, 0.42, 10]} />
              <meshBasicMaterial color="#22d3ee" />
            </mesh>
          </group>
        );
      })}
    </group>
  );
}

/**
 * Renders a razor-sharp 2x HiDPI rounded pill badge on an offscreen CanvasTexture for pure WebGL THREE.Sprite pins.
 * Zero React DOM portals (prevents React 19 unmount NotFoundError), renders inside PNG/WebM captures, and stays inside canvas bounds.
 */
function buildCalloutSpriteTexture(options: {
  label: string;
  metric: string;
  accent: string;
  bg: string;
  border: string;
  text: string;
}): THREE.CanvasTexture {
  const W = 400;
  const H = 112;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, W, H);
    const pad = 8;
    const r = 16;
    const rw = W - pad * 2;
    const rh = H - pad * 2;

    // Rounded background pill with subtle drop shadow
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
    ctx.shadowBlur = 12;
    ctx.shadowOffsetY = 4;
    ctx.beginPath();
    ctx.roundRect(pad, pad, rw, rh, r);
    ctx.fillStyle = options.bg;
    ctx.fill();
    ctx.restore();

    // Crisp colored border
    ctx.beginPath();
    ctx.roundRect(pad, pad, rw, rh, r);
    ctx.lineWidth = 3;
    ctx.strokeStyle = options.border;
    ctx.stroke();

    // Left vertical accent stripe
    ctx.beginPath();
    ctx.roundRect(pad + 10, pad + 16, 7, rh - 32, 3.5);
    ctx.fillStyle = options.accent;
    ctx.fill();

    // Bold title line
    ctx.font = '700 28px Inter, system-ui, sans-serif';
    ctx.fillStyle = '#f8fafc';
    ctx.textBaseline = 'middle';
    ctx.fillText(options.label.slice(0, 22), pad + 28, pad + 34);

    // Monospace engineering metric line
    ctx.font = '600 23px "JetBrains Mono", monospace';
    ctx.fillStyle = options.text;
    ctx.fillText(options.metric.slice(0, 26), pad + 28, pad + 68);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Pure WebGL 3D "Development Awareness" Spatial Callout Pins
 * (Sweet-Spot Envelope, Peak Crest, Ponding Basin, Steepest Slope).
 * Strictly NOOP_RAYCAST and Sprite-based: zero React portal unmount errors, always captured in PNG/WebM.
 */
function StudioAwarenessPins3D({
  grid,
  layout,
  exaggeration,
  callouts,
  visible,
  sliceActive,
  sliceAngleDeg,
  sliceOffset,
}: {
  grid: DemGridData;
  layout: SiteStudioLayout;
  exaggeration: number;
  callouts: AwarenessCallout3D[];
  visible: boolean;
  sliceActive: boolean;
  sliceAngleDeg: number;
  sliceOffset: number;
}) {
  const styleByKind: Record<
    AwarenessCallout3D['kind'],
    { color: string; bg: string; border: string; text: string }
  > = useMemo(
    () => ({
      sweetspot: {
        color: '#14e8c6',
        bg: 'rgba(6, 36, 32, 0.94)',
        border: 'rgba(20, 232, 198, 0.85)',
        text: '#99f6e4',
      },
      crest: {
        color: '#38bdf8',
        bg: 'rgba(10, 25, 42, 0.94)',
        border: 'rgba(56, 189, 248, 0.82)',
        text: '#bae6fd',
      },
      ponding: {
        color: '#f59e0b',
        bg: 'rgba(38, 22, 6, 0.94)',
        border: 'rgba(245, 158, 11, 0.85)',
        text: '#fde68a',
      },
      steep: {
        color: '#f43f5e',
        bg: 'rgba(42, 10, 18, 0.94)',
        border: 'rgba(244, 63, 94, 0.85)',
        text: '#fecdd3',
      },
    }),
    [],
  );

  const spriteEntries = useMemo(() => {
    return callouts.map((c) => {
      const st = styleByKind[c.kind];
      const tex = buildCalloutSpriteTexture({
        label: c.label,
        metric: c.metric,
        accent: st.color,
        bg: st.bg,
        border: st.border,
        text: st.text,
      });
      return { callout: c, style: st, tex };
    });
  }, [callouts, styleByKind]);

  useEffect(() => {
    return () => {
      for (const item of spriteEntries) {
        item.tex.dispose();
      }
    };
  }, [spriteEntries]);

  if (!visible || spriteEntries.length === 0) return null;
  const base = Number.isFinite(grid.minDtm) ? grid.minDtm : 0;
  const uSpan = Math.max(1e-5, layout.uMax - layout.uMin);
  const vSpan = Math.max(1e-5, layout.vMax - layout.vMin);
  const sRad = (sliceAngleDeg * Math.PI) / 180;
  const sNx = Math.cos(sRad);
  const sNy = Math.sin(sRad);

  return (
    <group>
      {spriteEntries.map(({ callout: c, style: st, tex }) => {
        if (sliceActive) {
          const maskU = (c.u - layout.uMin) / uSpan;
          const maskV = (c.v - layout.vMin) / vSpan;
          const sliceDist = (maskU - 0.5) * sNx + (maskV - 0.5) * sNy - sliceOffset;
          if (sliceDist > 0.0) return null;
        }
        const [x, z] = gridUvToStudioXZ(layout, c.u, c.v);
        const surfY = Math.max(0, c.elevM - base) * layout.sceneScale * exaggeration;
        const mastH = c.kind === 'sweetspot' ? 0.78 : 0.56;

        return (
          <group key={c.id} position={[x, surfY, z]}>
            <mesh position={[0, mastH * 0.5, 0]} raycast={NOOP_RAYCAST}>
              <cylinderGeometry args={[0.018, 0.018, mastH, 8]} />
              <meshBasicMaterial color={st.color} transparent opacity={0.88} />
            </mesh>
            <mesh position={[0, mastH + 0.05, 0]} raycast={NOOP_RAYCAST}>
              <sphereGeometry args={[0.072, 12, 12]} />
              <meshBasicMaterial color={st.color} />
            </mesh>
            <sprite
              position={[0, mastH + 0.44, 0]}
              scale={[2.2, 0.62, 1]}
              renderOrder={20}
              raycast={NOOP_RAYCAST}
            >
              <spriteMaterial
                map={tex}
                transparent
                depthTest={false}
                depthWrite={false}
              />
            </sprite>
          </group>
        );
      })}
    </group>
  );
}

/**
 * 3D Structural Retaining Wall Highlighter (>1.0 m Amber Certification Band · >2.0 m Crimson Heavy Wall).
 * Extrudes vertical double-sided wall faces directly along graded pad edges and auto-terrace bench drops.
 */
function StudioRetainingWalls3D({
  grid,
  layout,
  exaggeration,
  segments,
  visible,
}: {
  grid: DemGridData;
  layout: SiteStudioLayout;
  exaggeration: number;
  segments: RetainingWallSegment[];
  visible: boolean;
}) {
  const { wallGeom, capGeom } = useMemo(() => {
    const wall = new THREE.BufferGeometry();
    const cap = new THREE.BufferGeometry();
    if (!visible || segments.length === 0) return { wallGeom: wall, capGeom: cap };

    const base = Number.isFinite(grid.minDtm) ? grid.minDtm : 0;
    const pos: number[] = [];
    const col: number[] = [];
    const capPos: number[] = [];
    const capCol: number[] = [];

    const colAmber = new THREE.Color('#f59e0b');
    const colRed = new THREE.Color('#ef4444');

    for (const seg of segments) {
      const [u0, v0] = metricToGridUv(grid, seg.startMetric[0], seg.startMetric[1]);
      const [u1, v1] = metricToGridUv(grid, seg.endMetric[0], seg.endMetric[1]);
      const [x0, z0] = gridUvToStudioXZ(layout, u0, v0);
      const [x1, z1] = gridUvToStudioXZ(layout, u1, v1);

      const yBot = (seg.baseZ - base) * layout.sceneScale * exaggeration;
      const yTop = (seg.topZ - base) * layout.sceneScale * exaggeration + 0.04;
      const c = seg.tier === 'gt2m' ? colRed : colAmber;

      // Two triangles forming vertical structural wall panel
      pos.push(
        x0, yBot, z0,
        x1, yBot, z1,
        x1, yTop, z1,
        x0, yBot, z0,
        x1, yTop, z1,
        x0, yTop, z0,
      );
      for (let k = 0; k < 6; k++) col.push(c.r, c.g, c.b);

      // Bright top edge line for crisp visibility from high isometric/top angles
      capPos.push(x0, yTop + 0.015, z0, x1, yTop + 0.015, z1);
      capCol.push(c.r, c.g, c.b, c.r, c.g, c.b);
    }

    wall.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    wall.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    cap.setAttribute('position', new THREE.Float32BufferAttribute(capPos, 3));
    cap.setAttribute('color', new THREE.Float32BufferAttribute(capCol, 3));
    return { wallGeom: wall, capGeom: cap };
  }, [grid, layout, exaggeration, segments, visible]);

  useEffect(
    () => () => {
      wallGeom.dispose();
      capGeom.dispose();
    },
    [wallGeom, capGeom],
  );

  if (!visible || segments.length === 0) return null;

  return (
    <group>
      <mesh geometry={wallGeom} raycast={NOOP_RAYCAST}>
        <meshBasicMaterial vertexColors side={THREE.DoubleSide} transparent opacity={0.76} />
      </mesh>
      <lineSegments geometry={capGeom} raycast={NOOP_RAYCAST}>
        <lineBasicMaterial vertexColors />
      </lineSegments>
    </group>
  );
}

/**
 * Translucent glowing 3D Section Plane frame visualizing the active GPU cross-section slicer.
 */
function StudioSlicePlaneGuide({
  layout,
  exaggeration,
  maxRelM,
  angleDeg,
  offset,
  visible,
}: {
  layout: SiteStudioLayout;
  exaggeration: number;
  maxRelM: number;
  angleDeg: number;
  offset: number;
  visible: boolean;
}) {
  if (!visible) return null;

  const rad = (angleDeg * Math.PI) / 180;
  // Normal in maskUv space is (cos, sin) -> in studio XZ space: X aligns with +U, Z aligns with -V!
  const nx = Math.cos(rad);
  const ny = Math.sin(rad);
  const px = nx * offset * layout.subPlaneW;
  const pz = -ny * offset * layout.subPlaneH;
  const planeSpan = Math.hypot(layout.subPlaneW, layout.subPlaneH) * 0.92;
  const topY = Math.max(0.8, maxRelM * layout.sceneScale * exaggeration + 0.55);
  const planeH = topY + layout.baseDepth;
  const rotY = Math.atan2(nx, -ny);

  return (
    <group position={[px, (topY - layout.baseDepth) * 0.5, pz]} rotation={[0, rotY, 0]}>
      <mesh>
        <planeGeometry args={[planeSpan, planeH]} />
        <meshBasicMaterial
          color="#22d3ee"
          transparent
          opacity={0.09}
          depthWrite={false}
          side={THREE.DoubleSide}
        />
      </mesh>
      <lineSegments>
        <edgesGeometry args={[new THREE.PlaneGeometry(planeSpan, planeH)]} />
        <lineBasicMaterial color="#38bdf8" transparent opacity={0.68} />
      </lineSegments>
    </group>
  );
}

function TerrainStudioScene({
  grid,
  layout,
  proposedGrid,
  suitabilityGrid,
  awarenessCallouts,
  showAwarenessPins,
  satelliteCanvas,
  textureMode,
  exaggeration,
  morph,
  wipeActive,
  wipePos,
  flythroughActive,
  flythroughStartMs,
  overlayBlend,
  hillshadeParams,
  contourInterval,
  showContours,
  showWireframe,
  showDesignPlane,
  showCanopy3D,
  showWaterFlow,
  maxCutFillM,
  studioTool,
  sliceAngleDeg,
  sliceOffset,
  measurePoints,
  retainingSegments,
  showRetainingWalls3D,
  designPads,
  selectedPadId,
  subsurfaceStrata,
  geotechBoreholes,
  showRockStrata3D,
  externalCatchment,
  showContextCollar3D,
  onProbeChange,
  onMeasureClick,
  onPadPlaceClick,
  onSelectPad,
  onUpdatePad,
  cameraPresetReq,
  onCompassDeg,
  physicsMode,
  stormSim,
  stormRunning,
  stormRaining,
  stormRainMmHr,
  stormSurface,
  stormHazardColors,
  stormBrush,
  onStormTelemetry,
  onSculptStroke,
  solarSunDir,
  solarIncludeCanopy,
  observerUv,
  observerEyeHeightM,
  onObserverPick,
}: StudioSceneProps) {
  const [gizmoDragging, setGizmoDragging] = useState(false);
  const terrainMatRef = useRef<THREE.ShaderMaterial>(null);
  const skirtMatRef = useRef<THREE.ShaderMaterial>(null);
  const canopyMatRef = useRef<THREE.ShaderMaterial>(null);
  const designMatRef = useRef<THREE.ShaderMaterial>(null);
  const waterMatRef = useRef<THREE.ShaderMaterial>(null);
  const controlsRef = useRef<OrbitControlsImpl | null>(null);
  const lastTelemetryMsRef = useRef<number>(0);
  const lastCompassMsRef = useRef<number>(0);
  const lastProbeMsRef = useRef<number>(0);
  const lastBrushMsRef = useRef<number>(0);
  const probeUvRef = useRef<[number, number] | null>(null);
  const { camera, size, invalidate } = useThree();

  const elevTex = useMemo(
    () => buildElevationDataTexture(grid, proposedGrid),
    [grid, proposedGrid],
  );
  useEffect(() => () => elevTex.dispose(), [elevTex]);

  const maskTex = useMemo(() => buildSiteMaskTexture(grid, layout), [grid, layout]);
  useEffect(() => () => maskTex.dispose(), [maskTex]);

  const suitTex = useMemo(
    () => buildSuitabilityTexture(grid, suitabilityGrid),
    [grid, suitabilityGrid],
  );
  useEffect(() => () => suitTex.dispose(), [suitTex]);

  const satTex = useMemo(() => {
    if (!satelliteCanvas) {
      const dummy = new THREE.DataTexture(new Uint8Array([45, 56, 70, 255]), 1, 1);
      dummy.needsUpdate = true;
      return dummy;
    }
    const tex = new THREE.CanvasTexture(satelliteCanvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    return tex;
  }, [satelliteCanvas]);
  useEffect(() => () => satTex.dispose(), [satTex]);

  const geoms = useMemo(() => {
    // High-density 160x160 bicubic mesh strictly inside the selected site bounding box!
    const terrainGeom = buildSiteSubPlaneGeometry(layout, 160);
    const skirtGeom = buildPolygonDioramaSkirtGeometry(grid, layout);
    const floorGeom = buildPolygonFloorGeometry(grid, layout);
    const overlayGeom = buildSiteSubPlaneGeometry(layout, 108);
    return { terrainGeom, skirtGeom, floorGeom, overlayGeom };
  }, [grid, layout]);

  useEffect(() => {
    return () => {
      geoms.terrainGeom.dispose();
      geoms.skirtGeom.dispose();
      geoms.floorGeom.dispose();
      geoms.overlayGeom.dispose();
    };
  }, [geoms]);

  // Relief-aware vertical framing center so crests + 3D Sprite pins never clip at the top of the frame
  const midY = useMemo(() => {
    const reliefM = Math.max(1, grid.maxDtm - grid.minDtm);
    const rawMid = reliefM * 0.45 * layout.sceneScale * exaggeration;
    return Math.min(2.8, Math.max(0.25, rawMid));
  }, [grid.maxDtm, grid.minDtm, layout.sceneScale, exaggeration]);

  const applyCameraPreset = useCallback(
    (preset: CameraPreset) => {
      const ctrl = controlsRef.current;
      const aspect = size.width / Math.max(1, size.height);
      const portraitBoost = aspect < 1.0 ? Math.min(2.05, 1.32 / Math.max(0.48, aspect)) : 1.0;
      const dScale = (1 + midY * 0.14) * portraitBoost;
      const presets: Record<CameraPreset, [number, number, number]> = {
        iso: [9.4 * dScale, midY + 7.4 * dScale, 9.4 * dScale],
        top: [0.01, midY + 14.5 * dScale, 0.01],
        north: [0, midY + 5.2 * dScale, 12.0 * dScale],
        east: [-12.0 * dScale, midY + 5.2 * dScale, 0],
        low: [8.0 * dScale, midY + 2.6 * dScale, 7.6 * dScale],
      };
      const pos = presets[preset];
      camera.position.set(pos[0], pos[1], pos[2]);
      if (ctrl) {
        ctrl.target.set(0, midY, 0);
        ctrl.update();
      } else {
        camera.lookAt(0, midY, 0);
      }
      invalidate();
    },
    [camera, invalidate, midY, size.width, size.height],
  );

  // Auto-frame relief cleanly on initial scene mount or site switch
  const framedGridRef = useRef<DemGridData | null>(null);
  useEffect(() => {
    if (framedGridRef.current === grid) return;
    framedGridRef.current = grid;
    applyCameraPreset('iso');
  }, [grid, applyCameraPreset]);

  // Apply 1-click Cinema Camera Presets cleanly
  useEffect(() => {
    if (!cameraPresetReq) return;
    applyCameraPreset(cameraPresetReq.preset);
  }, [cameraPresetReq, applyCameraPreset]);

  const sunDir = useMemo(() => {
    if (physicsMode === 'solar' && solarSunDir) {
      return new THREE.Vector3(solarSunDir[0], solarSunDir[1], solarSunDir[2]).normalize();
    }
    const altRad = (hillshadeParams.altitude * Math.PI) / 180;
    const azRad = (hillshadeParams.azimuth * Math.PI) / 180;
    return new THREE.Vector3(
      Math.cos(altRad) * Math.sin(azRad),
      Math.sin(altRad),
      -Math.cos(altRad) * Math.cos(azRad),
    ).normalize();
  }, [physicsMode, solarSunDir, hillshadeParams.azimuth, hillshadeParams.altitude]);

  const observerElevRel = useMemo(
    () => sampleGridRelDtmAtUv(grid, observerUv[0], observerUv[1]) + observerEyeHeightM,
    [grid, observerUv, observerEyeHeightM],
  );

  const observerBeaconPos = useMemo<[number, number, number]>(() => {
    const [x, z] = gridUvToStudioXZ(layout, observerUv[0], observerUv[1]);
    const y = observerElevRel * layout.sceneScale * exaggeration;
    return [x, y, z];
  }, [layout, observerUv, observerElevRel, exaggeration]);

  const maskOrigin = useMemo(() => new THREE.Vector2(layout.uMin, layout.vMin), [layout]);
  const maskSpan = useMemo(
    () =>
      new THREE.Vector2(
        Math.max(1e-5, layout.uMax - layout.uMin),
        Math.max(1e-5, layout.vMax - layout.vMin),
      ),
    [layout],
  );

  const sliceNormalVec = useMemo(() => {
    const r = (sliceAngleDeg * Math.PI) / 180;
    return new THREE.Vector2(Math.cos(r), Math.sin(r));
  }, [sliceAngleDeg]);

  const terrainUniforms = useMemo(
    () => ({
      uElevTex: { value: elevTex },
      uWaterTex: { value: stormSim.texture },
      uWaterSize: { value: new THREE.Vector2(stormSim.width, stormSim.height) },
      uUseSculpt: { value: 0.0 },
      uMorph: { value: 0.0 },
      uWipeActive: { value: 0.0 },
      uWipePos: { value: 0.5 },
      uSatTex: { value: satTex },
      uMaskTex: { value: maskTex },
      uSuitTex: { value: suitTex },
      uMaskOrigin: { value: maskOrigin.clone() },
      uMaskSpan: { value: maskSpan.clone() },
      uHasSat: { value: satelliteCanvas ? 1.0 : 0.0 },
      uGridSize: { value: new THREE.Vector2(grid.width, grid.height) },
      uWorldSizeM: { value: new THREE.Vector2(layout.worldW, layout.worldH) },
      uSceneScale: { value: layout.sceneScale },
      uExaggeration: { value: 2.0 },
      uMinDtm: { value: Number.isFinite(grid.minDtm) ? grid.minDtm : 0 },
      uElevSpan: { value: Math.max(1, grid.maxDtm - grid.minDtm) },
      uCellSizeX: { value: grid.cellSizeX },
      uCellSizeY: { value: grid.cellSizeY },
      uOverlayBlend: { value: 0.72 },
      uMaxCutFill: { value: 4.0 },
      uMode: { value: 0 },
      uSunDir: { value: new THREE.Vector3(0.5, 0.7, 0.4).normalize() },
      uShowContours: { value: 1.0 },
      uContourInterval: { value: 1.0 },
      uCastShadows: { value: 0.0 },
      uIncludeCanopyShadow: { value: 1.0 },
      uViewshedActive: { value: 0.0 },
      uObserverUv: { value: new THREE.Vector2(layout.centroidUv[0], layout.centroidUv[1]) },
      uObserverElevRel: { value: 2.0 },
      uSliceActive: { value: 0.0 },
      uSliceNormal: { value: new THREE.Vector2(1, 0) },
      uSliceOffset: { value: 0.0 },
      uProbeActive: { value: 0.0 },
      uProbeUv: { value: new THREE.Vector2(0.5, 0.5) },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [grid, layout, stormSim, maskTex, maskOrigin, maskSpan],
  );

  const waterUniforms = useMemo(
    () => ({
      uElevTex: { value: elevTex },
      uWaterTex: { value: stormSim.texture },
      uWaterSize: { value: new THREE.Vector2(stormSim.width, stormSim.height) },
      uMaskTex: { value: maskTex },
      uMaskOrigin: { value: maskOrigin.clone() },
      uMaskSpan: { value: maskSpan.clone() },
      uSceneScale: { value: layout.sceneScale },
      uExaggeration: { value: 2.0 },
      uUseProposedBed: { value: 0.0 },
      uTime: { value: 0.0 },
      uShowHazardColors: { value: 1.0 },
      uSliceActive: { value: 0.0 },
      uSliceNormal: { value: new THREE.Vector2(1, 0) },
      uSliceOffset: { value: 0.0 },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [layout, stormSim, maskTex, maskOrigin, maskSpan],
  );

  const skirtUniforms = useMemo(
    () => ({
      uElevTex: { value: elevTex },
      uGridSize: { value: new THREE.Vector2(grid.width, grid.height) },
      uMorph: { value: 0.0 },
      uWipeActive: { value: 0.0 },
      uWipePos: { value: 0.5 },
      uWaterTex: { value: stormSim.texture },
      uWaterSize: { value: new THREE.Vector2(stormSim.width, stormSim.height) },
      uUseSculpt: { value: 0.0 },
      uSceneScale: { value: layout.sceneScale },
      uExaggeration: { value: 2.0 },
      uBaseDepth: { value: layout.baseDepth },
      uContourInterval: { value: 1.0 },
      uMaskOrigin: { value: maskOrigin.clone() },
      uMaskSpan: { value: maskSpan.clone() },
      uSliceActive: { value: 0.0 },
      uSliceNormal: { value: new THREE.Vector2(1, 0) },
      uSliceOffset: { value: 0.0 },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [grid, layout, stormSim, maskOrigin, maskSpan],
  );

  const canopyUniforms = useMemo(
    () => ({
      uElevTex: { value: elevTex },
      uMaskTex: { value: maskTex },
      uMaskOrigin: { value: maskOrigin.clone() },
      uMaskSpan: { value: maskSpan.clone() },
      uSceneScale: { value: layout.sceneScale },
      uExaggeration: { value: 2.0 },
      uSliceActive: { value: 0.0 },
      uSliceNormal: { value: new THREE.Vector2(1, 0) },
      uSliceOffset: { value: 0.0 },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [layout, maskTex, maskOrigin, maskSpan],
  );

  const designUniforms = useMemo(
    () => ({
      uElevTex: { value: elevTex },
      uMaskTex: { value: maskTex },
      uMaskOrigin: { value: maskOrigin.clone() },
      uMaskSpan: { value: maskSpan.clone() },
      uSceneScale: { value: layout.sceneScale },
      uExaggeration: { value: 2.0 },
      uSliceActive: { value: 0.0 },
      uSliceNormal: { value: new THREE.Vector2(1, 0) },
      uSliceOffset: { value: 0.0 },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [layout, maskTex, maskOrigin, maskSpan],
  );

  const sliceActiveFloat = studioTool === 'slice' ? 1.0 : 0.0;
  const wipeActiveFloat = wipeActive && proposedGrid ? 1.0 : 0.0;

  useEffect(() => {
    const tm = terrainMatRef.current;
    if (tm) {
      tm.uniforms.uElevTex.value = elevTex;
      tm.uniforms.uWaterTex.value = stormSim.texture;
      tm.uniforms.uWaterSize.value.set(stormSim.width, stormSim.height);
      tm.uniforms.uUseSculpt.value = physicsMode === 'storm' ? 1.0 : 0.0;
      tm.uniforms.uMorph.value = morph;
      tm.uniforms.uWipeActive.value = wipeActiveFloat;
      tm.uniforms.uWipePos.value = wipePos;
      tm.uniforms.uSatTex.value = satTex;
      tm.uniforms.uMaskTex.value = maskTex;
      tm.uniforms.uSuitTex.value = suitTex;
      tm.uniforms.uMaskOrigin.value.copy(maskOrigin);
      tm.uniforms.uMaskSpan.value.copy(maskSpan);
      tm.uniforms.uHasSat.value = satelliteCanvas ? 1.0 : 0.0;
      tm.uniforms.uExaggeration.value = exaggeration;
      tm.uniforms.uOverlayBlend.value = overlayBlend;
      tm.uniforms.uMaxCutFill.value = maxCutFillM;
      tm.uniforms.uMode.value = STUDIO_MODE_INDEX[textureMode];
      tm.uniforms.uSunDir.value.copy(sunDir);
      tm.uniforms.uShowContours.value = showContours ? 1.0 : 0.0;
      tm.uniforms.uContourInterval.value = contourInterval;
      tm.uniforms.uCastShadows.value = physicsMode === 'solar' ? 1.0 : 0.0;
      tm.uniforms.uIncludeCanopyShadow.value = solarIncludeCanopy ? 1.0 : 0.0;
      tm.uniforms.uViewshedActive.value = physicsMode === 'viewshed' ? 1.0 : 0.0;
      tm.uniforms.uObserverUv.value.set(observerUv[0], observerUv[1]);
      tm.uniforms.uObserverElevRel.value = observerElevRel;
      tm.uniforms.uSliceActive.value = sliceActiveFloat;
      tm.uniforms.uSliceNormal.value.copy(sliceNormalVec);
      tm.uniforms.uSliceOffset.value = sliceOffset;
      tm.wireframe = showWireframe;
    }
    const wm = waterMatRef.current;
    if (wm) {
      wm.uniforms.uElevTex.value = elevTex;
      wm.uniforms.uWaterTex.value = stormSim.texture;
      wm.uniforms.uWaterSize.value.set(stormSim.width, stormSim.height);
      wm.uniforms.uMaskTex.value = maskTex;
      wm.uniforms.uMaskOrigin.value.copy(maskOrigin);
      wm.uniforms.uMaskSpan.value.copy(maskSpan);
      wm.uniforms.uExaggeration.value = exaggeration;
      wm.uniforms.uUseProposedBed.value = stormSurface === 'proposed' ? 1.0 : 0.0;
      wm.uniforms.uShowHazardColors.value = stormHazardColors ? 1.0 : 0.0;
      wm.uniforms.uSliceActive.value = sliceActiveFloat;
      wm.uniforms.uSliceNormal.value.copy(sliceNormalVec);
      wm.uniforms.uSliceOffset.value = sliceOffset;
    }
    const sm = skirtMatRef.current;
    if (sm) {
      sm.uniforms.uElevTex.value = elevTex;
      sm.uniforms.uMorph.value = morph;
      sm.uniforms.uWipeActive.value = wipeActiveFloat;
      sm.uniforms.uWipePos.value = wipePos;
      sm.uniforms.uWaterTex.value = stormSim.texture;
      sm.uniforms.uWaterSize.value.set(stormSim.width, stormSim.height);
      sm.uniforms.uUseSculpt.value = physicsMode === 'storm' ? 1.0 : 0.0;
      sm.uniforms.uExaggeration.value = exaggeration;
      sm.uniforms.uContourInterval.value = contourInterval;
      sm.uniforms.uMaskOrigin.value.copy(maskOrigin);
      sm.uniforms.uMaskSpan.value.copy(maskSpan);
      sm.uniforms.uSliceActive.value = sliceActiveFloat;
      sm.uniforms.uSliceNormal.value.copy(sliceNormalVec);
      sm.uniforms.uSliceOffset.value = sliceOffset;
    }
    const cm = canopyMatRef.current;
    if (cm) {
      cm.uniforms.uElevTex.value = elevTex;
      cm.uniforms.uMaskTex.value = maskTex;
      cm.uniforms.uMaskOrigin.value.copy(maskOrigin);
      cm.uniforms.uMaskSpan.value.copy(maskSpan);
      cm.uniforms.uExaggeration.value = exaggeration;
      cm.uniforms.uSliceActive.value = sliceActiveFloat;
      cm.uniforms.uSliceNormal.value.copy(sliceNormalVec);
      cm.uniforms.uSliceOffset.value = sliceOffset;
    }
    const dm = designMatRef.current;
    if (dm) {
      dm.uniforms.uElevTex.value = elevTex;
      dm.uniforms.uMaskTex.value = maskTex;
      dm.uniforms.uMaskOrigin.value.copy(maskOrigin);
      dm.uniforms.uMaskSpan.value.copy(maskSpan);
      dm.uniforms.uExaggeration.value = exaggeration;
      dm.uniforms.uSliceActive.value = sliceActiveFloat;
      dm.uniforms.uSliceNormal.value.copy(sliceNormalVec);
      dm.uniforms.uSliceOffset.value = sliceOffset;
    }
    invalidate();
  }, [
    elevTex,
    stormSim,
    satTex,
    maskTex,
    suitTex,
    maskOrigin,
    maskSpan,
    satelliteCanvas,
    exaggeration,
    morph,
    wipeActiveFloat,
    wipePos,
    overlayBlend,
    maxCutFillM,
    textureMode,
    sunDir,
    showContours,
    contourInterval,
    showWireframe,
    showCanopy3D,
    showDesignPlane,
    physicsMode,
    stormSurface,
    stormHazardColors,
    solarIncludeCanopy,
    observerUv,
    observerElevRel,
    sliceActiveFloat,
    sliceNormalVec,
    sliceOffset,
    invalidate,
  ]);

  useFrame((state) => {
    const now = performance.now();

    // Smooth cinematic 3D turntable orbit while recording flythrough (.WebM)
    if (flythroughActive) {
      const t = Math.min(1, Math.max(0, (now - flythroughStartMs) / 5500));
      const aspect = size.width / Math.max(1, size.height);
      const portraitBoost = aspect < 1.0 ? Math.min(1.85, 1.18 / Math.max(0.48, aspect)) : 1.0;
      const dScale = (1 + midY * 0.14) * portraitBoost;
      const radius = 12.8 * dScale;
      const theta = Math.PI * 0.25 + t * Math.PI * 0.72; // Graceful 130° showcase sweep
      const camY = midY + (7.6 - 1.6 * Math.sin(t * Math.PI)) * dScale;
      camera.position.set(Math.cos(theta) * radius, camY, Math.sin(theta) * radius);
      if (controlsRef.current) {
        controlsRef.current.target.set(0, midY, 0);
        controlsRef.current.update();
      } else {
        camera.lookAt(0, midY, 0);
      }
    }

    // Sync live North Compass azimuth smoothly when camera moves
    if (controlsRef.current && now - lastCompassMsRef.current > 90) {
      lastCompassMsRef.current = now;
      const az = controlsRef.current.getAzimuthalAngle();
      onCompassDeg((az * 180) / Math.PI);
    }

    if (physicsMode !== 'storm' || !stormRunning) return;
    const telemetry = stormSim.step({
      rainMmPerHr: stormRainMmHr,
      infiltrationMmPerHr: 12,
      raining: stormRaining,
      substeps: 3,
    });
    if (waterMatRef.current) {
      waterMatRef.current.uniforms.uTime.value = state.clock.elapsedTime;
    }
    if (now - lastTelemetryMsRef.current > 180) {
      lastTelemetryMsRef.current = now;
      onStormTelemetry(telemetry);
    }
  });

  const handleTerrainMove = (e: ThreeEvent<PointerEvent>) => {
    if (!e.uv) return;
    const u = Math.max(0.005, Math.min(0.995, e.uv.x));
    const v = Math.max(0.005, Math.min(0.995, e.uv.y));
    probeUvRef.current = [u, v];
    if (terrainMatRef.current) {
      terrainMatRef.current.uniforms.uProbeActive.value = 1.0;
      terrainMatRef.current.uniforms.uProbeUv.value.set(u, v);
      invalidate();
    }
    const now = performance.now();
    if (now - lastProbeMsRef.current > 40) {
      lastProbeMsRef.current = now;
      onProbeChange(sampleProbeAtUv(grid, proposedGrid, u, v));
    }
    if (physicsMode === 'storm' && stormBrush !== 'orbit' && (e.buttons & 1) === 1 && now - lastBrushMsRef.current > 55) {
      lastBrushMsRef.current = now;
      e.stopPropagation();
      const brushRadius = Math.max(
        28,
        Math.min(85, Math.min(layout.siteWorldW, layout.siteWorldH) * 0.12),
      );
      const kind = stormBrush;
      const deltaM =
        kind === 'bund' ? 1.5 : kind === 'benched-pit' ? -3.0 : kind === 'basin' ? -1.5 : 0;
      const stepHeightM = kind === 'benched-pit' ? 1.5 : undefined;
      const { centerBedRelM } = stormSim.applyBrush(u, v, deltaM, brushRadius, {
        kind,
        stepHeightM,
        reposeAngleDeg: 34,
      });
      const targetRlM =
        kind === 'flatten'
          ? (Number.isFinite(grid.minDtm) ? grid.minDtm : 0) + centerBedRelM
          : undefined;
      onSculptStroke(u, v, deltaM, brushRadius, { kind, stepHeightM, targetRlM });
      invalidate();
    }
  };

  const handleTerrainOut = () => {
    probeUvRef.current = null;
    if (terrainMatRef.current) {
      terrainMatRef.current.uniforms.uProbeActive.value = 0.0;
      invalidate();
    }
    onProbeChange(null);
  };

  const handleTerrainClick = (e: ThreeEvent<PointerEvent>) => {
    if (!e.uv) return;
    const u = Math.max(0.01, Math.min(0.99, e.uv.x));
    const v = Math.max(0.01, Math.min(0.99, e.uv.y));

    if (physicsMode === 'viewshed') {
      e.stopPropagation();
      onObserverPick([u, v]);
      return;
    }
    if (physicsMode === 'storm' && stormBrush !== 'orbit') {
      e.stopPropagation();
      lastBrushMsRef.current = performance.now();
      const brushRadius = Math.max(
        28,
        Math.min(85, Math.min(layout.siteWorldW, layout.siteWorldH) * 0.12),
      );
      const kind = stormBrush;
      const deltaM =
        kind === 'bund' ? 1.5 : kind === 'benched-pit' ? -3.0 : kind === 'basin' ? -1.5 : 0;
      const stepHeightM = kind === 'benched-pit' ? 1.5 : undefined;
      const { centerBedRelM } = stormSim.applyBrush(u, v, deltaM, brushRadius, {
        kind,
        stepHeightM,
        reposeAngleDeg: 34,
      });
      const targetRlM =
        kind === 'flatten'
          ? (Number.isFinite(grid.minDtm) ? grid.minDtm : 0) + centerBedRelM
          : undefined;
      const t = stormSim.step({
        rainMmPerHr: stormRainMmHr,
        infiltrationMmPerHr: 12,
        raining: stormRaining,
        substeps: 12,
      });
      onStormTelemetry(t);
      onSculptStroke(u, v, deltaM, brushRadius, { kind, stepHeightM, targetRlM });
      invalidate();
      return;
    }
    if (studioTool === 'measure') {
      e.stopPropagation();
      const p = sampleProbeAtUv(grid, proposedGrid, u, v);
      onMeasureClick({
        u,
        v,
        easting: p.easting,
        northing: p.northing,
        elevM: p.dtmM * (1 - morph) + p.proposedM * morph,
      });
      return;
    }
    if (studioTool === 'pad') {
      e.stopPropagation();
      onPadPlaceClick(u, v);
    }
  };

  const lockOrbitLeftDrag =
    gizmoDragging ||
    (physicsMode === 'storm' && stormBrush !== 'orbit') ||
    studioTool === 'measure' ||
    studioTool === 'pad';

  const maxRelM = Math.max(1, grid.maxDtm - grid.minDtm);

  return (
    <>
      <color attach="background" args={['#080c13']} />
      <ambientLight intensity={0.68} />
      <directionalLight position={[10, 14, 8]} intensity={0.9} />

      {/* High-Resolution 160x160 GPU Bicubic Terrain Mesh with Morph, Split-Wipe, Slicer & Probe */}
      <mesh
        geometry={geoms.terrainGeom}
        onPointerMove={handleTerrainMove}
        onPointerOut={handleTerrainOut}
        onPointerDown={handleTerrainClick}
      >
        <shaderMaterial
          ref={terrainMatRef}
          vertexShader={TERRAIN_VERTEX_SHADER}
          fragmentShader={TERRAIN_FRAGMENT_SHADER}
          uniforms={terrainUniforms}
          side={THREE.DoubleSide}
          wireframe={showWireframe}
        />
      </mesh>

      {/* Physical Shallow-Water Storm Surface */}
      <mesh geometry={geoms.overlayGeom} visible={physicsMode === 'storm'} raycast={NOOP_RAYCAST}>
        <shaderMaterial
          ref={waterMatRef}
          vertexShader={WATER_VERTEX_SHADER}
          fragmentShader={WATER_FRAGMENT_SHADER}
          uniforms={waterUniforms}
          transparent
          depthWrite={false}
          side={THREE.DoubleSide}
        />
      </mesh>

      {/* 360-degree Viewshed Observer Beacon Mast */}
      {physicsMode === 'viewshed' && (
        <group position={observerBeaconPos}>
          <mesh position={[0, 0.14, 0]} raycast={NOOP_RAYCAST}>
            <sphereGeometry args={[0.14, 16, 16]} />
            <meshBasicMaterial color="#22d3ee" />
          </mesh>
          <mesh position={[0, -0.18, 0]} raycast={NOOP_RAYCAST}>
            <cylinderGeometry args={[0.025, 0.025, 0.45, 8]} />
            <meshBasicMaterial color="#e0f2fe" />
          </mesh>
        </group>
      )}

      {/* Watertight Polygon Geological Cutaway Skirt + Baseplate */}
      <mesh geometry={geoms.skirtGeom}>
        <shaderMaterial
          ref={skirtMatRef}
          vertexShader={SKIRT_VERTEX_SHADER}
          fragmentShader={SKIRT_FRAGMENT_SHADER}
          uniforms={skirtUniforms}
          side={THREE.DoubleSide}
        />
      </mesh>
      {studioTool !== 'slice' && (
        <mesh geometry={geoms.floorGeom} position={[0, -layout.baseDepth, 0]}>
          <meshBasicMaterial color="#0b1018" side={THREE.DoubleSide} />
        </mesh>
      )}

      {/* Extruded 3D nDSM Canopy & Structures Shell */}
      {grid.hasDsm && (
        <mesh geometry={geoms.overlayGeom} visible={showCanopy3D} raycast={NOOP_RAYCAST}>
          <shaderMaterial
            ref={canopyMatRef}
            vertexShader={CANOPY_VERTEX_SHADER}
            fragmentShader={CANOPY_FRAGMENT_SHADER}
            uniforms={canopyUniforms}
            transparent
            depthWrite={false}
            side={THREE.DoubleSide}
          />
        </mesh>
      )}

      {/* Translucent Amber Proposed Bulk/Terraced Grading Surface */}
      {proposedGrid && (
        <mesh
          geometry={geoms.overlayGeom}
          visible={showDesignPlane && !wipeActive && morph < 0.98}
          raycast={NOOP_RAYCAST}
        >
          <shaderMaterial
            ref={designMatRef}
            vertexShader={DESIGN_VERTEX_SHADER}
            fragmentShader={DESIGN_FRAGMENT_SHADER}
            uniforms={designUniforms}
            transparent
            depthWrite={false}
            side={THREE.DoubleSide}
          />
        </mesh>
      )}

      {/* Interactive Custom Graded Building Pads + On-Terrain 3D Gizmos */}
      <StudioDesignPads3D
        grid={grid}
        layout={layout}
        exaggeration={exaggeration}
        pads={designPads}
        selectedPadId={selectedPadId}
        interactive={physicsMode === 'none' && (studioTool === 'orbit' || studioTool === 'pad')}
        onSelectPad={onSelectPad}
        onUpdatePad={onUpdatePad}
        onGizmoDragChange={setGizmoDragging}
      />

      {/* 3D Subsurface Hard Rock Horizon & Geotechnical Borehole Drill Rods */}
      <StudioSubsurfaceStrata3D
        grid={grid}
        layout={layout}
        exaggeration={exaggeration}
        strata={subsurfaceStrata}
        boreholes={geotechBoreholes}
        visible={showRockStrata3D}
      />

      {/* Surrounding Off-Site Terrain Context Collar + External Catchment Inflow Portals */}
      <StudioContextCollar3D
        grid={grid}
        layout={layout}
        exaggeration={exaggeration}
        externalCatchment={externalCatchment}
        visible={showContextCollar3D}
      />

      {/* Pure WebGL Sprite 3D Development Awareness Callout Pins */}
      <StudioAwarenessPins3D
        grid={grid}
        layout={layout}
        exaggeration={exaggeration}
        callouts={awarenessCallouts}
        visible={showAwarenessPins && physicsMode === 'none'}
        sliceActive={studioTool === 'slice'}
        sliceAngleDeg={sliceAngleDeg}
        sliceOffset={sliceOffset}
      />

      {/* Interactive 3D Geodesic Tape Measure */}
      <StudioMeasureOverlay
        grid={grid}
        layout={layout}
        proposedGrid={proposedGrid}
        morph={morph}
        exaggeration={exaggeration}
        points={measurePoints}
      />

      {/* 3D Structural Retaining Wall Highlights (>1.0m Amber · >2.0m Crimson) */}
      <StudioRetainingWalls3D
        grid={grid}
        layout={layout}
        exaggeration={exaggeration}
        segments={retainingSegments}
        visible={showRetainingWalls3D && physicsMode === 'none'}
      />

      {/* Glowing 3D Section Plane Frame */}
      <StudioSlicePlaneGuide
        layout={layout}
        exaggeration={exaggeration}
        maxRelM={maxRelM}
        angleDeg={sliceAngleDeg}
        offset={sliceOffset}
        visible={studioTool === 'slice'}
      />

      {/* Animated 3D Overland Water-Flow Particles */}
      <StudioRunoffParticles
        grid={grid}
        layout={layout}
        exaggeration={exaggeration}
        visible={showWaterFlow}
      />

      {/* Recessed Engineering Reference Grid */}
      <gridHelper
        args={[18, 18, '#1e2c3d', '#131c27']}
        position={[0, -layout.baseDepth - 0.02, 0]}
      />

      <OrbitControls
        ref={controlsRef}
        makeDefault
        enableRotate={!lockOrbitLeftDrag}
        enableDamping
        dampingFactor={0.08}
        maxPolarAngle={Math.PI * 0.495}
        minDistance={2.4}
        maxDistance={28}
      />
    </>
  );
}

/**
 * Compact synchronized 2D SVG Cut/Fill Cross-Section Profile HUD rendered directly from the live 3D Slicer.
 */
function SliceProfileHud({ samples, angleDeg }: { samples: SliceSample[]; angleDeg: number }) {
  if (samples.length < 2) {
    return (
      <div className="px-3 py-1.5 text-[10px] text-[#94a3b8]">
        Adjust slice offset to intersect the site boundary for live cross-section profile.
      </div>
    );
  }

  let minZ = Infinity;
  let maxZ = -Infinity;
  let maxGradePct = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (s.dtmM < minZ) minZ = s.dtmM;
    if (s.dtmM > maxZ) maxZ = s.dtmM;
    if (s.proposedM < minZ) minZ = s.proposedM;
    if (s.proposedM > maxZ) maxZ = s.proposedM;
    if (i > 0) {
      const dd = s.distM - samples[i - 1].distM;
      if (dd > 0.5) {
        const g = (Math.abs(s.dtmM - samples[i - 1].dtmM) / dd) * 100;
        if (g > maxGradePct) maxGradePct = g;
      }
    }
  }
  const padZ = Math.max(0.8, (maxZ - minZ) * 0.14);
  const zLo = minZ - padZ;
  const zHi = maxZ + padZ;
  const zSpan = Math.max(0.5, zHi - zLo);
  const totalDist = Math.max(1, samples[samples.length - 1].distM);

  const W = 520;
  const H = 68;
  const mapX = (d: number) => 8 + (d / totalDist) * (W - 16);
  const mapY = (z: number) => H - 8 - ((z - zLo) / zSpan) * (H - 16);

  const dtmPath = samples
    .map((s, i) => `${i === 0 ? 'M' : 'L'} ${mapX(s.distM).toFixed(1)} ${mapY(s.dtmM).toFixed(1)}`)
    .join(' ');
  const propPath = samples
    .map((s, i) => `${i === 0 ? 'M' : 'L'} ${mapX(s.distM).toFixed(1)} ${mapY(s.proposedM).toFixed(1)}`)
    .join(' ');
  const fillAreaPath = `${dtmPath} L ${mapX(totalDist).toFixed(1)} ${H - 6} L ${mapX(0).toFixed(1)} ${H - 6} Z`;

  return (
    <div id="hud-3d-slice-profile" className="px-3 py-1.5 bg-[#0a1019]/92 border-t border-cyan-900/60">
      <div className="flex items-center justify-between text-[9.5px] font-mono-num mb-1">
        <span className="text-cyan-300 font-semibold uppercase tracking-wider">
          Live 3D Section Cut ({Math.round(angleDeg)}°) · Span {totalDist.toFixed(0)}m
        </span>
        <div className="flex items-center gap-3 text-[#cbd5e1]">
          <span className="flex items-center gap-1">
            <span className="w-2.5 h-[2px] bg-emerald-400 inline-block" /> Existing ({minZ.toFixed(1)}–{maxZ.toFixed(1)}m)
          </span>
          <span className="flex items-center gap-1">
            <span className="w-2.5 h-[2px] bg-amber-400 inline-block" /> Proposed / Pads
          </span>
          <span className="text-[#94a3b8]">Max Grade {maxGradePct.toFixed(1)}%</span>
        </div>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-[58px] rounded-[3px] bg-[#070b12] border border-[#1a2738]">
        <path d={fillAreaPath} fill="rgba(16,185,129,0.12)" />
        <path d={dtmPath} fill="none" stroke="#34d399" strokeWidth="1.6" />
        <path d={propPath} fill="none" stroke="#f59e0b" strokeWidth="1.5" strokeDasharray="4 2" />
      </svg>
    </div>
  );
}

function arrBadgeTone(code: StormTelemetry['arrClass']): string {
  if (code === 'H1') return 'bg-emerald-950/75 border-emerald-500/60 text-emerald-300';
  if (code === 'H2') return 'bg-cyan-950/75 border-cyan-500/60 text-cyan-300';
  if (code === 'H3') return 'bg-amber-950/75 border-amber-500/70 text-amber-300';
  if (code === 'H4') return 'bg-orange-950/75 border-orange-500/70 text-orange-300';
  return 'bg-red-950/80 border-red-500/80 text-red-300';
}

export function Terrain3DModal() {
  const open = useAppStore((s) => s.modal3DOpen);
  const modal3DInitialMode = useAppStore((s) => s.modal3DInitialMode);
  const setOpen = useAppStore((s) => s.setModal3DOpen);
  const demGrid = useAppStore((s) => s.demGrid);
  const slopePct = useAppStore((s) => s.slopePct);
  const cutFillGrid = useAppStore((s) => s.cutFillGrid);
  const proposedGrid = useAppStore((s) => s.proposedGrid);
  const suitabilityGrid = useAppStore((s) => s.suitabilityGrid);
  const siteAwareness = useAppStore((s) => s.siteAwareness);
  const cutFillStats = useAppStore((s) => s.cutFillStats);
  const retainingSummary = useAppStore((s) => s.retainingSummary);
  const hillshadeParams = useAppStore((s) => s.hillshadeParams);
  const contourInterval = useAppStore((s) => s.contourInterval);
  const mapLensMode = useAppStore((s) => s.lensMode);
  const mapShowContours = useAppStore((s) => s.showContours);
  const sitePolygon = useAppStore((s) => s.sitePolygon);
  const designPads = useAppStore((s) => s.designPads);
  const selectedPadId = useAppStore((s) => s.selectedPadId);
  const geotechConfig = useAppStore((s) => s.geotechConfig);
  const subsurfaceStrata = useAppStore((s) => s.subsurfaceStrata);
  const setGeotechConfig = useAppStore((s) => s.setGeotechConfig);
  const externalCatchment = useAppStore((s) => s.externalCatchment);
  const commitGradingFeatures = useAppStore((s) => s.commitGradingFeatures);
  const addDesignPadAtUv = useAppStore((s) => s.addDesignPadAtUv);
  const autoPlaceOptimalPad = useAppStore((s) => s.autoPlaceOptimalPad);
  const updateDesignPad = useAppStore((s) => s.updateDesignPad);
  const balancePadElevation = useAppStore((s) => s.balancePadElevation);
  const removeDesignPad = useAppStore((s) => s.removeDesignPad);
  const setSelectedPadId = useAppStore((s) => s.setSelectedPadId);
  const setLast3DSnapshotUrl = useAppStore((s) => s.setLast3DSnapshotUrl);
  const showToast = useAppStore((s) => s.showToast);

  const canvasWrapRef = useRef<HTMLDivElement>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const flythroughTimerRef = useRef<number | null>(null);
  const flythroughAbortedRef = useRef<boolean>(false);
  const pendingSculptsRef = useRef<GradingSculptFeature[]>([]);

  const [textureMode, setTextureMode] = useState<StudioTextureMode>('sat-cutfill');
  const [exaggeration, setExaggeration] = useState<number>(2.0);
  const [morph, setMorph] = useState<number>(0.0);
  const [morphAnimating, setMorphAnimating] = useState<boolean>(false);
  const [wipeActive, setWipeActive] = useState<boolean>(false);
  const [wipePos, setWipePos] = useState<number>(0.5);
  const [flythroughActive, setFlythroughActive] = useState<boolean>(false);
  const [flythroughStartMs, setFlythroughStartMs] = useState<number>(0);
  const [flythroughElapsedSec, setFlythroughElapsedSec] = useState<number>(0);
  const [overlayBlend, setOverlayBlend] = useState<number>(0.72);
  const [showContours, setShowContours] = useState<boolean>(true);
  const [showWireframe, setShowWireframe] = useState<boolean>(false);
  const [showDesignPlane, setShowDesignPlane] = useState<boolean>(true);
  const [showCanopy3D, setShowCanopy3D] = useState<boolean>(false);
  const [showWaterFlow, setShowWaterFlow] = useState<boolean>(false);
  const [showAwarenessPins, setShowAwarenessPins] = useState<boolean>(true);
  const [showRetainingWalls3D, setShowRetainingWalls3D] = useState<boolean>(true);
  const [showRockStrata3D, setShowRockStrata3D] = useState<boolean>(true);
  const [showContextCollar3D, setShowContextCollar3D] = useState<boolean>(false);
  const [satelliteCanvas, setSatelliteCanvas] = useState<HTMLCanvasElement | null>(null);
  const [loadingSat, setLoadingSat] = useState<boolean>(false);
  const [exporting, setExporting] = useState<boolean>(false);

  // Interactive 3D Engineering Tools
  const [studioTool, setStudioTool] = useState<StudioTool>('orbit');
  const [sliceAngleDeg, setSliceAngleDeg] = useState<number>(0);
  const [sliceOffset, setSliceOffset] = useState<number>(0.0);
  const [measurePoints, setMeasurePoints] = useState<MeasurePoint[]>([]);
  const [probe, setProbe] = useState<ProbeTelemetry | null>(null);
  const [cameraPresetReq, setCameraPresetReq] = useState<{ preset: CameraPreset; nonce: number } | null>(null);
  const [compassDeg, setCompassDeg] = useState<number>(0);

  // Interactive Physics Lab State
  const [physicsMode, setPhysicsMode] = useState<PhysicsMode>('none');
  const [stormRunning, setStormRunning] = useState<boolean>(true);
  const [stormRaining, setStormRaining] = useState<boolean>(true);
  const [stormRainMmHr, setStormRainMmHr] = useState<number>(75);
  const [stormSurface, setStormSurface] = useState<StormSurfaceMode>('dtm');
  const [stormHazardColors, setStormHazardColors] = useState<boolean>(true);
  const [stormBrush, setStormBrush] = useState<StormBrush>('orbit');
  const [stormTelemetry, setStormTelemetry] = useState<StormTelemetry | null>(null);
  const [sculptCount, setSculptCount] = useState<number>(0);

  const [solarSeason, setSolarSeason] = useState<SolarSeason>('winter');
  const [solarHour, setSolarHour] = useState<number>(9.0);
  const [solarIncludeCanopy, setSolarIncludeCanopy] = useState<boolean>(true);

  const siteLayout = useMemo(
    () => (demGrid ? computeSiteStudioLayout(demGrid) : null),
    [demGrid],
  );

  const [observerUv, setObserverUv] = useState<[number, number]>([0.5, 0.5]);
  const [observerEyeHeightM, setObserverEyeHeightM] = useState<number>(1.8);

  const stormSim = useMemo(() => {
    if (!demGrid) return null;
    return new ShallowWaterSim(demGrid, null);
  }, [demGrid]);

  useEffect(() => {
    if (!stormSim || !demGrid) return;
    stormSim.updateProposedGrid(demGrid, proposedGrid);
    if (physicsMode === 'storm' && stormSurface === 'proposed') {
      stormSim.setSurfaceMode('proposed');
      stormSim.step({
        rainMmPerHr: stormRainMmHr,
        infiltrationMmPerHr: 12,
        raining: true,
        substeps: 10,
      });
    }
  }, [stormSim, demGrid, proposedGrid, physicsMode, stormSurface, stormRainMmHr]);

  useEffect(() => {
    return () => {
      stormSim?.dispose();
    };
  }, [stormSim]);

  // Smooth ping-pong Existing <-> Proposed 3D Morph animation when active
  useEffect(() => {
    if (!morphAnimating || !open) return;
    let raf = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const elapsed = (now - start) / 1000;
      const val = 0.5 - 0.5 * Math.cos(elapsed * 1.15);
      setMorph(Math.round(val * 100) / 100);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [morphAnimating, open]);

  // Drive smooth Existing (0%) -> Proposed (100%) morph + elapsed timer during 3D Cinematic Flythrough recording
  useEffect(() => {
    if (!flythroughActive || !open) return;
    let raf = 0;
    const tick = (now: number) => {
      const elapsedSec = Math.max(0, (now - flythroughStartMs) / 1000);
      setFlythroughElapsedSec(elapsedSec);
      const t = Math.min(1, elapsedSec / 5.5);
      // Smooth ease-in-out morph across the 5.5s cinematic sweep
      const eased = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      setMorph(Math.round(eased * 100) / 100);
      if (t < 1) {
        raf = requestAnimationFrame(tick);
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [flythroughActive, flythroughStartMs, open]);

  // Clean up any active MediaRecorder on modal unmount
  useEffect(() => {
    return () => {
      flythroughAbortedRef.current = true;
      if (flythroughTimerRef.current !== null) {
        window.clearTimeout(flythroughTimerRef.current);
        flythroughTimerRef.current = null;
      }
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // ignore cleanup errors
        }
      }
    };
  }, []);

  // Sync initial drape, relief-aware smart Z-Scale, and state solar default whenever modal opens
  useEffect(() => {
    if (!open) return;
    setShowContours(mapShowContours);
    setWipeActive(false);
    setWipePos(0.5);
    setMorphAnimating(false);
    setFlythroughActive(false);
    setFlythroughElapsedSec(0);
    if (demGrid && siteLayout) {
      setObserverUv(siteLayout.centroidUv);
      setExaggeration(computeSmartExaggeration(demGrid, siteLayout));
    }
    const st = sitePolygon ? detectStateForPolygon(sitePolygon.ring) : null;
    setSolarSeason(st === 'VIC' ? 'equinox' : 'winter');
    if (mapLensMode === 'slope') setTextureMode('slope');
    else if (mapLensMode === 'aspect') setTextureMode('aspect');
    else if (mapLensMode === 'elevation') setTextureMode('elevation');
    else if (mapLensMode === 'sweetspot') setTextureMode('sweetspot');
    else if (mapLensMode === 'canopy') setTextureMode('canopy');
    else if (mapLensMode === 'cutfill') setTextureMode('sat-cutfill');
    else setTextureMode('sat-cutfill');

    if (modal3DInitialMode === 'storm') {
      setPhysicsMode('storm');
      setStudioTool('orbit');
      setStormRunning(true);
    } else if (modal3DInitialMode === 'pad') {
      setPhysicsMode('none');
      setStudioTool('pad');
      setMorph(1.0);
    } else if (modal3DInitialMode === 'slice') {
      setPhysicsMode('none');
      setStudioTool('slice');
    } else {
      setPhysicsMode('none');
      setStudioTool('orbit');
    }
  }, [open, modal3DInitialMode, mapLensMode, mapShowContours, demGrid, siteLayout, sitePolygon]);

  // Fetch & align Esri World Imagery satellite drape whenever modal opens
  useEffect(() => {
    if (!open || !demGrid) return;
    let cancelled = false;
    setLoadingSat(true);
    void buildSatelliteDrapeCanvas(demGrid)
      .then((canvas) => {
        if (!cancelled) setSatelliteCanvas(canvas);
      })
      .catch(() => {
        if (!cancelled) setSatelliteCanvas(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingSat(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, demGrid]);

  const handleCloseModal = useCallback(() => {
    if (flythroughTimerRef.current !== null) {
      window.clearTimeout(flythroughTimerRef.current);
      flythroughTimerRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      flythroughAbortedRef.current = true;
      try {
        mediaRecorderRef.current.stop();
      } catch {
        // ignore stop errors on close
      }
      mediaRecorderRef.current = null;
      setFlythroughActive(false);
    }
    // Capture a lightweight 3D preview frame for the 2-Page Site Awareness PDF Dossier
    try {
      const canvas = canvasWrapRef.current?.querySelector('canvas');
      if (canvas) {
        setLast3DSnapshotUrl(canvas.toDataURL('image/jpeg', 0.86));
      }
    } catch {
      // ignore readback errors
    }
    setOpen(false);
  }, [setLast3DSnapshotUrl, setOpen]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') handleCloseModal();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, handleCloseModal]);

  const siteLatDeg = useMemo(() => {
    if (!demGrid) return -37.8;
    const [tl, tr, br, bl] = demGrid.wgs84Corners;
    return (tl[1] + tr[1] + br[1] + bl[1]) * 0.25;
  }, [demGrid]);

  const solarPos = useMemo(
    () => computeSolarPosition(siteLatDeg, solarSeason, solarHour),
    [siteLatDeg, solarSeason, solarHour],
  );

  const maxCutFillM = useMemo(() => {
    if (!cutFillStats) return 4.0;
    const maxD = Math.max(cutFillStats.maxCutDepthM, cutFillStats.maxFillDepthM);
    return Math.max(1.2, Math.min(24, maxD * 0.8));
  }, [cutFillStats]);

  const sliceSamples = useMemo(() => {
    if (!demGrid || !siteLayout || studioTool !== 'slice') return [];
    return computeSliceProfile(demGrid, siteLayout, proposedGrid, sliceAngleDeg, sliceOffset);
  }, [demGrid, siteLayout, proposedGrid, studioTool, sliceAngleDeg, sliceOffset]);

  const measureStats = useMemo(() => {
    if (measurePoints.length < 2) return null;
    let horizM = 0;
    let slopeM = 0;
    for (let i = 1; i < measurePoints.length; i++) {
      const a = measurePoints[i - 1];
      const b = measurePoints[i];
      const dh = Math.hypot(b.easting - a.easting, b.northing - a.northing);
      const dz = b.elevM - a.elevM;
      horizM += dh;
      slopeM += Math.hypot(dh, dz);
    }
    const deltaZ = measurePoints[measurePoints.length - 1].elevM - measurePoints[0].elevM;
    const gradePct = horizM > 0.1 ? (Math.abs(deltaZ) / horizM) * 100 : 0;
    const ratioN = Math.abs(deltaZ) > 0.05 ? horizM / Math.abs(deltaZ) : Infinity;
    return { horizM, slopeM, deltaZ, gradePct, ratioN };
  }, [measurePoints]);

  const handleTogglePhysicsMode = useCallback(
    (next: PhysicsMode) => {
      const resolved: PhysicsMode = physicsMode === next ? 'none' : next;
      setPhysicsMode(resolved);
      if (resolved !== 'none') setStudioTool('orbit');
      if (resolved === 'storm' && stormSim) {
        setStormRunning(true);
        setStormRaining(true);
        setStormBrush('orbit');
        const warm = stormSim.step({
          rainMmPerHr: stormRainMmHr,
          infiltrationMmPerHr: 12,
          raining: true,
          substeps: 55,
        });
        setStormTelemetry(warm);
      } else if (resolved === 'solar') {
        setTextureMode('satellite');
      }
    },
    [physicsMode, stormSim, stormRainMmHr],
  );

  const handleSelectStudioTool = (tool: StudioTool) => {
    setStudioTool((prev) => (prev === tool && tool !== 'orbit' ? 'orbit' : tool));
    if (tool !== 'orbit') setPhysicsMode('none');
    if (tool === 'pad' && morph < 0.8 && !wipeActive) setMorph(1.0);
  };

  const handleSurfaceSwitch = (mode: StormSurfaceMode) => {
    setStormSurface(mode);
    if (stormSim) {
      stormSim.setSurfaceMode(mode);
      const warm = stormSim.step({
        rainMmPerHr: stormRainMmHr,
        infiltrationMmPerHr: 12,
        raining: true,
        substeps: 45,
      });
      setStormTelemetry(warm);
      setStormRunning(true);
      setStormRaining(true);
    }
  };

  const handleResetStorm = () => {
    if (!stormSim) return;
    stormSim.resetWater();
    setStormTelemetry(stormSim.syncTexture());
  };

  // Compute live Before vs After 1% AEP Flood Mitigation Proof when Storm Sim is active
  const floodProof = useMemo<FloodMitigationProof | null>(() => {
    if (!open || physicsMode !== 'storm' || !demGrid || !proposedGrid) return null;
    return computeFloodMitigationProof({
      grid: demGrid,
      proposedGrid,
      designPads,
      rainMmPerHr: stormRainMmHr,
    });
  }, [open, physicsMode, demGrid, proposedGrid, designPads, stormRainMmHr]);

  const handleResetSculpt = () => {
    if (!stormSim) return;
    stormSim.resetSculpt();
    pendingSculptsRef.current = [];
    setSculptCount(0);
    setStormTelemetry(stormSim.syncTexture());
  };

  const handleSculptStroke = useCallback(
    (
      u: number,
      v: number,
      deltaM: number,
      radiusM: number,
      meta?: {
        kind: 'bund' | 'basin' | 'benched-pit' | 'flatten' | 'smooth';
        stepHeightM?: number;
        targetRlM?: number;
      },
    ) => {
      if (!demGrid) return;
      const easting = demGrid.originX + u * demGrid.width * demGrid.cellSizeX;
      const northing = demGrid.originY - (1 - v) * demGrid.height * demGrid.cellSizeY;
      const kind = meta?.kind ?? (deltaM >= 0 ? 'bund' : 'basin');
      const labelMap: Record<typeof kind, string> = {
        bund: '3D Earth Bund (34°)',
        basin: '3D Retarding Basin',
        'benched-pit': `3D Benched Pit (${meta?.stepHeightM ?? 1.5}m steps)`,
        flatten: '3D Flat Bench',
        smooth: '3D Smooth Blend',
      };
      pendingSculptsRef.current.push({
        id: `sculpt-${Date.now()}-${pendingSculptsRef.current.length}`,
        kind,
        centerEasting: easting,
        centerNorthing: northing,
        radiusM,
        heightDeltaM: deltaM,
        stepHeightM: meta?.stepHeightM,
        reposeAngleDeg: kind === 'bund' ? 34 : undefined,
        targetRlM: meta?.targetRlM,
        label: labelMap[kind],
      });
      setSculptCount(pendingSculptsRef.current.length);
    },
    [demGrid],
  );

  const handleCommitSculptToGrade = () => {
    if (pendingSculptsRef.current.length === 0) return;
    const features = [...pendingSculptsRef.current];
    pendingSculptsRef.current = [];
    setSculptCount(0);
    stormSim?.resetSculpt();
    commitGradingFeatures(features);
    setStormSurface('proposed');
  };

  const handleSnapshotPng = () => {
    const canvas = canvasWrapRef.current?.querySelector('canvas');
    if (!canvas) {
      showToast('3D canvas is not ready for snapshot.', 'error');
      return;
    }
    try {
      const url = canvas.toDataURL('image/png');
      setLast3DSnapshotUrl(url);
      const a = document.createElement('a');
      const slug = (sitePolygon?.name || 'site')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
      a.href = url;
      a.download = `cutsheet-3d-${slug || 'studio'}.png`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      showToast('Saved 3D Studio snapshot (.PNG)', 'success');
    } catch {
      showToast('Unable to capture 3D snapshot in this browser context.', 'error');
    }
  };

  const handleToggleFlythrough = () => {
    // If already recording, finish cleanly & download immediately
    if (flythroughActive) {
      if (flythroughTimerRef.current !== null) {
        window.clearTimeout(flythroughTimerRef.current);
        flythroughTimerRef.current = null;
      }
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // ignore
        }
      }
      setFlythroughActive(false);
      return;
    }

    const canvas = canvasWrapRef.current?.querySelector('canvas');
    if (!canvas || typeof canvas.captureStream !== 'function' || typeof MediaRecorder === 'undefined') {
      showToast('3D video flythrough recording is not supported in this browser.', 'info');
      return;
    }

    try {
      const stream = canvas.captureStream(30);
      const mimeType =
        ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((t) =>
          MediaRecorder.isTypeSupported(t),
        ) ?? '';
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 4_500_000 })
        : new MediaRecorder(stream);

      const chunks: BlobPart[] = [];
      flythroughAbortedRef.current = false;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };

      recorder.onstop = () => {
        mediaRecorderRef.current = null;
        stream.getTracks().forEach((tr) => tr.stop());
        setFlythroughActive(false);
        if (flythroughAbortedRef.current || chunks.length === 0) return;

        const blob = new Blob(chunks, { type: mimeType || 'video/webm' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        const slug = (sitePolygon?.name || 'site')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '');
        a.href = url;
        a.download = `cutsheet-3d-${slug || 'studio'}-flythrough.webm`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        window.setTimeout(() => URL.revokeObjectURL(url), 1500);
        showToast('Saved 3D Cinematic Flythrough (.WebM)', 'success');
      };

      setMorphAnimating(false);
      setWipeActive(false);
      setMorph(0);
      setFlythroughStartMs(performance.now());
      setFlythroughElapsedSec(0);
      setFlythroughActive(true);
      mediaRecorderRef.current = recorder;
      recorder.start(200);
      showToast('Recording 5.5s 3D cinematic flythrough (.WebM)...', 'info');

      flythroughTimerRef.current = window.setTimeout(() => {
        flythroughTimerRef.current = null;
        if (recorder.state !== 'inactive') {
          try {
            recorder.stop();
          } catch {
            // ignore
          }
        }
      }, 5500);
    } catch {
      setFlythroughActive(false);
      showToast('Unable to start WebM flythrough recording in this browser context.', 'error');
    }
  };

  if (!open || !demGrid || !slopePct || !stormSim || !siteLayout) return null;

  const mapStudioToLens = (m: StudioTextureMode): LensMode => {
    if (m === 'slope') return 'slope';
    if (m === 'aspect') return 'aspect';
    if (m === 'elevation') return 'elevation';
    if (m === 'canopy') return 'canopy';
    if (m === 'hillshade' || m === 'satellite') return 'hillshade';
    return 'cutfill';
  };

  const handleExportGlb = async () => {
    setExporting(true);
    try {
      await exportTerrainGlb({
        siteName: sitePolygon?.name || 'site',
        grid: demGrid,
        slopePct,
        cutFillGrid,
        proposedGrid,
        exaggeration,
        hillshadeParams,
        satelliteCanvas,
        includeDesignPlane: showDesignPlane,
        lensMode: mapStudioToLens(textureMode),
      });
      showToast('Exported textured 3D terrain block (.GLB)', 'success');
    } catch (err) {
      showToast(`GLB export failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setExporting(false);
    }
  };

  const handleExportStl = () => {
    try {
      exportTerrainStl({
        siteName: sitePolygon?.name || 'site',
        grid: demGrid,
        slopePct,
        cutFillGrid,
        proposedGrid,
        exaggeration,
        hillshadeParams,
        lensMode: mapStudioToLens(textureMode),
      });
      showToast('Exported watertight solid terrain block (.STL)', 'success');
    } catch (err) {
      showToast(`STL export failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const selectedPad = designPads.find((p) => p.id === selectedPadId) ?? designPads[designPads.length - 1] ?? null;
  const selectedPadVol = selectedPad
    ? cutFillStats?.padVolumes?.find((pv) => pv.padId === selectedPad.id) ?? null
    : null;

  const needsContinuousLoop =
    showWaterFlow || morphAnimating || flythroughActive || (physicsMode === 'storm' && stormRunning);

  return (
    <div
      id="modal-3d-terrain"
      role="dialog"
      aria-modal="true"
      aria-label="3D Site Studio"
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-[4px] flex items-center justify-center p-1.5 sm:p-3"
    >
      <div className="w-full max-w-[1360px] h-full max-h-[860px] gis-panel rounded-[6px] flex flex-col overflow-hidden border-[#314154]">
        {/* Studio Header */}
        <div className="h-[42px] px-2.5 sm:px-3 bg-[#0f151e] border-b border-[#25303f] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <Box className="w-4 h-4 text-[#38bdf8] shrink-0" />
            <h2 className="text-[12.5px] sm:text-[13px] font-semibold text-[#f8fafc] truncate">
              3D Site Studio — {sitePolygon?.name || 'Clipped Site'}
            </h2>
            <span className="hidden lg:inline font-mono-num text-[10.5px] text-[#8b9bb0]">
              160×160 Bicubic GPU · Relief {(demGrid.maxDtm - demGrid.minDtm).toFixed(1)}m · {demGrid.cellSizeX.toFixed(1)}m {demGrid.verticalDatum ?? 'EGM96'}
            </span>
            {loadingSat && (
              <span className="inline-flex items-center gap-1 text-[10px] text-[#7dd3fc] bg-[#122a40] border border-[#1f496e] px-1.5 py-0.5 rounded-[3px] shrink-0">
                <Loader2 className="w-2.5 h-2.5 animate-spin" />
                <span className="hidden sm:inline">Satellite drape...</span>
              </span>
            )}
          </div>

          <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
            <button
              id="btn-record-flythrough-3d"
              type="button"
              onClick={handleToggleFlythrough}
              className={`h-[26px] px-2 rounded-[3px] border text-[10.5px] font-semibold flex items-center gap-1 transition-colors ${
                flythroughActive
                  ? 'bg-red-950/90 border-red-400 text-red-100 animate-pulse'
                  : 'bg-[#12242c] hover:bg-[#183340] border-[#265063] text-teal-200'
              }`}
              title="Record a 5.5s 3D cinematic orbit + Existing-to-Proposed morph flythrough video (.WebM)"
            >
              {flythroughActive ? (
                <>
                  <Square className="w-2.5 h-2.5 fill-red-400 text-red-400" />
                  <span className="font-mono-num">REC {flythroughElapsedSec.toFixed(1)}s</span>
                </>
              ) : (
                <>
                  <Video className="w-3 h-3 text-teal-300" />
                  <span className="hidden md:inline">Flythrough</span>
                  <span className="hidden sm:inline md:hidden">.WebM</span>
                </>
              )}
            </button>
            <button
              id="btn-export-png-3d"
              type="button"
              onClick={handleSnapshotPng}
              className="h-[26px] px-2 rounded-[3px] bg-[#16202c] hover:bg-[#1e2c3d] border border-[#2a384a] text-[10.5px] font-medium text-[#e2e8f0] flex items-center gap-1"
              title="Save Hi-Res 3D Studio PNG Snapshot"
            >
              <Camera className="w-3 h-3 text-[#38bdf8]" />
              <span className="hidden sm:inline">.PNG</span>
            </button>
            <button
              id="btn-export-glb"
              type="button"
              disabled={exporting}
              onClick={() => void handleExportGlb()}
              className="h-[26px] px-2 rounded-[3px] bg-[#162230] hover:bg-[#1e3044] border border-[#2c435c] text-[10.5px] font-medium text-[#7dd3fc] flex items-center gap-1 disabled:opacity-50"
              title="Export textured 3D terrain block + proposed plane (.glb)"
            >
              <Download className="w-3 h-3" />
              .GLB
            </button>
            <button
              id="btn-export-stl"
              type="button"
              onClick={handleExportStl}
              className="h-[26px] px-2 rounded-[3px] bg-[#16202c] hover:bg-[#1e2c3d] border border-[#2a384a] text-[10.5px] font-medium text-[#cbd5e1] flex items-center gap-1"
              title="Export watertight solid metric terrain block (.stl)"
            >
              <Download className="w-3 h-3" />
              .STL
            </button>
            <button
              id="btn-close-3d"
              type="button"
              onClick={handleCloseModal}
              className="w-7 h-7 rounded-[4px] bg-[#18212e] hover:bg-[#223042] border border-[#2a384a] flex items-center justify-center text-[#cbd5e1]"
              aria-label="Close 3D Studio"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Row 1 Toolbar: Drape Modes + Live Existing↔Proposed 3D Morph + Before/After Split Wipe + Z-Scale */}
        <div className="px-2.5 sm:px-3 py-1.5 bg-[#121923] border-b border-[#222d3c] flex flex-nowrap overflow-x-auto sm:flex-wrap sm:overflow-visible items-center justify-between gap-2 shrink-0 gis-scroll">
          {/* 9 Studio Surface Drapes */}
          <div className="flex items-center gap-1 flex-nowrap sm:flex-wrap shrink-0">
            {(
              [
                { id: 'sat-cutfill', label: 'Sat + Cut/Fill' },
                { id: 'satellite', label: 'Satellite' },
                { id: 'hillshade', label: 'Hillshade' },
                { id: 'slope', label: 'Slope' },
                { id: 'aspect', label: 'Aspect' },
                { id: 'elevation', label: 'Elevation' },
                { id: 'sweetspot', label: 'Sweet-Spot' },
                { id: 'cutfill', label: 'Cut/Fill' },
                { id: 'canopy', label: 'Canopy' },
              ] as { id: StudioTextureMode; label: string }[]
            ).map((m) => (
              <button
                key={m.id}
                id={`btn-3d-tex-${m.id}`}
                type="button"
                onClick={() => setTextureMode(m.id)}
                className={`h-[23px] px-1.5 sm:px-2 rounded-[3px] text-[10px] font-medium border whitespace-nowrap shrink-0 ${
                  textureMode === m.id
                    ? m.id === 'sweetspot'
                      ? 'bg-teal-950/80 border-teal-400 text-teal-100'
                      : 'bg-[#12334d] border-[#38bdf8] text-[#e0f2fe]'
                    : 'bg-[#17202c] border-[#25303f] text-[#94a3b8] hover:text-[#e2e8f0]'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          {/* Live Existing <-> Proposed 3D Earthworks Morph + Split-Curtain Wipe + Z-Scale */}
          <div className="flex items-center gap-2 flex-nowrap sm:flex-wrap shrink-0">
            {proposedGrid && (
              <>
                <button
                  id="btn-3d-toggle-wipe"
                  type="button"
                  onClick={() => {
                    setMorphAnimating(false);
                    setWipeActive((v) => !v);
                  }}
                  className={`h-[23px] px-2 rounded-[3px] text-[10px] font-semibold border flex items-center gap-1 whitespace-nowrap shrink-0 ${
                    wipeActive
                      ? 'bg-amber-950/85 border-amber-400 text-amber-100'
                      : 'bg-[#15202e] border-[#28394d] text-amber-200/90 hover:bg-[#1b293b]'
                  }`}
                  title="Split the 3D terrain live: Left = Natural Existing DTM, Right = Proposed Cut/Fill Grade + Pads"
                >
                  <SplitSquareHorizontal className="w-3 h-3" />
                  Before/After
                </button>

                {!wipeActive && (
                  <div className="flex items-center gap-1.5 bg-[#0c131d] border border-[#243447] rounded-[3px] px-2 py-0.5 shrink-0">
                    <button
                      id="btn-3d-morph-play"
                      type="button"
                      onClick={() => setMorphAnimating((v) => !v)}
                      className={`w-4 h-4 rounded-[2px] flex items-center justify-center ${
                        morphAnimating ? 'bg-amber-500 text-slate-950' : 'bg-[#1a2738] text-amber-300 hover:bg-[#23354c]'
                      }`}
                      title="Animate Existing → Proposed 3D earthworks morph"
                    >
                      {morphAnimating ? <Pause className="w-2.5 h-2.5" /> : <Play className="w-2.5 h-2.5" />}
                    </button>
                    <span className="text-[10px] text-amber-300 font-medium whitespace-nowrap">
                      Grade Morph
                    </span>
                    <input
                      id="slider-3d-morph"
                      type="range"
                      min={0}
                      max={1}
                      step={0.02}
                      value={morph}
                      onChange={(e) => {
                        setMorphAnimating(false);
                        setMorph(Number(e.target.value));
                      }}
                      className="gis-slider w-[70px]"
                      aria-label="Existing to Proposed terrain morph"
                    />
                    <span className="font-mono-num text-[10px] text-amber-200 w-7 text-right">
                      {Math.round(morph * 100)}%
                    </span>
                  </div>
                )}
              </>
            )}

            <div className="flex items-center gap-1.5 shrink-0">
              <span className="text-[10px] text-[#94a3b8] whitespace-nowrap">Z-Scale</span>
              <input
                id="slider-3d-exag"
                type="range"
                min={1}
                max={15}
                step={0.5}
                value={exaggeration}
                onChange={(e) => setExaggeration(Number(e.target.value))}
                className="gis-slider w-[60px]"
              />
              <span className="font-mono-num text-[10px] text-[#7dd3fc] w-7">
                {exaggeration.toFixed(1)}×
              </span>
            </div>

            {(textureMode === 'sat-cutfill' ||
              textureMode === 'slope' ||
              textureMode === 'aspect' ||
              textureMode === 'sweetspot') && (
              <div className="hidden xl:flex items-center gap-1.5 shrink-0">
                <span className="text-[10px] text-[#94a3b8]">Blend</span>
                <input
                  id="slider-3d-blend"
                  type="range"
                  min={0.15}
                  max={1}
                  step={0.05}
                  value={overlayBlend}
                  onChange={(e) => setOverlayBlend(Number(e.target.value))}
                  className="gis-slider w-[50px]"
                />
              </div>
            )}
          </div>
        </div>

        {/* Row 2 Toolbar: 3D Modeling Tools + GPU Physics Lab + Display Layers + Camera Presets */}
        <div className="px-2.5 sm:px-3 py-1.5 bg-[#0e1520] border-b border-[#25303f] flex flex-nowrap overflow-x-auto sm:flex-wrap sm:overflow-visible items-center justify-between gap-2 shrink-0 gis-scroll">
          {/* Interactive 3D Engineering Tools */}
          <div className="flex items-center gap-1 flex-nowrap sm:flex-wrap shrink-0">
            {(
              [
                { id: 'orbit', label: 'Orbit', icon: MousePointer2, title: 'Orbit & Live 3D Laser Probe' },
                { id: 'measure', label: 'Measure 3D', icon: Ruler, title: 'Click 2+ points on terrain to measure 3D distance, ΔZ & grade %' },
                { id: 'pad', label: `Place Pad${designPads.length > 0 ? ` (${designPads.length})` : ''}`, icon: PlusSquare, title: 'Click terrain to drop a graded building pad with batters/walls' },
                { id: 'slice', label: 'Section Slice', icon: Scissors, title: 'Live 3D GPU geological cross-section slicer + cut/fill profile' },
              ] as { id: StudioTool; label: string; icon: typeof Ruler; title: string }[]
            ).map((t) => {
              const Icon = t.icon;
              const active = studioTool === t.id && physicsMode === 'none';
              return (
                <button
                  key={t.id}
                  id={`btn-3d-tool-${t.id}`}
                  type="button"
                  onClick={() => handleSelectStudioTool(t.id)}
                  title={t.title}
                  className={`h-[24px] px-2 rounded-[3px] text-[10px] font-semibold border flex items-center gap-1 whitespace-nowrap shrink-0 ${
                    active
                      ? t.id === 'pad'
                        ? 'bg-amber-950/80 border-amber-400 text-amber-100'
                        : 'bg-[#12334d] border-[#38bdf8] text-[#e0f2fe]'
                      : 'bg-[#15202e] border-[#263649] text-[#cbd5e1] hover:bg-[#1b293b]'
                  }`}
                >
                  <Icon className="w-3 h-3" />
                  {t.label}
                </button>
              );
            })}

            <div className="w-[1px] h-4 bg-[#263345] mx-0.5" />

            {/* GPU Physics Lab */}
            <button
              id="btn-3d-physics-storm"
              type="button"
              onClick={() => handleTogglePhysicsMode('storm')}
              className={`h-[24px] px-2 rounded-[3px] text-[10px] font-semibold border flex items-center gap-1 whitespace-nowrap shrink-0 ${
                physicsMode === 'storm'
                  ? 'bg-cyan-950/80 border-cyan-400 text-cyan-200'
                  : 'bg-[#15202e] border-[#28405a] text-[#7dd3fc] hover:bg-[#1a2b3d]'
              }`}
              title="Real-time 2D Shallow-Water Storm Simulator (ARR H1–H6 + Bund/Basin Sculpting)"
            >
              <CloudRain className="w-3 h-3" />
              Storm Sim
            </button>
            <button
              id="btn-3d-physics-solar"
              type="button"
              onClick={() => handleTogglePhysicsMode('solar')}
              className={`h-[24px] px-2 rounded-[3px] text-[10px] font-semibold border flex items-center gap-1 whitespace-nowrap shrink-0 ${
                physicsMode === 'solar'
                  ? 'bg-amber-950/80 border-amber-400 text-amber-200'
                  : 'bg-[#15202e] border-[#28405a] text-amber-300/90 hover:bg-[#1a2b3d]'
              }`}
              title="Australian Astronomical Solar Shadows (Jun Winter / Sep Equinox / Dec Summer)"
            >
              <Sun className="w-3 h-3" />
              Solar
            </button>
            <button
              id="btn-3d-physics-viewshed"
              type="button"
              onClick={() => handleTogglePhysicsMode('viewshed')}
              className={`h-[24px] px-2 rounded-[3px] text-[10px] font-semibold border flex items-center gap-1 whitespace-nowrap shrink-0 ${
                physicsMode === 'viewshed'
                  ? 'bg-emerald-950/80 border-emerald-400 text-emerald-200'
                  : 'bg-[#15202e] border-[#28405a] text-emerald-300/90 hover:bg-[#1a2b3d]'
              }`}
              title="Click terrain to cast 360-degree GPU line-of-sight viewshed"
            >
              <Eye className="w-3 h-3" />
              Viewshed
            </button>
          </div>

          {/* Display Toggles + Camera Presets */}
          <div className="flex items-center gap-1 flex-nowrap sm:flex-wrap shrink-0">
            <button
              id="btn-3d-toggle-pins"
              type="button"
              onClick={() => setShowAwarenessPins((v) => !v)}
              className={`h-[23px] px-1.5 rounded-[3px] text-[10px] border flex items-center gap-1 ${
                showAwarenessPins
                  ? 'bg-teal-950/65 border-teal-400/75 text-teal-200'
                  : 'bg-[#17202c] border-[#25303f] text-[#94a3b8]'
              }`}
              title="Toggle 3D holographic Development Awareness callout pins"
            >
              <MapPin className="w-3 h-3" />
              Pins
            </button>
            <button
              id="btn-3d-toggle-walls"
              type="button"
              onClick={() => setShowRetainingWalls3D((v) => !v)}
              className={`h-[23px] px-1.5 rounded-[3px] text-[10px] border flex items-center gap-1 ${
                showRetainingWalls3D
                  ? 'bg-red-950/60 border-red-400/75 text-red-200'
                  : 'bg-[#17202c] border-[#25303f] text-[#94a3b8]'
              }`}
              title="Highlight >1.0m (Amber) & >2.0m (Crimson) structural retaining wall edges in 3D"
            >
              <Square className="w-3 h-3" />
              Walls
            </button>
            <button
              id="btn-3d-toggle-rock"
              type="button"
              onClick={() => {
                if (!geotechConfig.enabled) {
                  setGeotechConfig({ enabled: true });
                  setShowRockStrata3D(true);
                } else {
                  setShowRockStrata3D((v) => !v);
                }
              }}
              className={`h-[23px] px-1.5 rounded-[3px] text-[10px] border flex items-center gap-1 ${
                showRockStrata3D && geotechConfig.enabled
                  ? 'bg-fuchsia-950/75 border-fuchsia-400 text-fuchsia-100'
                  : 'bg-[#17202c] border-[#25303f] text-[#94a3b8]'
              }`}
              title="Toggle 3D Subsurface Hard Rock Horizon & Borehole Drill Rods"
            >
              <Layers className="w-3 h-3" />
              Rock
            </button>
            <button
              id="btn-3d-toggle-context"
              type="button"
              onClick={() => setShowContextCollar3D((v) => !v)}
              className={`h-[23px] px-1.5 rounded-[3px] text-[10px] border flex items-center gap-1 ${
                showContextCollar3D
                  ? 'bg-cyan-950/75 border-cyan-400 text-cyan-100'
                  : 'bg-[#17202c] border-[#25303f] text-[#94a3b8]'
              }`}
              title="Toggle Surrounding Off-Site Terrain Collar & External Catchment Inflow Portals"
            >
              <Mountain className="w-3 h-3" />
              Context
            </button>
            <button
              id="btn-3d-toggle-plane"
              type="button"
              onClick={() => setShowDesignPlane((v) => !v)}
              className={`h-[23px] px-1.5 rounded-[3px] text-[10px] border flex items-center gap-1 ${
                showDesignPlane
                  ? 'bg-amber-950/55 border-amber-500/75 text-amber-200'
                  : 'bg-[#17202c] border-[#25303f] text-[#94a3b8]'
              }`}
              title="Toggle translucent proposed grading plane"
            >
              <Layers className="w-3 h-3" />
              Plane
            </button>
            <button
              id="btn-3d-toggle-contours"
              type="button"
              onClick={() => setShowContours((v) => !v)}
              className={`h-[23px] px-1.5 rounded-[3px] text-[10px] border flex items-center gap-1 ${
                showContours
                  ? 'bg-[#12334d] border-[#38bdf8] text-[#e0f2fe]'
                  : 'bg-[#17202c] border-[#25303f] text-[#94a3b8]'
              }`}
              title="Toggle GPU procedural elevation contours"
            >
              <Mountain className="w-3 h-3" />
              Contours
            </button>
            {demGrid.hasDsm && (
              <button
                id="btn-3d-toggle-canopy"
                type="button"
                onClick={() => setShowCanopy3D((v) => !v)}
                className={`h-[23px] px-1.5 rounded-[3px] text-[10px] border flex items-center gap-1 ${
                  showCanopy3D
                    ? 'bg-emerald-950/55 border-emerald-500/75 text-emerald-200'
                    : 'bg-[#17202c] border-[#25303f] text-[#94a3b8]'
                }`}
                title="Toggle 3D extruded nDSM canopy shell"
              >
                <Trees className="w-3 h-3" />
                Canopy
              </button>
            )}
            <button
              id="btn-3d-toggle-flow"
              type="button"
              onClick={() => setShowWaterFlow((v) => !v)}
              className={`h-[23px] px-1.5 rounded-[3px] text-[10px] border flex items-center gap-1 ${
                showWaterFlow
                  ? 'bg-cyan-950/55 border-cyan-500/75 text-cyan-200'
                  : 'bg-[#17202c] border-[#25303f] text-[#94a3b8]'
              }`}
              title="Toggle animated downhill runoff particles"
            >
              <Droplets className="w-3 h-3" />
              Flow
            </button>
            <button
              id="btn-3d-toggle-wire"
              type="button"
              onClick={() => setShowWireframe((v) => !v)}
              className={`h-[23px] px-1.5 rounded-[3px] text-[10px] border flex items-center gap-1 ${
                showWireframe
                  ? 'bg-[#12334d] border-[#38bdf8] text-[#7dd3fc]'
                  : 'bg-[#17202c] border-[#25303f] text-[#94a3b8]'
              }`}
              title="Toggle 3D terrain mesh wireframe"
            >
              <Grid3X3 className="w-3 h-3" />
            </button>

            <div className="hidden md:flex items-center gap-0.5 ml-1 pl-1.5 border-l border-[#25303f]">
              {(
                [
                  { id: 'iso', label: 'Iso' },
                  { id: 'top', label: 'Top' },
                  { id: 'north', label: 'N' },
                  { id: 'east', label: 'E' },
                  { id: 'low', label: 'Low' },
                ] as { id: CameraPreset; label: string }[]
              ).map((c) => (
                <button
                  key={c.id}
                  id={`btn-3d-cam-${c.id}`}
                  type="button"
                  onClick={() => setCameraPresetReq({ preset: c.id, nonce: Date.now() })}
                  className="h-[22px] px-1.5 rounded-[2px] bg-[#141d29] hover:bg-[#1e2d40] border border-[#253345] text-[9.5px] font-mono-num text-[#94a3b8] hover:text-white"
                >
                  {c.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Context-Sensitive Sub-Bar: Live 3D Before/After Split-Curtain Wipe */}
        {wipeActive && proposedGrid && (
          <div
            id="bar-3d-wipe"
            className="px-3 py-1.5 bg-[#19140c] border-b border-amber-800/60 flex flex-wrap items-center justify-between gap-2 text-[10.5px] shrink-0"
          >
            <div className="flex items-center gap-2">
              <span className="text-amber-300 font-semibold flex items-center gap-1">
                <SplitSquareHorizontal className="w-3.5 h-3.5" />
                3D Before/After Curtain:
              </span>
              <span className="text-[#cbd5e1] text-[10px]">
                Left = <strong className="text-emerald-300">Natural Existing DTM</strong> · Right ={' '}
                <strong className="text-amber-300">Proposed Grade &amp; Pads</strong>
              </span>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[10px] font-mono-num text-emerald-300">Existing</span>
              <input
                id="slider-3d-wipe"
                type="range"
                min={0.05}
                max={0.95}
                step={0.01}
                value={wipePos}
                onChange={(e) => setWipePos(Number(e.target.value))}
                className="gis-slider w-[140px] sm:w-[180px]"
                aria-label="Before and After 3D terrain split curtain position"
              />
              <span className="text-[10px] font-mono-num text-amber-300">Proposed</span>
              <span className="font-mono-num text-[10px] text-[#f8fafc] w-9 text-right">
                {Math.round(wipePos * 100)}%
              </span>
            </div>
          </div>
        )}

        {/* Context-Sensitive Sub-Bar: Section Slicer */}
        {studioTool === 'slice' && physicsMode === 'none' && (
          <div
            id="bar-3d-slicer"
            className="px-3 py-1.5 bg-[#0b1824] border-b border-cyan-900/60 flex flex-wrap items-center justify-between gap-2 text-[10.5px] shrink-0"
          >
            <div className="flex items-center gap-1.5">
              <span className="text-cyan-300 font-semibold">3D Section Plane:</span>
              {[
                { deg: 0, label: 'E–W Cut' },
                { deg: 90, label: 'N–S Cut' },
                { deg: 45, label: '45° Diag' },
              ].map((p) => (
                <button
                  key={p.deg}
                  type="button"
                  onClick={() => setSliceAngleDeg(p.deg)}
                  className={`px-2 py-0.5 rounded-[2px] border font-medium ${
                    Math.abs(sliceAngleDeg - p.deg) < 1
                      ? 'bg-cyan-950/80 border-cyan-400 text-cyan-100'
                      : 'bg-[#101c28] border-[#223548] text-[#94a3b8] hover:text-white'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-3 flex-wrap">
              <div className="flex items-center gap-1.5">
                <span className="text-[#94a3b8]">Bearing</span>
                <input
                  id="slider-slice-angle"
                  type="range"
                  min={0}
                  max={180}
                  step={5}
                  value={sliceAngleDeg}
                  onChange={(e) => setSliceAngleDeg(Number(e.target.value))}
                  className="gis-slider w-[84px]"
                />
                <span className="font-mono-num text-cyan-200 w-8">{sliceAngleDeg}°</span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="text-[#94a3b8]">Slice Position</span>
                <input
                  id="slider-slice-offset"
                  type="range"
                  min={-0.46}
                  max={0.46}
                  step={0.02}
                  value={sliceOffset}
                  onChange={(e) => setSliceOffset(Number(e.target.value))}
                  className="gis-slider w-[120px]"
                />
                <span className="font-mono-num text-cyan-200 w-10 text-right">
                  {sliceOffset >= 0 ? '+' : ''}
                  {Math.round(sliceOffset * 100)}%
                </span>
              </div>
            </div>
          </div>
        )}

        {/* Context-Sensitive Sub-Bar: 3D Tape Measure */}
        {studioTool === 'measure' && physicsMode === 'none' && (
          <div
            id="bar-3d-measure"
            className="px-3 py-1.5 bg-[#0c1824] border-b border-sky-900/60 flex flex-wrap items-center justify-between gap-2 text-[10.5px] shrink-0"
          >
            <span className="text-sky-300 font-medium">
              Click 2 or more points on the 3D terrain to measure geodesic distance, ΔZ &amp; grade.
            </span>
            <div className="flex items-center gap-2.5 font-mono-num">
              {measureStats ? (
                <>
                  <span className="text-[#f8fafc]">
                    Horiz <strong>{measureStats.horizM.toFixed(1)}m</strong>
                  </span>
                  <span className="text-sky-300">
                    3D Slope <strong>{measureStats.slopeM.toFixed(1)}m</strong>
                  </span>
                  <span className={measureStats.deltaZ >= 0 ? 'text-emerald-300' : 'text-amber-300'}>
                    ΔZ <strong>{measureStats.deltaZ >= 0 ? '+' : ''}{measureStats.deltaZ.toFixed(2)}m</strong>
                  </span>
                  <span className="text-cyan-200">
                    Grade <strong>{measureStats.gradePct.toFixed(1)}%</strong>
                    {Number.isFinite(measureStats.ratioN) && measureStats.ratioN < 500
                      ? ` (1:${measureStats.ratioN.toFixed(1)})`
                      : ''}
                  </span>
                </>
              ) : (
                <span className="text-[#8b9bb0]">{measurePoints.length} / 2 pts placed</span>
              )}
              {measurePoints.length > 0 && (
                <button
                  id="btn-3d-measure-clear"
                  type="button"
                  onClick={() => setMeasurePoints([])}
                  className="px-2 py-0.5 rounded-[2px] bg-[#172334] hover:bg-[#1f3047] border border-[#2a3f59] text-[#cbd5e1]"
                >
                  Clear
                </button>
              )}
            </div>
          </div>
        )}

        {/* Context-Sensitive Sub-Bar: 3D Multi-Pad Sculptor */}
        {studioTool === 'pad' && physicsMode === 'none' && (
          <div
            id="bar-3d-pad-editor"
            className="px-3 py-1.5 bg-[#1b150c] border-b border-amber-900/60 flex flex-wrap items-center justify-between gap-2 text-[10px] shrink-0"
          >
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                id="btn-3d-auto-optimal-pad"
                type="button"
                onClick={() => {
                  const placed = autoPlaceOptimalPad();
                  if (placed) setMorph(1.0);
                }}
                className="h-[22px] px-2 rounded-[2px] bg-teal-950/80 hover:bg-teal-900/80 border border-teal-400/75 text-teal-100 font-semibold flex items-center gap-1"
                title="Automatically place a zero-spoil balanced pad in the highest physical suitability zone"
              >
                <Sparkles className="w-3 h-3 text-teal-300" />
                Auto-Pad
              </button>
              <span className="text-amber-300 font-semibold">
                Click terrain to drop a pad{selectedPad ? ` · ${selectedPad.name}:` : ''}
              </span>
              {selectedPad && (
                <>
                  <div className="flex items-center gap-0.5">
                    <button
                      id="btn-3d-pad-rl-down"
                      type="button"
                      onClick={() =>
                        updateDesignPad(selectedPad.id, {
                          targetElevationM: Number((selectedPad.targetElevationM - 0.5).toFixed(2)),
                        })
                      }
                      className="h-[22px] px-1.5 rounded-[2px] bg-[#141c27] hover:bg-[#1e2c3e] border border-[#2c3a4c] font-mono-num text-[#cbd5e1]"
                      title="Lower pad elevation by 0.5m"
                    >
                      -0.5m
                    </button>
                    <label className="flex items-center gap-1 text-[#cbd5e1] mx-0.5">
                      <span>RL</span>
                      <input
                        id="input-3d-pad-rl"
                        type="number"
                        step={0.2}
                        value={Number(selectedPad.targetElevationM.toFixed(2))}
                        onChange={(e) =>
                          updateDesignPad(selectedPad.id, { targetElevationM: Number(e.target.value) })
                        }
                        className="w-[60px] h-[22px] px-1 font-mono-num bg-[#0b1018] border border-amber-500/50 rounded-[2px] text-amber-200"
                      />
                    </label>
                    <button
                      id="btn-3d-pad-rl-up"
                      type="button"
                      onClick={() =>
                        updateDesignPad(selectedPad.id, {
                          targetElevationM: Number((selectedPad.targetElevationM + 0.5).toFixed(2)),
                        })
                      }
                      className="h-[22px] px-1.5 rounded-[2px] bg-[#141c27] hover:bg-[#1e2c3e] border border-[#2c3a4c] font-mono-num text-[#cbd5e1]"
                      title="Raise pad elevation by 0.5m"
                    >
                      +0.5m
                    </button>
                    <button
                      id="btn-3d-pad-balance"
                      type="button"
                      onClick={() => balancePadElevation(selectedPad.id)}
                      className="h-[22px] px-1.5 ml-0.5 rounded-[2px] bg-emerald-950/75 hover:bg-emerald-900/80 border border-emerald-500/60 text-emerald-200 font-semibold flex items-center gap-1"
                      title="Bisect pad RL for exact 1.05:1 zero-spoil cut/fill balance"
                    >
                      <Scale className="w-3 h-3" />
                      Balance RL
                    </button>
                  </div>
                  <label className="flex items-center gap-1 text-[#cbd5e1]">
                    <span>W</span>
                    <input
                      type="number"
                      min={4}
                      max={300}
                      step={2}
                      value={selectedPad.widthM}
                      onChange={(e) =>
                        updateDesignPad(selectedPad.id, { widthM: Number(e.target.value) })
                      }
                      className="w-[46px] h-[22px] px-1 font-mono-num bg-[#0b1018] border border-[#2c3a4c] rounded-[2px] text-[#f8fafc]"
                    />
                  </label>
                  <label className="flex items-center gap-1 text-[#cbd5e1]">
                    <span>D</span>
                    <input
                      type="number"
                      min={4}
                      max={300}
                      step={2}
                      value={selectedPad.depthM}
                      onChange={(e) =>
                        updateDesignPad(selectedPad.id, { depthM: Number(e.target.value) })
                      }
                      className="w-[46px] h-[22px] px-1 font-mono-num bg-[#0b1018] border border-[#2c3a4c] rounded-[2px] text-[#f8fafc]"
                    />
                  </label>
                  <label className="flex items-center gap-1 text-[#cbd5e1]">
                    <span>Batter</span>
                    <select
                      aria-label="Pad cut and fill batter slope"
                      value={selectedPad.cutBatterRatio}
                      onChange={(e) => {
                        const r = Number(e.target.value);
                        updateDesignPad(selectedPad.id, { cutBatterRatio: r, fillBatterRatio: r });
                      }}
                      className="h-[22px] px-1 font-mono-num bg-[#0b1018] border border-[#2c3a4c] rounded-[2px] text-[#f8fafc]"
                    >
                      <option value={0}>Retaining Wall</option>
                      <option value={1}>1:1 Steep</option>
                      <option value={2}>1:2 Standard</option>
                      <option value={3}>1:3 Gentle</option>
                      <option value={4}>1:4 Mowing</option>
                    </select>
                  </label>
                  <button
                    type="button"
                    onClick={() => removeDesignPad(selectedPad.id)}
                    className="h-[22px] px-1.5 rounded-[2px] bg-red-950/60 hover:bg-red-900/70 border border-red-500/50 text-red-200 flex items-center gap-0.5"
                    title="Delete selected pad"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </>
              )}
            </div>
            {selectedPadVol && (
              <div className="font-mono-num text-[10px] flex items-center gap-2">
                <span className="text-red-300">Cut {Math.round(selectedPadVol.cutM3).toLocaleString('en-AU')} m³</span>
                <span className="text-sky-300">Fill {Math.round(selectedPadVol.fillM3).toLocaleString('en-AU')} m³</span>
              </div>
            )}
          </div>
        )}

        {/* Context-Sensitive Physics Sub-Bar: Storm Sim */}
        {physicsMode === 'storm' && (
          <div
            id="bar-physics-storm"
            className="px-3 py-1.5 bg-[#0d1824] border-b border-cyan-900/60 flex flex-wrap items-center justify-between gap-2 text-[10.5px] shrink-0"
          >
            <div className="flex items-center gap-1.5">
              <span className="text-[#8b9bb0] font-medium">Surface:</span>
              <div className="flex bg-[#091119] border border-[#22354a] rounded-[3px] p-0.5">
                <button
                  id="btn-storm-surface-dtm"
                  type="button"
                  onClick={() => handleSurfaceSwitch('dtm')}
                  className={`px-2 py-0.5 rounded-[2px] font-medium ${
                    stormSurface === 'dtm' ? 'bg-[#12334d] text-[#e0f2fe]' : 'text-[#8b9bb0] hover:text-white'
                  }`}
                >
                  Existing DTM
                </button>
                <button
                  id="btn-storm-surface-proposed"
                  type="button"
                  disabled={!proposedGrid}
                  onClick={() => handleSurfaceSwitch('proposed')}
                  className={`px-2 py-0.5 rounded-[2px] font-medium disabled:opacity-40 ${
                    stormSurface === 'proposed' ? 'bg-amber-900/75 text-amber-100' : 'text-[#8b9bb0] hover:text-white'
                  }`}
                >
                  Proposed Grade
                </button>
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              <span className="text-[#8b9bb0]">Storm:</span>
              {[
                { mm: 45, label: '45 (10% AEP)' },
                { mm: 75, label: '75 (1% VIC)' },
                { mm: 120, label: '120 (1% QLD)' },
              ].map((p) => (
                <button
                  key={p.mm}
                  type="button"
                  onClick={() => {
                    setStormRainMmHr(p.mm);
                    setStormRaining(true);
                  }}
                  className={`px-1.5 py-0.5 rounded-[2px] border font-mono-num ${
                    stormRainMmHr === p.mm
                      ? 'bg-cyan-950/75 border-cyan-500/75 text-cyan-200'
                      : 'bg-[#111c29] border-[#243446] text-[#94a3b8] hover:text-white'
                  }`}
                >
                  {p.label}
                </button>
              ))}
              <button
                type="button"
                onClick={() => setStormRaining((r) => !r)}
                className={`px-2 py-0.5 rounded-[2px] border font-medium ${
                  stormRaining
                    ? 'bg-sky-950/70 border-sky-500/70 text-sky-200'
                    : 'bg-[#131d28] border-[#253344] text-[#8b9bb0]'
                }`}
              >
                {stormRaining ? 'Rain On' : 'Drain Only'}
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <div className="flex flex-wrap bg-[#091119] border border-[#22354a] rounded-[3px] p-0.5 gap-0.5">
                {(
                  [
                    { id: 'orbit', label: 'Orbit' },
                    { id: 'bund', label: '+Bund (34°)' },
                    { id: 'basin', label: '-Basin' },
                    { id: 'benched-pit', label: 'Bench Pit (1.5m)' },
                    { id: 'flatten', label: 'Flatten' },
                    { id: 'smooth', label: 'Smooth' },
                  ] as { id: StormBrush; label: string }[]
                ).map((b) => (
                  <button
                    key={b.id}
                    id={`btn-storm-brush-${b.id}`}
                    type="button"
                    onClick={() => setStormBrush(b.id)}
                    className={`px-1.5 py-0.5 rounded-[2px] font-medium whitespace-nowrap ${
                      stormBrush === b.id
                        ? b.id === 'bund'
                          ? 'bg-amber-900/75 text-amber-100'
                          : b.id === 'basin'
                            ? 'bg-cyan-900/75 text-cyan-100'
                            : b.id === 'benched-pit'
                              ? 'bg-rose-900/80 text-rose-100'
                              : b.id === 'flatten'
                                ? 'bg-emerald-900/80 text-emerald-100'
                                : b.id === 'smooth'
                                  ? 'bg-violet-900/80 text-violet-100'
                                  : 'bg-[#1a293a] text-white'
                        : 'text-[#8b9bb0] hover:text-white'
                    }`}
                  >
                    {b.label}
                  </button>
                ))}
              </div>
              {sculptCount > 0 && (
                <>
                  <button
                    id="btn-3d-commit-sculpt"
                    type="button"
                    onClick={handleCommitSculptToGrade}
                    className="px-2 py-0.5 rounded-[2px] bg-emerald-950/85 hover:bg-emerald-900 border border-emerald-400 text-emerald-100 font-semibold transition-colors"
                    title="Commit painted bunds/basins into Proposed Design Grade, Cut/Fill m³, DXF TIN & LandXML"
                  >
                    Commit to Grade ({sculptCount})
                  </button>
                  <button
                    type="button"
                    onClick={handleResetSculpt}
                    className="px-1.5 py-0.5 rounded-[2px] bg-[#1a2433] border border-[#2d3e52] text-amber-300 hover:text-white"
                  >
                    Clear Sculpt
                  </button>
                </>
              )}
              {floodProof && (
                <span
                  id="badge-3d-flood-proof"
                  className="px-2 py-0.5 rounded-[2px] bg-[#0a1c26] border border-cyan-500/55 font-mono-num text-[9.5px] text-cyan-200"
                  title="Before vs After 1% AEP Pad Flood Mitigation Proof (Natural DTM vs Proposed Grade + Bunds)"
                >
                  Flood Proof: {floodProof.naturalPadMaxDepthM.toFixed(2)}m →{' '}
                  <strong className="text-emerald-300">
                    {floodProof.proposedPadMaxDepthM.toFixed(2)}m
                  </strong>{' '}
                  ({floodProof.proposedArrClass})
                </span>
              )}
              <button
                type="button"
                onClick={() => setStormHazardColors((v) => !v)}
                className={`px-1.5 py-0.5 rounded-[2px] border font-medium ${
                  stormHazardColors
                    ? 'bg-orange-950/60 border-orange-500/70 text-orange-200'
                    : 'bg-[#131d28] border-[#253344] text-[#8b9bb0]'
                }`}
              >
                ARR H1–H6
              </button>
              <button
                id="btn-storm-playpause"
                type="button"
                onClick={() => setStormRunning((v) => !v)}
                className="h-[22px] px-2 rounded-[2px] bg-[#12334d] hover:bg-[#194669] border border-[#38bdf8]/70 text-[#e0f2fe] flex items-center gap-1 font-medium"
              >
                {stormRunning ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                {stormRunning ? 'Pause' : 'Run'}
              </button>
              <button
                type="button"
                onClick={handleResetStorm}
                className="h-[22px] px-1.5 rounded-[2px] bg-[#16202c] hover:bg-[#1e2c3d] border border-[#2a384a] text-[#cbd5e1]"
                title="Reset storm water depth"
              >
                <RotateCcw className="w-3 h-3" />
              </button>
            </div>
          </div>
        )}

        {/* Context-Sensitive Physics Sub-Bar: Solar Shadows */}
        {physicsMode === 'solar' && (
          <div
            id="bar-physics-solar"
            className="px-3 py-1.5 bg-[#1b160d] border-b border-amber-900/60 flex flex-wrap items-center justify-between gap-2 text-[10.5px] shrink-0"
          >
            <div className="flex items-center gap-1.5">
              <span className="text-amber-300/90 font-medium">Date:</span>
              {(
                [
                  { id: 'winter', label: '21 Jun (Winter)' },
                  { id: 'equinox', label: '22 Sep (Equinox)' },
                  { id: 'summer', label: '21 Dec (Summer)' },
                ] as { id: SolarSeason; label: string }[]
              ).map((s) => (
                <button
                  key={s.id}
                  id={`btn-solar-${s.id}`}
                  type="button"
                  onClick={() => setSolarSeason(s.id)}
                  className={`px-2 py-0.5 rounded-[2px] border font-medium ${
                    solarSeason === s.id
                      ? 'bg-amber-900/70 border-amber-400 text-amber-100'
                      : 'bg-[#1a1812] border-[#332c20] text-[#b5a992] hover:text-white'
                  }`}
                >
                  {s.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2">
              <span className="text-[#b5a992] whitespace-nowrap">Solar Time:</span>
              {[9, 12, 15].map((h) => (
                <button
                  key={h}
                  id={`btn-solar-hour-${h}`}
                  type="button"
                  onClick={() => setSolarHour(h)}
                  className={`px-2 py-0.5 rounded-[2px] border font-mono-num whitespace-nowrap ${
                    Math.abs(solarHour - h) < 0.1
                      ? 'bg-amber-900/70 border-amber-400 text-amber-100'
                      : 'bg-[#1a1812] border-[#332c20] text-[#b5a992] hover:text-white'
                  }`}
                >
                  {h === 12 ? '12 PM' : h < 12 ? `${h} AM` : `${h - 12} PM`}
                </button>
              ))}
              <input
                id="slider-solar-hour"
                type="range"
                min={7.0}
                max={17.0}
                step={0.25}
                value={solarHour}
                onChange={(e) => setSolarHour(Number(e.target.value))}
                className="gis-slider w-[100px]"
              />
              <span className="font-mono-num text-amber-200 whitespace-nowrap w-[60px]">
                {formatSolarTime(solarHour)}
              </span>
            </div>

            <label className="inline-flex items-center gap-1.5 text-[#cbd5e1] cursor-pointer">
              <input
                type="checkbox"
                checked={solarIncludeCanopy}
                onChange={(e) => setSolarIncludeCanopy(e.target.checked)}
                className="accent-amber-400"
              />
              Canopy Shadows
            </label>
          </div>
        )}

        {/* Context-Sensitive Physics Sub-Bar: Viewshed */}
        {physicsMode === 'viewshed' && (
          <div
            id="bar-physics-viewshed"
            className="px-3 py-1.5 bg-[#0c1d18] border-b border-emerald-900/60 flex flex-wrap items-center justify-between gap-2 text-[10.5px] shrink-0"
          >
            <div className="flex items-center gap-1.5">
              <span className="text-emerald-300 font-medium">Observer Eye Height:</span>
              {[
                { h: 1.8, label: '1.8m (Ground)' },
                { h: 4.8, label: '4.8m (2nd Storey)' },
                { h: 8.5, label: '8.5m (3rd Storey)' },
              ].map((opt) => (
                <button
                  key={opt.h}
                  type="button"
                  onClick={() => setObserverEyeHeightM(opt.h)}
                  className={`px-2 py-0.5 rounded-[2px] border font-medium ${
                    observerEyeHeightM === opt.h
                      ? 'bg-emerald-900/75 border-emerald-400 text-emerald-100'
                      : 'bg-[#101f1b] border-[#213d34] text-[#94b8ac] hover:text-white'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <span className="text-[#94b8ac]">
              Click anywhere on the 3D terrain to reposition the cyan observer beacon.
            </span>
          </div>
        )}

        {/* 3D WebGL Canvas Stage */}
        <div ref={canvasWrapRef} className="flex-1 relative bg-[#080c13] min-h-0">
          <Canvas
            frameloop={needsContinuousLoop ? 'always' : 'demand'}
            dpr={[1, 2]}
            camera={{ position: [8.8, 7.6, 8.8], fov: 40, near: 0.1, far: 150 }}
            gl={{ antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: true }}
          >
            <TerrainStudioScene
              grid={demGrid}
              layout={siteLayout}
              proposedGrid={proposedGrid}
              suitabilityGrid={suitabilityGrid}
              awarenessCallouts={siteAwareness?.callouts ?? []}
              showAwarenessPins={showAwarenessPins}
              satelliteCanvas={satelliteCanvas}
              textureMode={textureMode}
              exaggeration={exaggeration}
              morph={morph}
              wipeActive={wipeActive}
              wipePos={wipePos}
              flythroughActive={flythroughActive}
              flythroughStartMs={flythroughStartMs}
              overlayBlend={overlayBlend}
              hillshadeParams={hillshadeParams}
              contourInterval={contourInterval}
              showContours={showContours}
              showWireframe={showWireframe}
              showDesignPlane={showDesignPlane}
              showCanopy3D={showCanopy3D}
              showWaterFlow={showWaterFlow}
              maxCutFillM={maxCutFillM}
              studioTool={studioTool}
              sliceAngleDeg={sliceAngleDeg}
              sliceOffset={sliceOffset}
              measurePoints={measurePoints}
              retainingSegments={retainingSummary?.segments ?? []}
              showRetainingWalls3D={showRetainingWalls3D}
              designPads={designPads}
              selectedPadId={selectedPadId}
              subsurfaceStrata={subsurfaceStrata}
              geotechBoreholes={geotechConfig.boreholes}
              showRockStrata3D={showRockStrata3D && geotechConfig.enabled}
              externalCatchment={externalCatchment}
              showContextCollar3D={showContextCollar3D}
              onProbeChange={setProbe}
              onMeasureClick={(pt) => setMeasurePoints((prev) => [...prev.slice(-7), pt])}
              onPadPlaceClick={(u, v) => addDesignPadAtUv(u, v)}
              onSelectPad={(id) => {
                if (physicsMode !== 'none' || (studioTool !== 'orbit' && studioTool !== 'pad')) return;
                setSelectedPadId(id);
                setStudioTool('pad');
              }}
              onUpdatePad={updateDesignPad}
              cameraPresetReq={cameraPresetReq}
              onCompassDeg={setCompassDeg}
              physicsMode={physicsMode}
              stormSim={stormSim}
              stormRunning={stormRunning}
              stormRaining={stormRaining}
              stormRainMmHr={stormRainMmHr}
              stormSurface={stormSurface}
              stormHazardColors={stormHazardColors}
              stormBrush={stormBrush}
              onStormTelemetry={setStormTelemetry}
              onSculptStroke={handleSculptStroke}
              solarSunDir={physicsMode === 'solar' ? solarPos.sunDir : null}
              solarIncludeCanopy={solarIncludeCanopy}
              observerUv={observerUv}
              observerEyeHeightM={observerEyeHeightM}
              onObserverPick={setObserverUv}
            />
          </Canvas>

          {/* Live Recording Pill while Cinematic 3D Flythrough (.WebM) is capturing */}
          {flythroughActive && (
            <div
              id="hud-3d-flythrough-rec"
              className="absolute top-3 left-3 px-2.5 py-1 rounded-[4px] bg-red-950/90 border border-red-400/80 text-[10.5px] font-mono-num text-red-100 flex items-center gap-2 pointer-events-none shadow-lg"
            >
              <span className="w-2 h-2 rounded-full bg-red-400 animate-ping" />
              <span>REC {flythroughElapsedSec.toFixed(1)}s / 5.5s · Cinematic Orbit + Morph</span>
            </div>
          )}

          {/* Live Rotating 3D North Compass Rose (Top-Right) */}
          <div
            className="absolute top-3 right-3 w-11 h-11 rounded-full bg-[#0b1018]/85 border border-[#2a3b4e] flex items-center justify-center pointer-events-none select-none shadow-md"
            title="Live 3D North Orientation"
          >
            <div
              className="flex flex-col items-center justify-center"
              style={{ transform: `rotate(${compassDeg.toFixed(1)}deg)` }}
            >
              <span className="text-[8.5px] font-bold text-[#38bdf8] leading-none">N</span>
              <Compass className="w-4 h-4 text-[#94a3b8] -mt-0.5" />
            </div>
          </div>

          {/* Floating Live 3D Laser Elevation Probe HUD (Bottom-Left) */}
          <div
            id="hud-3d-laser-probe"
            className="absolute bottom-3 left-3 gis-panel rounded-[4px] px-2.5 py-1.5 text-[10px] font-mono-num text-[#cbd5e1] pointer-events-none max-w-[340px]"
          >
            {probe ? (
              <div className="space-y-0.5">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[#38bdf8] font-semibold">
                    RL {probe.dtmM.toFixed(2)}m
                  </span>
                  <span className="text-amber-300">
                    Prop {probe.proposedM.toFixed(2)}m
                  </span>
                  <span
                    className={
                      probe.cutFillM > 0.1
                        ? 'text-red-300 font-semibold'
                        : probe.cutFillM < -0.1
                          ? 'text-sky-300 font-semibold'
                          : 'text-[#94a3b8]'
                    }
                  >
                    {probe.cutFillM >= 0 ? `Cut +${probe.cutFillM.toFixed(2)}m` : `Fill ${probe.cutFillM.toFixed(2)}m`}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-3 text-[9px] text-[#8b9bb0]">
                  <span>Slope {probe.slopePct.toFixed(1)}% · {probe.aspectLabel}</span>
                  <span>E {Math.round(probe.easting)} N {Math.round(probe.northing)}</span>
                </div>
              </div>
            ) : (
              <div className="text-[#94a3b8] text-[9.5px]">
                Hover terrain for live MGA2020 laser probe · Drag to orbit · Scroll to zoom
              </div>
            )}
          </div>

          {/* Floating Earthworks / Storm / Solar Telemetry HUD (Bottom-Right) */}
          {physicsMode === 'storm' && stormTelemetry ? (
            <div
              id="hud-storm-telemetry"
              className="absolute bottom-3 right-3 gis-panel rounded-[4px] px-2.5 py-1.5 text-[10.5px] font-mono-num text-[#e2e8f0] pointer-events-none flex flex-col gap-1 min-w-[215px]"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[#8b9bb0] text-[9.5px] uppercase tracking-wider">
                  Storm T+{stormTelemetry.simTimeMin.toFixed(0)}m
                </span>
                <span className={`px-1.5 py-0.5 rounded-[2px] border text-[9.5px] font-bold ${arrBadgeTone(stormTelemetry.arrClass)}`}>
                  {stormTelemetry.arrClass} · {stormTelemetry.arrLabel}
                </span>
              </div>
              <div className="flex items-center justify-between gap-3 text-[10.5px]">
                <span className="text-[#94a3b8]">Peak Depth</span>
                <span className="text-cyan-300 font-semibold">{stormTelemetry.maxDepthM.toFixed(2)} m</span>
              </div>
              <div className="flex items-center justify-between gap-3 text-[10.5px]">
                <span className="text-[#94a3b8]">Ponded Vol</span>
                <span className="text-[#e2e8f0] font-semibold">
                  {Math.round(stormTelemetry.storedVolumeM3).toLocaleString('en-AU')} m³
                </span>
              </div>
            </div>
          ) : physicsMode === 'solar' ? (
            <div className="absolute bottom-3 right-3 gis-panel rounded-[4px] px-2.5 py-1.5 text-[10px] font-mono-num text-amber-200 pointer-events-none">
              {solarPos.seasonLabel} · {formatSolarTime(solarHour)} · Alt {solarPos.altitudeDeg.toFixed(1)}° · Az {solarPos.azimuthDeg.toFixed(0)}°
            </div>
          ) : cutFillStats ? (
            <div className="hidden sm:flex absolute bottom-3 right-3 gis-panel rounded-[4px] px-2.5 py-1.5 text-[10px] font-mono-num items-center gap-3 pointer-events-none">
              <span className="text-red-300">
                Cut {Math.round(cutFillStats.totalCutM3).toLocaleString('en-AU')} m³
              </span>
              <span className="text-sky-300">
                Fill {Math.round(cutFillStats.totalFillM3).toLocaleString('en-AU')} m³
              </span>
              <span className="text-[#e2e8f0]">
                Net {cutFillStats.netSpoilM3 >= 0 ? '+' : ''}
                {Math.round(cutFillStats.netSpoilM3).toLocaleString('en-AU')} m³
              </span>
            </div>
          ) : null}
        </div>

        {/* Synchronized Live 2D Geological Cut/Fill Cross-Section Profile (when Section Slice active) */}
        {studioTool === 'slice' && physicsMode === 'none' && (
          <SliceProfileHud samples={sliceSamples} angleDeg={sliceAngleDeg} />
        )}
      </div>
    </div>
  );
}
