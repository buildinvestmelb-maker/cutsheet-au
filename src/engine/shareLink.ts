import { validateSimplePolygonWgs84 } from './crs';
import type { CivilCostRates, CutFillParams, DesignPad, SitePolygon } from '../types/terrain';

interface SharedSitePayload {
  v: 1;
  n?: string;
  r: [number, number][];
  cf?: Partial<CutFillParams>;
  cr?: Partial<CivilCostRates>;
  pads?: DesignPad[];
}

const VALID_GRADING_MODES = new Set<CutFillParams['gradingMode']>([
  'best-fit',
  'max-grade',
  'flat-pad',
  'auto-terrace',
]);

function toBase64Url(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(b64: string): string {
  const norm = b64.replace(/-/g, '+').replace(/_/g, '/');
  const padded = norm + '='.repeat((4 - (norm.length % 4)) % 4);
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function finiteClamp(val: unknown, min: number, max: number): number | undefined {
  if (typeof val !== 'number' || !Number.isFinite(val)) return undefined;
  return Math.max(min, Math.min(max, val));
}

function sanitizeCutFillParams(raw: unknown): Partial<CutFillParams> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const out: Partial<CutFillParams> = {};
  const ratio = finiteClamp(obj.targetRatio, 0.5, 2.5);
  if (ratio !== undefined) out.targetRatio = ratio;
  if (
    typeof obj.gradingMode === 'string' &&
    VALID_GRADING_MODES.has(obj.gradingMode as CutFillParams['gradingMode'])
  ) {
    out.gradingMode = obj.gradingMode as CutFillParams['gradingMode'];
  }
  const maxGrade = finiteClamp(obj.maxGradePct, 0.5, 20);
  if (maxGrade !== undefined) out.maxGradePct = maxGrade;
  const benchW = finiteClamp(obj.terraceBenchWidthM, 8, 120);
  if (benchW !== undefined) out.terraceBenchWidthM = benchW;
  const maxWall = finiteClamp(obj.terraceMaxWallM, 0.3, 6.0);
  if (maxWall !== undefined) out.terraceMaxWallM = maxWall;
  return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizeCostRates(raw: unknown): Partial<CivilCostRates> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const out: Partial<CivilCostRates> = {};
  const keys: (keyof CivilCostRates)[] = [
    'bulkCutToFillAudPerM3',
    'spoilExportAudPerM3',
    'fillImportAudPerM3',
    'rockAllowancePct',
    'rockExtraAudPerM3',
    'topsoilStripAudPerM2',
    'retainingWallAudPerM2',
    'targetLotsPerHa',
  ];
  for (const k of keys) {
    const maxVal = k === 'rockAllowancePct' ? 100 : k === 'targetLotsPerHa' ? 120 : 10000;
    const v = finiteClamp(obj[k], 0, maxVal);
    if (v !== undefined) out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizeDesignPads(raw: unknown): DesignPad[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const pads: DesignPad[] = [];
  for (const item of raw.slice(0, 24)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const p = item as Record<string, unknown>;
    const ce = finiteClamp(p.centerEasting, -1e7, 1e7);
    const cn = finiteClamp(p.centerNorthing, -1e7, 2e7);
    const u = finiteClamp(p.u, 0, 1);
    const v = finiteClamp(p.v, 0, 1);
    const widthM = finiteClamp(p.widthM, 4, 500);
    const depthM = finiteClamp(p.depthM, 4, 500);
    const rotationDeg = finiteClamp(p.rotationDeg, -180, 180) ?? 0;
    const targetElevationM = finiteClamp(p.targetElevationM, -100, 3000);
    const cutBatterRatio = finiteClamp(p.cutBatterRatio, 0, 10) ?? 2;
    const fillBatterRatio = finiteClamp(p.fillBatterRatio, 0, 10) ?? 2;
    if (
      ce === undefined ||
      cn === undefined ||
      u === undefined ||
      v === undefined ||
      widthM === undefined ||
      depthM === undefined ||
      targetElevationM === undefined
    ) {
      continue;
    }
    const id =
      typeof p.id === 'string' && p.id.trim().length > 0
        ? p.id.trim().slice(0, 48)
        : `pad-${pads.length + 1}`;
    const name =
      typeof p.name === 'string' && p.name.trim().length > 0
        ? p.name.trim().slice(0, 48)
        : `Pad ${pads.length + 1}`;
    pads.push({
      id,
      name,
      centerEasting: ce,
      centerNorthing: cn,
      u,
      v,
      widthM,
      depthM,
      rotationDeg,
      targetElevationM,
      cutBatterRatio,
      fillBatterRatio,
    });
  }
  return pads.length > 0 ? pads : undefined;
}

const SESSION_STORAGE_KEY = 'cutsheet_au_session_v1';

export interface DecodedSiteState {
  sitePolygon: SitePolygon;
  cutFillParams?: Partial<CutFillParams>;
  costRates?: Partial<CivilCostRates>;
  designPads?: DesignPad[];
}

export function encodeSitePayload(options: {
  sitePolygon: SitePolygon;
  cutFillParams: CutFillParams;
  costRates: CivilCostRates;
  designPads?: DesignPad[];
}): string {
  const compactRing: [number, number][] = options.sitePolygon.ring.map(([lng, lat]) => [
    Math.round(lng * 1e5) / 1e5,
    Math.round(lat * 1e5) / 1e5,
  ]);

  const compactPads = options.designPads?.slice(0, 16).map((p) => ({
    ...p,
    centerEasting: Math.round(p.centerEasting * 100) / 100,
    centerNorthing: Math.round(p.centerNorthing * 100) / 100,
    u: Math.round(p.u * 10000) / 10000,
    v: Math.round(p.v * 10000) / 10000,
    targetElevationM: Math.round(p.targetElevationM * 100) / 100,
  }));

  const payload: SharedSitePayload = {
    v: 1,
    n: options.sitePolygon.name,
    r: compactRing,
    cf: options.cutFillParams,
    cr: options.costRates,
    ...(compactPads && compactPads.length > 0 ? { pads: compactPads } : {}),
  };

  return toBase64Url(JSON.stringify(payload));
}

export function decodeSitePayload(encoded: string): DecodedSiteState | null {
  try {
    if (!encoded || encoded.length > 32768 || !/^[A-Za-z0-9_-]+$/.test(encoded)) return null;

    const raw = JSON.parse(fromBase64Url(encoded)) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const obj = raw as Record<string, unknown>;
    if (!Array.isArray(obj.r) || obj.r.length < 3 || obj.r.length > 256) return null;

    const ring: [number, number][] = [];
    for (const pt of obj.r) {
      if (!Array.isArray(pt) || pt.length < 2) return null;
      const lng = typeof pt[0] === 'number' ? pt[0] : Number.NaN;
      const lat = typeof pt[1] === 'number' ? pt[1] : Number.NaN;
      if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
      if (lng < -180 || lng > 180 || lat < -85 || lat > 85) return null;
      ring.push([lng, lat]);
    }

    const validation = validateSimplePolygonWgs84(ring);
    if (!validation.valid) return null;

    const safeName =
      typeof obj.n === 'string' && obj.n.trim().length > 0
        ? obj.n.trim().slice(0, 120)
        : 'Shared CutSheet Site';

    return {
      sitePolygon: { ring, name: safeName },
      cutFillParams: sanitizeCutFillParams(obj.cf),
      costRates: sanitizeCostRates(obj.cr),
      designPads: sanitizeDesignPads(obj.pads),
    };
  } catch {
    return null;
  }
}

/**
 * Encodes the active site polygon, grading settings, custom pads, and civil cost rates into a zero-backend shareable URL.
 */
export function buildShareableSiteUrl(options: {
  sitePolygon: SitePolygon;
  cutFillParams: CutFillParams;
  costRates: CivilCostRates;
  designPads?: DesignPad[];
}): string {
  const encoded = encodeSitePayload(options);
  const base = `${window.location.origin}${window.location.pathname}`;
  return `${base}#site=${encoded}`;
}

/**
 * Strictly validates and decodes a shared `#site=...` hash payload on app load / hashchange.
 * Rejects malformed types, out-of-range WGS84 bounds, self-intersecting bowties, and non-string names.
 */
export function parseSharedSiteFromHash(): DecodedSiteState | null {
  try {
    const hash = window.location.hash;
    if (!hash || !hash.includes('site=')) return null;
    const match = hash.match(/site=([A-Za-z0-9_-]+)/);
    if (!match) return null;
    return decodeSitePayload(match[1]);
  } catch {
    return null;
  }
}

/**
 * Persists the active site state in browser sessionStorage so a tab reload restores the exact
 * site boundary, grading settings, cost rates, and custom pads cleanly without leaking into incognito tabs.
 */
export function saveSiteSession(options: {
  sitePolygon: SitePolygon;
  cutFillParams: CutFillParams;
  costRates: CivilCostRates;
  designPads?: DesignPad[];
}): void {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return;
    const encoded = encodeSitePayload(options);
    window.sessionStorage.setItem(SESSION_STORAGE_KEY, encoded);
  } catch {
    // Ignore storage quota or private-mode restriction errors
  }
}

export function loadSiteSession(): DecodedSiteState | null {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return null;
    const raw = window.sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    return decodeSitePayload(raw);
  } catch {
    return null;
  }
}

export function clearSiteSession(): void {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return;
    window.sessionStorage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    // Ignore storage access errors
  }
}

/**
 * Builds a deep-link to Geoscience Australia's ELVIS LiDAR portal pre-positioned for free 1m LiDAR download.
 */
export function buildElvisPortalUrl(ringWgs84: [number, number][] | null): string {
  if (!ringWgs84 || ringWgs84.length === 0) {
    return 'https://elevation.fsdf.org.au/';
  }
  let minLng = Infinity;
  let maxLng = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const [lng, lat] of ringWgs84) {
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  const cLng = ((minLng + maxLng) * 0.5).toFixed(5);
  const cLat = ((minLat + maxLat) * 0.5).toFixed(5);
  return `https://elevation.fsdf.org.au/?lat=${cLat}&lon=${cLng}&zoom=14`;
}
