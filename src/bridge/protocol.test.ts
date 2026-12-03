import { describe, expect, it, vi } from 'vitest';
import {
  MAX_BRIDGE_MESSAGE_BYTES,
  applyProjectPatch,
  getGoldenBaysideProject,
  getGoldenWoodleaProject,
  measureUtf8JsonBytes,
  validateChildToHostMessage,
  validateProjectPatchV2,
} from '@development-awareness/lab-contract';
import {
  APP_ID,
  buildMapLabPatchMessage,
  buildMapLabSyncPreview,
  formatPatchRejectedNotice,
  isSiteLocationUnlockPatch,
  parseInboundHostMessage,
  resolveVicLgaName,
} from './protocol';
import type { CutFillStats, DemGridData, PadSolarAudit, SitePolygon } from '../types/terrain';

const WOODLEA_RING: [number, number][] = [
  [144.6637, -37.7172],
  [144.66386, -37.7172],
  [144.66386, -37.71691],
  [144.6637, -37.71691],
];

const WOODLEA_POLYGON: SitePolygon = {
  ring: WOODLEA_RING,
  name: 'Lot 1874 / PS747845',
  parcel: {
    spi: '1874\\PS747845',
    identifierLabel: 'VIC SPI',
    lotNumber: '1874',
    planNumber: 'PS747845',
    pfi: '42911022',
    lgaCode: '344',
    state: 'VIC',
    agency: 'DataVic Vicmap WFS',
  },
};

function makeDemGrid(overrides: Partial<DemGridData> = {}): DemGridData {
  return {
    sourceType: 'gem15',
    sourceLabel: 'Google GEM-15 (15m)',
    epsg: 7855,
    projString: '+proj=utm +zone=55 +south +ellps=GRS80 +units=m +no_defs',
    width: 10,
    height: 10,
    cellSizeX: 15,
    cellSizeY: 15,
    originX: 294000,
    originY: 5823000,
    maxX: 294150,
    minY: 5822850,
    wgs84Corners: [
      [144.663, -37.716],
      [144.665, -37.716],
      [144.665, -37.718],
      [144.663, -37.718],
    ],
    dtm: new Float32Array(100),
    dsm: new Float32Array(100),
    dsmMean: new Float32Array(100),
    ndsm: new Float32Array(100),
    siteMask: new Uint8Array(100).fill(1),
    siteRingMetric: [],
    polygonAreaM2: 452.4,
    sitePixelCount: 16,
    minDtm: 112.1,
    maxDtm: 113.4,
    maxNdsm: 0.4,
    hasDsm: false,
    verticalDatum: 'EGM96',
    tiles: [],
    ...overrides,
  };
}

const SAMPLE_CUT_FILL: CutFillStats = {
  siteAreaM2: 452.4,
  siteAreaHa: 0.04524,
  totalCutM3: 184.6,
  totalFillM3: 142.2,
  netSpoilM3: 42.4,
  actualRatio: 1.3,
  truckLoadsNet: 4,
  truckLoadsCut: 17,
  maxCutDepthM: 0.65,
  maxFillDepthM: 0.48,
  avgExistingSlopePct: 2.3,
  designGradePct: 0.5,
  planeDatumM: 112.84,
  planeSlopeX: 0,
  planeSlopeY: 0,
  planeOriginX: 294050,
  planeOriginY: 5822920,
  terraceCount: 0,
  retainingWallLengthM: 0,
  retainingWallAreaM2: 0,
  retainingWallMaxHeightM: 0,
};

const SAMPLE_SOLAR: PadSolarAudit[] = [
  {
    padId: 'site-center',
    padName: 'Site Center',
    winterSunHours: 7.5,
    maxPossibleHours: 8.0,
    shadedSlots: ['08:00'],
    surroundingTerrainShaded: false,
    canopyShaded: false,
    summary: '7.5h / 8.0h · Unobstructed 21 Jun winter sun',
  },
];

