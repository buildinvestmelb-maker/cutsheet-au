import { Info } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';

export function MapFooter() {
  const cursorLngLat = useAppStore((s) => s.cursorLngLat);
  const hoverSample = useAppStore((s) => s.hoverSample);
  const demGrid = useAppStore((s) => s.demGrid);
  const sitePolygon = useAppStore((s) => s.sitePolygon);
  const isEmbeddedOS = useAppStore((s) => s.isEmbeddedOS);
  const osSiteMeta = useAppStore((s) => s.osSiteMeta);

  const fallbackCoord: [number, number] | null =
    !cursorLngLat && sitePolygon && sitePolygon.ring.length > 0
      ? [
          sitePolygon.ring.reduce((acc, p) => acc + p[0], 0) / sitePolygon.ring.length,
          sitePolygon.ring.reduce((acc, p) => acc + p[1], 0) / sitePolygon.ring.length,
        ]
      : null;

  return (
    <footer className="h-[26px] w-full bg-[#0e131b] border-t border-[#25303f] px-2.5 flex items-center justify-between gap-3 text-[10.5px] text-[#8b9bb0] z-30 shrink-0 overflow-hidden">
      {/* Left: Live Metric & Geographic Coordinates */}
      <div className="flex items-center gap-3 font-mono-num whitespace-nowrap shrink-0">
        {cursorLngLat ? (
          <span>
            {cursorLngLat[1].toFixed(5)}, {cursorLngLat[0].toFixed(5)}
          </span>
        ) : fallbackCoord ? (
          <span className="text-[#94a3b8]">
            {fallbackCoord[1].toFixed(5)}, {fallbackCoord[0].toFixed(5)}
          </span>
        ) : (
          <span className="text-[#64748b]">-26.50000, 134.50000</span>
        )}

        {hoverSample && demGrid && (
          <span className="hidden sm:inline text-[#cbd5e1]">
            E {Math.round(hoverSample.easting).toLocaleString()} · N{' '}
            {Math.round(hoverSample.northing).toLocaleString()}
          </span>
        )}

        {demGrid && (
          <span
            id="footer-dem-badge"
            className={`hidden md:inline px-1.5 py-[1px] rounded-[2px] border ${
              demGrid.sourceType === 'qld-lidar' ||
              demGrid.sourceType === 'nsw-lidar' ||
              demGrid.sourceType === 'local-survey' ||
              demGrid.sourceType === 'local-geotiff'
                ? 'bg-emerald-950/60 border-emerald-500/50 text-emerald-300'
                : 'bg-[#17212e] border-[#273446] text-[#7dd3fc]'
            }`}
          >
            EPSG:{demGrid.epsg} · {demGrid.cellSizeX.toFixed(demGrid.cellSizeX < 5 ? 1 : 0)}m ·{' '}
            {demGrid.verticalDatum ?? (demGrid.sourceType === 'gem15' ? 'EGM96' : 'LOCAL')}
          </span>
        )}

        {isEmbeddedOS && osSiteMeta?.name && osSiteMeta?.state && (
          <span
            id="os-footer-project"
            className="px-1.5 py-[1px] rounded-[2px] bg-sky-950/70 border border-sky-700/60 text-sky-300 max-w-[180px] sm:max-w-[260px] truncate"
            title={`${osSiteMeta.name} (${osSiteMeta.state})`}
          >
            {osSiteMeta.name} ({osSiteMeta.state})
          </span>
        )}
      </div>

      {/* Right: Honest Elevation Source Attribution & Vertical Datum Disclaimer */}
      <div className="flex items-center gap-2 min-w-0">
        {demGrid?.sourceType === 'qld-lidar' ? (
          <>
            <span className="truncate text-emerald-300 font-medium">
              QLD Spatial LiDAR ({demGrid.cellSizeX.toFixed(1)}m · © State of Queensland &amp; GA)
            </span>
            <span
              className="hidden lg:inline-flex items-center gap-1 text-emerald-200/80 shrink-0"
              title="Public bare-earth DTM streamed from Queensland Spatial Imagery referenced to Australian Height Datum (AHD). Verify kerb & invert levels by licensed survey prior to DA."
            >
              <Info className="w-3 h-3 text-emerald-400" />
              <span>
                {demGrid.cellSizeX <= 1.05 && (demGrid.nativeGsdM ?? demGrid.cellSizeX) <= 1.05
                  ? 'AHD · Sub-metre public LiDAR'
                  : `AHD · ${demGrid.cellSizeX.toFixed(1)}m Public LiDAR`}
              </span>
            </span>
          </>
        ) : demGrid?.sourceType === 'nsw-lidar' ? (
          <>
            <span className="truncate text-emerald-300 font-medium">
              NSW 5m LiDAR DEM ({demGrid.cellSizeX.toFixed(1)}m · © NSW Spatial Services)
            </span>
            <span
              className="hidden lg:inline-flex items-center gap-1 text-emerald-200/80 shrink-0"
              title="Public 5m bare-earth LiDAR-derived DEM streamed from NSW Spatial Services referenced to Australian Height Datum (AHD). Verify lot/kerb details by licensed survey."
            >
              <Info className="w-3 h-3 text-emerald-400" />
              <span>AHD · NSW Spatial Services</span>
            </span>
          </>
        ) : demGrid?.sourceType === 'local-geotiff' || demGrid?.sourceType === 'local-survey' ? (
          <>
            <span className="truncate text-emerald-200 font-medium">
              {demGrid.sourceLabel} · Google GEM-15 (CC-BY 4.0) fallback
            </span>
            <span className="hidden lg:inline-flex items-center gap-1 text-[#94a3b8] shrink-0">
              <Info className="w-3 h-3 text-emerald-400" />
              <span>
                {demGrid.sourceType === 'local-survey'
                  ? 'Local CSV/DXF Survey · Processed in browser'
                  : 'Local Survey GeoTIFF · Verify datum'}
              </span>
            </span>
          </>
        ) : (
          <>
            <span className="truncate text-[#cbd5e1] font-medium">
              Elevation data produced by Google (GEM-15, CC-BY 4.0)
            </span>
            <span
              className="hidden lg:inline-flex items-center gap-1 text-[#94a3b8] shrink-0"
              title="GEM-15 bare-earth heights are referenced to EGM96 (EPSG:5773), uncalibrated to Australian Height Datum (AHD). Intended for pre-feasibility civil screening only."
            >
              <Info className="w-3 h-3 text-amber-400/90" />
              <span>EGM96 (~uncalibrated to AHD) · Pre-feasibility screening</span>
            </span>
          </>
        )}
      </div>
    </footer>
  );
}
