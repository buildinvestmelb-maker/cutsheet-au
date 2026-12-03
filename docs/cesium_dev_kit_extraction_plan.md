# Implementation Plan — Extracting High-Value Civil Engineering Capabilities from `cesium_dev_kit` into CutSheet AU

## Goal Description

We audited [`dengxiaoning/cesium_dev_kit`](https://github.com/dengxiaoning/cesium_dev_kit/blob/main/README.en.US.md) (MIT License, TypeScript, tree-shakable ESM) line-by-line against **CutSheet AU**'s existing MapLibre GL + Three.js/R3F architecture and `AGENTS.md` governance rules.

**Key architectural finding:** We should **NOT** import CesiumJS or any Cesium-coupled rendering code — CutSheet AU's existing MapLibre + 160×160 bicubic Three.js GPU studio is lighter, faster, and already ahead on Australian LiDAR, D8 hydrology, shallow-water ARR flood physics, geotech strata, and drone `.LAS` parsing. However, `cesium_dev_kit` contains **five clean, pure-TypeScript, viewer-agnostic engineering modules** (MIT licensed) that directly close real gaps in CutSheet AU without adding a single heavy dependency:

| Extraction Pillar | Source in `cesium_dev_kit` | Gap Closed in CutSheet AU | Target CutSheet AU Area |
| --- | --- | --- | --- |
| **1. Bidirectional Raster Interchange (`.TIF` GeoTIFF Export + `.ASC` ESRI ASCII Import/Export)** | `libs/terrain/terrainInterchange.ts` (`encodeGeoTIFF`, `asciiGridToHeightField`, `heightFieldToAsciiGrid`, `heightFieldToXyz`) | CutSheet AU can *import* `.tif`/`.las`/`.csv`/`.dxf` but **cannot export** Proposed Grade or Cut/Fill Delta rasters to GeoTIFF (`.tif`) or ESRI ASCII (`.asc`) for QGIS/Civil 3D/HEC-RAS, and **cannot import** `.asc` DEMs (common from AU ELVIS LiDAR). | [rasterInterchange.ts](../src/engine/rasterInterchange.ts), [surveySurfaceParser.ts](../src/engine/surveySurfaceParser.ts), [InspectorDrawer.tsx](../src/components/InspectorDrawer.tsx) |
| **2. Multi-RL Cut/Fill Sensitivity Curve (`RL Sweep`)** | `libs/analysis/terrainSurface.ts` (`computeVolumeCompare`, `buildVolumeCompareChartData`) | Users currently scrub Target RL blindly; no visual curve shows Cut vs Fill `m³`, Zero-Spoil crossover, and AUD cost across a ±2.0 m elevation sweep. | [earthworks.ts](../src/engine/earthworks.ts), [InspectorDrawer.tsx](../src/components/InspectorDrawer.tsx) |
| **3. Cross-Section Line-of-Sight (LOS) & Cumulative Gain/Loss** | `libs/analysis/terrainSurface.ts` (`computeSightlineVisibility`), `libs/analysis/profile.ts` (`computeProfileStats`) | [ProfileDrawer.tsx](../src/components/ProfileDrawer.tsx) draws DTM/DSM/Proposed lines but lacks a point-to-point **Sightline LOS ray** (visible % / first terrain blocker pin on map) and cumulative **`+Gain / -Loss`** climb metrics. | [terrainMath.ts](../src/engine/terrainMath.ts), [ProfileDrawer.tsx](../src/components/ProfileDrawer.tsx), [MapViewport.tsx](../src/components/MapViewport.tsx) |
| **4. Benched Excavation (`stepHeight`), 34° Repose Sculpt Brushes & Self-Intersecting Polygon Hole-Fill** | `libs/terrain/terrainGrid.ts` (`deformTerrain`, `relaxTalus`, `fillEnclosedHoles`, `blurHeights`), `libs/terrain/terrainTemplates.ts` | 3D sculpting only supports smooth Gaussian `+Bund`/`-Basin` domes; lacks **Benched Pit** stepping (basement/quarry berms), **Flatten / Smooth** brushes, **34° Angle-of-Repose** fill spreading, and BFS hole-filling for messy hand-drawn site polygons. | [earthworks.ts](../src/engine/earthworks.ts), [shallowWater.ts](../src/engine/shallowWater.ts), [Terrain3DModal.tsx](../src/components/Terrain3DModal.tsx) |
| **5. Sparse Terrain Patch Serialization & Int16 Quantization** | `libs/terrain/terrainInterchange.ts` (`diffHeightField`, `applyHeightPatch`, `quantizeHeightField`) | Enables compact JSON persistence/re-loading of custom sculpted grading surfaces (`.cutsheet.json` patch export/import + Saved Sites fidelity) at 2 bytes/cell. | [rasterInterchange.ts](../src/engine/rasterInterchange.ts), [useAppStore.ts](../src/store/useAppStore.ts) |

### Explicitly Rejected (Zero Bloat Guardrail)
To keep CutSheet AU razor-focused and adhere strictly to `AGENTS.md`:
- ❌ **CesiumJS runtime & Cesium/Three single-context depth-blit** (redundant with our MapLibre + R3F WebGL2 architecture; adds multi-MB overhead).
- ❌ **Military tactical plots** (`AttackArrow`, `PincerArrow`, `StraightArrow`), **radar/cone sensors**, **weather gimmicks** (snow/fog/fireworks), **China-specific tile providers** (Baidu/Tencent/Tianditu), and **Vue / Web-Component wrappers**.
- ❌ **Driveway / residential vehicle ramp templates** (explicitly excluded per your prior instruction to remove driveways).

---

## Architecture Data Flow

```mermaid
flowchart LR
    subgraph Imports["Client-Side Survey Imports"]
        ASC["ESRI ASCII Grid (.asc) [NEW]"]
        TIF["GeoTIFF (.tif) / .LAS / .CSV / .DXF"]
        PATCH["CutSheet Patch (.json) [NEW]"]
    end

    subgraph Core["Pure Deterministic TypeScript Engines (< 50 ms)"]
        PARSER["surveySurfaceParser.ts + fillEnclosedHoles"]
        INTERCHANGE["rasterInterchange.ts [NEW]<br/>MGA2020 Float32 GeoTIFF + ASC + XYZ + Int16 Patch"]
        EARTH["earthworks.ts<br/>RL Sweep Curve + Benched Pit + 34° Talus"]
        SIGHT["terrainMath.ts<br/>Profile Gain/Loss + Sightline LOS Ray"]
    end

    subgraph Studio["2D Map, Inspector & 3D Studio"]
        INSP["InspectorDrawer.tsx<br/>RL Sensitivity SVG + Raster Export Strip"]
        PROF["ProfileDrawer.tsx<br/>LOS Toggle + Green/Red Sightline + Blocker Pin"]
        GPU3D["Terrain3DModal.tsx<br/>Benched Pit + Flatten/Smooth + 34° Repose Brushes"]
    end

    ASC --> PARSER
    TIF --> PARSER
    PARSER --> EARTH
    PARSER --> SIGHT
    PATCH --> INTERCHANGE
    EARTH --> INTERCHANGE
    EARTH --> INSP
    EARTH --> GPU3D
    SIGHT --> PROF
    INTERCHANGE --> INSP
```

---

## User Review Required

> [!IMPORTANT]
> **Projected MGA2020 GeoTIFF Encoding:** Unlike `cesium_dev_kit`'s upstream `encodeGeoTIFF` (which only writes square WGS84 EPSG:4326 grids), our adapted encoder will write true **projected Australian GDA2020 / MGA2020 Float32 GeoTIFFs** (`GTModelTypeGeoKey = 1`, `ProjectedCSTypeGeoKey = grid.epsg`, e.g., `EPSG:7855`, `ProjLinearUnitsGeoKey = 9001` metres) and support rectangular `(width × height)` grids with proper `GDAL_NODATA` (`-9999`) outside the site mask — so exported `.tif` surfaces drop straight into QGIS, Civil 3D, 12d Model, and HEC-RAS without reprojection distortion.

> [!NOTE]
> **MIT License Attribution:** `dengxiaoning/cesium_dev_kit` is published under the **MIT License**. All adapted algorithms will be clean TypeScript re-implementations tailored to CutSheet AU's MGA2020 metric grid types (`DemGridData`, `GradingSculptFeature`), with concise source attribution comments in the new engine headers.

---

## Open Questions

> [!WARNING]
> Before I write any code, please confirm your preferences on two quick scope choices:
> 1. **Full 5-Pillar Extraction vs Selective Pick:** Would you like all **5 pillars** implemented end-to-end (recommended — all are pure browser-first TypeScript and fit seamlessly into our current UI), or a specific subset (e.g., only Pillars 1–3)?
> 2. **3D Grading Brushes & Excavation Templates (Pillar 4):** Should Pillar 4 include **Benched Excavation Pits** (`stepHeight` berms, e.g., 1.5 m / 3.0 m quarry/basement benches) + **Flatten / Smooth / 34° Repose Mound** sculpting brushes (strictly bulk civil earthworks — zero driveways), or keep 3D sculpting limited to hydraulic bunds/basins only?

---

## Proposed Changes

### Pillar 1 & 5 — Bidirectional Raster Interchange & Sparse Patch Serialization

#### [NEW] [rasterInterchange.ts](../src/engine/rasterInterchange.ts)
Pure, zero-dependency TypeScript module adapted from `cesium_dev_kit`'s `terrainInterchange.ts` and upgraded for CutSheet AU's projected MGA2020 grids:
- `encodeProjectedGeoTiff(grid: DemGridData, band: 'proposed' | 'dtm' | 'cutfill', values: Float32Array): Uint8Array`
  - Writes a standard uncompressed 32-bit IEEE Float (`SampleFormat = 3`) little-endian GeoTIFF with `ModelPixelScaleTag` (`cellSizeX, cellSizeY, 0`), `ModelTiepointTag` (`0, 0, 0, originX, originY, 0`), `GeoKeyDirectoryTag` (`GTModelType = Projected`, `ProjectedCSType = grid.epsg`, `ProjLinearUnits = 9001`), and `GDAL_NODATA = "-9999"` for out-of-mask cells.
- `exportGridToAsciiGrid(grid: DemGridData, values: Float32Array, precision?: number): string`
  - Writes standard ESRI ASCII Grid (`.asc`) with `ncols`, `nrows`, `xllcorner`, `yllcorner`, `cellsize` (or `dx`/`dy`), `NODATA_value -9999`.
- `parseAsciiGridText(text: string): { width, height, xllcorner, yllcorner, cellSizeX, cellSizeY, nodata, values: Float32Array }`
  - Decodes rectangular or square `.asc` DEM files (handling both `xllcorner`/`yllcorner` and `xllcenter`/`yllcenter` + `dx`/`dy` headers used by Australian ELVIS & QGIS exports).
- `exportGridToXyz(grid: DemGridData, values: Float32Array): string`
  - Exports true metric `Easting Northing RL` (`.xyz`) for 12d Model / Civil 3D / Trimble Business Center.
- `quantizeHeightField` / `dequantizeHeightField` + `diffGradingPatch` / `applyGradingPatch`
  - Int16 elevation quantization (2 bytes/cell, sub-millimetre precision on typical 20 m site relief) and sparse index-delta JSON patch export/import for custom sculpted surfaces.

#### [MODIFY] [surveySurfaceParser.ts](../src/engine/surveySurfaceParser.ts)
- Extend `parseSurveySurfaceFile` to accept **`.asc`** (ESRI ASCII Grid) alongside `.tif`, `.las`, `.csv`, `.xyz`, and 3D `.dxf`.
- Automatically detect whether `.asc` coordinates are WGS84 degrees or MGA2020 Easting/Northing (using existing Australian zone auto-detection) and construct a crisp `DemGridData` with honest resolution & datum metadata.

#### [MODIFY] [App.tsx](../src/App.tsx) & [MapViewport.tsx](../src/components/MapViewport.tsx)
- Accept `.asc` in the hidden file picker (`#input-local-geotiff`) and map drag-and-drop handler.

---

### Pillar 2 — Multi-RL Cut/Fill Sensitivity Curve (`RL Sweep`)

#### [MODIFY] [earthworks.ts](../src/engine/earthworks.ts)
Add a fast, deterministic sweep helper (`< 12 ms` on 25,600 site pixels):
```ts
export interface RlSensitivityPoint {
  rlM: number;
  offsetFromCurrentM: number;
  cutM3: number;
  fillM3: number;
  netM3: number;
  estEarthworksAud: number;
}

export function computeRlSensitivityCurve(options: {
  grid: DemGridData;
  centerRlM: number;
  spanM?: number; // default ±2.0 m
  steps?: number; // default 9 points
  bulkingFactor: number;
  shrinkageFactor: number;
  costRates: CivilCostRates;
}): {
  points: RlSensitivityPoint[];
  zeroSpoilRlM: number;
}
```

#### [MODIFY] [InspectorDrawer.tsx](../src/components/InspectorDrawer.tsx)
- Add a compact, interactive **`RL Sensitivity Curve`** SVG card (`#card-rl-sensitivity`) inside the Earthworks tab right below the Target RL controls:
  - Dual SVG paths: **Cut `m³`** (coral/red) and **Fill `m³`** (sky/cyan) + dashed emerald vertical **Zero-Spoil RL** crossover marker + active RL dot.
  - Clicking any point along the curve immediately sets `cutFillParams.targetElevationM` (or updates the active pad's `targetElevationM`) to that exact RL.
- Add **`.TIF` (Proposed / Cut-Fill)** and **`.ASC`** buttons to the CAD & GIS Export strip alongside existing DXF, LandXML, PDF, and CSV exports.

---

### Pillar 3 — Cross-Section Line-of-Sight (LOS) & Cumulative Gain/Loss

#### [MODIFY] [types/terrain.ts](../src/types/terrain.ts) & [terrainMath.ts](../src/engine/terrainMath.ts)
- Extend `ElevationProfileResult` with `cumulativeGainM: number` and `cumulativeLossM: number` (adapted from `cesium_dev_kit`'s `computeProfileStats`).
- Add pure sightline visibility computation (`computeProfileSightline`) adapted from `computeSightlineVisibility`:
  ```ts
  export interface ProfileSightlineResult {
    visibleFlags: boolean[];
    visiblePct: number;
    firstBlockerIdx: number; // -1 if clear sightline end-to-end
    firstBlockerDistanceM: number | null;
    firstBlockerElevationM: number | null;
    observerEyeRlM: number;
    targetRlM: number;
  }
  ```
  - Supports toggling **Bare-Earth (DTM)**, **Proposed Grade**, or **Include Canopy (DSM)** as the blocking surface, plus selectable **Observer Eye Height** (`1.8 m` / `4.8 m` / `8.5 m`) and **Target Height** (`1.8 m` / `0 m`).

#### [MODIFY] [ProfileDrawer.tsx](../src/components/ProfileDrawer.tsx) & [MapViewport.tsx](../src/components/MapViewport.tsx)
- Display **`+Gain` / `-Loss`** badges in the profile header strip.
- Add an interactive **`Sightline LOS`** toggle (`#btn-profile-los`) with eye-height cycle (`1.8m` / `4.8m` / `8.5m`):
  - Renders the sightline ray in SVG: **emerald green** where unobstructed, **crimson dashed** past terrain obstruction, and an amber **`BLOCKER`** callout dot at `firstBlockerIdx`.
  - Syncs the exact first-blocker `[lng, lat]` coordinate onto the 2D MapLibre map as a live amber marker along the drawn profile line.

---

### Pillar 4 — Benched Excavation (`stepHeight`), 34° Repose Sculpt Brushes & Polygon Hole-Fill Hardening

#### [MODIFY] [types/terrain.ts](../src/types/terrain.ts)
- Extend `GradingSculptFeature['kind']` to support `'bund' | 'basin' | 'benched-pit' | 'flatten' | 'smooth'`, adding optional `stepHeightM?: number` (e.g., `1.5 m` or `3.0 m` stepped benches) and `reposeAngleDeg?: number` (default `34°` natural angle of repose for fill/bund relaxation).

#### [MODIFY] [earthworks.ts](../src/engine/earthworks.ts) & [shallowWater.ts](../src/engine/shallowWater.ts)
- Upgrade `applyGradingSculptFeatures` (in `earthworks.ts`) and `ShallowWaterSim.applyBrush` (in `shallowWater.ts`) to support:
  - **Benched Excavation (`stepHeightM > 0`):** quantizes excavation drop into clean civil earthwork benches/berms (adapted from `terrainGrid.ts`'s `deformTerrain` quantization) so deep basins/pits render realistic stepped walls instead of smooth bowls.
  - **Flatten & Smooth Brushes:** flat-floor target leveling and 3×3 Laplacian smoothing inside the brush radius.
  - **34° Angle-of-Repose Relaxation (`relaxTalus`):** prevents unrealistically vertical fill mounds when raising earth/bunds by relaxing overly steep raised edges to `tan(34°)`.
- Add BFS **`fillEnclosedSiteMaskHoles`** (adapted from `fillEnclosedHoles` in `terrainGrid.ts`) inside [surveySurfaceParser.ts](../src/engine/surveySurfaceParser.ts) and [gem15Loader.ts](../src/engine/gem15Loader.ts) so self-intersecting hand-drawn site polygons never leave erroneous interior masked holes.

#### [MODIFY] [Terrain3DModal.tsx](../src/components/Terrain3DModal.tsx)
- Expand the 3D Storm / Grading Sculpt brush bar with **`Bench Pit (1.5m steps)`**, **`Flatten`**, and **`Smooth`** alongside `+Bund` and `-Basin`, all flowing seamlessly through the existing **`Commit to Grade`** loop into Proposed Grade, Cut/Fill `m³`, GeoTIFF/DXF/LandXML exports, and Undo/Redo!

---

### Copilot Integration

#### [MODIFY] [copilotEngine.ts](../src/engine/copilotEngine.ts)
- Include `rlSensitivityZeroSpoilM`, `profileSightlineVisiblePct` / `firstBlockerDistanceM`, and `benchedPitCount` in the telemetry JSON sent to Gemini 3.5 so Ask the Site can answer questions like *"Is our cross-section sightline clear?"* or *"How much extra earthworks does raising RL by 1 m cost?"* with exact measured numbers.

---

## Verification Plan

### Automated Tests
1. **Pure-Engine Unit Tests (`npx tsx` deterministic verification script):**
   - **GeoTIFF Round-Trip:** Encode a rectangular MGA2020 `DemGridData` via `encodeProjectedGeoTiff`, decode it back through our existing `geotiff` parser (`parseLocalGeoTiff`), and assert `width`, `height`, `epsg`, `originX/Y`, `cellSizeX/Y`, and every in-mask elevation matches to `< 1e-4 m`.
   - **ESRI `.ASC` Round-Trip:** Export → parse `.asc`, verify exact coordinates & `NODATA_value` handling.
   - **Sparse Patch & Int16 Quantization:** Verify `diffGradingPatch` → `JSON.stringify` → `applyGradingPatch` restores sculpted cells identically (`< 1e-3 m` error for Int16).
   - **Sightline LOS Math:** Test unobstructed line (`visiblePct = 100%, firstBlockerIdx = -1`), central ridge blocker (exact `firstBlockerIdx`), and eye-height clearance (`+1.8 m` vs `+8.5 m`).
   - **RL Sensitivity Curve:** Verify cut monotonically decreases and fill monotonically increases with rising RL, and zero-spoil crossover matches `solveBulkEarthworks` balanced RL within `±0.05 m`.
   - **Benched Pit, 34° Repose & `fillEnclosedSiteMaskHoles`:** Verify step quantization levels, slope ≤ 34° after fill relaxation, and bowtie/self-intersecting polygon mask has zero enclosed interior holes.
2. **Quality Gates:**
   ```bash
   npm run lint && npm run build
   ```
   Confirm `0` lint errors, clean `tsc -b`, clean Vite production bundle, and zero secret leaks in `dist/`.

### Manual & Live Production Browser Verification (`cutsheet-au-pro`)
After deployment strictly to **`cutsheet-au-pro`** (`https://cutsheet-au-pro.vercel.app`), run headless Playwright E2E + screenshot visual inspection across desktop (`1440×900`) and mobile (`390×844`):
1. Upload a sample **`.asc` ESRI ASCII Grid** DEM → confirm instant site load, metric bounds, and datum badge.
2. Open Earthworks tab → confirm **`RL Sensitivity Curve`** SVG renders cleanly and clicking a point updates Target RL & volumes immediately.
3. Click **Export Proposed `.TIF`** and **Export `.ASC`** → confirm valid non-empty binary/text downloads with correct headers.
4. Draw an Elevation Profile line → verify **`+Gain` / `-Loss`** badges, toggle **`Sightline LOS`**, verify green/red ray + blocker callout in SVG + amber blocker pin on 2D map.
5. Open 3D Site Studio → test **`Bench Pit`** / **`Flatten`** brush → **`Commit to Grade`** → verify stepped excavation geometry on 3D mesh and updated Cut/Fill `m³`.
6. Verify **`0` `pageerror`**, **`0` `console.error`**, and `0 px` mobile horizontal overflow.
