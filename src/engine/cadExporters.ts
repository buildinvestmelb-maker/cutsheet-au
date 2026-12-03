import { ensureEpsgRegistered, wgs84ToMetric } from './crs';
import type {
  DemGridData,
  DesignPad,
  ExternalCatchmentSummary,
  GeotechBorehole,
  HydrologyResult,
  SiteAmalgamationSummary,
  StructuralRetainingSummary,
} from '../types/terrain';

function triggerDownload(content: string, mime: string, filename: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'site'
  );
}

/**
 * Exports AutoCAD / Civil 3D / 12d Model compatible ASCII DXF (R12) in native metric UTM/MGA2020 coordinates:
 * - SITE_BOUNDARY, AMALGAMATED_LOTS, GRADED_PADS (3D at exact pad RL)
 * - RETAINING_WALL_GT1M (1.0-2.0m Amber) & RETAINING_WALL_GT2M (>2.0m Crimson Red)
 * - CUTFILL_SPOT_DEPTHS (Spot Cut/Fill depth annotations in metres)
 * - GEOTECH_BOREHOLES & EXTERNAL_INFLOWS
 * - CONTOURS_MINOR & CONTOURS_MAJOR (3D polylines at true Z elevation)
 * - OVERLAND_FLOW_D8, RETARDING_BASINS, PROPOSED_GRADE_TIN
 */
