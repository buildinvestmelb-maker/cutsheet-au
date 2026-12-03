import { useEffect, useRef, useState } from 'react';
import {
  Box,
  Columns2,
  Compass,
  Grid3x3,
  Layers,
  Loader2,
  MapPin,
  Mountain,
  Redo2,
  Search,
  Share2,
  Sparkles,
  Undo2,
  X,
} from 'lucide-react';
import { AU_CAPITAL_PRESETS, type AuCapitalPreset } from '../data/auCities';
import {
  parseCoordinateQuery,
  searchAustraliaOnSubmit,
  type AuSearchHit,
} from '../engine/auGeocoder';
import { useAppStore } from '../store/useAppStore';

export function TopBar() {
  const basemapMode = useAppStore((s) => s.basemapMode);
  const setBasemapMode = useAppStore((s) => s.setBasemapMode);
  const showCadastreLines = useAppStore((s) => s.showCadastreLines);
  const setShowCadastreLines = useAppStore((s) => s.setShowCadastreLines);
  const toolMode = useAppStore((s) => s.toolMode);
  const sitePolygon = useAppStore((s) => s.sitePolygon);
  const demGrid = useAppStore((s) => s.demGrid);
  const isEmbeddedOS = useAppStore((s) => s.isEmbeddedOS);
  const osSiteMeta = useAppStore((s) => s.osSiteMeta);
  const copilotOpen = useAppStore((s) => s.copilotOpen);
  const setCopilotOpen = useAppStore((s) => s.setCopilotOpen);
  const savedSitesOpen = useAppStore((s) => s.savedSitesOpen);
  const setSavedSitesOpen = useAppStore((s) => s.setSavedSitesOpen);
  const savedSitesCount = useAppStore((s) => s.savedSites.length);
  const undoCount = useAppStore((s) => s.undoStack.length);
  const redoCount = useAppStore((s) => s.redoStack.length);
  const undo = useAppStore((s) => s.undo);
  const redo = useAppStore((s) => s.redo);
  const setModal3DOpen = useAppStore((s) => s.setModal3DOpen);
  const map3DEnabled = useAppStore((s) => s.map3DEnabled);
  const setMap3DEnabled = useAppStore((s) => s.setMap3DEnabled);
  const copyShareLink = useAppStore((s) => s.copyShareLink);
  const requestFlyTo = useAppStore((s) => s.requestFlyTo);
  const setLastSearchHint = useAppStore((s) => s.setLastSearchHint);
  const showToast = useAppStore((s) => s.showToast);

  const [query, setQuery] = useState('');
  const [results, setResults] = useState<AuSearchHit[]>([]);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [searching, setSearching] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);

  const searchRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (searchRef.current && !searchRef.current.contains(e.target as Node)) {
        setSearchOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, []);

  const selectHit = (hit: AuSearchHit) => {
    abortRef.current?.abort();
    if (hit.bounds) {
      requestFlyTo({ bounds: hit.bounds });
    } else {
      requestFlyTo({ center: [hit.lng, hit.lat], zoom: hit.zoom });
    }
    const label = hit.stateCode ? `${hit.primary}, ${hit.stateCode}` : hit.primary;
    const fullAddress =
      hit.kind !== 'coords'
        ? [hit.primary, hit.secondary].filter(Boolean).join(', ')
        : '';
    if (fullAddress) {
      setLastSearchHint({
        address: fullAddress,
        lga: hit.lga ?? null,
        stateCode: (hit.stateCode as 'NSW' | 'VIC' | 'QLD' | 'WA' | 'SA' | 'TAS' | 'ACT' | 'NT' | null) ?? null,
        lat: hit.lat,
        lng: hit.lng,
      });
    }
    setQuery(label);
    setSearchOpen(false);
    setResults([]);
    setActiveIndex(-1);
    showToast(`Navigated to ${label}`, 'info');
  };

  // Explicit submit / Enter ONLY — never fires per-keystroke against public Nominatim
  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) return;

    const coordHit = parseCoordinateQuery(trimmed);
    if (coordHit) {
      selectHit(coordHit);
      return;
    }

    // If user navigated dropdown results with arrow keys, select highlighted hit
    if (searchOpen && activeIndex >= 0 && activeIndex < results.length) {
      selectHit(results[activeIndex]);
      return;
    }

    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setSearching(true);
    setSearchOpen(true);

    try {
      const hits = await searchAustraliaOnSubmit(trimmed, ctrl.signal);
      if (ctrl.signal.aborted) return;
      setResults(hits);
      setActiveIndex(-1);
      if (hits.length === 0) {
        showToast('No Australian locations matched that search.', 'info');
      } else if (hits.length === 1) {
        selectHit(hits[0]);
      }
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
      showToast('Geocoding failed. You can also enter "lat, lng" coordinates.', 'error');
    } finally {
      if (!ctrl.signal.aborted) setSearching(false);
    }
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!searchOpen || results.length === 0) {
      if (e.key === 'Escape') setSearchOpen(false);
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((i) => (i + 1) % results.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((i) => (i <= 0 ? results.length - 1 : i - 1));
    } else if (e.key === 'Escape') {
      setSearchOpen(false);
      setActiveIndex(-1);
    }
  };

  const handleCapitalJump = (city: AuCapitalPreset) => {
    requestFlyTo({ center: city.center, zoom: city.zoom });
    showToast(`Jumped to ${city.label}, ${city.state}`, 'info');
  };

  return (
    <header className="h-[42px] w-full bg-[#11161f] border-b border-[#25303f] flex items-center justify-between px-2 sm:px-2.5 gap-1.5 sm:gap-2 z-30 shrink-0">
      {/* Left: Brand Identity */}
      <div className="flex items-center gap-1.5 sm:gap-2 min-w-0 shrink-0">
        <div className="w-6 h-6 rounded-[4px] bg-[#162232] border border-[#2d3e52] flex items-center justify-center shrink-0">
          <Compass className="w-3.5 h-3.5 text-[#38bdf8]" />
        </div>
        <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
          <h1 className="hidden sm:block text-[13px] font-semibold tracking-tight text-[#e6edf3] whitespace-nowrap">
            Map Lab. DA
          </h1>
          <span
            className={`hidden xl:inline-block text-[10px] font-mono-num uppercase tracking-wider px-1.5 py-0.5 rounded-[3px] border ${
              demGrid?.sourceType === 'qld-lidar' ||
              demGrid?.sourceType === 'nsw-lidar' ||
              demGrid?.sourceType === 'local-geotiff' ||
              demGrid?.sourceType === 'local-survey'
                ? 'bg-emerald-950/60 border-emerald-500/50 text-emerald-300'
                : 'bg-[#1a2433] border-[#2a384a] text-[#94a3b8]'
            }`}
          >
            {demGrid?.sourceType === 'qld-lidar'
              ? `QLD LiDAR ${demGrid.cellSizeX.toFixed(1)}m · AHD`
              : demGrid?.sourceType === 'nsw-lidar'
                ? `NSW LiDAR ${demGrid.cellSizeX.toFixed(1)}m · AHD`
                : demGrid?.sourceType === 'local-survey'
                  ? `Survey ${demGrid.cellSizeX.toFixed(1)}m · ${demGrid.verticalDatum ?? 'AHD'}`
                  : demGrid?.sourceType === 'local-geotiff'
                    ? `GeoTIFF ${demGrid.cellSizeX.toFixed(1)}m · ${demGrid.verticalDatum ?? 'AHD'}`
                    : 'GEM-15 · MGA2020'}
          </span>
          {isEmbeddedOS && (
            <span
              id="os-project-pill"
              title={
                osSiteMeta?.name && osSiteMeta?.state
                  ? `Lab Project: ${osSiteMeta.name} (${osSiteMeta.state})`
                  : 'Connected to Development Awareness Lab'
              }
              className="hidden lg:inline-flex items-center text-[10px] font-mono-num px-1.5 py-0.5 rounded-[3px] bg-sky-950/70 border border-sky-700/60 text-sky-300 whitespace-nowrap"
            >
              OS Bridge
            </span>
          )}
        </div>
      </div>

      {/* Center: Explicit-Submit Australia Search + One-Click Capital City Quick-Jumps */}
      <div className="flex items-center gap-1.5 flex-1 max-w-[700px] justify-center min-w-0">
        <div ref={searchRef} className="relative flex-1 min-w-0 max-w-[330px]">
          <form onSubmit={handleSearch} className="relative flex items-center">
            {searching ? (
              <Loader2 className="w-3.5 h-3.5 text-[#38bdf8] animate-spin absolute left-2 pointer-events-none" />
            ) : (
              <Search className="w-3.5 h-3.5 text-[#68788c] absolute left-2 pointer-events-none" />
            )}
            <input
              id="input-search-au"
              type="text"
              autoComplete="off"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                if (results.length > 0) {
                  setResults([]);
                  setSearchOpen(false);
                  setActiveIndex(-1);
                }
              }}
              onKeyDown={handleInputKeyDown}
              placeholder="Search AU or lat, lng..."
              className="w-full h-[28px] pl-7 pr-10 sm:pr-12 text-[11.5px] bg-[#0b0f15] border border-[#25303f] focus:border-[#38bdf8] rounded-[4px] text-[#e6edf3] placeholder-[#64748b] outline-none transition-colors"
            />
            <div className="absolute right-1.5 flex items-center gap-1">
              {query && (
                <button
                  type="button"
                  onClick={() => {
                    abortRef.current?.abort();
                    setQuery('');
                    setResults([]);
                    setSearchOpen(false);
                    setActiveIndex(-1);
                  }}
                  className="text-[#68788c] hover:text-[#cbd5e1] p-0.5"
                  aria-label="Clear search"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
              <button
                id="btn-search-submit"
                type="submit"
                disabled={searching || !query.trim()}
                className="px-1.5 h-[20px] rounded-[2px] bg-[#162230] hover:bg-[#1e3145] border border-[#283b50] text-[10px] font-medium text-[#7dd3fc] disabled:opacity-35 transition-colors"
                title="Search Australia (Nominatim)"
              >
                Go
              </button>
            </div>
          </form>

          {searchOpen && (searching || results.length > 0) && (
            <div
              id="search-results-dropdown"
              role="listbox"
              className="absolute left-0 right-0 top-[32px] gis-panel rounded-[4px] py-1 z-50 max-h-72 overflow-y-auto gis-scroll"
            >
              {searching && results.length === 0 && (
                <div className="px-3 py-2 text-[11px] text-[#98a6b8]">Searching Australia...</div>
              )}
              {results.map((hit, idx) => (
                <button
                  key={hit.id}
                  type="button"
                  role="option"
                  aria-selected={idx === activeIndex}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => selectHit(hit)}
                  className={`w-full text-left px-2.5 py-1.5 flex items-center justify-between gap-2 transition-colors ${
                    idx === activeIndex ? 'bg-[#1b293b]' : 'hover:bg-[#172230]'
                  }`}
                >
                  <div className="flex items-start gap-2 min-w-0">
                    <MapPin className="w-3.5 h-3.5 text-[#38bdf8] shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <div className="text-[11.5px] font-medium text-[#e6edf3] truncate">
                        {hit.primary}
                      </div>
                      <div className="text-[10px] text-[#8b9bb0] truncate">{hit.secondary}</div>
                    </div>
                  </div>
                  {hit.stateCode && (
                    <span className="text-[9.5px] font-mono-num font-semibold px-1.5 py-0.5 rounded-[2px] bg-[#12263a] border border-[#214566] text-[#7dd3fc] shrink-0">
                      {hit.stateCode}
                    </span>
                  )}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* One-Click Capital City Quick-Jumps (Sydney, Melbourne, Brisbane, Perth, Adelaide) */}
        <div
          aria-label="Australian capital city quick-jumps"
          className="hidden md:flex items-center bg-[#0b0f15] border border-[#25303f] rounded-[4px] p-0.5 gap-0.5 shrink-0"
        >
          {AU_CAPITAL_PRESETS.map((city) => (
            <button
              key={city.id}
              id={`btn-city-${city.id}`}
              type="button"
              onClick={() => handleCapitalJump(city)}
              title={`Quick-jump to ${city.label}, ${city.state}`}
              className="h-[22px] px-1.5 xl:px-2 rounded-[2px] text-[10.5px] font-medium text-[#94a3b8] hover:text-[#f8fafc] hover:bg-[#192434] transition-colors whitespace-nowrap"
            >
              <span className="xl:hidden">{city.shortLabel}</span>
              <span className="hidden xl:inline">{city.label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Right: Utility Controls */}
      <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
        <button
          id="btn-cadastre-toggle"
          type="button"
          onClick={() => setShowCadastreLines(!showCadastreLines)}
          className={`h-[28px] px-1.5 sm:px-2 rounded-[4px] border text-[11px] font-medium flex items-center gap-1.5 transition-colors ${
            showCadastreLines || toolMode === 'snap-parcel' || toolMode === 'amalgamate'
              ? 'bg-amber-950/60 border-amber-500/75 text-amber-200'
              : 'bg-[#17202c] hover:bg-[#1e2a39] border-[#2a384a] text-[#cbd5e1]'
          }`}
          title="Show/hide Australia-wide property parcel boundaries (visible when zoomed in >= z14)"
        >
          <Grid3x3 className="w-3.5 h-3.5 text-amber-400" />
          <span className="hidden lg:inline">Parcels</span>
        </button>

        <button
          id="btn-basemap-toggle"
          type="button"
          onClick={() => setBasemapMode(basemapMode === 'satellite' ? 'dark' : 'satellite')}
          className="h-[28px] px-1.5 sm:px-2 rounded-[4px] bg-[#17202c] hover:bg-[#1e2a39] border border-[#2a384a] text-[11px] font-medium text-[#cbd5e1] flex items-center gap-1.5 transition-colors"
          title="Switch basemap imagery"
        >
          <Layers className="w-3.5 h-3.5 text-[#94a3b8]" />
          <span className="hidden sm:inline">
            {basemapMode === 'satellite' ? 'Satellite' : 'Dark GIS'}
          </span>
        </button>

        {demGrid && (
          <div className="hidden lg:flex items-center bg-[#0b0f15] border border-[#25303f] rounded-[4px] p-0.5 gap-0.5">
            <button
              id="btn-undo"
              type="button"
              onClick={undo}
              disabled={undoCount === 0}
              className="w-[24px] h-[22px] rounded-[2px] flex items-center justify-center text-[#cbd5e1] hover:bg-[#192434] disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
              title="Undo pad / grading change (⌘Z / Ctrl+Z)"
              aria-label="Undo"
            >
              <Undo2 className="w-3.5 h-3.5" />
            </button>
            <button
              id="btn-redo"
              type="button"
              onClick={redo}
              disabled={redoCount === 0}
              className="w-[24px] h-[22px] rounded-[2px] flex items-center justify-center text-[#cbd5e1] hover:bg-[#192434] disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
              title="Redo pad / grading change (⌘⇧Z / Ctrl+Y)"
              aria-label="Redo"
            >
              <Redo2 className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        <button
          id="btn-open-saved-sites"
          type="button"
          onClick={() => setSavedSitesOpen(!savedSitesOpen)}
          className={`h-[28px] px-1.5 sm:px-2 rounded-[4px] border text-[11px] font-medium flex items-center gap-1 transition-colors ${
            savedSitesOpen
              ? 'bg-[#122e47] border-[#38bdf8] text-[#bae6fd]'
              : 'bg-[#17202c] hover:bg-[#1e2a39] border-[#2a384a] text-[#cbd5e1]'
          }`}
          title="Saved Sites & Side-by-Side Physical Comparison"
        >
          <Columns2 className="w-3.5 h-3.5 text-[#38bdf8]" />
          <span className="hidden xl:inline">Compare</span>
          {savedSitesCount > 0 && (
            <span className="text-[9.5px] font-mono-num px-1 rounded-[2px] bg-[#0e263b] border border-[#235278] text-[#7dd3fc]">
              {savedSitesCount}
            </span>
          )}
        </button>

        <button
          id="btn-share-site"
          type="button"
          onClick={() => void copyShareLink()}
          disabled={!sitePolygon}
          className="h-[28px] px-1.5 sm:px-2 rounded-[4px] bg-[#17202c] hover:bg-[#1e2a39] border border-[#2a384a] text-[11px] font-medium text-[#cbd5e1] flex items-center gap-1.5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
          title="Copy zero-backend shareable site link (#site=...)"
        >
          <Share2 className="w-3.5 h-3.5 text-[#38bdf8]" />
          <span className="hidden xl:inline">Share</span>
        </button>

        <button
          id="btn-open-copilot"
          type="button"
          onClick={() => setCopilotOpen(!copilotOpen)}
          disabled={!demGrid}
          className={`h-[28px] px-1.5 sm:px-2.5 rounded-[4px] border text-[11px] font-semibold flex items-center gap-1.5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
            copilotOpen
              ? 'bg-teal-950/85 border-teal-400 text-teal-100'
              : 'bg-[#102624] hover:bg-[#143532] border-[#1f5650] text-teal-200'
          }`}
          title="Ask the Site — Development Awareness AI Copilot (⌘K)"
        >
          <Sparkles className="w-3.5 h-3.5 text-teal-300" />
          <span className="hidden md:inline">Ask Site</span>
        </button>

        <button
          id="btn-toggle-3d-map"
          type="button"
          onClick={() => setMap3DEnabled(!map3DEnabled)}
          disabled={!demGrid}
          className={`h-[28px] px-1.5 sm:px-2.5 rounded-[4px] border text-[11px] font-semibold flex items-center gap-1.5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
            map3DEnabled
              ? 'bg-amber-950/70 border-amber-500/80 text-amber-200'
              : 'bg-[#17202c] hover:bg-[#1e2a39] border-[#2a384a] text-[#cbd5e1]'
          }`}
          title="Toggle live pitched 3D MapLibre terrain with embedded Three.js grading surface"
        >
          <Mountain className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">{map3DEnabled ? '3D Map On' : '3D Map'}</span>
        </button>

        <button
          id="btn-open-3d"
          type="button"
          onClick={() => setModal3DOpen(true)}
          disabled={!demGrid}
          className="h-[28px] px-1.5 sm:px-2.5 rounded-[4px] bg-[#0f2940] hover:bg-[#133654] border border-[#225a85] text-[11px] font-semibold text-[#7dd3fc] flex items-center gap-1.5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
          title="Open interactive 3D Terrain & Cut/Fill Studio (Satellite Drape, GPU Contours, Water Flow, GLB/STL Export)"
        >
          <Box className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">3D Studio</span>
        </button>
      </div>
    </header>
  );
}
