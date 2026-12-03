/**
 * Zero-backend Australia-wide geocoder using OpenStreetMap Nominatim (`countrycodes=au`)
 * triggered strictly on explicit user submit/Enter (never per-keystroke), plus instant
 * local parsing of direct WGS84 coordinates.
 */

export interface AuSearchHit {
  id: string;
  primary: string;
  secondary: string;
  stateCode: string | null;
  lga?: string | null;
  kind: string;
  lng: number;
  lat: number;
  zoom: number;
  bounds?: [[number, number], [number, number]];
}

const STATE_ABBR: Record<string, string> = {
  'new south wales': 'NSW',
  victoria: 'VIC',
  queensland: 'QLD',
  'western australia': 'WA',
  'south australia': 'SA',
  tasmania: 'TAS',
  'australian capital territory': 'ACT',
  'northern territory': 'NT',
  nsw: 'NSW',
  vic: 'VIC',
  qld: 'QLD',
  wa: 'WA',
  sa: 'SA',
  tas: 'TAS',
  act: 'ACT',
  nt: 'NT',
};

function toStateCode(raw?: string): string | null {
  if (!raw) return null;
  return STATE_ABBR[raw.trim().toLowerCase()] ?? null;
}

/**
 * Parses direct lat/lng coordinates (supports `lat, lng` or `lng, lat` in Australia).
 */
export function parseCoordinateQuery(raw: string): AuSearchHit | null {
  const trimmed = raw.trim();
  const match = trimmed.match(/^(-?\d+(?:\.\d+)?)\s*[,\s]\s*(-?\d+(?:\.\d+)?)$/);
  if (!match) return null;

  const a = Number(match[1]);
  const b = Number(match[2]);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;

  const isLatFirst = Math.abs(a) <= 90 && Math.abs(b) > 90;
  const lat = isLatFirst ? a : Math.abs(a) <= 90 && a < 0 ? a : b;
  const lng = isLatFirst ? b : Math.abs(a) <= 90 && a < 0 ? b : a;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;

  return {
    id: `coord:${lat.toFixed(5)},${lng.toFixed(5)}`,
    primary: `${lat.toFixed(5)}, ${lng.toFixed(5)}`,
    secondary: 'Direct WGS84 Coordinates',
    stateCode: null,
    lga: null,
    kind: 'coords',
    lng,
    lat,
    zoom: 15.2,
  };
}

interface NominatimItem {
  place_id: number;
  display_name: string;
  lat: string;
  lon: string;
  addresstype?: string;
  type?: string;
  boundingbox?: [string, string, string, string]; // [south, north, west, east]
  address?: {
    house_number?: string;
    road?: string;
    suburb?: string;
    town?: string;
    city?: string;
    municipality?: string;
    county?: string;
    state?: string;
    postcode?: string;
  };
}

function buildFallbackQueries(trimmed: string): string[] {
  const candidates: string[] = [];
  const pushUnique = (q: string) => {
    const clean = q.replace(/\s+/g, ' ').trim();
    if (clean && !candidates.includes(clean)) {
      candidates.push(clean);
    }
  };

  pushUnique(/^\d{4}$/.test(trimmed) ? `${trimmed}, Australia` : trimmed);

  // Australian lot/estate addresses (e.g. "Lot 4218, Woodlea Estate, Aintree VIC 3336")
  // often do not exist verbatim in OSM Nominatim: progressively trim leading comma segments.
  const segments = trimmed
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  for (let i = 1; i < segments.length && candidates.length < 3; i += 1) {
    pushUnique(segments.slice(i).join(', '));
  }

  return candidates;
}

const NOMINATIM_TIMEOUT_MS = 10_000;

async function queryNominatim(q: string, signal?: AbortSignal): Promise<NominatimItem[]> {
  const url =
    `https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&countrycodes=au&limit=6&q=` +
    encodeURIComponent(q);

  const controller = new AbortController();
  const timer =
    typeof window !== 'undefined'
      ? window.setTimeout(() => controller.abort(), NOMINATIM_TIMEOUT_MS)
      : setTimeout(() => controller.abort(), NOMINATIM_TIMEOUT_MS);
  const onExternalAbort = () => controller.abort();
  signal?.addEventListener('abort', onExternalAbort, { once: true });

  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) throw new Error(`Nominatim HTTP ${res.status}`);
    return (await res.json()) as NominatimItem[];
  } finally {
    if (typeof window !== 'undefined') {
      window.clearTimeout(timer);
    } else {
      clearTimeout(timer);
    }
    signal?.removeEventListener('abort', onExternalAbort);
  }
}

/**
 * Explicit-submit Australia geocoding query via public OpenStreetMap Nominatim (`countrycodes=au`).
 * Must only be invoked on explicit form submit / Enter — never on per-keystroke input events.
 */
export async function searchAustraliaOnSubmit(
  query: string,
  signal?: AbortSignal,
): Promise<AuSearchHit[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const coordHit = parseCoordinateQuery(trimmed);
  if (coordHit) return [coordHit];

  let items: NominatimItem[] = [];
  for (const candidate of buildFallbackQueries(trimmed)) {
    items = await queryNominatim(candidate, signal);
    if (items.length > 0) break;
  }

  return items.map((item) => {
    const lng = Number(item.lon);
    const lat = Number(item.lat);
    const addr = item.address ?? {};
    const stateCode = toStateCode(addr.state);
    const lga = addr.municipality || addr.county || null;
    const parts = item.display_name.split(',').map((s) => s.trim());

    const streetLine =
      addr.house_number && addr.road
        ? `${addr.house_number} ${addr.road}`
        : addr.road || parts[0] || item.display_name;
    const primary = addr.house_number && addr.road ? streetLine : parts[0] || streetLine;

    const secParts: string[] = [];
    const locality = addr.suburb || addr.town || addr.city || addr.municipality;
    if (locality && locality.toLowerCase() !== primary.toLowerCase()) secParts.push(locality);
    if (addr.city && addr.city !== locality && addr.city.toLowerCase() !== primary.toLowerCase()) {
      secParts.push(addr.city);
    }
    if (stateCode) secParts.push(stateCode);
    if (addr.postcode) secParts.push(addr.postcode);
    const secondary = secParts.join(', ') || parts.slice(1, 3).join(', ') || 'Australia';

    let bounds: [[number, number], [number, number]] | undefined;
    const isAddress = Boolean(addr.house_number);
    if (!isAddress && item.boundingbox && item.boundingbox.length === 4) {
      const s = Number(item.boundingbox[0]);
      const n = Number(item.boundingbox[1]);
      const w = Number(item.boundingbox[2]);
      const e = Number(item.boundingbox[3]);
      const span = Math.max(Math.abs(e - w), Math.abs(n - s));
      if (Number.isFinite(span) && span >= 0.002 && span <= 18) {
        bounds = [
          [Math.min(w, e), Math.min(s, n)],
          [Math.max(w, e), Math.max(s, n)],
        ];
      }
    }

    const zoom = isAddress
      ? 17
      : item.addresstype === 'road'
        ? 15.5
        : item.addresstype === 'suburb' || item.addresstype === 'postcode'
          ? 14
          : 13.5;

    return {
      id: `nom:${item.place_id}`,
      primary,
      secondary,
      stateCode,
      lga,
      kind: item.addresstype || item.type || 'place',
      lng,
      lat,
      zoom,
      bounds,
    };
  });
}