export function exportSiteDxf(options: {
  siteName: string;
  grid: DemGridData;
  contoursGeoJson: GeoJSON.FeatureCollection<GeoJSON.LineString> | null;
  hydrology: HydrologyResult | null;
  proposedGrid: Float32Array | null;
  designPads?: DesignPad[];
  amalgamation?: SiteAmalgamationSummary | null;
  retainingSummary?: StructuralRetainingSummary | null;
  spotDepthGridGeoJson?: GeoJSON.FeatureCollection<GeoJSON.Point> | null;
  geotechBoreholes?: GeotechBorehole[];
  externalCatchment?: ExternalCatchmentSummary | null;
}): void {
  const {
    siteName,
    grid,
    contoursGeoJson,
    hydrology,
    proposedGrid,
    designPads = [],
    amalgamation,
    retainingSummary = null,
    spotDepthGridGeoJson = null,
    geotechBoreholes = [],
    externalCatchment = null,
  } = options;
  ensureEpsgRegistered(grid.epsg);

  const out: string[] = [];
  const push = (...lines: (string | number)[]) => {
    for (const l of lines) out.push(String(l));
  };

  const layers: [string, number][] = [
    ['SITE_BOUNDARY', 4], // Cyan
    ['AMALGAMATED_LOTS', 2], // Yellow
    ['GRADED_PADS', 40], // Gold/Amber
    ['RETAINING_WALL_GT1M', 40], // Amber (1.0m - 2.0m Engineer Certification)
    ['RETAINING_WALL_GT2M', 1], // Red (>2.0m Heavy Engineered Retaining)
    ['CUTFILL_SPOT_DEPTHS', 3], // Green/Text Cut-Fill Spot Depth Labels
    ['GEOTECH_BOREHOLES', 6], // Magenta Borehole Collar & Rock Depth Labels
    ['EXTERNAL_INFLOWS', 4], // Cyan Upslope Off-Site Inflow Portals
    ['CONTOURS_MINOR', 8], // Dark grey
    ['CONTOURS_MAJOR', 7], // White
    ['OVERLAND_FLOW_D8', 5], // Blue
    ['RETARDING_BASINS', 2], // Yellow/Amber
    ['PROPOSED_GRADE_TIN', 30], // Orange
  ];

  // Header & Layer table (R12 AC1009 — universal across Civil 3D, 12d Model, AutoCAD, BricsCAD, QGIS)
  push(
    0, 'SECTION',
    2, 'HEADER',
    9, '$ACADVER', 1, 'AC1009',
    9, '$INSUNITS', 70, 6, // Metres
    0, 'ENDSEC',
    0, 'SECTION',
    2, 'TABLES',
    0, 'TABLE',
    2, 'LAYER',
    70, layers.length,
  );

  for (const [name, color] of layers) {
    push(0, 'LAYER', 2, name, 70, 0, 62, color, 6, 'CONTINUOUS');
  }
  push(0, 'ENDTAB', 0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES');

  const emitPolyline3D = (layer: string, pts: [number, number, number][], closed = false) => {
    if (pts.length < 2) return;
    push(
      0, 'POLYLINE',
      8, layer,
      66, 1,
      70, closed ? 9 : 8, // 8 = 3D polyline, +1 = closed
      10, 0, 20, 0, 30, 0,
    );
    for (const [x, y, z] of pts) {
      push(
        0, 'VERTEX',
        8, layer,
        70, 32,
        10, x.toFixed(3),
        20, y.toFixed(3),
        30, z.toFixed(3),
      );
    }
    push(0, 'SEQEND', 8, layer);
  };

  // 1. Site Boundary (metric UTM, Z = site mean DTM)
  const midZ = (grid.minDtm + grid.maxDtm) * 0.5;
  emitPolyline3D(
    'SITE_BOUNDARY',
    grid.siteRingMetric.map(([e, n]) => [e, n, midZ]),
    true,
  );

  // 1b. Amalgamated constituent lots (original internal titles)
  if (amalgamation && amalgamation.constituentRings.length > 1) {
    for (const cLot of amalgamation.constituentRings) {
      const pts: [number, number, number][] = cLot.ring.map(([lng, lat]) => {
        const [e, n] = wgs84ToMetric(lng, lat, grid.epsg);
        return [e, n, midZ];
      });
      emitPolyline3D('AMALGAMATED_LOTS', pts, true);
    }
  }

  // 1c. Custom Graded Building Pads (3D polylines at exact target finished elevation)
  for (const pad of designPads) {
    const rad = (pad.rotationDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const hw = pad.widthM * 0.5;
    const hd = pad.depthM * 0.5;
    const corners: [number, number][] = [
      [-hw, -hd],
      [hw, -hd],
      [hw, hd],
      [-hw, hd],
    ];
    const pts: [number, number, number][] = corners.map(([lx, ly]) => [
      pad.centerEasting + lx * cos - ly * sin,
      pad.centerNorthing + lx * sin + ly * cos,
      pad.targetElevationM,
    ]);
    emitPolyline3D('GRADED_PADS', pts, true);
  }

  // 1d. Structural Retaining Walls (>1.0 m Amber & >2.0 m Crimson Red)
  if (retainingSummary && retainingSummary.segments.length > 0) {
    for (const seg of retainingSummary.segments) {
      const layer = seg.tier === 'gt2m' ? 'RETAINING_WALL_GT2M' : 'RETAINING_WALL_GT1M';
      emitPolyline3D(
        layer,
        [
          [seg.startMetric[0], seg.startMetric[1], seg.topZ],
          [seg.endMetric[0], seg.endMetric[1], seg.topZ],
        ],
        false,
      );
    }
  }

  // 1e. Cut/Fill Spot-Depth Labels (DXF TEXT entities in native MGA metric coordinates)
  if (spotDepthGridGeoJson && spotDepthGridGeoJson.features.length > 0) {
    const textHeight = Math.max(0.8, Math.min(3.5, Math.sqrt(Math.max(100, grid.polygonAreaM2)) * 0.015));
    for (const f of spotDepthGridGeoJson.features) {
      const [lng, lat] = f.geometry.coordinates as [number, number];
      const [e, n] = wgs84ToMetric(lng, lat, grid.epsg);
      const label = String(f.properties?.label ?? '');
      if (!label) continue;
      push(
        0, 'TEXT',
        8, 'CUTFILL_SPOT_DEPTHS',
        10, e.toFixed(3),
        20, n.toFixed(3),
        30, midZ.toFixed(3),
        40, textHeight.toFixed(2),
        1, label,
      );
    }
  }

  // 1f. Geotech Borehole Collars & Hard Rock Depth Labels
  if (geotechBoreholes.length > 0) {
    const bhTextH = Math.max(1.0, Math.min(3.5, Math.sqrt(Math.max(100, grid.polygonAreaM2)) * 0.016));
    for (const bh of geotechBoreholes) {
      push(
        0, 'POINT',
        8, 'GEOTECH_BOREHOLES',
        10, bh.easting.toFixed(3),
        20, bh.northing.toFixed(3),
        30, midZ.toFixed(3),
      );
      push(
        0, 'TEXT',
        8, 'GEOTECH_BOREHOLES',
        10, (bh.easting + 1.0).toFixed(3),
        20, (bh.northing + 1.0).toFixed(3),
        30, midZ.toFixed(3),
        40, bhTextH.toFixed(2),
        1, `${bh.label} WR:${bh.weatheredRockDepthM.toFixed(1)}m HR:${bh.hardRockDepthM.toFixed(1)}m`,
      );
    }
  }

  // 1g. Off-Site External Catchment Inflow Portals
  if (externalCatchment && externalCatchment.inflows.length > 0) {
    const infTextH = Math.max(1.0, Math.min(3.5, Math.sqrt(Math.max(100, grid.polygonAreaM2)) * 0.016));
    for (const inf of externalCatchment.inflows) {
      push(
        0, 'POINT',
        8, 'EXTERNAL_INFLOWS',
        10, inf.easting.toFixed(3),
        20, inf.northing.toFixed(3),
        30, inf.elevM.toFixed(3),
      );
      push(
        0, 'TEXT',
        8, 'EXTERNAL_INFLOWS',
        10, (inf.easting + 1.0).toFixed(3),
        20, (inf.northing + 1.0).toFixed(3),
        30, inf.elevM.toFixed(3),
        40, infTextH.toFixed(2),
        1, `EXT INFLOW ${inf.externalCatchmentHa.toFixed(2)}ha`,
      );
    }
  }

  // 2. Contours (3D metric UTM polylines at exact elevation)
  if (contoursGeoJson) {
    for (const f of contoursGeoJson.features) {
      const elev = Number(f.properties?.elevation ?? midZ);
      const isMajor = Boolean(f.properties?.isMajor);
      const pts: [number, number, number][] = f.geometry.coordinates.map(([lng, lat]) => {
        const [e, n] = wgs84ToMetric(lng, lat, grid.epsg);
        return [e, n, elev];
      });
      emitPolyline3D(isMajor ? 'CONTOURS_MAJOR' : 'CONTOURS_MINOR', pts, false);
    }
  }

  // 3. D8 Overland Flow Streamlines
  if (hydrology) {
    for (const f of hydrology.streamlinesGeoJson.features) {
      const pts: [number, number, number][] = f.geometry.coordinates.map(([lng, lat]) => {
        const [e, n] = wgs84ToMetric(lng, lat, grid.epsg);
        const col = Math.max(0, Math.min(grid.width - 1, Math.round((e - grid.originX) / grid.cellSizeX - 0.5)));
        const row = Math.max(0, Math.min(grid.height - 1, Math.round((grid.originY - n) / grid.cellSizeY - 0.5)));
        const z = grid.dtm[row * grid.width + col];
        return [e, n, Number.isFinite(z) ? z : midZ];
      });
      emitPolyline3D('OVERLAND_FLOW_D8', pts, false);
    }

    // 4. Retarding Basin Perimeters
    for (const b of hydrology.basins) {
      if (b.ringWgs84.length < 3) continue;
      const pts: [number, number, number][] = b.ringWgs84.map(([lng, lat]) => {
        const [e, n] = wgs84ToMetric(lng, lat, grid.epsg);
        return [e, n, grid.minDtm];
      });
      emitPolyline3D('RETARDING_BASINS', pts, true);
    }
  }

  // 5. Proposed Grading Surface TIN (3DFACE entities inside site mask, stepped cleanly if large)
  if (proposedGrid) {
    const step = Math.max(1, Math.ceil(Math.max(grid.width, grid.height) / 90));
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
        const z00 = proposedGrid[i00];
        const z10 = proposedGrid[i10];
        const z01 = proposedGrid[i01];
        const z11 = proposedGrid[i11];
        if (!Number.isFinite(z00) || !Number.isFinite(z10) || !Number.isFinite(z01) || !Number.isFinite(z11)) {
          continue;
        }

        const x0 = grid.originX + (c + 0.5) * grid.cellSizeX;
        const x1 = grid.originX + (c + step + 0.5) * grid.cellSizeX;
        const y0 = grid.originY - (r + 0.5) * grid.cellSizeY;
        const y1 = grid.originY - (r + step + 0.5) * grid.cellSizeY;

        // Triangle 1: (00, 10, 11)
        push(
          0, '3DFACE', 8, 'PROPOSED_GRADE_TIN',
          10, x0.toFixed(3), 20, y0.toFixed(3), 30, z00.toFixed(3),
          11, x1.toFixed(3), 21, y0.toFixed(3), 31, z10.toFixed(3),
          12, x1.toFixed(3), 22, y1.toFixed(3), 32, z11.toFixed(3),
          13, x1.toFixed(3), 23, y1.toFixed(3), 33, z11.toFixed(3),
        );
        // Triangle 2: (00, 11, 01)
        push(
          0, '3DFACE', 8, 'PROPOSED_GRADE_TIN',
          10, x0.toFixed(3), 20, y0.toFixed(3), 30, z00.toFixed(3),
          11, x1.toFixed(3), 21, y1.toFixed(3), 31, z11.toFixed(3),
          12, x0.toFixed(3), 22, y1.toFixed(3), 32, z01.toFixed(3),
          13, x0.toFixed(3), 23, y1.toFixed(3), 33, z01.toFixed(3),
        );
      }
    }
  }

  push(0, 'ENDSEC', 0, 'EOF');
  triggerDownload(
    out.join('\n'),
    'application/dxf',
    `cutsheet-au-${slugify(siteName)}-epsg${grid.epsg}.dxf`,
  );
}

