import {
  MercatorCoordinate,
  type CustomLayerInterface,
  type CustomRenderMethodInput,
  type Map as MapLibreMap,
} from 'maplibre-gl';
import * as THREE from 'three';
import { metricToWgs84 } from './crs';
import type { DemGridData } from '../types/terrain';

export interface MapThreeLayerState {
  grid: DemGridData | null;
  proposedGrid: Float32Array | null;
  exaggeration: number;
  showDesignPlane: boolean;
  showFlowParticles: boolean;
  paused?: boolean;
}

interface ParticleSim {
  count: number;
  px: Float32Array;
  py: Float32Array;
  age: Float32Array;
  maxAge: Float32Array;
  positions: Float32Array;
  geom: THREE.BufferGeometry;
  points: THREE.Points;
  gradX: Float32Array;
  gradY: Float32Array;
  siteCells: Int32Array;
  originMercX: number;
  originMercY: number;
  meterScale: number;
  gridCornersMerc: [[number, number], [number, number], [number, number], [number, number]];
}

/**
 * MapLibre CustomLayerInterface embedding a real Three.js WebGL scene inside the live pitched 3D map:
 * - Translucent amber Proposed Design Surface built directly from `proposedGrid` + `siteMask`
 *   so Best-Fit, Max Grade, Flat Pad, and Auto-Terrace stepped benches all match 100% in unison.
 * - Optional animated 3D overland water-flow particles advecting downhill along DEM gradients.
 */
export class MapThreeOverlayLayer implements CustomLayerInterface {
  public readonly id = 'cutsheet-three-3d';
  public readonly type = 'custom' as const;
  public readonly renderingMode = '3d' as const;

  private map: MapLibreMap | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
  private camera = new THREE.Camera();
  private scene = new THREE.Scene();

  private originMercX = 0;
  private originMercY = 0;
  private meterScale = 1;
  private lastTickMs = 0;

  private designGroup: THREE.Group | null = null;
  private particleSim: ParticleSim | null = null;
  private state: MapThreeLayerState = {
    grid: null,
    proposedGrid: null,
    exaggeration: 2.2,
    showDesignPlane: true,
    showFlowParticles: false,
    paused: false,
  };

  onAdd(map: MapLibreMap, gl: WebGLRenderingContext | WebGL2RenderingContext): void {
    this.map = map;
    this.renderer = new THREE.WebGLRenderer({
      canvas: map.getCanvas(),
      context: gl,
      antialias: true,
    });
    this.renderer.autoClear = false;
    this.rebuildSceneObjects();
  }

  onRemove(): void {
    this.disposeSceneObjects();
    this.renderer?.dispose();
    this.renderer = null;
    this.map = null;
  }

  public updateState(next: MapThreeLayerState): void {
    const gridChanged = next.grid !== this.state.grid;
    const propChanged = next.proposedGrid !== this.state.proposedGrid;
    const exagChanged = next.exaggeration !== this.state.exaggeration;
    const togglesChanged =
      next.showDesignPlane !== this.state.showDesignPlane ||
      next.showFlowParticles !== this.state.showFlowParticles ||
      next.paused !== this.state.paused;

    this.state = { ...next };

    if (gridChanged || propChanged || exagChanged) {
      this.rebuildSceneObjects();
    } else if (togglesChanged) {
      if (this.designGroup) this.designGroup.visible = this.state.showDesignPlane;
      if (this.particleSim) this.particleSim.points.visible = this.state.showFlowParticles;
    }

    this.map?.triggerRepaint();
  }

  private disposeSceneObjects(): void {
    if (this.designGroup) {
      this.designGroup.traverse((obj) => {
        if (
          obj instanceof THREE.Mesh ||
          obj instanceof THREE.Line ||
          obj instanceof THREE.LineSegments
        ) {
          obj.geometry.dispose();
          if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
          else obj.material.dispose();
        }
      });
      this.scene.remove(this.designGroup);
      this.designGroup = null;
    }
    if (this.particleSim) {
      this.particleSim.geom.dispose();
      (this.particleSim.points.material as THREE.Material).dispose();
      this.scene.remove(this.particleSim.points);
      this.particleSim = null;
    }
  }

