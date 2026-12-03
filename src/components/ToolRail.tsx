import {
  Activity,
  Combine,
  Crosshair,
  LocateFixed,
  MapPinPlus,
  MousePointer2,
  PanelRightClose,
  PanelRightOpen,
  Pentagon,
  Play,
  Square,
  Trash2,
  Upload,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import type { ToolMode } from '../types/terrain';

interface ToolRailProps {
  onTriggerFileUpload: () => void;
}

export function ToolRail({ onTriggerFileUpload }: ToolRailProps) {
  const toolMode = useAppStore((s) => s.toolMode);
  const setToolMode = useAppStore((s) => s.setToolMode);
  const sitePolygon = useAppStore((s) => s.sitePolygon);
  const demGrid = useAppStore((s) => s.demGrid);
  const amalgamationCount = useAppStore((s) => s.amalgamationLots.length);
  const boreholeCount = useAppStore((s) => s.geotechConfig.boreholes.length);
  const fieldStakeoutActive = useAppStore((s) => s.fieldStakeoutActive);
  const setFieldStakeoutActive = useAppStore((s) => s.setFieldStakeoutActive);
  const isAnalysing = useAppStore((s) => s.isAnalysing);
  const analyseSite = useAppStore((s) => s.analyseSite);
  const clearSite = useAppStore((s) => s.clearSite);
  const inspectorOpen = useAppStore((s) => s.inspectorOpen);
  const setInspectorOpen = useAppStore((s) => s.setInspectorOpen);

  const tools: {
    id: string;
    mode: ToolMode;
    label: string;
    icon: typeof MousePointer2;
    disabled?: boolean;
    badge?: number;
  }[] = [
    { id: 'tool-inspect', mode: 'inspect', label: 'Inspect & Pan (Esc)', icon: MousePointer2 },
    {
      id: 'tool-snap-parcel',
      mode: 'snap-parcel',
      label: '1-Click Parcel Snap (AU — VIC, NSW, QLD, WA, TAS, ACT, NT)',
      icon: Crosshair,
    },
    {
      id: 'tool-amalgamate',
      mode: 'amalgamate',
      label: 'Site Amalgamation — Click Multiple Adjacent Parcels to Merge Super-Lot',
      icon: Combine,
      badge: amalgamationCount > 0 ? amalgamationCount : undefined,
    },
    { id: 'tool-draw-polygon', mode: 'draw-polygon', label: 'Draw Site Polygon', icon: Pentagon },
    { id: 'tool-draw-rect', mode: 'draw-rect', label: 'Draw Site Rectangle', icon: Square },
    {
      id: 'tool-draw-profile',
      mode: 'draw-profile',
      label: 'Elevation Cross-Section Profile',
      icon: Activity,
      disabled: !demGrid,
    },
    {
      id: 'tool-add-borehole',
      mode: 'add-borehole',
      label: 'Place Geotech Borehole Pin (IDW Subsurface Rock Horizon)',
      icon: MapPinPlus,
      disabled: !demGrid,
      badge: boreholeCount > 0 ? boreholeCount : undefined,
    },
  ];

  const hasPendingSite = Boolean(sitePolygon && !demGrid && !isAnalysing);

  return (
    <aside
      aria-label="Map drawing tools"
      className="w-[46px] h-full bg-[#11161f] border-r border-[#25303f] flex flex-col items-center py-2 justify-between z-20 shrink-0"
    >
      <div className="flex flex-col items-center gap-1.5 w-full px-1.5">
        {tools.map((t) => {
          const Icon = t.icon;
          const active = toolMode === t.mode;
          const isAmalg = t.mode === 'amalgamate';
          const isBh = t.mode === 'add-borehole';
          return (
            <button
              key={t.mode}
              id={t.id}
              type="button"
              disabled={t.disabled}
              onClick={() => setToolMode(t.mode)}
              title={t.label}
              aria-label={t.label}
              className={`relative w-8 h-8 rounded-[4px] flex items-center justify-center border transition-colors ${
                active
                  ? isAmalg
                    ? 'bg-amber-950/75 border-amber-400 text-amber-300'
                    : isBh
                      ? 'bg-fuchsia-950/75 border-fuchsia-400 text-fuchsia-300'
                      : 'bg-[#12334d] border-[#38bdf8] text-[#7dd3fc]'
                  : 'bg-transparent border-transparent text-[#94a3b8] hover:bg-[#1a2330] hover:text-[#e2e8f0]'
              } disabled:opacity-35 disabled:cursor-not-allowed`}
            >
              <Icon className="w-4 h-4" />
              {t.badge !== undefined && (
                <span
                  className={`absolute -top-1 -right-1 min-w-[14px] h-[14px] px-0.5 rounded-full text-[#0b0f15] text-[9px] font-bold flex items-center justify-center leading-none ${
                    isBh ? 'bg-fuchsia-400' : 'bg-amber-500'
                  }`}
                >
                  {t.badge}
                </span>
              )}
            </button>
          );
        })}

        <div className="w-6 h-[1px] bg-[#25303f] my-1" />

        <button
          id="btn-rail-analyse"
          type="button"
          disabled={!sitePolygon || isAnalysing}
          onClick={() => void analyseSite()}
          title="Analyse Site (Stream GEM-15)"
          aria-label="Analyse Site"
          className={`w-8 h-8 rounded-[4px] flex items-center justify-center border transition-colors ${
            hasPendingSite
              ? 'bg-[#0369a1] border-[#38bdf8] text-white'
              : 'bg-[#17202c] border-[#2a384a] text-[#38bdf8] hover:bg-[#1e2c3e]'
          } disabled:opacity-35 disabled:cursor-not-allowed`}
        >
          <Play className="w-4 h-4 fill-current" />
        </button>

        <button
          id="btn-rail-upload"
          type="button"
          disabled={isAnalysing}
          onClick={onTriggerFileUpload}
          title="Import Local Survey Surface (.TIF GeoTIFF, .ASC ESRI Grid, .LAS Drone Cloud, .CSV/.XYZ, 3D .DXF, or .cutsheet.json Patch)"
          aria-label="Import Survey Surface (.TIF, .ASC, .LAS, .CSV, .DXF)"
          className="w-8 h-8 rounded-[4px] flex items-center justify-center border border-transparent text-[#94a3b8] hover:bg-[#1a2330] hover:text-[#e2e8f0] transition-colors disabled:opacity-35"
        >
          <Upload className="w-4 h-4" />
        </button>

        <button
          id="btn-field-gps"
          type="button"
          disabled={!demGrid}
          onClick={() => setFieldStakeoutActive(!fieldStakeoutActive)}
          title="Field GPS Cut/Fill Stakeout HUD (Live GPS + Simulate Walk)"
          aria-label="Toggle Field GPS Stakeout HUD"
          className={`w-8 h-8 rounded-[4px] flex items-center justify-center border transition-colors ${
            fieldStakeoutActive
              ? 'bg-cyan-950/85 border-cyan-400 text-cyan-200'
              : 'border-transparent text-[#94a3b8] hover:bg-[#1a2330] hover:text-[#e2e8f0]'
          } disabled:opacity-30 disabled:cursor-not-allowed`}
        >
          <LocateFixed className="w-4 h-4" />
        </button>

        <button
          id="btn-rail-clear"
          type="button"
          disabled={!sitePolygon && !demGrid}
          onClick={clearSite}
          title="Clear Site & Analysis"
          aria-label="Clear Site"
          className="w-8 h-8 rounded-[4px] flex items-center justify-center border border-transparent text-[#94a3b8] hover:bg-red-950/50 hover:text-red-400 transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
        >
          <Trash2 className="w-4 h-4" />
        </button>
      </div>

      {/* Bottom: Toggle Right Inspector */}
      <div className="flex flex-col items-center gap-1.5 w-full px-1.5">
        <button
          id="btn-toggle-inspector"
          type="button"
          onClick={() => setInspectorOpen(!inspectorOpen)}
          title={inspectorOpen ? 'Collapse Inspector Drawer' : 'Expand Inspector Drawer'}
          aria-label="Toggle Inspector Drawer"
          className="w-8 h-8 rounded-[4px] flex items-center justify-center border border-[#25303f] bg-[#161e29] text-[#94a3b8] hover:text-[#e2e8f0] hover:border-[#374659] transition-colors"
        >
          {inspectorOpen ? (
            <PanelRightClose className="w-4 h-4" />
          ) : (
            <PanelRightOpen className="w-4 h-4" />
          )}
        </button>
      </div>
    </aside>
  );
}