/**
 * Exports standard LandXML 1.2 containing BOTH Existing DTM and Proposed Design Grading TIN surfaces
 * ready for direct import into 12d Model & Autodesk Civil 3D (Note: LandXML <P> uses Northing Easting Elevation!).
 */
export function exportSiteLandXml(options: {
  siteName: string;
  grid: DemGridData;
  proposedGrid: Float32Array | null;
}): void {
  const { siteName, grid, proposedGrid } = options;
  const step = Math.max(1, Math.ceil(Math.max(grid.width, grid.height) / 110));

  const buildTinXml = (name: string, values: Float32Array, siteOnly: boolean): string => {
    const idMap = new Int32Array(grid.width * grid.height);
    const pnts: string[] = [];
    let nextId = 1;

    for (let r = 0; r < grid.height; r += step) {
      const northing = grid.originY - (r + 0.5) * grid.cellSizeY;
      for (let c = 0; c < grid.width; c += step) {
        const idx = r * grid.width + c;
        if (siteOnly && grid.siteMask[idx] !== 1) continue;
        const z = values[idx];
        if (!Number.isFinite(z)) continue;
        const easting = grid.originX + (c + 0.5) * grid.cellSizeX;
        idMap[idx] = nextId;
        // LandXML 1.2 standard coordinate order is: Northing Easting Elevation
        pnts.push(`          <P id="${nextId}">${northing.toFixed(3)} ${easting.toFixed(3)} ${z.toFixed(3)}</P>`);
        nextId++;
      }
    }

    const faces: string[] = [];
    for (let r = 0; r < grid.height - step; r += step) {
      for (let c = 0; c < grid.width - step; c += step) {
        const a = idMap[r * grid.width + c];
        const b = idMap[r * grid.width + (c + step)];
        const d = idMap[(r + step) * grid.width + c];
        const e = idMap[(r + step) * grid.width + (c + step)];
        if (a && b && e) faces.push(`          <F>${a} ${b} ${e}</F>`);
        if (a && e && d) faces.push(`          <F>${a} ${e} ${d}</F>`);
      }
    }

    return [
      `    <Surface name="${name}">`,
      '      <Definition surfType="TIN">',
      '        <Pnts>',
      ...pnts,
      '        </Pnts>',
      '        <Faces>',
      ...faces,
      '        </Faces>',
      '      </Definition>',
      '    </Surface>',
    ].join('\n');
  };

  const now = new Date();
  const dateStr = now.toISOString().slice(0, 10);
  const timeStr = now.toISOString().slice(11, 19);

  const datumTag =
    grid.verticalDatum === 'AHD'
      ? 'AHD'
      : grid.sourceType === 'local-geotiff'
        ? 'LocalSurvey'
        : 'EGM96';
  const surfacePrefix =
    grid.sourceType === 'qld-lidar'
      ? 'Existing_DTM_QLD_LiDAR_AHD'
      : grid.sourceType === 'nsw-lidar'
        ? 'Existing_DTM_NSW_LiDAR_AHD'
        : grid.sourceType === 'local-geotiff'
          ? 'Existing_DTM_Survey_GeoTIFF'
          : 'Existing_DTM_GEM15_EGM96';
  const safeAttribution = (
    grid.attribution ??
    (grid.sourceType === 'local-geotiff'
      ? `Uploaded Survey GeoTIFF (${grid.sourceLabel}) — verify vertical datum against licensed feature survey`
      : 'Elevation data produced by Google (GEM-15, CC-BY 4.0) — EGM96 pre-feasibility screening only')
  ).replace(/["<>]/g, '');

  const surfaces: string[] = [buildTinXml(surfacePrefix, grid.dtm, false)];
  if (proposedGrid) {
    surfaces.push(buildTinXml('Proposed_Grading_Design', proposedGrid, true));
  }

  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<LandXML xmlns="http://www.landxml.org/schema/LandXML-1.2" version="1.2" date="${dateStr}" time="${timeStr}" readOnly="false">`,
    '  <Units>',
    '    <Metric areaUnit="squareMeter" linearUnit="meter" volumeUnit="cubicMeter" temperatureUnit="celsius" pressureUnit="milliBars" />',
    '  </Units>',
    `  <CoordinateSystem epsgCode="${grid.epsg}" name="EPSG:${grid.epsg}" verticalDatum="${datumTag}" />`,
    `  <Project name="${siteName.replace(/["<>]/g, '')}" desc="${safeAttribution}" />`,
    '  <Application name="CutSheet AU" version="2.0" manufacturer="CutSheet AU" />',
    '  <Surfaces>',
    ...surfaces,
    '  </Surfaces>',
    '</LandXML>',
  ].join('\n');

  triggerDownload(
    xml,
    'application/xml',
    `cutsheet-au-${slugify(siteName)}-epsg${grid.epsg}.xml`,
  );
}
