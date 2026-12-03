/* ================= Development Awareness · Golden Test Projects (Schema v2) =================
 * Browser-safe and Node-safe canonical golden project getters.
 * Values are drawn strictly from existing demo sites in Home.lab (Woodlea Lot 4218)
 * and Feaso.lab (Bayside Mid-Rise Apartments). No figures are invented; fields absent
 * from those demo sites are explicitly null, and every non-null value carries a
 * provenance entry naming its source.
 *
 * Verified byte-for-byte against golden/woodlea-lot-4218.v2.json and
 * golden/bayside-midrise.v2.json by tests/golden.test.mjs.
 */

export const GOLDEN_WOODLEA_ID = 'da-site-woodlea-vic';
export const GOLDEN_BAYSIDE_ID = 'da-site-bayside-vic';

const GOLDEN_TIMESTAMP = '2026-12-01T00:00:00.000Z';

const WOODLEA_PROJECT = Object.freeze({
  identity: {
    id: GOLDEN_WOODLEA_ID,
    name: 'Woodlea Pavilion Residence — Lot 4218',
    owner: null,
    revision: 1,
    schemaVersion: 2,
    createdAt: GOLDEN_TIMESTAMP,
    updatedAt: GOLDEN_TIMESTAMP,
  },
  site: {
    address: 'Lot 4218, Woodlea Estate, Aintree VIC 3336',
    lga: 'City of Melton',
    state: 'VIC',
    coordinates: {
      lat: -37.717,
      lng: 144.664,
    },
    mgaZone: 55,
    lotPlan: 'LOT4218\\PS842119',
    grossAreaSqm: 448,
    netAreaSqm: null,
  },
  environment: {
    bal: 'BAL-LOW',
    floodOverlay: null,
    windRegion: null,
    climateZone: null,
    solarHours: null,
  },
  terrain: {
    cutM3: null,
    fillM3: null,
    netBalanceM3: null,
    fflAhdM: null,
  },
  design: {
    yield: 1,
    gfaSqm: 241.4,
    nsaSqm: 212.4,
    siteCoveragePct: 55.5,
    heightM: 4.94,
    storeys: 1,
    carBays: 2,
    chosenOption: 'pavilion-4bed',
  },
  feasibility: {
    grvAud: null,
    tdcAud: null,
    buildCostPerSqmAud: null,
    rlvAud: null,
    marginPct: null,
  },
  documents: {
    items: [],
  },
  learning: {
    completedSkills: [],
  },
  provenance: {
    'identity.id': {
      actorKind: 'app',
      actorId: 'lab-os',
      at: GOLDEN_TIMESTAMP,
      source: 'development-awareness-website src/js/computer.js SITE_PRESETS[1] id',
      confidence: 'verified',
    },
    'identity.name': {
      actorKind: 'app',
      actorId: 'homelab-au',
      at: GOLDEN_TIMESTAMP,
      source: 'homelab-au src/components/pascal/HomeLabPascalStudio.tsx projectName default',
      confidence: 'verified',
    },
    'identity.revision': {
      actorKind: 'app',
      actorId: 'lab-os',
      at: GOLDEN_TIMESTAMP,
      source: 'lab-contract golden fixture initial revision',
      confidence: 'verified',
    },
    'identity.schemaVersion': {
      actorKind: 'app',
      actorId: 'lab-os',
      at: GOLDEN_TIMESTAMP,
      source: 'lab-contract Schema v2',
      confidence: 'verified',
    },
    'identity.createdAt': {
      actorKind: 'app',
      actorId: 'lab-os',
      at: GOLDEN_TIMESTAMP,
      source: 'lab-contract deterministic golden fixture timestamp',
      confidence: 'verified',
    },
    'identity.updatedAt': {
      actorKind: 'app',
      actorId: 'lab-os',
      at: GOLDEN_TIMESTAMP,
      source: 'lab-contract deterministic golden fixture timestamp',
      confidence: 'verified',
    },
    'site.address': {
      actorKind: 'app',
      actorId: 'homelab-au',
      at: GOLDEN_TIMESTAMP,
      source: 'homelab-au src/components/pascal/HomeLabPascalStudio.tsx DEFAULT_LOT.address',
      confidence: 'verified',
    },
    'site.lga': {
      actorKind: 'app',
      actorId: 'homelab-au',
      at: GOLDEN_TIMESTAMP,
      source: 'homelab-au src/data/tradingEstates.ts vic-woodlea.lga',
      confidence: 'verified',
    },
    'site.state': {
      actorKind: 'app',
      actorId: 'homelab-au',
      at: GOLDEN_TIMESTAMP,
      source: 'homelab-au src/components/pascal/HomeLabPascalStudio.tsx DEFAULT_LOT.state',
      confidence: 'verified',
    },
    'site.coordinates': {
      actorKind: 'app',
      actorId: 'homelab-au',
      at: GOLDEN_TIMESTAMP,
      source: 'homelab-au src/data/tradingEstates.ts vic-woodlea (lat, lng)',
      confidence: 'verified',
    },
    'site.mgaZone': {
      actorKind: 'app',
      actorId: 'homelab-au',
      at: GOLDEN_TIMESTAMP,
      source: 'Derived via getMga2020FromLng(144.664) from homelab-au vic-woodlea.lng',
      confidence: 'verified',
    },
    'site.lotPlan': {
      actorKind: 'app',
      actorId: 'homelab-au',
      at: GOLDEN_TIMESTAMP,
      source: 'homelab-au src/components/pascal/HomeLabPascalStudio.tsx DEFAULT_LOT.parcelId',
      confidence: 'verified',
    },
    'site.grossAreaSqm': {
      actorKind: 'app',
      actorId: 'homelab-au',
      at: GOLDEN_TIMESTAMP,
      source: 'homelab-au DEFAULT_LOT 14.0 m x 32.0 m (evaluateDualGateCompliance report.lotAreaSqm)',
      confidence: 'verified',
    },
    'environment.bal': {
      actorKind: 'app',
      actorId: 'homelab-au',
      at: GOLDEN_TIMESTAMP,
      source: 'homelab-au src/components/pascal/HomeLabPascalStudio.tsx DEFAULT_LOT.balRating',
      confidence: 'verified',
    },
    'design.yield': {
      actorKind: 'app',
      actorId: 'homelab-au',
      at: GOLDEN_TIMESTAMP,
      source: 'homelab-au src/engines/cad/architecturalPresets.ts pavilion-4bed.dwellingCount',
      confidence: 'verified',
    },
    'design.gfaSqm': {
      actorKind: 'app',
      actorId: 'homelab-au',
      at: GOLDEN_TIMESTAMP,
      source: 'homelab-au computeSceneMetrics(DEFAULT_LOT, pavilion-4bed) totalGfaSqm',
      confidence: 'verified',
    },
    'design.nsaSqm': {
      actorKind: 'app',
      actorId: 'homelab-au',
      at: GOLDEN_TIMESTAMP,
      source: 'homelab-au src/bridge/useOSBridge.ts netSaleableAreaSqm (totalGfaSqm * 0.88)',
      confidence: 'high',
    },
    'design.siteCoveragePct': {
      actorKind: 'app',
      actorId: 'homelab-au',
      at: GOLDEN_TIMESTAMP,
      source: 'homelab-au evaluateDualGateCompliance(DEFAULT_LOT, vic-woodlea, pavilion-4bed) siteCoveragePct',
      confidence: 'verified',
    },
    'design.heightM': {
      actorKind: 'app',
      actorId: 'homelab-au',
      at: GOLDEN_TIMESTAMP,
      source: 'homelab-au evaluateDualGateCompliance(DEFAULT_LOT, vic-woodlea, pavilion-4bed) estimatedHeightM',
      confidence: 'verified',
    },
    'design.storeys': {
      actorKind: 'app',
      actorId: 'homelab-au',
      at: GOLDEN_TIMESTAMP,
      source: 'homelab-au createInitialDesignForEstate(vic-woodlea, DEFAULT_LOT) storeys',
      confidence: 'verified',
    },
    'design.carBays': {
      actorKind: 'app',
      actorId: 'homelab-au',
      at: GOLDEN_TIMESTAMP,
      source: 'homelab-au createInitialDesignForEstate carSpaces (2) and pavilion-4bed Double Garage',
      confidence: 'verified',
    },
    'design.chosenOption': {
      actorKind: 'app',
      actorId: 'homelab-au',
      at: GOLDEN_TIMESTAMP,
      source: 'homelab-au src/components/pascal/HomeLabPascalStudio.tsx initial typology preset',
      confidence: 'verified',
    },
  },
});