describe('Map Lab. DA @development-awareness/lab-contract 2.0 protocol adapter', () => {
  it('validates 2.x host messages, retains narrow 1.x inbound shim, drops OS_PAYLOAD, and rejects unsupported majors', () => {
    const woodlea = getGoldenWoodleaProject();

    // 2.0 OS_INIT
    const initV2 = parseInboundHostMessage(
      {
        protocolVersion: '2.0',
        type: 'OS_INIT',
        appId: APP_ID,
        windowId: 'W-03',
        active: true,
        theme: 'dark',
        project: woodlea,
      },
      'https://www.developmentawareness.com',
    );
    expect(initV2.ok).toBe(true);
    if (initV2.ok) {
      expect(initV2.message.type).toBe('OS_INIT');
      expect(initV2.message.protocolMajor).toBe(2);
      if (initV2.message.type === 'OS_INIT') {
        expect(initV2.message.project?.identity.id).toBe(woodlea.identity.id);
      }
    }

    // 1.0 proactive OS_INIT (Firefox / referrer-stripped desktop bootstrap)
    const initV1 = parseInboundHostMessage(
      {
        protocolVersion: '1.0',
        type: 'OS_INIT',
        appId: APP_ID,
        windowId: 'W-03',
        active: true,
        project: {
          id: 'da-site-woodlea-vic',
          projectId: 'da-site-woodlea-vic',
          name: 'Woodlea Pavilion Residence — Lot 4218',
          updatedAt: '2026-12-01T00:00:00.000Z',
          location: { state: 'VIC', lat: -37.717, lng: 144.664 },
          geometry: { grossAreaSqm: 448 },
        },
      },
      'https://www.developmentawareness.com',
    );
    expect(initV1.ok).toBe(true);
    if (initV1.ok) {
      expect(initV1.message.protocolMajor).toBe(1);
    }

    // Removed OS_PAYLOAD is explicitly dropped
    const removed = parseInboundHostMessage(
      { protocolVersion: '2.0', type: 'OS_PAYLOAD', payload: {} },
      'https://www.developmentawareness.com',
    );
    expect(removed).toEqual({ ok: false, reason: 'removed_message_type' });

    // Unsupported major (3.0) logs canonical error line and fails closed
    const errSpy = vi.fn();
    const unsupported = parseInboundHostMessage(
      { protocolVersion: '3.0', type: 'OS_INIT', project: woodlea },
      'https://www.developmentawareness.com',
      { error: errSpy },
    );
    expect(unsupported.ok).toBe(false);
    if (!unsupported.ok) {
      expect(unsupported.reason).toBe('unsupported_protocol_version');
      expect(unsupported.logLine).toContain('[os-bridge] unsupported protocol version:');
    }
    expect(errSpy).toHaveBeenCalledTimes(1);
  });

  it('writes ONLY environment.solarHours (Decision 1), omits netAreaSqm unless exceeding gross (Extra a), and sets fflAhdM null on GEM-15/EGM96 (Extra b)', () => {
    const woodlea = getGoldenWoodleaProject();
    const preview = buildMapLabSyncPreview({
      project: woodlea,
      hasFallbackCoordinates: false,
      sitePolygon: WOODLEA_POLYGON,
      demGrid: makeDemGrid({ sourceType: 'gem15', verticalDatum: 'EGM96' }),
      cutFillStats: SAMPLE_CUT_FILL,
      padSolarAudits: SAMPLE_SOLAR,
      nowIso: '2026-12-03T12:00:00.000Z',
    });

    expect(preview).not.toBeNull();
    expect(preview?.mode).toBe('full-owned');

    // Owned sections only: site, environment, terrain, provenance
    expect(Object.keys(preview!.patch).sort()).toEqual([
      'environment',
      'provenance',
      'site',
      'terrain',
    ]);

    // Decision 1: ONLY environment.solarHours — NEVER floodOverlay, windRegion, climateZone, bal
    expect(preview?.patch.environment).toEqual({ solarHours: 7.5 });
    expect(preview?.patch.provenance?.['environment.solarHours']?.source).toContain('21 June');
    expect('floodOverlay' in (preview?.patch.environment ?? {})).toBe(false);
    expect('windRegion' in (preview?.patch.environment ?? {})).toBe(false);
    expect('climateZone' in (preview?.patch.environment ?? {})).toBe(false);
    expect('bal' in (preview?.patch.environment ?? {})).toBe(false);

    // Extra change (a): netAreaSqm omitted when existing netAreaSqm is null or <= grossAreaSqm
    expect(preview?.site.clearsNetAreaSqm).toBe(false);
    expect('netAreaSqm' in (preview?.patch.site ?? {})).toBe(false);
    expect(preview?.patch.site?.grossAreaSqm).toBe(452.4);
    expect(preview?.patch.site?.lotPlan).toBe('1874\\PS747845');
    expect(preview?.patch.site?.lga).toBe('City of Melton');
    expect(preview?.patch.site?.address).toBe(woodlea.site.address);
    expect(preview?.patch.site?.mgaZone).toBe(55);

    // Extra change (b): GEM-15 / EGM96 writes fflAhdM: null
    expect(preview?.terrain?.isAhd).toBe(false);
    expect(preview?.patch.terrain).toEqual({
      cutM3: 185,
      fillM3: 142,
      netBalanceM3: 42,
      fflAhdM: null,
    });

    // Strict lab-contract validation + desktop applyProjectPatch preserves unowned sections and bal
    const patchCheck = validateProjectPatchV2(preview!.patch, { writerId: APP_ID, strict: true });
    expect(patchCheck.ok).toBe(true);

    const msg = buildMapLabPatchMessage({
      projectId: woodlea.identity.id,
      patch: preview!.patch,
      baseRevision: woodlea.identity.revision,
    });
    expect(msg).not.toBeNull();
    expect(validateChildToHostMessage(msg, { senderId: APP_ID }).ok).toBe(true);
    expect(measureUtf8JsonBytes(msg)!).toBeLessThan(MAX_BRIDGE_MESSAGE_BYTES);

    const applied = applyProjectPatch(woodlea, preview!.patch, APP_ID, {
      baseRevision: woodlea.identity.revision,
    });
    expect(applied.ok).toBe(true);
    if (applied.ok) {
      expect(applied.revision).toBe(2);
      expect(applied.project.identity.name).toBe(woodlea.identity.name);
      expect(applied.project.design).toEqual(woodlea.design);
      expect(applied.project.feasibility).toEqual(woodlea.feasibility);
      expect(applied.project.environment.bal).toBe('BAL-LOW');
      expect(applied.project.environment.floodOverlay).toBeNull();
      expect(applied.project.environment.windRegion).toBeNull();
      expect(applied.project.environment.climateZone).toBeNull();
      expect(applied.project.environment.solarHours).toBe(7.5);
      expect(applied.project.terrain.fflAhdM).toBeNull();
    }
  });

  it('writes numeric terrain.fflAhdM ONLY when elevation source is AHD (Extra b)', () => {
    const woodlea = getGoldenWoodleaProject();
    const previewAhd = buildMapLabSyncPreview({
      project: woodlea,
      hasFallbackCoordinates: false,
      sitePolygon: WOODLEA_POLYGON,
      demGrid: makeDemGrid({
        sourceType: 'qld-lidar',
        sourceLabel: 'QLD Public LiDAR (0.5m)',
        verticalDatum: 'AHD',
      }),
      cutFillStats: SAMPLE_CUT_FILL,
      padSolarAudits: SAMPLE_SOLAR,
    });

    expect(previewAhd?.terrain?.isAhd).toBe(true);
    expect(previewAhd?.patch.terrain?.fflAhdM).toBe(112.84);

    // Local GeoTIFF with LOCAL datum must still emit null
    const previewLocal = buildMapLabSyncPreview({
      project: woodlea,
      hasFallbackCoordinates: false,
      sitePolygon: WOODLEA_POLYGON,
      demGrid: makeDemGrid({
        sourceType: 'local-geotiff',
        sourceLabel: 'drone.tif',
        verticalDatum: 'LOCAL',
      }),
      cutFillStats: SAMPLE_CUT_FILL,
      padSolarAudits: SAMPLE_SOLAR,
    });
    expect(previewLocal?.terrain?.isAhd).toBe(false);
    expect(previewLocal?.patch.terrain?.fflAhdM).toBeNull();
  });

  it('clears site.netAreaSqm to null ONLY when existing netAreaSqm exceeds new grossAreaSqm (Extra a)', () => {
    const projectWithLargeNet = getGoldenWoodleaProject();
    projectWithLargeNet.site.grossAreaSqm = 2000;
    projectWithLargeNet.site.netAreaSqm = 1600;

    const preview = buildMapLabSyncPreview({
      project: projectWithLargeNet,
      hasFallbackCoordinates: false,
      sitePolygon: WOODLEA_POLYGON,
      demGrid: makeDemGrid({ polygonAreaM2: 452.4 }),
      cutFillStats: SAMPLE_CUT_FILL,
      padSolarAudits: SAMPLE_SOLAR,
    });

    expect(preview?.site.clearsNetAreaSqm).toBe(true);
    expect(preview?.site.priorNetAreaSqm).toBe(1600);
    expect(preview?.patch.site?.grossAreaSqm).toBe(452.4);
    expect(preview?.patch.site?.netAreaSqm).toBeNull();

    const applied = applyProjectPatch(projectWithLargeNet, preview!.patch, APP_ID, {
      baseRevision: projectWithLargeNet.identity.revision,
    });
    expect(applied.ok).toBe(true);
    if (applied.ok) {
      expect(applied.project.site.grossAreaSqm).toBe(452.4);
      expect(applied.project.site.netAreaSqm).toBeNull();
    }

    // When existing netAreaSqm (300) <= new grossAreaSqm (452.4), leave it completely untouched
    const projectWithSmallerNet = getGoldenWoodleaProject();
    projectWithSmallerNet.site.grossAreaSqm = 448;
    projectWithSmallerNet.site.netAreaSqm = 300;

    const previewKeep = buildMapLabSyncPreview({
      project: projectWithSmallerNet,
      hasFallbackCoordinates: false,
      sitePolygon: WOODLEA_POLYGON,
      demGrid: makeDemGrid({ polygonAreaM2: 452.4 }),
      cutFillStats: SAMPLE_CUT_FILL,
      padSolarAudits: SAMPLE_SOLAR,
    });
    expect(previewKeep?.site.clearsNetAreaSqm).toBe(false);
    expect('netAreaSqm' in (previewKeep?.patch.site ?? {})).toBe(false);

    const appliedKeep = applyProjectPatch(projectWithSmallerNet, previewKeep!.patch, APP_ID, {
      baseRevision: projectWithSmallerNet.identity.revision,
    });
    expect(appliedKeep.ok).toBe(true);
    if (appliedKeep.ok) {
      expect(appliedKeep.project.site.netAreaSqm).toBe(300);
    }
  });

  it('enforces Decision 2 constrained fallback-coords unlock: site-only patch first, no environment or terrain until ack', () => {
    const bayside = getGoldenBaysideProject();
    expect(bayside.site.coordinates).toBeNull();

    const preview = buildMapLabSyncPreview({
      project: bayside,
      hasFallbackCoordinates: true,
      sitePolygon: WOODLEA_POLYGON,
      demGrid: makeDemGrid(),
      cutFillStats: SAMPLE_CUT_FILL,
      padSolarAudits: SAMPLE_SOLAR,
    });

    expect(preview).not.toBeNull();
    expect(preview?.mode).toBe('site-only-unlock');
    expect(preview?.environment).toBeNull();
    expect(preview?.terrain).toBeNull();
    expect(preview?.deferredEnvironmentAndTerrain).toBe(true);
    expect(preview?.patch.environment).toBeUndefined();
    expect(preview?.patch.terrain).toBeUndefined();
    expect(isSiteLocationUnlockPatch(preview!.patch)).toBe(true);

    // Rejects any patch touching environment/terrain or outside Australia as an unlock patch
    expect(
      isSiteLocationUnlockPatch({
        site: { coordinates: { lat: -37.717, lng: 144.664 } },
        terrain: { cutM3: 100 },
      }),
    ).toBe(false);
    expect(
      isSiteLocationUnlockPatch({
        site: { coordinates: { lat: 51.5, lng: -0.12 } },
      }),
    ).toBe(false);
    expect(
      isSiteLocationUnlockPatch({
        terrain: { cutM3: 100 },
      }),
    ).toBe(false);
  });

  it('maps VIC LGA codes cleanly and formats OS_PATCH_REJECTED notices in plain Australian English', () => {
    expect(resolveVicLgaName('344')).toBe('City of Melton');
    expect(resolveVicLgaName('Brisbane City Council')).toBe('Brisbane City Council');
    expect(resolveVicLgaName('9999')).toBeNull();

    expect(
      formatPatchRejectedNotice({
        protocolVersion: '2.0',
        type: 'OS_PATCH_REJECTED',
        projectId: 'p1',
        reason: 'stale_revision',
        rejectedPaths: ['identity.revision'],
        revision: 4,
      }),
    ).toContain('revision 4');

    expect(
      formatPatchRejectedNotice({
        protocolVersion: '2.0',
        type: 'OS_PATCH_REJECTED',
        projectId: 'p1',
        reason: 'unauthorised_section',
        rejectedPaths: ['feasibility'],
        revision: 4,
      }),
    ).toContain('site, environment and terrain');
  });
});
