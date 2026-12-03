import type { Map as MapLibreMap } from 'maplibre-gl';
import {
  fetchActParcelAtPoint,
  fetchNswParcelAtPoint,
  fetchNtParcelAtPoint,
  fetchQldParcelAtPoint,
  fetchTasParcelAtPoint,
  fetchWaParcelAtPoint,
} from './auCadastreClient';
import { fetchVicmapParcelAtPoint } from './vicmapClient';
import type { AustralianStateCode, ParcelInfo } from '../types/terrain';

export interface StateParcelHit {
  ring: [number, number][];
  name: string;
  parcel: ParcelInfo;
  state: AustralianStateCode;
}

export interface StateOverlayProvider {
  state: AustralianStateCode;
  name: string;
  agency: string;
  status: 'live' | 'visual-only' | 'ready';
  supportsParcelSnap: boolean;
  supportsVisualParcelLines: boolean;
  /** Approximate geographic extent [minLng, minLat, maxLng, maxLat] */
  bounds: [number, number, number, number];
  /** Optional free WFS / REST parcel boundary lookup at a clicked WGS84 coordinate */
  fetchParcelAtPoint?: (lng: number, lat: number) => Promise<StateParcelHit | null>;
  /** Optional hook to register state-specific WMS/REST/vector cadastre overlay layers on MapLibre */
  registerBasemapOverlays?: (map: MapLibreMap) => void;
}

/**
 * Australia-wide StateOverlayRegistry keyed by Australian state/territory code.
 * - Live 1-Click Parcel Snap + Vector Lot Boundaries: VIC, NSW, QLD, WA, TAS, ACT, NT
 * - Live Visual Lot Boundary Overlay: ALL 8 States & Territories (incl. SA via Location SA PLB_Parcel_Lots)
 */
export const StateOverlayRegistry: Record<AustralianStateCode, StateOverlayProvider> = {
  VIC: {
    state: 'VIC',
    name: 'Victoria',
    agency: 'DataVic Vicmap WFS',
    status: 'live',
    supportsParcelSnap: true,
    supportsVisualParcelLines: true,
    bounds: [140.96, -39.2, 150.0, -33.98],
    fetchParcelAtPoint: async (lng, lat) => {
      const hit = await fetchVicmapParcelAtPoint(lng, lat);
      return hit ? { ...hit, state: 'VIC' } : null;
    },
  },
  NSW: {
    state: 'NSW',
    name: 'New South Wales',
    agency: 'NSW Spatial Services',
    status: 'live',
    supportsParcelSnap: true,
    supportsVisualParcelLines: true,
    bounds: [140.99, -37.55, 153.65, -28.15],
    fetchParcelAtPoint: fetchNswParcelAtPoint,
  },
  QLD: {
    state: 'QLD',
    name: 'Queensland',
    agency: 'QLD Spatial (QSpatial DCDB)',
    status: 'live',
    supportsParcelSnap: true,
    supportsVisualParcelLines: true,
    bounds: [137.99, -29.2, 153.6, -10.0],
    fetchParcelAtPoint: fetchQldParcelAtPoint,
  },
  WA: {
    state: 'WA',
    name: 'Western Australia',
    agency: 'Landgate SLIP',
    status: 'live',
    supportsParcelSnap: true,
    supportsVisualParcelLines: true,
    bounds: [112.9, -35.2, 129.0, -13.6],
    fetchParcelAtPoint: fetchWaParcelAtPoint,
  },
  SA: {
    state: 'SA',
    name: 'South Australia',
    agency: 'Location SA / Land Services SA',
    status: 'visual-only',
    supportsParcelSnap: false,
    supportsVisualParcelLines: true,
    bounds: [129.0, -38.1, 141.0, -25.99],
  },
  TAS: {
    state: 'TAS',
    name: 'Tasmania',
    agency: 'theLIST Tasmania',
    status: 'live',
    supportsParcelSnap: true,
    supportsVisualParcelLines: true,
    bounds: [143.8, -43.7, 148.5, -39.5],
    fetchParcelAtPoint: fetchTasParcelAtPoint,
  },
  ACT: {
    state: 'ACT',
    name: 'Australian Capital Territory',
    agency: 'ACTmapi Open Data',
    status: 'live',
    supportsParcelSnap: true,
    supportsVisualParcelLines: true,
    bounds: [148.76, -35.93, 149.4, -35.12],
    fetchParcelAtPoint: fetchActParcelAtPoint,
  },
  NT: {
    state: 'NT',
    name: 'Northern Territory',
    agency: 'NT LIS Cadastre',
    status: 'live',
    supportsParcelSnap: true,
    supportsVisualParcelLines: true,
    bounds: [129.0, -26.0, 138.0, -10.9],
    fetchParcelAtPoint: fetchNtParcelAtPoint,
  },
};

