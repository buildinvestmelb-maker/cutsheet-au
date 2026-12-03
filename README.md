# Map Lab. DA

**3D Site Topography, Hydrology & Earthworks Studio** — browser-first Australian physical site engineering on **GDA2020 / MGA2020 (Zones 49–56 / EPSG:7849–7856)**, integrated with the Development Awareness Lab Computer desktop via `@devaware/os-bridge` (protocol `1.0`).

## Key Capabilities

- **Australia-Wide Cadastral & Elevation Streaming**
  - 1-click parcel snap, multi-parcel amalgamation, and Australia-wide search/capital quick-jumps across all 8 states and territories (`NSW`, `VIC`, `QLD`, `WA`, `SA`, `TAS`, `ACT`, `NT`).
  - Streams `0.5 m` QLD Spatial LiDAR (AHD), `5 m` NSW Spatial Services LiDAR (AHD), `15 m` Google GEM-15 (EGM96 pre-feasibility screening), and local browser-parsed `.TIF`, `.ASC`, `.LAS`, `.CSV`/`.XYZ`, 3D `.DXF`, and `.cutsheet.json` grading patches.
- **Terrain, Solar, Hydrology & Earthworks Engines**
  - Horn 3×3 slope bands, 8-sector Southern-Hemisphere solar aspect, 21 Jun winter solstice sun hours, Marching Squares contours, cross-section cumulative gain/loss, and point-to-point Sightline LOS visibility.
  - D8 catchment flow accumulation, depression ponding basins, off-site upslope inflows, and ARR shallow-water storm simulation with live flood mitigation proof.
  - Bulk grading (`Best-Fit`, `Max-Grade`, `Flat Pad`, `Auto-Terrace`), interactive multi-pad Pareto optimizer, per-edge retaining wall analysis (`>1.0 m` / `>2.0 m`), geotech rock strata splits, multi-RL cut/fill sensitivity sweep, two-survey progress reconciliation, and Field GPS stakeout HUD.
- **Interactive 3D Site Studio (`Terrain3DModal`)**
  - GPU-accelerated 3D terrain mesh with satellite drape, cut/fill morphing, cross-section slicer, rock strata cutaway, shallow-water storm simulator, civil sculpting brushes (`+Bund 34°`, `-Basin`, `Bench Pit 1.5m`, `Flatten`, `Smooth`), and `.GLB`/`.STL`/`.PNG`/`.WebM` capture.
- **CAD & GIS Exports**
  - Projected MGA2020 Float32 GeoTIFF (`.tif`), ESRI ASCII Grid (`.asc`), Metric `.xyz`/`.csv`, sparse Int16 `.cutsheet.json` grading patches, 3D `.dxf`, 12d / Civil 3D `.xml` (LandXML), and 2-page Engineering Dossier `.pdf`.
- **Lab Computer Bridge & Fail-Closed AI**
  - Strict `@devaware/os-bridge` origin allowlist (`https://www.developmentawareness.com`, `https://developmentawareness.com`), `event.source === window.parent`, 64 KiB payload cap, 30 msg/s rate limit, exact `frame-ancestors` CSP, and fallback-coordinate `PROJECT_PATCH` guard (`Set the site location first`).
  - `/api/site-awareness` reads `GEMINI_API_KEY`, `OPENAI_API_KEY`, and `ANTHROPIC_API_KEY` from server environment variables only and fails closed (`HTTP 503`) when none is configured. Local deterministic telemetry and calculations remain available offline.

## Environment Variables

See [`.env.example`](./.env.example). Never commit real API keys or `.env` files.

## Development & Verification

```bash
npm install
npm run dev        # Start local Vite dev server
npm run lint       # Oxlint static analysis
npx tsc -b         # TypeScript project build check (app + api)
npm run build      # Production bundle (dist/)
npm test           # Vitest bridge/API tests + studio & cesium extraction engine suites
```

## Third-Party Notices

See [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md) for licence attributions, including the MIT licence for `dengxiaoning/cesium_dev_kit` and Google GEM-15 (CC-BY 4.0) elevation data attribution.