const BAYSIDE_PROJECT = Object.freeze({
  identity: {
    id: GOLDEN_BAYSIDE_ID,
    name: 'Bayside Mid-Rise Apartments (VIC)',
    owner: null,
    revision: 1,
    schemaVersion: 2,
    createdAt: GOLDEN_TIMESTAMP,
    updatedAt: GOLDEN_TIMESTAMP,
  },
  site: {
    address: '48 Nepean Hwy, Hampton VIC 3188',
    lga: 'Bayside City Council',
    state: 'VIC',
    coordinates: null,
    mgaZone: null,
    lotPlan: 'SPI 1\\TP 849201',
    grossAreaSqm: 2150,
    netAreaSqm: 1950,
  },
  environment: {
    bal: 'BAL-LOW',
    floodOverlay: false,
    windRegion: null,
    climateZone: null,
    solarHours: null,
  },
  terrain: {
    cutM3: 6400,
    fillM3: 400,
    netBalanceM3: 6000,
    fflAhdM: null,
  },
  design: {
    yield: 42,
    gfaSqm: 4480,
    nsaSqm: 3680,
    siteCoveragePct: null,
    heightM: null,
    storeys: 6,
    carBays: 54,
    chosenOption: null,
  },
  feasibility: {
    grvAud: 43890000,
    tdcAud: 37161453,
    buildCostPerSqmAud: 4350,
    rlvAud: 4289789,
    marginPct: 9.14,
  },
  documents: {
    items: [],
  },
  learning: {
    completedSkills: [],
  },
  provenance: {
    'identity.id': {
      actorKind: 'app',
      actorId: 'lab-os',
      at: GOLDEN_TIMESTAMP,
      source: 'development-awareness-website src/js/computer.js SITE_PRESETS[0] id',
      confidence: 'verified',
    },
    'identity.name': {
      actorKind: 'app',
      actorId: 'feasolab-au',
      at: GOLDEN_TIMESTAMP,
      source: 'feasolab-au src/engine/presets.ts createVicApartmentsPreset().projectName',
      confidence: 'verified',
    },
    'identity.revision': {
      actorKind: 'app',
      actorId: 'lab-os',
      at: GOLDEN_TIMESTAMP,
      source: 'lab-contract golden fixture initial revision',
      confidence: 'verified',
    },
    'identity.schemaVersion': {
      actorKind: 'app',
      actorId: 'lab-os',
      at: GOLDEN_TIMESTAMP,
      source: 'lab-contract Schema v2',
      confidence: 'verified',
    },
    'identity.createdAt': {
      actorKind: 'app',
      actorId: 'lab-os',
      at: GOLDEN_TIMESTAMP,
      source: 'lab-contract deterministic golden fixture timestamp',
      confidence: 'verified',
    },
    'identity.updatedAt': {
      actorKind: 'app',
      actorId: 'lab-os',
      at: GOLDEN_TIMESTAMP,
      source: 'lab-contract deterministic golden fixture timestamp',
      confidence: 'verified',
    },
    'site.address': {
      actorKind: 'app',
      actorId: 'feasolab-au',
      at: GOLDEN_TIMESTAMP,
      source: 'feasolab-au src/engine/presets.ts STATE_MARKET_PROFILES.VIC.metroSuburb',
      confidence: 'verified',
    },
    'site.lga': {
      actorKind: 'app',
      actorId: 'feasolab-au',
      at: GOLDEN_TIMESTAMP,
      source: 'feasolab-au src/engine/presets.ts STATE_MARKET_PROFILES.VIC.metroLga',
      confidence: 'verified',
    },
    'site.state': {
      actorKind: 'app',
      actorId: 'feasolab-au',
      at: GOLDEN_TIMESTAMP,
      source: 'feasolab-au src/engine/presets.ts createVicApartmentsPreset().state',
      confidence: 'verified',
    },
    'site.lotPlan': {
      actorKind: 'app',
      actorId: 'feasolab-au',
      at: GOLDEN_TIMESTAMP,
      source: 'feasolab-au src/engine/presets.ts createVicApartmentsPreset().parcelId',
      confidence: 'verified',
    },
    'site.grossAreaSqm': {
      actorKind: 'app',
      actorId: 'feasolab-au',
      at: GOLDEN_TIMESTAMP,
      source: 'feasolab-au src/engine/presets.ts createVicApartmentsPreset().grossAreaSqm',
      confidence: 'verified',
    },
    'site.netAreaSqm': {
      actorKind: 'app',
      actorId: 'feasolab-au',
      at: GOLDEN_TIMESTAMP,
      source: 'feasolab-au src/engine/presets.ts createVicApartmentsPreset().netDevelopableAreaSqm',
      confidence: 'verified',
    },
    'environment.bal': {
      actorKind: 'app',
      actorId: 'feasolab-au',
      at: GOLDEN_TIMESTAMP,
      source: 'feasolab-au src/engine/presets.ts createVicApartmentsPreset().environment.bushfireAttackLevel',
      confidence: 'verified',
    },
    'environment.floodOverlay': {
      actorKind: 'app',
      actorId: 'feasolab-au',
      at: GOLDEN_TIMESTAMP,
      source: 'feasolab-au src/engine/presets.ts createVicApartmentsPreset().environment.floodOverlay',
      confidence: 'verified',
    },
    'terrain.cutM3': {
      actorKind: 'app',
      actorId: 'feasolab-au',
      at: GOLDEN_TIMESTAMP,
      source: 'feasolab-au src/engine/presets.ts createVicApartmentsPreset().earthworks.cutM3',
      confidence: 'verified',
    },
    'terrain.fillM3': {
      actorKind: 'app',
      actorId: 'feasolab-au',
      at: GOLDEN_TIMESTAMP,
      source: 'feasolab-au src/engine/presets.ts createVicApartmentsPreset().earthworks.fillM3',
      confidence: 'verified',
    },
    'terrain.netBalanceM3': {
      actorKind: 'app',
      actorId: 'feasolab-au',
      at: GOLDEN_TIMESTAMP,
      source: 'feasolab-au src/engine/presets.ts createVicApartmentsPreset().earthworks.netSpoilM3',
      confidence: 'verified',
    },
    'design.yield': {
      actorKind: 'app',
      actorId: 'feasolab-au',
      at: GOLDEN_TIMESTAMP,
      source: 'feasolab-au src/engine/presets.ts createVicApartmentsPreset().stages[0].lotsOrUnits',
      confidence: 'verified',
    },
    'design.gfaSqm': {
      actorKind: 'app',
      actorId: 'feasolab-au',
      at: GOLDEN_TIMESTAMP,
      source: 'feasolab-au src/engine/presets.ts createVicApartmentsPreset().stages[0].gfaSqm',
      confidence: 'verified',
    },
    'design.nsaSqm': {
      actorKind: 'app',
      actorId: 'feasolab-au',
      at: GOLDEN_TIMESTAMP,
      source: 'feasolab-au src/engine/presets.ts createVicApartmentsPreset().stages[0].nsaSqm',
      confidence: 'verified',
    },
    'design.storeys': {
      actorKind: 'app',
      actorId: 'feasolab-au',
      at: GOLDEN_TIMESTAMP,
      source: 'feasolab-au src/engine/presets.ts createVicApartmentsPreset().storeys',
      confidence: 'verified',
    },
    'design.carBays': {
      actorKind: 'app',
      actorId: 'feasolab-au',
      at: GOLDEN_TIMESTAMP,
      source: 'feasolab-au src/engine/presets.ts createVicApartmentsPreset().stages[0].carBays',
      confidence: 'verified',
    },
    'feasibility.grvAud': {
      actorKind: 'app',
      actorId: 'feasolab-au',
      at: GOLDEN_TIMESTAMP,
      source: 'feasolab-au runCashflowModel(createVicApartmentsPreset()).grossRealisationAud',
      confidence: 'verified',
    },
    'feasibility.tdcAud': {
      actorKind: 'app',
      actorId: 'feasolab-au',
      at: GOLDEN_TIMESTAMP,
      source: 'feasolab-au runCashflowModel(createVicApartmentsPreset()).totalDevelopmentCostAud (rounded AUD)',
      confidence: 'verified',
    },
    'feasibility.buildCostPerSqmAud': {
      actorKind: 'app',
      actorId: 'feasolab-au',
      at: GOLDEN_TIMESTAMP,
      source: 'feasolab-au src/engine/presets.ts createVicApartmentsPreset().stages[0].constructionRatePerSqmAud',
      confidence: 'verified',
    },
    'feasibility.rlvAud': {
      actorKind: 'app',
      actorId: 'feasolab-au',
      at: GOLDEN_TIMESTAMP,
      source: 'feasolab-au solveResidualLandValue(createVicApartmentsPreset()).rlvAud (20% target margin)',
      confidence: 'verified',
    },
    'feasibility.marginPct': {
      actorKind: 'app',
      actorId: 'feasolab-au',
      at: GOLDEN_TIMESTAMP,
      source: 'feasolab-au runCashflowModel(createVicApartmentsPreset()).devMarginPct (2 d.p.)',
      confidence: 'verified',
    },
  },
});

export function getGoldenWoodleaProject() {
  return structuredClone(WOODLEA_PROJECT);
}

export function getGoldenBaysideProject() {
  return structuredClone(BAYSIDE_PROJECT);
}

export function getGoldenProjects() {
  return [getGoldenWoodleaProject(), getGoldenBaysideProject()];
}

export function getGoldenProjectById(id) {
  if (id === GOLDEN_WOODLEA_ID) return getGoldenWoodleaProject();
  if (id === GOLDEN_BAYSIDE_ID) return getGoldenBaysideProject();
  return null;
}
