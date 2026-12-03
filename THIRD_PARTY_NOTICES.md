# Third-Party Notices

This repository adapts and incorporates algorithms from the following third-party open-source project and public geospatial datasets.

---

## `dengxiaoning/cesium_dev_kit`

- **Repository:** https://github.com/dengxiaoning/cesium_dev_kit
- **License:** MIT License
- **Adapted modules in this repository:**
  - `src/engine/rasterInterchange.ts` (GeoTIFF float32 encoding, ESRI ASCII Grid `.asc` / `.xyz` interchange, Int16 elevation quantization, sparse grading delta patches, and BFS enclosed site mask hole-filling)
  - `src/engine/earthworks.ts` (multi-RL cut/fill sensitivity sweep, benched excavation stepping, and 34° angle-of-repose fill relaxation)
  - `src/engine/terrainMath.ts` (cross-section cumulative elevation gain/loss and point-to-point sightline line-of-sight visibility)
  - `src/engine/shallowWater.ts` (benched pit, flatten, smooth, and angle-of-repose sculpting brushes)
  - `src/engine/surveySurfaceParser.ts` (ESRI ASCII Grid `.asc` parsing and mask hole-fill integration)

### MIT License

```text
MIT License

Copyright (c) 2022-present dengxiaoning

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## Geospatial Data Attributions

- **Google GEM-15:** Elevation data produced by Google (GEM-15, CC-BY 4.0).
- **Australian State & Territory Public Spatial Agencies:** Queensland Spatial Imagery / Department of Resources (QLD LiDAR), NSW Spatial Services, Land Use Victoria / Vicmap, Landgate WA, Location SA, Land Tasmania (LIST), ACTmapi, and NT Land Information System (NR Maps).
