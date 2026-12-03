import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { STLExporter } from 'three/examples/jsm/exporters/STLExporter.js';
import { computeSlopeGrid, renderLensRgba } from './terrainMath';
import type { DemGridData, HillshadeParams, LensMode } from '../types/terrain';

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * Builds a clean, real-world-metric (1 unit = 1 metre) solid terrain block mesh
 * with top surface, watertight perimeter cutaway skirts, baseplate, and optional proposed grading plane
 * suitable for GLB (Blender / SketchUp / Cesium) and STL (3D printing / CAD) export.
 */
function buildExportableTerrainGroup(options: {
  grid: DemGridData;
  slopePct: Float32Array;
  cutFillGrid: Float32Array | null;
  proposedGrid: Float32Array | null;
  exaggeration: number;
  hillshadeParams: HillshadeParams;
  satelliteCanvas: HTMLCanvasElement | null;
  includeDesignPlane: boolean;
  lensMode: LensMode;
}): { group: THREE.Group; dispose: () => void } {
  const {
    grid,
    slopePct,
    cutFillGrid,
    proposedGrid,
    exaggeration,
    hillshadeParams,
    satelliteCanvas,
    includeDesignPlane,
    lensMode,
  } = options;

  // Crop tightly to the selected site polygon bounding window (excluding outer calculation buffer)
  let srcCMin = 0;
  let srcCMax = grid.width - 1;
  let srcRMin = 0;
  let srcRMax = grid.height - 1;
  if (grid.siteRingMetric.length >= 3) {
    let minE = Infinity;
    let maxE = -Infinity;
    let minN = Infinity;
    let maxN = -Infinity;
    for (const [ex, ny] of grid.siteRingMetric) {
      if (ex < minE) minE = ex;
      if (ex > maxE) maxE = ex;
      if (ny < minN) minN = ny;
      if (ny > maxN) maxN = ny;
    }
    srcCMin = Math.max(0, Math.floor((minE - grid.originX) / grid.cellSizeX));
    srcCMax = Math.min(grid.width - 1, Math.ceil((maxE - grid.originX) / grid.cellSizeX));
    srcRMin = Math.max(0, Math.floor((grid.originY - maxN) / grid.cellSizeY));
    srcRMax = Math.min(grid.height - 1, Math.ceil((grid.originY - minN) / grid.cellSizeY));
    if (srcCMax <= srcCMin) {
      srcCMin = 0;
      srcCMax = grid.width - 1;
    }
    if (srcRMax <= srcRMin) {
      srcRMin = 0;
      srcRMax = grid.height - 1;
    }
  }

  const subW = srcCMax - srcCMin + 1;
  const subH = srcRMax - srcRMin + 1;
  const maxSeg = 160;
  const stepX = Math.max(1, Math.ceil(subW / maxSeg));
  const stepY = Math.max(1, Math.ceil(subH / maxSeg));
  const cols = Math.max(2, Math.floor((subW - 1) / stepX) + 1);
  const rows = Math.max(2, Math.floor((subH - 1) / stepY) + 1);

  const worldW = (subW - 1) * grid.cellSizeX;
  const worldH = (subH - 1) * grid.cellSizeY;
  const baseElev = Number.isFinite(grid.minDtm) ? grid.minDtm : 0;
  const relief = Math.max(1, grid.maxDtm - baseElev);
  const baseDepth = Math.max(8, relief * exaggeration * 0.25);

  const topGeom = new THREE.PlaneGeometry(worldW, worldH, cols - 1, rows - 1);
  topGeom.rotateX(-Math.PI / 2);

  const pos = topGeom.attributes.position as THREE.BufferAttribute;
  const heights = new Float32Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    const srcR = Math.min(srcRMax, srcRMin + r * stepY);
    for (let c = 0; c < cols; c++) {
      const srcC = Math.min(srcCMax, srcCMin + c * stepX);
      const vIdx = r * cols + c;
      const gIdx = srcR * grid.width + srcC;
      const z = grid.dtm[gIdx];
      const y = Number.isFinite(z) ? Math.max(0, z - baseElev) * exaggeration : 0;
      heights[vIdx] = y;
      pos.setY(vIdx, y);
    }
  }
  pos.needsUpdate = true;
  topGeom.computeVertexNormals();

  // Build draped texture cropped to the exact selected site window
  const fullW = satelliteCanvas ? satelliteCanvas.width : grid.width;
  const fullH = satelliteCanvas ? satelliteCanvas.height : grid.height;
  const cropX = (srcCMin / Math.max(1, grid.width - 1)) * fullW;
  const cropY = (srcRMin / Math.max(1, grid.height - 1)) * fullH;
  const cropW = Math.max(1, ((srcCMax - srcCMin) / Math.max(1, grid.width - 1)) * fullW);
  const cropH = Math.max(1, ((srcRMax - srcRMin) / Math.max(1, grid.height - 1)) * fullH);

  const texCanvas = document.createElement('canvas');
  texCanvas.width = Math.max(64, Math.min(1024, Math.round(cropW)));
  texCanvas.height = Math.max(64, Math.min(1024, Math.round(cropH)));
  const ctx = texCanvas.getContext('2d');
  if (ctx) {
    if (satelliteCanvas) {
      ctx.drawImage(
        satelliteCanvas,
        cropX,
        cropY,
        cropW,
        cropH,
        0,
        0,
        texCanvas.width,
        texCanvas.height,
      );
    }
    const { dzdx, dzdy } = computeSlopeGrid(
      grid.dtm,
      grid.width,
      grid.height,
      grid.cellSizeX,
      grid.cellSizeY,
    );
    const rgba = renderLensRgba({
      mode: lensMode,
      width: grid.width,
      height: grid.height,
      dtm: grid.dtm,
      ndsm: grid.ndsm,
      slopePct,
      dzdx,
      dzdy,
      siteMask: grid.siteMask,
      cutFillGrid,
      hillshadeParams,
      minDtm: grid.minDtm,
      maxDtm: grid.maxDtm,
      maskOutsideSite: true,
    });
    const overlayCanvas = document.createElement('canvas');
    overlayCanvas.width = grid.width;
    overlayCanvas.height = grid.height;
    const oCtx = overlayCanvas.getContext('2d');
    if (oCtx) {
      oCtx.putImageData(new ImageData(new Uint8ClampedArray(rgba), grid.width, grid.height), 0, 0);
      ctx.globalAlpha = satelliteCanvas ? 0.55 : 1.0;
      ctx.drawImage(
        overlayCanvas,
        srcCMin,
        srcRMin,
        subW,
        subH,
        0,
        0,
        texCanvas.width,
        texCanvas.height,
      );
      ctx.globalAlpha = 1.0;
    }
  }

  const texture = new THREE.CanvasTexture(texCanvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;

  const topMat = new THREE.MeshStandardMaterial({
    map: texture,
    roughness: 0.88,
    metalness: 0.04,
  });

  const group = new THREE.Group();
  group.name = 'CutSheet_AU_Terrain_Block';

  const topMesh = new THREE.Mesh(topGeom, topMat);
  topMesh.name = 'DTM_Surface';
  group.add(topMesh);

  // Build watertight skirt walls & solid bottom face
  const wallPositions: number[] = [];
  const wallIndices: number[] = [];
  let wVert = 0;

  const pushSide = (getCoords: (i: number) => [number, number, number], count: number) => {
    for (let i = 0; i < count; i++) {
      const [x, y, z] = getCoords(i);
      wallPositions.push(x, y, z);
      wallPositions.push(x, -baseDepth, z);
    }
    for (let i = 0; i < count - 1; i++) {
      const a = wVert + i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      wallIndices.push(a, b, c, b, d, c);
    }
    wVert += count * 2;
  };

  const getTopXYZ = (r: number, c: number): [number, number, number] => {
    const idx = r * cols + c;
    return [pos.getX(idx), heights[idx], pos.getZ(idx)];
  };

  // North, South, West, East cutaway walls
  pushSide((i) => getTopXYZ(0, cols - 1 - i), cols);
  pushSide((i) => getTopXYZ(rows - 1, i), cols);
  pushSide((i) => getTopXYZ(i, 0), rows);
  pushSide((i) => getTopXYZ(rows - 1 - i, cols - 1), rows);

  // Bottom closing plate
  const hw = worldW * 0.5;
  const hh = worldH * 0.5;
  const b0 = wVert;
  wallPositions.push(-hw, -baseDepth, -hh, hw, -baseDepth, -hh, hw, -baseDepth, hh, -hw, -baseDepth, hh);
  wallIndices.push(b0, b0 + 1, b0 + 2, b0, b0 + 2, b0 + 3);

  const skirtGeom = new THREE.BufferGeometry();
  skirtGeom.setAttribute('position', new THREE.Float32BufferAttribute(wallPositions, 3));
  skirtGeom.setIndex(wallIndices);
  skirtGeom.computeVertexNormals();

  const skirtMat = new THREE.MeshStandardMaterial({
    color: '#1e293b',
    roughness: 0.92,
    metalness: 0.05,
    side: THREE.DoubleSide,
  });
  const skirtMesh = new THREE.Mesh(skirtGeom, skirtMat);
  skirtMesh.name = 'Diorama_Base_Skirt';
  group.add(skirtMesh);

  const extraDisposables: { dispose: () => void }[] = [topGeom, topMat, texture, skirtGeom, skirtMat];

  if (includeDesignPlane && proposedGrid) {
    const pGeom = new THREE.PlaneGeometry(worldW, worldH, cols - 1, rows - 1);
    pGeom.rotateX(-Math.PI / 2);
    const pPos = pGeom.attributes.position as THREE.BufferAttribute;
    for (let r = 0; r < rows; r++) {
      const srcR = Math.min(srcRMax, srcRMin + r * stepY);
      for (let c = 0; c < cols; c++) {
        const srcC = Math.min(srcCMax, srcCMin + c * stepX);
        const vIdx = r * cols + c;
        const pz = proposedGrid[srcR * grid.width + srcC];
        const y = Number.isFinite(pz) ? Math.max(0, pz - baseElev) * exaggeration : heights[vIdx];
        pPos.setY(vIdx, y);
      }
    }
    pPos.needsUpdate = true;
    pGeom.computeVertexNormals();
    const pMat = new THREE.MeshStandardMaterial({
      color: '#f59e0b',
      transparent: true,
      opacity: 0.34,
      side: THREE.DoubleSide,
    });
    const pMesh = new THREE.Mesh(pGeom, pMat);
    pMesh.name = 'Proposed_Grading_Plane';
    group.add(pMesh);
    extraDisposables.push(pGeom, pMat);
  }

  return {
    group,
    dispose: () => {
      for (const d of extraDisposables) d.dispose();
    },
  };
}

