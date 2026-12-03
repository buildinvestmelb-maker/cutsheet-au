# Walkthrough — `cesium_dev_kit` 5-Pillar Civil Engineering Extraction on CutSheet AU

All **5 approved pillars** extracted and adapted from [`dengxiaoning/cesium_dev_kit`](https://github.com/dengxiaoning/cesium_dev_kit/blob/main/README.en.US.md) (MIT License, pure TypeScript, zero CesiumJS runtime overhead) are live in production on **`cutsheet-au-pro`** (`https://cutsheet-au-pro.vercel.app`).

---

## Visual Verification Gallery (Live Production Capture)

````carousel
![ESRI ASCII Grid (.asc) upload, Profile +8.3m/-4.7m Gain/Loss, Sightline LOS ray (57% visible), and live 2D Map ▲ LOS Blocker pin](../e2e/artifacts/shot_ext_profile_los.png)
<!-- slide -->
![3D Site Studio stepped 1.5m Benched Excavation Pit committed directly into Proposed Grade with all 5 civil brushes (+Bund 34°, -Basin, Bench Pit 1.5m, Flatten, Smooth)](../e2e/artifacts/shot_ext_3d_benched_pit.png)
<!-- slide -->
![Projected MGA2020 GeoTIFF (Grade .TIF & C/F .TIF), ESRI .ASC, Metric .XYZ, and Sparse Int16 .Patch exports](../e2e/artifacts/shot_ext_rl_curve_exports.png)
<!-- slide -->
![Mobile 390×844 viewport with interactive RL Sensitivity Curve (±2m), Zero-Spoil crossover, Auto Ratio reset, and 0 px horizontal overflow](../e2e/artifacts/shot_ext_mobile_390.png)
````

---

## Summary of Changes

### Pillar 1 & 5 — Bidirectional Projected MGA2020 Raster Interchange & Sparse Int16 Patches
- **[NEW] [rasterInterchange.ts](../src/engine/rasterInterchange.ts):**
  - [`encodeProjectedGeoTiff`](../src/engine/rasterInterchange.ts#L42-L162): writes rectangular uncompressed IEEE Float32 GeoTIFFs with projected Australian CRS (`GTModelTypeGeoKey = 1`, `ProjectedCSTypeGeoKey = grid.epsg`, `ProjLinearUnitsGeoKey = 9001` metres) and `GDAL_NODATA = "-9999"` outside `siteMask`.
  - [`exportGridToAsciiGrid`](../src/engine/rasterInterchange.ts#L168-L209), [`parseAsciiGridText`](../src/engine/rasterInterchange.ts#L215-L296), and [`exportGridToXyz`](../src/engine/rasterInterchange.ts#L301-L321): bidirectional ESRI `.ASC` (square & rectangular, `xllcorner`/`xllcenter`, `cellsize`/`dx`+`dy`) and metric `.XYZ` support.
  - [`quantizeElevationGrid`](../src/engine/rasterInterchange.ts#L326-L357), [`diffGradingPatch`](../src/engine/rasterInterchange.ts#L372-L413), and [`applyGradingPatch`](../src/engine/rasterInterchange.ts#L419-L454): compact Int16 sparse delta `.cutsheet.json` patch export/import with strict CRS & origin validation.
  - [`fillEnclosedSiteMaskHoles`](../src/engine/rasterInterchange.ts#L461-L505): BFS boundary flood-fill repairing enclosed holes inside self-intersecting hand-drawn site polygons.
- **[MODIFY] [surveySurfaceParser.ts](../src/engine/surveySurfaceParser.ts) & [gem15Loader.ts](../src/engine/gem15Loader.ts):** Added lossless [`buildDemGridFromAsciiGrid`](../src/engine/surveySurfaceParser.ts#L725-L890) for `.asc` uploads and applied `fillEnclosedSiteMaskHoles` across all polygon mask rasterization paths.
- **[MODIFY] [App.tsx](../src/App.tsx), [ToolRail.tsx](../src/components/ToolRail.tsx), [MapViewport.tsx](../src/components/MapViewport.tsx), & [useAppStore.ts](../src/store/useAppStore.ts):** Wired `.asc` and `.cutsheet.json` into file picker, map drag-and-drop, and [`importGradingPatchFile`](../src/store/useAppStore.ts#L2240-L2263).

### Pillar 2 — Multi-RL Cut/Fill Sensitivity Curve (`±2 m`)
- **[MODIFY] [earthworks.ts](../src/engine/earthworks.ts) & [terrain.ts](../src/types/terrain.ts):** Added [`computeRlSensitivityCurve`](../src/engine/earthworks.ts#L847-L947) and optional `fixedDatumRlM` override in [`solveBulkEarthworks`](../src/engine/earthworks.ts#L454-L458).
- **[MODIFY] [InspectorDrawer.tsx](../src/components/InspectorDrawer.tsx):** Added clickable **`RL Sensitivity Curve (±2m)`** SVG (`#card-rl-sensitivity`) with dual Cut/Fill curves, Zero-Spoil RL crossover line, one-click datum lock + **`Auto Ratio`** reset button, and the 5-button GIS Raster & Patch export strip (`Grade .TIF`, `C/F .TIF`, `.ASC Grid`, `.XYZ`, `.Patch`).

### Pillar 3 — Cross-Section Line-of-Sight (LOS) & Cumulative Gain/Loss
- **[MODIFY] [terrainMath.ts](../src/engine/terrainMath.ts):** Added `cumulativeGainM` / `cumulativeLossM` to [`computeCrossSectionProfile`](../src/engine/terrainMath.ts#L880-L953) and exported [`computeProfileSightline`](../src/engine/terrainMath.ts#L960-L1064).
- **[MODIFY] [ProfileDrawer.tsx](../src/components/ProfileDrawer.tsx) & [MapViewport.tsx](../src/components/MapViewport.tsx):** Added `+Gain / -Loss` header stats, **`LOS`** visibility toggle (`#btn-profile-los`), Eye Height cycle (`1.8m` / `4.8m` / `8.5m`), optional `+DSM` canopy blocking, green/red ground segments + sightline ray in SVG, and live amber **`▲ LOS Blocker`** marker synced onto the 2D map.

### Pillar 4 — Stepped Benched Pits, 34° Angle-of-Repose Fill & Flatten/Smooth 3D Brushes
- **[MODIFY] [shallowWater.ts](../src/engine/shallowWater.ts), [earthworks.ts](../src/engine/earthworks.ts), [Terrain3DModal.tsx](../src/components/Terrain3DModal.tsx), & [copilotEngine.ts](../src/engine/copilotEngine.ts):**
  - Expanded 3D Storm/Grading brushes to **`+Bund (34°)`**, **`-Basin`**, **`Bench Pit (1.5m)`**, **`Flatten`**, and **`Smooth`**, unified between live WebGL sculpting and committed `proposedGrid` earthworks volumes + Copilot telemetry (`datumRlM`, `benchedPitCount`).

---

## Verification & Validation Results

| Gate / Check | Result | Key Evidence |
| --- | --- | --- |
| **Pure-Engine Unit Tests (5 Suites)** | **5 / 5 PASSED** | Projected rectangular `48×36` MGA2020 `EPSG:7855` Float32 GeoTIFF verified by `geotiff` library (`GDAL_NODATA = -9999`, `< 1e-4 m`); `.ASC` & `.XYZ` round-trip; RL Sensitivity monotonicity; LOS blocker (`58% → 63%` with eye lift); `1.5 m` benched pit, `34°` repose, `< 2 mm` Int16 patch, `4/4` BFS hole-fill |
| **Lint & TypeScript Build** | **PASSED** | `oxlint`: `0` errors across 56 files; `tsc -b && vite build` built in `3.74 s`; `0` secret leaks in `dist/` |
| **Production Deploy Target** | **PASSED** | Strictly deployed to **`cutsheet-au-pro`** (`https://cutsheet-au-pro.vercel.app`) |
| **Live Playwright E2E (7 Steps)** | **7 / 7 PASSED** | `.ASC` upload (`60×48 · 2.0m · AHD`), Profile `+8.3m / -4.7m`, LOS `57% · Blocker @ 56m` → `60%` @ `8.5m`, RL Curve datum lock, real `.TIF` (`II*\x00`) + `.ASC` + `.cutsheet.json` downloads, 3D `Bench Pit (1.5m)` → `Commit to Grade`, mobile `390×844` (`0 px` overflow) |
| **Live Browser Errors** | **0 Errors** | `0` `pageerror`, `0` `console.error`, `0` regressed driveway or planning/zoning UI |