  private rebuildSceneObjects(): void {
    this.disposeSceneObjects();
    const { grid, proposedGrid, exaggeration, showDesignPlane, showFlowParticles } = this.state;
    if (!grid) return;

    const [tl, tr, br, bl] = grid.wgs84Corners;
    const centerLng = (tl[0] + tr[0] + br[0] + bl[0]) * 0.25;
    const centerLat = (tl[1] + tr[1] + br[1] + bl[1]) * 0.25;
    const originMerc = MercatorCoordinate.fromLngLat([centerLng, centerLat], 0);
    this.originMercX = originMerc.x;
    this.originMercY = originMerc.y;
    this.meterScale = originMerc.meterInMercatorCoordinateUnits();
    const invScale = 1 / this.meterScale;

    const baseElev = Number.isFinite(grid.minDtm) ? grid.minDtm : 0;

    const cornersMerc: [[number, number], [number, number], [number, number], [number, number]] = [
      (() => {
        const m = MercatorCoordinate.fromLngLat(tl, 0);
        return [m.x, m.y];
      })(),
      (() => {
        const m = MercatorCoordinate.fromLngLat(tr, 0);
        return [m.x, m.y];
      })(),
      (() => {
        const m = MercatorCoordinate.fromLngLat(br, 0);
        return [m.x, m.y];
      })(),
      (() => {
        const m = MercatorCoordinate.fromLngLat(bl, 0);
        return [m.x, m.y];
      })(),
    ];

    const [mTL, mTR, mBR, mBL] = cornersMerc;
    const gridCellToLocalXY = (colF: number, rowF: number): [number, number] => {
      const u = colF / Math.max(1, grid.width - 1);
      const v = rowF / Math.max(1, grid.height - 1);
      const topX = mTL[0] + (mTR[0] - mTL[0]) * u;
      const topY = mTL[1] + (mTR[1] - mTL[1]) * u;
      const botX = mBL[0] + (mBR[0] - mBL[0]) * u;
      const botY = mBL[1] + (mBR[1] - mBL[1]) * u;
      return [
        (topX + (botX - topX) * v - this.originMercX) * invScale,
        (topY + (botY - topY) * v - this.originMercY) * invScale,
      ];
    };

    // 1. Build Proposed Design Surface directly from `proposedGrid` + `siteMask`
    //    Matches Best-Fit, Max Grade, Flat Pad, AND Auto-Terrace stepped benches identically!
    if (proposedGrid) {
      const group = new THREE.Group();
      const step = Math.max(1, Math.ceil(Math.max(grid.width, grid.height) / 96));
      const meshPositions: number[] = [];
      const edgePositions: number[] = [];

      const getPropZ = (r: number, c: number): number => {
        const v = proposedGrid[r * grid.width + c];
        return Number.isFinite(v) ? Math.max(0, v - baseElev) * exaggeration : 0;
      };

      let totalMasked = 0;
      for (let i = 0; i < grid.siteMask.length; i++) {
        if (grid.siteMask[i] === 1) totalMasked++;
      }
      const minQuadInside = totalMasked <= 6 ? 1 : 2;

      for (let r = 0; r < grid.height - step; r += step) {
        for (let c = 0; c < grid.width - step; c += step) {
          const i00 = r * grid.width + c;
          const i10 = r * grid.width + (c + step);
          const i01 = (r + step) * grid.width + c;
          const i11 = (r + step) * grid.width + (c + step);

          const insideCount =
            (grid.siteMask[i00] === 1 ? 1 : 0) +
            (grid.siteMask[i10] === 1 ? 1 : 0) +
            (grid.siteMask[i01] === 1 ? 1 : 0) +
            (grid.siteMask[i11] === 1 ? 1 : 0);
          if (insideCount < minQuadInside) continue;

          const [x00, y00] = gridCellToLocalXY(c, r);
          const [x10, y10] = gridCellToLocalXY(c + step, r);
          const [x01, y01] = gridCellToLocalXY(c, r + step);
          const [x11, y11] = gridCellToLocalXY(c + step, r + step);

          const z00 = getPropZ(r, c);
          const z10 = getPropZ(r, c + step);
          const z01 = getPropZ(r + step, c);
          const z11 = getPropZ(r + step, c + step);

          meshPositions.push(x00, y00, z00, x10, y10, z10, x11, y11, z11);
          meshPositions.push(x00, y00, z00, x11, y11, z11, x01, y01, z01);

          // Highlight subtle terrace step risers & grid lines
          if (Math.abs(z10 - z00) > 0.45 * exaggeration) {
            edgePositions.push(x00, y00, z00, x10, y10, z10);
          }
          if (Math.abs(z01 - z00) > 0.45 * exaggeration) {
            edgePositions.push(x00, y00, z00, x01, y01, z01);
          }
        }
      }

      if (meshPositions.length > 0) {
        const surfGeom = new THREE.BufferGeometry();
        surfGeom.setAttribute('position', new THREE.Float32BufferAttribute(meshPositions, 3));
        surfGeom.computeVertexNormals();
        const surfMat = new THREE.MeshBasicMaterial({
          color: '#f59e0b',
          transparent: true,
          opacity: 0.28,
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        group.add(new THREE.Mesh(surfGeom, surfMat));
      }

      if (edgePositions.length > 0) {
        const stepGeom = new THREE.BufferGeometry();
        stepGeom.setAttribute('position', new THREE.Float32BufferAttribute(edgePositions, 3));
        const stepMat = new THREE.LineBasicMaterial({
          color: '#fde68a',
          transparent: true,
          opacity: 0.55,
        });
        group.add(new THREE.LineSegments(stepGeom, stepMat));
      }

      // Perimeter outline of site polygon draped onto exact proposedGrid elevations + vertical corner stakes
      if (grid.siteRingMetric.length >= 3) {
        const borderPts: number[] = [];
        const stakePts: number[] = [];
        const firstPt: [number, number, number] | null = (() => {
          const [ex, ny] = grid.siteRingMetric[0];
          const [lng, lat] = metricToWgs84(ex, ny, grid.epsg);
          const mc = MercatorCoordinate.fromLngLat([lng, lat], 0);
          const gc = Math.max(0, Math.min(grid.width - 1, Math.round((ex - grid.originX) / grid.cellSizeX - 0.5)));
          const gr = Math.max(0, Math.min(grid.height - 1, Math.round((grid.originY - ny) / grid.cellSizeY - 0.5)));
          return [
            (mc.x - this.originMercX) * invScale,
            (mc.y - this.originMercY) * invScale,
            getPropZ(gr, gc),
          ];
        })();

        for (const [ex, ny] of grid.siteRingMetric) {
          const [lng, lat] = metricToWgs84(ex, ny, grid.epsg);
          const mc = MercatorCoordinate.fromLngLat([lng, lat], 0);
          const lx = (mc.x - this.originMercX) * invScale;
          const ly = (mc.y - this.originMercY) * invScale;
          const gc = Math.max(0, Math.min(grid.width - 1, Math.round((ex - grid.originX) / grid.cellSizeX - 0.5)));
          const gr = Math.max(0, Math.min(grid.height - 1, Math.round((grid.originY - ny) / grid.cellSizeY - 0.5)));
          const pz = getPropZ(gr, gc);
          const gzRaw = grid.dtm[gr * grid.width + gc];
          const gz = (Number.isFinite(gzRaw) ? Math.max(0, gzRaw - baseElev) : 0) * exaggeration;

          borderPts.push(lx, ly, pz);
          stakePts.push(lx, ly, gz, lx, ly, pz);
        }
        if (firstPt) borderPts.push(...firstPt);

        const borderGeom = new THREE.BufferGeometry();
        borderGeom.setAttribute('position', new THREE.Float32BufferAttribute(borderPts, 3));
        group.add(
          new THREE.Line(
            borderGeom,
            new THREE.LineBasicMaterial({ color: '#fbbf24', transparent: true, opacity: 0.92 }),
          ),
        );

        const stakeGeom = new THREE.BufferGeometry();
        stakeGeom.setAttribute('position', new THREE.Float32BufferAttribute(stakePts, 3));
        group.add(
          new THREE.LineSegments(
            stakeGeom,
            new THREE.LineBasicMaterial({ color: '#fde68a', transparent: true, opacity: 0.65 }),
          ),
        );
      }

      group.visible = showDesignPlane;
      this.designGroup = group;
      this.scene.add(group);
    }

    // 2. Optional Animated 3D Overland Runoff Particles (strictly inside selected siteMask === 1)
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
    const count = siteCells.length > 0 ? Math.min(550, Math.max(80, siteCells.length * 4)) : 0;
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
      maxAge[i] = 2.0 + Math.random() * 3.5;
      age[i] = Math.random() * maxAge[i];
    }

    const pGeom = new THREE.BufferGeometry();
    pGeom.setAttribute('position', new THREE.BufferAttribute(positions, 3));

    const pMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        void main() {
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = 3.6;
        }
      `,
      fragmentShader: /* glsl */ `
        void main() {
          vec2 c = gl_PointCoord - 0.5;
          float d = length(c);
          if (d > 0.5) discard;
          float alpha = smoothstep(0.5, 0.08, d) * 0.82;
          gl_FragColor = vec4(0.22, 0.92, 1.0, alpha);
        }
      `,
    });

    const points = new THREE.Points(pGeom, pMat);
    points.frustumCulled = false;
    points.visible = showFlowParticles && count > 0;
    this.scene.add(points);

    this.particleSim = {
      count,
      px,
      py,
      age,
      maxAge,
      positions,
      geom: pGeom,
      points,
      gradX,
      gradY,
      siteCells,
      originMercX: this.originMercX,
      originMercY: this.originMercY,
      meterScale: this.meterScale,
      gridCornersMerc: cornersMerc,
    };

    this.stepParticles(0.016);
  }

  private stepParticles(dt: number): void {
    const sim = this.particleSim;
    const grid = this.state.grid;
    if (!sim || !grid || sim.count === 0 || sim.siteCells.length === 0) return;

    const { width, height, dtm, siteMask, minDtm } = grid;
    const base = Number.isFinite(minDtm) ? minDtm : 0;
    const exag = this.state.exaggeration;
    const [mTL, mTR, mBR, mBL] = sim.gridCornersMerc;
    const invScale = 1 / sim.meterScale;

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
        mag < 0.002 ||
        cx < 1 ||
        cy < 1 ||
        cx > width - 2 ||
        cy > height - 2
      ) {
        [cx, cy] = respawn(i);
      } else {
        const speed = Math.min(6.5, 1.2 + mag * 38.0);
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

      const u = cx / Math.max(1, width - 1);
      const v = cy / Math.max(1, height - 1);
      const topX = mTL[0] + (mTR[0] - mTL[0]) * u;
      const topY = mTL[1] + (mTR[1] - mTL[1]) * u;
      const botX = mBL[0] + (mBR[0] - mBL[0]) * u;
      const botY = mBL[1] + (mBR[1] - mBL[1]) * u;
      const mx = topX + (botX - topX) * v;
      const my = topY + (botY - topY) * v;

      const sx = Math.max(0, Math.min(width - 1, Math.round(cx)));
      const sy = Math.max(0, Math.min(height - 1, Math.round(cy)));
      const zVal = dtm[sy * width + sx];
      const relZ = (Number.isFinite(zVal) ? Math.max(0, zVal - base) : 0) * exag + 1.4;

      const o = i * 3;
      sim.positions[o] = (mx - sim.originMercX) * invScale;
      sim.positions[o + 1] = (my - sim.originMercY) * invScale;
      sim.positions[o + 2] = relZ;
    }

    (sim.geom.attributes.position as THREE.BufferAttribute).needsUpdate = true;
  }

  render(_gl: WebGLRenderingContext | WebGL2RenderingContext, options: CustomRenderMethodInput): void {
    if (!this.renderer || !this.state.grid) return;

    const now = performance.now();
    const dt = this.lastTickMs > 0 ? Math.min(0.05, (now - this.lastTickMs) / 1000) : 0.016;
    this.lastTickMs = now;

    if (this.state.showFlowParticles && !this.state.paused && this.particleSim) {
      this.stepParticles(dt);
    }

    const modelMat = new THREE.Matrix4()
      .makeTranslation(this.originMercX, this.originMercY, 0)
      .scale(new THREE.Vector3(this.meterScale, this.meterScale, this.meterScale));

    const mvp = new THREE.Matrix4().fromArray(
      Array.from(
        (options as unknown as { defaultProjectionData?: { mainMatrix?: ArrayLike<number> } })
          .defaultProjectionData?.mainMatrix ?? options.modelViewProjectionMatrix,
      ),
    );

    this.camera.projectionMatrix = mvp.multiply(modelMat);
    this.renderer.resetState();
    this.renderer.render(this.scene, this.camera);

    if (this.state.showFlowParticles && !this.state.paused && this.particleSim) {
      this.map?.triggerRepaint();
    }
  }
}