export async function exportTerrainGlb(options: {
  siteName: string;
  grid: DemGridData;
  slopePct: Float32Array;
  cutFillGrid: Float32Array | null;
  proposedGrid: Float32Array | null;
  exaggeration: number;
  hillshadeParams: HillshadeParams;
  satelliteCanvas: HTMLCanvasElement | null;
  includeDesignPlane: boolean;
  lensMode: LensMode;
}): Promise<void> {
  const { group, dispose } = buildExportableTerrainGroup(options);
  try {
    const exporter = new GLTFExporter();
    const binary = await new Promise<ArrayBuffer>((resolve, reject) => {
      exporter.parse(
        group,
        (res) => {
          if (res instanceof ArrayBuffer) resolve(res);
          else reject(new Error('Expected binary GLB ArrayBuffer'));
        },
        (err) => reject(err instanceof Error ? err : new Error(String(err))),
        { binary: true },
      );
    });
    const slug = (options.siteName || 'site')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    triggerBlobDownload(
      new Blob([binary], { type: 'model/gltf-binary' }),
      `cutsheet-au-${slug || 'terrain'}.glb`,
    );
  } finally {
    dispose();
  }
}

export function exportTerrainStl(options: {
  siteName: string;
  grid: DemGridData;
  slopePct: Float32Array;
  cutFillGrid: Float32Array | null;
  proposedGrid: Float32Array | null;
  exaggeration: number;
  hillshadeParams: HillshadeParams;
  lensMode: LensMode;
}): void {
  const { group, dispose } = buildExportableTerrainGroup({
    ...options,
    satelliteCanvas: null,
    includeDesignPlane: false,
  });
  try {
    const exporter = new STLExporter();
    const buffer = exporter.parse(group, { binary: true }) as DataView;
    const bytes = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const slug = (options.siteName || 'site')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    triggerBlobDownload(
      new Blob([copy], { type: 'model/stl' }),
      `cutsheet-au-${slug || 'terrain'}.stl`,
    );
  } finally {
    dispose();
  }
}