/** Piecewise approximation of the QLD/NSW border (29°S west of 149°E, Dumaresq/Tweed to Point Danger -28.165°S) */
function qldSouthBorderLat(lng: number): number {
  if (lng <= 149.0) return -29.0;
  if (lng <= 152.0) return -29.0 + ((lng - 149.0) / 3.0) * 0.65; // -29.0 -> -28.35
  return -28.35 + ((lng - 152.0) / 1.55) * 0.185; // -28.35 -> -28.165
}

/** Piecewise approximation of the VIC/NSW border (Murray River + Black-Allan Line to Cape Howe) */
function vicNorthBorderLat(lng: number): number {
  if (lng <= 142.2) return -34.02 - Math.max(0, lng - 141.0) * 0.14;
  if (lng <= 144.75) return -34.19 - ((lng - 142.2) / 2.55) * 1.93; // -> -36.12 near Echuca
  if (lng <= 146.92) return -36.12 + ((lng - 144.75) / 2.17) * 0.04; // -> -36.08 Albury-Wodonga
  if (lng <= 148.2) return -36.08 - ((lng - 146.92) / 1.28) * 0.72; // -> -36.80 Headwaters
  return -36.8 - ((lng - 148.2) / 1.776) * 0.705; // Black-Allan Line -> -37.505 Cape Howe
}

/**
 * Resolves the Australian state/territory for a WGS84 [lng, lat] point (ordered specifically
 * to disambiguate ACT inside NSW, Tasmania across Bass Strait, QLD/NSW Tweed border, and VIC/NSW Murray border).
 */
export function detectAustralianState(lng: number, lat: number): AustralianStateCode | null {
  if (lng < 112.5 || lng > 154.5 || lat < -44.2 || lat > -9.5) return null;

  // ACT (enclave inside NSW)
  if (lng >= 148.76 && lng <= 149.4 && lat >= -35.93 && lat <= -35.12) return 'ACT';
  // Tasmania (south of Bass Strait)
  if (lat <= -39.4 && lng >= 143.5 && lng <= 148.8) return 'TAS';
  // Western Australia (west of 129°E)
  if (lng < 129.0) return 'WA';
  // Northern Territory (129°E–138°E, north of 26°S)
  if (lng >= 129.0 && lng < 138.0 && lat > -26.0) return 'NT';
  // South Australia (129°E–141°E, south of 26°S)
  if (lng >= 129.0 && lng < 141.0 && lat <= -26.0) return 'SA';
  // Queensland (east of 138°E, north of QLD/NSW border)
  if (lng >= 138.0 && lat > qldSouthBorderLat(lng)) return 'QLD';
  // Victoria (south of Murray River & Black-Allan Line)
  if (lng >= 140.96 && lng <= 150.0 && lat <= vicNorthBorderLat(lng)) return 'VIC';
  // Remaining mainland east of 141°E
  return 'NSW';
}

/**
 * Returns the primary state plus any adjacent border-zone state(s) for seamless parcel resolution
 * in border towns (Albury-Wodonga, Coolangatta-Tweed, Canberra-Queanbeyan, Mildura-Buronga, etc.).
 */
