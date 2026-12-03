import { validateSimplePolygonWgs84 } from './crs';
import type { SavedSiteRecord } from '../types/terrain';

const SAVED_SITES_KEY = 'cutsheet_au_saved_sites_v1';
const MAX_SAVED_SITES = 20;

function isRecordValid(raw: unknown): raw is SavedSiteRecord {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !r.id.trim()) return false;
  if (typeof r.name !== 'string' || !r.name.trim()) return false;
  if (!r.sitePolygon || typeof r.sitePolygon !== 'object') return false;
  const poly = r.sitePolygon as Record<string, unknown>;
  if (!Array.isArray(poly.ring) || poly.ring.length < 3) return false;
  const ring = poly.ring as [number, number][];
  if (!validateSimplePolygonWgs84(ring).valid) return false;
  if (!r.metrics || typeof r.metrics !== 'object') return false;
  return true;
}

export function loadSavedSites(): SavedSiteRecord[] {
  try {
    const raw = window.localStorage.getItem(SAVED_SITES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isRecordValid).slice(0, MAX_SAVED_SITES);
  } catch {
    return [];
  }
}

export function persistSavedSites(records: SavedSiteRecord[]): SavedSiteRecord[] {
  const trimmed = records.slice(0, MAX_SAVED_SITES);
  try {
    window.localStorage.setItem(SAVED_SITES_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota errors cleanly
  }
  return trimmed;
}

export function upsertSavedSite(record: SavedSiteRecord): SavedSiteRecord[] {
  const existing = loadSavedSites().filter((r) => r.id !== record.id);
  return persistSavedSites([record, ...existing]);
}

export function deleteSavedSite(id: string): SavedSiteRecord[] {
  const next = loadSavedSites().filter((r) => r.id !== id);
  return persistSavedSites(next);
}
