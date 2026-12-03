import { useEffect, useMemo, useState } from 'react';
import {
  BookmarkPlus,
  Check,
  Columns2,
  FolderOpen,
  Layers,
  Trash2,
  X,
} from 'lucide-react';
import { formatAudCompact } from '../engine/costEngine';
import { useAppStore } from '../store/useAppStore';

export function SavedSitesModal() {
  const open = useAppStore((s) => s.savedSitesOpen);
  const setOpen = useAppStore((s) => s.setSavedSitesOpen);
  const savedSites = useAppStore((s) => s.savedSites);
  const sitePolygon = useAppStore((s) => s.sitePolygon);
  const demGrid = useAppStore((s) => s.demGrid);
  const cutFillParams = useAppStore((s) => s.cutFillParams);
  const designPads = useAppStore((s) => s.designPads);
  const saveCurrentSite = useAppStore((s) => s.saveCurrentSite);
  const loadSavedSiteById = useAppStore((s) => s.loadSavedSiteById);
  const deleteSavedSiteById = useAppStore((s) => s.deleteSavedSiteById);

  const [siteLabel, setSiteLabel] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  useEffect(() => {
    if (!open) return;
    const base = sitePolygon?.name || 'Custom Site';
    const modeTag =
      cutFillParams.gradingMode === 'auto-terrace'
        ? 'Terrace'
        : cutFillParams.gradingMode === 'flat-pad'
          ? 'Flat Pad'
          : cutFillParams.gradingMode === 'max-grade'
            ? `Max ${cutFillParams.maxGradePct.toFixed(0)}%`
            : 'Best-Fit';
    const padTag = designPads.length > 0 ? ` · ${designPads.length} Pad${designPads.length > 1 ? 's' : ''}` : '';
    setSiteLabel(`${base} (${modeTag}${padTag})`);
  }, [open, sitePolygon?.name, cutFillParams.gradingMode, cutFillParams.maxGradePct, designPads.length]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, setOpen]);

  // Keep selectedIds synced with still-existing saved sites
  const validSelectedIds = useMemo(
    () => selectedIds.filter((id) => savedSites.some((s) => s.id === id)),
    [selectedIds, savedSites],
  );

  const comparedSites = useMemo(() => {
    if (validSelectedIds.length >= 2) {
      return savedSites.filter((s) => validSelectedIds.includes(s.id)).slice(0, 3);
    }
    return savedSites.slice(0, Math.min(3, savedSites.length));
  }, [savedSites, validSelectedIds]);

  if (!open) return null;

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 3) return [...prev.slice(1), id];
      return [...prev, id];
    });
  };

  const handleSave = () => {
    const rec = saveCurrentSite(siteLabel);
    if (rec) {
      setSelectedIds((prev) => [rec.id, ...prev.filter((x) => x !== rec.id)].slice(0, 3));
    }
  };

  // Compute physical winners for side-by-side comparison (strictly physical metrics)
  const bestCost =
    comparedSites.length >= 2
      ? Math.min(...comparedSites.map((s) => s.metrics.estSiteworksAud))
      : null;
  const bestScore =
    comparedSites.length >= 2
      ? Math.max(...comparedSites.map((s) => s.metrics.gradingScore))
      : null;
  const bestSpoil =
    comparedSites.length >= 2
      ? Math.min(...comparedSites.map((s) => Math.abs(s.metrics.netSpoilM3)))
      : null;
  const bestRetaining =
    comparedSites.length >= 2
      ? Math.min(...comparedSites.map((s) => s.metrics.retainingGt1mM))
      : null;
  const bestUsable =
    comparedSites.length >= 2
      ? Math.max(...comparedSites.map((s) => s.metrics.usableUnder15Pct))
      : null;
  const bestPonding =
    comparedSites.length >= 2
      ? Math.min(...comparedSites.map((s) => s.metrics.pondingM3))
      : null;

  return (
    <div
      id="modal-saved-sites"
      role="dialog"
      aria-label="Saved Sites & Side-by-Side Physical Comparison"
      className="fixed inset-0 z-50 bg-[#05080d]/80 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div className="w-full max-w-[960px] max-h-[88vh] flex flex-col rounded-[6px] bg-[#0e141d] border border-[#2a3b4f] shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-3.5 py-2.5 bg-[#0b1119] border-b border-[#223142] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <Columns2 className="w-4 h-4 text-[#38bdf8] shrink-0" />
            <div className="min-w-0">
              <h2 className="text-[13px] font-semibold text-[#f8fafc] truncate">
                Saved Sites &amp; Side-by-Side Scenario Compare
              </h2>
              <div className="text-[10px] text-[#8b9bb0] truncate">
                Stored 100% locally in your browser · Compare up to 3 physical terrain &amp; earthworks scenarios
              </div>
            </div>
          </div>
          <button
            id="btn-close-saved-sites"
            type="button"
            onClick={() => setOpen(false)}
            className="w-7 h-7 rounded-[4px] bg-[#16202d] hover:bg-[#1f2e40] border border-[#2a3b4f] flex items-center justify-center text-[#94a3b8] hover:text-white shrink-0"
            aria-label="Close Saved Sites modal"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto gis-scroll p-3 space-y-3">
          {/* Save Current Active Site Bar */}
          <div className="p-2.5 rounded-[4px] bg-[#121b27] border border-[#24364a] space-y-2">
            <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[#7dd3fc] flex items-center gap-1.5">
              <BookmarkPlus className="w-3.5 h-3.5" />
              Snapshot Active Site / Earthworks Scenario
            </div>
            {demGrid && sitePolygon ? (
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                <input
                  id="input-save-site-name"
                  type="text"
                  value={siteLabel}
                  onChange={(e) => setSiteLabel(e.target.value)}
                  placeholder="Enter site or scenario name..."
                  className="flex-1 h-[30px] px-2.5 rounded-[4px] bg-[#0a0f16] border border-[#27384d] focus:border-[#38bdf8] text-[11.5px] text-[#f8fafc] outline-none"
                />
                <button
                  id="btn-save-current-site"
                  type="button"
                  onClick={handleSave}
                  className="h-[30px] px-3 rounded-[4px] bg-[#0f2e47] hover:bg-[#143d5e] border border-[#2c7bb6] text-[11.5px] font-semibold text-[#bae6fd] flex items-center justify-center gap-1.5 shrink-0"
                >
                  <BookmarkPlus className="w-3.5 h-3.5" />
                  Save Snapshot
                </button>
              </div>
            ) : (
              <div className="text-[11px] text-[#8b9bb0]">
                Draw a boundary, snap an AU parcel, or import a `.TIF / .CSV / .DXF` survey first to save snapshots here.
              </div>
            )}
          </div>

          {/* Saved Sites Portfolio List */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[10.5px]">
              <span className="font-semibold uppercase tracking-wider text-[#94a3b8]">
                Saved Portfolio ({savedSites.length})
              </span>
              {savedSites.length >= 2 && (
                <span className="text-[#64748b] font-mono-num">
                  Select 2–3 snapshots to compare below
                </span>
              )}
            </div>

            {savedSites.length === 0 ? (
              <div className="p-4 rounded-[4px] bg-[#0b1017] border border-[#1f2c3c] text-center text-[11px] text-[#68788c]">
                No saved sites yet. Analyse any site or pad configuration and click <strong>Save Snapshot</strong> above.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                {savedSites.map((rec) => {
                  const isChecked = validSelectedIds.includes(rec.id);
                  return (
                    <div
                      key={rec.id}
                      className={`p-2 rounded-[4px] border flex items-center justify-between gap-2 transition-colors ${
                        isChecked
                          ? 'bg-[#122638] border-[#38bdf8]/70'
                          : 'bg-[#101722] border-[#223142] hover:border-[#32465d]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => toggleSelect(rec.id)}
                        className="flex items-center gap-2 min-w-0 flex-1 text-left"
                        title="Select for side-by-side comparison"
                      >
                        <span
                          className={`w-4 h-4 rounded-[3px] border flex items-center justify-center shrink-0 ${
                            isChecked
                              ? 'bg-[#38bdf8] border-[#38bdf8] text-[#081018]'
                              : 'bg-[#0a0f16] border-[#32465d] text-transparent'
                          }`}
                        >
                          <Check className="w-3 h-3" />
                        </span>
                        <div className="min-w-0">
                          <div className="text-[11.5px] font-semibold text-[#f8fafc] truncate">
                            {rec.name}
                          </div>
                          <div className="text-[9.5px] font-mono-num text-[#8b9bb0] truncate">
                            {rec.metrics.areaHa} ha · {rec.metrics.gradingMode} ·{' '}
                            {rec.metrics.padCount} pad{rec.metrics.padCount === 1 ? '' : 's'} ·{' '}
                            {formatAudCompact(rec.metrics.estSiteworksAud)}
                          </div>
                        </div>
                      </button>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => void loadSavedSiteById(rec.id)}
                          className="h-[24px] px-2 rounded-[3px] bg-[#162636] hover:bg-[#1e354b] border border-[#2a4561] text-[10px] font-semibold text-[#7dd3fc] flex items-center gap-1"
                          title="Reload this site & scenario onto map"
                        >
                          <FolderOpen className="w-3 h-3" />
                          Load
                        </button>
                        <button
                          type="button"
                          onClick={() => deleteSavedSiteById(rec.id)}
                          className="w-[24px] h-[24px] rounded-[3px] bg-[#1a151c] hover:bg-red-950/70 border border-[#332635] hover:border-red-500/60 flex items-center justify-center text-[#94a3b8] hover:text-red-300"
                          title="Delete snapshot"
                          aria-label={`Delete ${rec.name}`}
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Side-by-Side Physical Engineering Comparison Table */}
          {comparedSites.length >= 2 && (
            <div
              id="table-saved-sites-compare"
              className="rounded-[4px] bg-[#0b1017] border border-[#233447] overflow-hidden"
            >
              <div className="px-3 py-2 bg-[#101925] border-b border-[#223142] flex items-center justify-between gap-2">
                <div className="text-[10.5px] font-semibold uppercase tracking-wider text-emerald-300 flex items-center gap-1.5">
                  <Layers className="w-3.5 h-3.5" />
                  Side-by-Side Physical Comparison ({comparedSites.length} Scenarios)
                </div>
                <span className="text-[9.5px] text-[#8b9bb0]">Green = Physically Optimal</span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-[11px]">
                  <thead>
                    <tr className="border-b border-[#1f2e3f] bg-[#0e1520]">
                      <th className="py-2 px-3 text-[10px] font-semibold uppercase text-[#8b9bb0] min-w-[155px]">
                        Physical Metric
                      </th>
                      {comparedSites.map((s) => (
                        <th
                          key={s.id}
                          className="py-2 px-3 text-[11px] font-semibold text-[#f8fafc] min-w-[170px]"
                        >
                          <div className="truncate max-w-[210px]">{s.name}</div>
                          <div className="text-[9.5px] font-mono-num font-normal text-[#7dd3fc]">
                            {s.metrics.resolutionM}m {s.metrics.verticalDatum} · {s.metrics.gradingMode}
                          </div>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#182332] font-mono-num">
                    <tr>
                      <td className="py-1.5 px-3 font-sans text-[#94a3b8]">Site Area / Relief</td>
                      {comparedSites.map((s) => (
                        <td key={s.id} className="py-1.5 px-3 text-[#e2e8f0]">
                          {s.metrics.areaHa} ha · {s.metrics.reliefM} m
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <td className="py-1.5 px-3 font-sans text-[#94a3b8]">Usable ≤15% Grade</td>
                      {comparedSites.map((s) => (
                        <td
                          key={s.id}
                          className={`py-1.5 px-3 ${
                            s.metrics.usableUnder15Pct === bestUsable
                              ? 'text-emerald-300 font-semibold'
                              : 'text-[#e2e8f0]'
                          }`}
                        >
                          {s.metrics.usableUnder15Pct}% (avg {s.metrics.avgSlopePct}%)
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <td className="py-1.5 px-3 font-sans text-[#94a3b8]">Sweet-Spot (≥70/100)</td>
                      {comparedSites.map((s) => (
                        <td key={s.id} className="py-1.5 px-3 text-[#e2e8f0]">
                          {s.metrics.sweetSpotHa} ha
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <td className="py-1.5 px-3 font-sans text-[#94a3b8]">Bulk Cut / Fill</td>
                      {comparedSites.map((s) => (
                        <td key={s.id} className="py-1.5 px-3 text-[#e2e8f0]">
                          {s.metrics.totalCutM3.toLocaleString('en-AU')} /{' '}
                          {s.metrics.totalFillM3.toLocaleString('en-AU')} m³
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <td className="py-1.5 px-3 font-sans text-[#94a3b8]">Net Spoil / Import</td>
                      {comparedSites.map((s) => (
                        <td
                          key={s.id}
                          className={`py-1.5 px-3 ${
                            Math.abs(s.metrics.netSpoilM3) === bestSpoil
                              ? 'text-emerald-300 font-semibold'
                              : 'text-[#e2e8f0]'
                          }`}
                        >
                          {s.metrics.netSpoilM3 >= 0 ? '+' : ''}
                          {s.metrics.netSpoilM3.toLocaleString('en-AU')} m³
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <td className="py-1.5 px-3 font-sans text-[#94a3b8]">Retaining &gt;1.0 m (Max)</td>
                      {comparedSites.map((s) => (
                        <td
                          key={s.id}
                          className={`py-1.5 px-3 ${
                            s.metrics.retainingGt1mM === bestRetaining
                              ? 'text-emerald-300 font-semibold'
                              : s.metrics.retainingGt2mM > 0
                                ? 'text-red-300'
                                : 'text-amber-300'
                          }`}
                        >
                          {s.metrics.retainingGt1mM.toFixed(1)} m (max {s.metrics.retainingMaxM.toFixed(1)} m)
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <td className="py-1.5 px-3 font-sans text-[#94a3b8]">Natural Ponding Basins</td>
                      {comparedSites.map((s) => (
                        <td
                          key={s.id}
                          className={`py-1.5 px-3 ${
                            s.metrics.pondingM3 === bestPonding
                              ? 'text-emerald-300 font-semibold'
                              : 'text-[#e2e8f0]'
                          }`}
                        >
                          {s.metrics.pondingM3.toLocaleString('en-AU')} m³
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <td className="py-1.5 px-3 font-sans text-[#94a3b8]">Terrain Grading Score</td>
                      {comparedSites.map((s) => (
                        <td
                          key={s.id}
                          className={`py-1.5 px-3 ${
                            s.metrics.gradingScore === bestScore
                              ? 'text-emerald-300 font-semibold'
                              : 'text-[#e2e8f0]'
                          }`}
                        >
                          {s.metrics.gradingScore} / 100
                        </td>
                      ))}
                    </tr>
                    <tr className="bg-[#0f1824]">
                      <td className="py-2 px-3 font-sans font-semibold text-[#f8fafc]">
                        Est. Bulk Siteworks
                      </td>
                      {comparedSites.map((s) => (
                        <td
                          key={s.id}
                          className={`py-2 px-3 font-semibold ${
                            s.metrics.estSiteworksAud === bestCost
                              ? 'text-emerald-300'
                              : 'text-[#f8fafc]'
                          }`}
                        >
                          {formatAudCompact(s.metrics.estSiteworksAud)}{' '}
                          <span className="text-[9.5px] font-normal text-[#8b9bb0]">
                            ({formatAudCompact(s.metrics.costPerHaAud)}/ha)
                          </span>
                        </td>
                      ))}
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