function getCandidateStatesAtPoint(lng: number, lat: number): AustralianStateCode[] {
  const primary = detectAustralianState(lng, lat);
  if (!primary) return [];

  const list: AustralianStateCode[] = [primary];
  const pushUnique = (s: AustralianStateCode) => {
    if (!list.includes(s)) list.push(s);
  };

  // ACT enclave sits right beside Queanbeyan / Sutton NSW
  if (primary === 'ACT') {
    pushUnique('NSW');
  } else if (lng >= 148.6 && lng <= 149.55 && lat >= -36.05 && lat <= -35.0) {
    pushUnique('ACT');
  }

  // QLD / NSW border corridor
  if (lng >= 140.8 && Math.abs(lat - qldSouthBorderLat(lng)) <= 0.45) {
    if (primary === 'QLD') pushUnique('NSW');
    if (primary === 'NSW') pushUnique('QLD');
  }

  // VIC / NSW Murray + Black-Allan border corridor
  if (lng >= 140.8 && lng <= 150.2 && Math.abs(lat - vicNorthBorderLat(lng)) <= 0.45) {
    if (primary === 'VIC') pushUnique('NSW');
    if (primary === 'NSW') pushUnique('VIC');
  }

  // Straight meridian / parallel state borders
  if (Math.abs(lng - 141.0) <= 0.15 && lat <= -26.0) {
    if (primary === 'SA') {
      pushUnique(lat <= -34.0 ? 'VIC' : 'NSW');
    } else if (primary === 'VIC' || primary === 'NSW') {
      pushUnique('SA');
    }
  }
  if (Math.abs(lng - 138.0) <= 0.15 && lat > -26.2) {
    if (primary === 'NT') pushUnique('QLD');
    if (primary === 'QLD') pushUnique('NT');
  }
  if (Math.abs(lng - 129.0) <= 0.15) {
    if (primary === 'WA') pushUnique(lat > -26.0 ? 'NT' : 'SA');
    if (primary === 'NT' || primary === 'SA') pushUnique('WA');
  }
  if (Math.abs(lat - -26.0) <= 0.15 && lng >= 129.0 && lng <= 138.2) {
    if (primary === 'SA') pushUnique('NT');
    if (primary === 'NT') pushUnique('SA');
  }

  return list;
}

export function detectStateForPolygon(ringWgs84: [number, number][]): AustralianStateCode | null {
  if (ringWgs84.length === 0) return null;
  let sumLng = 0;
  let sumLat = 0;
  for (const [lng, lat] of ringWgs84) {
    sumLng += lng;
    sumLat += lat;
  }
  return detectAustralianState(sumLng / ringWgs84.length, sumLat / ringWgs84.length);
}

export function getStateOverlayProvider(
  state: AustralianStateCode | null,
): StateOverlayProvider | null {
  return state ? StateOverlayRegistry[state] : null;
}

/**
 * Dispatches universal Australia-wide 1-click parcel snap through StateOverlayRegistry,
 * automatically falling back across nearby state borders when clicking in border towns.
 */
export async function fetchStateParcelAtPoint(
  lng: number,
  lat: number,
): Promise<StateParcelHit | null> {
  const candidates = getCandidateStatesAtPoint(lng, lat);
  if (candidates.length === 0) {
    throw new Error('Click inside Australia to snap a parcel or outline a site.');
  }

  const primaryState = candidates[0];
  const liveCandidates = candidates.filter((st) => {
    const p = StateOverlayRegistry[st];
    return p.supportsParcelSnap && typeof p.fetchParcelAtPoint === 'function';
  });

  if (liveCandidates.length === 0) {
    if (primaryState === 'SA') {
      throw new Error(
        'South Australia displays live parcel outlines on the map, but Land Services SA restricts open vector polygon downloads — trace the lot with Draw Polygon or Rectangle.',
      );
    }
    const provider = StateOverlayRegistry[primaryState];
    throw new Error(
      `1-click parcel snap is unavailable in ${primaryState} (${provider.agency}). Use Draw Polygon or Rectangle.`,
    );
  }

  let lastError: Error | null = null;
  for (const state of liveCandidates) {
    const provider = StateOverlayRegistry[state];
    try {
      const hit = await provider.fetchParcelAtPoint!(lng, lat);
      if (hit) return hit;
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }

  if (lastError) {
    throw new Error(`${primaryState} cadastre lookup failed: ${lastError.message}`);
  }
  return null;
}
