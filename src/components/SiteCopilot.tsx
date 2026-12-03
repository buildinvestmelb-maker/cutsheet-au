import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Bot,
  Check,
  Copy,
  Eye,
  EyeOff,
  Loader2,
  Send,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import {
  askSiteAwarenessCopilot,
  buildSiteTelemetrySnapshot,
  type CopilotAction,
  type CopilotTurnResult,
} from '../engine/copilotEngine';
import { exportEarthworksPdf } from '../engine/exporters';
import { useAppStore } from '../store/useAppStore';

interface CopilotMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  mode?: CopilotTurnResult['mode'];
  visionUsed?: boolean;
  actions?: CopilotAction[];
  isStatutoryRefusal?: boolean;
  copyableMemo?: string;
}

interface SiteCopilotProps {
  onCaptureMapSnapshot: () => string | null;
}

const SMART_CHIPS = [
  {
    id: 'btn-copilot-chip-stress',
    label: 'Run Full Stress-Test',
    prompt: 'Run a full physical site stress-test across grading modes, 1% AEP flood proof, winter sun, and retaining walls',
  },
  {
    id: 'btn-copilot-chip-pareto',
    label: 'Optimize 2 Pads (Pareto)',
    prompt: 'Optimize 2 pads: 28x18m and 16x12m using multi-pad zero-spoil Pareto frontier',
  },
  {
    id: 'btn-copilot-chip-rock',
    label: 'Audit Rock & Retaining',
    prompt: 'Enable geotech rock strata and audit weathered/hard rock excavation cost plus >1m retaining walls',
  },
  {
    id: 'btn-copilot-chip-solar',
    label: 'Winter Sun & Inflows',
    prompt: 'Audit 21 Jun winter solstice sun hours and off-site upslope catchment inflows',
  },
];

/**
 * Downscales a MapLibre/3D canvas data URL to a compact <= 680 px JPEG (~35-70 KB)
 * for fast Gemini 3.5 multimodal Vision Grounding.
 */
async function compressSnapshotToJpeg(dataUrl: string | null): Promise<string | null> {
  if (!dataUrl || typeof document === 'undefined') return null;
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const maxDim = 680;
        const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
        const w = Math.max(64, Math.round(img.width * scale));
        const h = Math.max(64, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        const jpeg = canvas.toDataURL('image/jpeg', 0.65);
        resolve(jpeg.length > 200 ? jpeg : null);
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

/**
 * Safe inline markdown renderer for **bold** and `code` spans (zero dangerouslySetInnerHTML).
 */
function renderFormattedLine(line: string, lineIdx: number) {
  const normalized = line.replace(/^\s*[*•-]\s+/, '• ');
  const parts = normalized.split(/(\*\*[^*]+\*\*|`[^`]+`|\*[^*\n]+\*)/g);
  return (
    <div key={lineIdx} className={normalized.trim() === '' ? 'h-1.5' : 'leading-relaxed'}>
      {parts.map((part, idx) => {
        if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
          return (
            <strong key={idx} className="font-semibold text-[#f8fafc]">
              {part.slice(2, -2)}
            </strong>
          );
        }
        if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
          return (
            <code
              key={idx}
              className="px-1 py-0.2 rounded-[2px] bg-[#0e1b2a] border border-[#24384e] text-cyan-200 font-mono-num text-[10px]"
            >
              {part.slice(1, -1)}
            </code>
          );
        }
        if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
          return (
            <em key={idx} className="italic text-[#94a3b8]">
              {part.slice(1, -1)}
            </em>
          );
        }
        return <span key={idx}>{part}</span>;
      })}
    </div>
  );
}

export function SiteCopilot({ onCaptureMapSnapshot }: SiteCopilotProps) {
  const open = useAppStore((s) => s.copilotOpen);
  const setOpen = useAppStore((s) => s.setCopilotOpen);
  const inspectorOpen = useAppStore((s) => s.inspectorOpen);
  const sitePolygon = useAppStore((s) => s.sitePolygon);
  const demGrid = useAppStore((s) => s.demGrid);
  const demRevision = useAppStore((s) => s.demRevision);
  const slopePct = useAppStore((s) => s.slopePct);
  const suitabilityGrid = useAppStore((s) => s.suitabilityGrid);
  const slopeBreakdown = useAppStore((s) => s.slopeBreakdown);
  const hydrology = useAppStore((s) => s.hydrology);
  const cutFillParams = useAppStore((s) => s.cutFillParams);
  const cutFillStats = useAppStore((s) => s.cutFillStats);
  const retainingSummary = useAppStore((s) => s.retainingSummary);
  const costRates = useAppStore((s) => s.costRates);
  const costEstimate = useAppStore((s) => s.costEstimate);
  const designPads = useAppStore((s) => s.designPads);
  const gradingFeatures = useAppStore((s) => s.gradingFeatures);
  const geotechConfig = useAppStore((s) => s.geotechConfig);
  const subsurfaceStrata = useAppStore((s) => s.subsurfaceStrata);
  const externalCatchment = useAppStore((s) => s.externalCatchment);
  const padSolarAudits = useAppStore((s) => s.padSolarAudits);
  const progressReconciliation = useAppStore((s) => s.progressReconciliation);
  const selectedPadId = useAppStore((s) => s.selectedPadId);
  const siteAwareness = useAppStore((s) => s.siteAwareness);
  const last3DSnapshotUrl = useAppStore((s) => s.last3DSnapshotUrl);
  const autoPlaceOptimalPad = useAppStore((s) => s.autoPlaceOptimalPad);
  const updateDesignPad = useAppStore((s) => s.updateDesignPad);
  const removeDesignPad = useAppStore((s) => s.removeDesignPad);
  const clearDesignPads = useAppStore((s) => s.clearDesignPads);
  const setShowSpotDepthGrid = useAppStore((s) => s.setShowSpotDepthGrid);
  const setShowRetainingWalls = useAppStore((s) => s.setShowRetainingWalls);
  const setGeotechConfig = useAppStore((s) => s.setGeotechConfig);
  const runMultiPadOptimizer = useAppStore((s) => s.runMultiPadOptimizer);
  const runSiteStressTest = useAppStore((s) => s.runSiteStressTest);
  const setFieldStakeoutActive = useAppStore((s) => s.setFieldStakeoutActive);
  const setModal3DOpen = useAppStore((s) => s.setModal3DOpen);
  const setLensMode = useAppStore((s) => s.setLensMode);
  const setCutFillParams = useAppStore((s) => s.setCutFillParams);
  const setInspectorTab = useAppStore((s) => s.setInspectorTab);
  const showToast = useAppStore((s) => s.showToast);

  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [visionEnabled, setVisionEnabled] = useState(true);
  const [engineMode, setEngineMode] = useState<CopilotTurnResult['mode']>('deterministic');
  const [aiNotice, setAiNotice] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [messages, setMessages] = useState<CopilotMessage[]>([]);

  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Reset conversation neatly when a new site is analysed
  useEffect(() => {
    abortRef.current?.abort();
    setMessages([]);
    setAiNotice(null);
    setBusy(false);
  }, [demRevision]);

  useEffect(() => {
    if (open) {
      window.setTimeout(() => inputRef.current?.focus(), 60);
    }
  }, [open]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, busy]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, setOpen]);

  const telemetry = useMemo(() => {
    if (!demGrid || !slopeBreakdown || !cutFillStats) return null;
    return buildSiteTelemetrySnapshot({
      siteName: sitePolygon?.name || 'Selected Site',
      grid: demGrid,
      slopeBreakdown,
      hydrology,
      cutFillParams,
      cutFillStats,
      costEstimate,
      designPads,
      siteAwareness,
      retainingSummary,
      gradingFeatures,
      geotechConfig,
      subsurfaceStrata,
      externalCatchment,
      padSolarAudits,
      progressReconciliation,
    });
  }, [
    sitePolygon?.name,
    demGrid,
    slopeBreakdown,
    hydrology,
    cutFillParams,
    cutFillStats,
    costEstimate,
    designPads,
    siteAwareness,
    retainingSummary,
    gradingFeatures,
    geotechConfig,
    subsurfaceStrata,
    externalCatchment,
    padSolarAudits,
    progressReconciliation,
  ]);

  if (!open || !demGrid || !slopePct || !slopeBreakdown || !cutFillStats || !telemetry) {
    return null;
  }

  const executeAction = (action: CopilotAction) => {
    switch (action.type) {
      case 'auto_place_pad': {
        const placed = autoPlaceOptimalPad(action.widthM, action.depthM);
        setInspectorTab('earthworks');
        if (placed && action.open3D) {
          setOpen(false);
          setModal3DOpen(true, 'pad');
        }
        break;
      }
      case 'update_pad': {
        updateDesignPad(action.padId, action.patch);
        setInspectorTab('earthworks');
        const hasZeroEdge =
          action.patch.cutBatterRatio === 0 ||
          action.patch.fillBatterRatio === 0 ||
          (action.patch.edgeBatters &&
            Object.values(action.patch.edgeBatters).some((v) => v === 0));
        if (hasZeroEdge) {
          setShowRetainingWalls(true);
        }
        showToast(`Applied edit to active pad (⌘Z to undo)`, 'success');
        break;
      }
      case 'remove_pad': {
        removeDesignPad(action.padId);
        setInspectorTab('earthworks');
        showToast('Removed pad (⌘Z to undo)', 'info');
        break;
      }
      case 'clear_pads': {
        clearDesignPads();
        setInspectorTab('earthworks');
        showToast('Cleared all graded pads (⌘Z to undo)', 'info');
        break;
      }
      case 'toggle_spot_grid': {
        setShowSpotDepthGrid(action.visible);
        if (action.visible) setLensMode('cutfill');
        showToast(
          action.visible ? 'Enabled Cut/Fill Spot-Depth Grid' : 'Hidden Cut/Fill Spot-Depth Grid',
          'info',
        );
        break;
      }
      case 'run_stress_test': {
        runSiteStressTest();
        break;
      }
      case 'run_pareto_optimize': {
        runMultiPadOptimizer(action.padSpecs);
        break;
      }
      case 'toggle_geotech_strata': {
        setGeotechConfig({ enabled: action.enabled });
        setInspectorTab('earthworks');
        break;
      }
      case 'toggle_field_stakeout': {
        setFieldStakeoutActive(action.active);
        break;
      }
      case 'open_3d_storm':
        setOpen(false);
        setModal3DOpen(true, 'storm');
        break;
      case 'open_3d_slice':
        setOpen(false);
        setModal3DOpen(true, 'slice');
        break;
      case 'open_3d_pad':
        setOpen(false);
        setModal3DOpen(true, 'pad');
        break;
      case 'set_lens':
        setLensMode(action.lens);
        showToast(`Switched 2D lens to ${action.lens}`, 'info');
        break;
      case 'set_grading_mode':
        setCutFillParams({ gradingMode: action.mode });
        setInspectorTab('earthworks');
        showToast(`Switched bulk earthworks to ${action.mode}`, 'success');
        break;
      case 'export_pdf':
        exportEarthworksPdf({
          siteName: sitePolygon?.name || 'Custom Site',
          grid: demGrid,
          cutFillStats,
          cutFillParams,
          slopeBreakdown,
          hydrology,
          costEstimate,
          designPads,
          siteAwareness,
          retainingSummary,
          subsurfaceStrata,
          externalCatchment,
          padSolarAudits,
          progressReconciliation,
          mapSnapshotDataUrl: onCaptureMapSnapshot(),
          studio3DSnapshotDataUrl: last3DSnapshotUrl,
        });
        showToast('Exported 2-Page Site Awareness Engineering Dossier (.PDF)', 'success');
        break;
    }
  };

  const submitPrompt = async (rawPrompt: string) => {
    const q = rawPrompt.trim();
    if (!q || busy) return;

    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    const priorHistory = messages.slice(-8).map((m) => ({
      role: m.role,
      text: m.text,
    }));

    const userMsg: CopilotMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      text: q,
    };
    setMessages((prev) => [...prev, userMsg]);
    setInput('');
    setBusy(true);

    try {
      const visionImageBase64 = visionEnabled
        ? await compressSnapshotToJpeg(onCaptureMapSnapshot() || last3DSnapshotUrl)
        : null;

      const result = await askSiteAwarenessCopilot({
        question: q,
        history: priorHistory,
        visionImageBase64,
        telemetry,
        grid: demGrid,
        slopePct,
        suitabilityGrid,
        slopeBreakdown,
        hydrology,
        cutFillParams,
        costRates,
        designPads,
        selectedPadId,
        siteAwareness,
        retainingSummary,
        signal: ctrl.signal,
      });

      if (ctrl.signal.aborted) return;

      setEngineMode(result.mode);
      setAiNotice(result.aiNotice ?? null);
      const botMsg: CopilotMessage = {
        id: `a-${Date.now()}`,
        role: 'assistant',
        text: result.answer,
        mode: result.mode,
        visionUsed: result.visionUsed,
        actions: result.actions,
        isStatutoryRefusal: result.isStatutoryRefusal,
        copyableMemo: result.copyableMemo,
      };
      setMessages((prev) => [...prev, botMsg]);

      if (result.autoExecute) {
        executeAction(result.autoExecute);
      }
    } finally {
      if (!ctrl.signal.aborted) setBusy(false);
    }
  };

  const handleCopyMemo = async (msgId: string, memo: string) => {
    try {
      await navigator.clipboard.writeText(memo);
      setCopiedId(msgId);
      showToast('Copied executive site brief to clipboard', 'success');
      window.setTimeout(() => setCopiedId((cur) => (cur === msgId ? null : cur)), 2000);
    } catch {
      showToast('Clipboard access unavailable in this browser context.', 'info');
    }
  };

  const modeBadgeLabel =
    engineMode === 'gemini'
      ? 'Gemini 3.5 Live'
      : engineMode === 'anthropic'
        ? 'Claude Live'
        : engineMode === 'openai'
          ? 'GPT-4o Live'
          : 'Deterministic Telemetry';

  return (
    <aside
      id="panel-site-copilot"
      role="dialog"
      aria-label="Ask the Site — Development Awareness AI Copilot"
      className={`fixed inset-x-2 bottom-9 sm:inset-x-auto sm:bottom-9 z-40 sm:w-[410px] max-h-[76vh] flex flex-col gis-panel rounded-[6px] border-[#2d485c] shadow-2xl overflow-hidden ${
        inspectorOpen ? 'sm:right-3 lg:right-[392px]' : 'sm:right-3'
      }`}
    >
      {/* Header */}
      <div className="px-3 py-2 bg-[#0d1924] border-b border-[#223648] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-6 h-6 rounded-[4px] bg-teal-950/80 border border-teal-500/60 flex items-center justify-center shrink-0">
            <Sparkles className="w-3.5 h-3.5 text-teal-300" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <h2 className="text-[12px] font-semibold text-[#f8fafc] truncate">Ask the Site</h2>
              <span
                id="badge-copilot-mode"
                className={`text-[9px] font-mono-num uppercase tracking-wider px-1.5 py-0.5 rounded-[2px] border shrink-0 ${
                  engineMode === 'deterministic'
                    ? 'bg-[#122638] border-[#254d6e] text-[#7dd3fc]'
                    : 'bg-teal-950/80 border-teal-400/70 text-teal-200'
                }`}
              >
                {modeBadgeLabel}
              </span>
            </div>
            <div className="text-[9.5px] font-mono-num text-[#8b9bb0] truncate">
              {telemetry.siteName} · {telemetry.areaHa} ha · {telemetry.resolutionM}m {telemetry.verticalDatum}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            id="btn-copilot-vision"
            type="button"
            onClick={() => setVisionEnabled(!visionEnabled)}
            title="Attach live viewport JPEG snapshot to Gemini 3.5 for Multimodal Vision Grounding"
            className={`h-6 px-1.5 rounded-[3px] border text-[9.5px] font-semibold flex items-center gap-1 transition-colors ${
              visionEnabled
                ? 'bg-cyan-950/85 border-cyan-400/75 text-cyan-200'
                : 'bg-[#16212e] border-[#283a4d] text-[#64748b] hover:text-[#cbd5e1]'
            }`}
          >
            {visionEnabled ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
            <span>Vision</span>
          </button>
          <button
            id="btn-close-copilot"
            type="button"
            onClick={() => setOpen(false)}
            className="w-6 h-6 rounded-[3px] bg-[#16212e] hover:bg-[#203144] border border-[#283a4d] flex items-center justify-center text-[#94a3b8] hover:text-white shrink-0"
            aria-label="Close Ask the Site Copilot"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Physical Telemetry Grounding Banner */}
      <div className="px-3 py-1.5 bg-[#0b121b] border-b border-[#1d2b3b] flex items-center justify-between gap-2 text-[9.5px] text-[#8b9bb0] shrink-0">
        <span className="flex items-center gap-1.5 truncate">
          <ShieldCheck className="w-3 h-3 text-emerald-400 shrink-0" />
          {visionEnabled
            ? 'Grounded in live telemetry JSON + viewport Vision snapshot'
            : 'Grounded 100% in measured topography, hydrology & earthworks'}
        </span>
        <span className="font-mono-num text-[#64748b] shrink-0">⌘K</span>
      </div>

      {aiNotice && (
        <div
          id="banner-copilot-ai-status"
          role="status"
          className="px-3 py-1.5 bg-amber-950/50 border-b border-amber-500/45 text-[10px] text-amber-200 leading-snug shrink-0"
        >
          {aiNotice}
        </div>
      )}

      {/* Messages & Empty State (non-scrolling bg wrapper prevents Chromium WebGL scroll-layer bleed) */}
      <div className="flex-1 min-h-[190px] max-h-[44vh] flex flex-col bg-[#0b0f16] overflow-hidden">
        <div
          ref={scrollRef}
          id="copilot-messages"
          className="flex-1 min-h-0 overflow-y-auto gis-scroll p-3 space-y-2.5 bg-transparent"
        >
        {messages.length === 0 ? (
          <div className="space-y-2.5">
            <div className="p-2.5 rounded-[4px] bg-[#111924] border border-[#223143] text-[11px] text-[#cbd5e1] leading-relaxed">
              <div className="flex items-center gap-1.5 text-teal-300 font-semibold mb-1">
                <Bot className="w-3.5 h-3.5" />
                Vision-Grounded Physical Site Copilot
              </div>
              Run a <span className="font-mono-num text-cyan-200">&ldquo;Full Stress-Test&rdquo;</span>,{' '}
              <span className="font-mono-num text-cyan-200">&ldquo;Optimize 2 pads: 28x18m and 16x12m&rdquo;</span>,
              edit edges (<span className="font-mono-num text-cyan-200">&ldquo;Set north edge to retaining wall&rdquo;</span>),
              or audit rock excavation &amp; 21 Jun winter sun hours.
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
              {SMART_CHIPS.map((chip) => (
                <button
                  key={chip.id}
                  id={chip.id}
                  type="button"
                  onClick={() => void submitPrompt(chip.prompt)}
                  className="text-left px-2.5 py-2 rounded-[4px] bg-[#131d2b] hover:bg-[#19283b] border border-[#25374c] hover:border-teal-500/60 text-[10.5px] font-medium text-[#e2e8f0] flex items-center justify-between gap-1.5 transition-colors"
                >
                  <span className="truncate">{chip.label}</span>
                  <ArrowRight className="w-3 h-3 text-teal-400 shrink-0" />
                </button>
              ))}
            </div>
          </div>
        ) : (
          <>
            {messages.map((msg) => (
              <div
                key={msg.id}
                className={`rounded-[5px] px-2.5 py-2 text-[11px] ${
                  msg.role === 'user'
                    ? 'bg-[#13293d] border border-[#224a6b] text-[#e0f2fe] ml-6'
                    : msg.isStatutoryRefusal
                      ? 'bg-[#1e170d] border border-amber-500/55 text-[#fde68a] mr-2'
                      : 'bg-[#121a26] border border-[#243447] text-[#cbd5e1] mr-2'
                }`}
              >
                {msg.isStatutoryRefusal && (
                  <div className="text-[9.5px] font-mono-num uppercase tracking-wider text-amber-300 font-semibold mb-1">
                    Physical Telemetry Guardrail · No Statutory Speculation
                  </div>
                )}
                {msg.visionUsed && (
                  <div className="inline-flex items-center gap-1 text-[9px] font-mono-num uppercase tracking-wider px-1.5 py-0.2 mb-1 rounded-[2px] bg-cyan-950/80 border border-cyan-500/50 text-cyan-200">
                    <Eye className="w-2.5 h-2.5" />
                    Vision Grounded
                  </div>
                )}
                <div className="space-y-0.5">
                  {msg.text.split('\n').map((line, i) => renderFormattedLine(line, i))}
                </div>

                {(msg.actions?.length || msg.copyableMemo) && (
                  <div className="flex flex-wrap items-center gap-1.5 mt-2 pt-2 border-t border-[#223143]">
                    {msg.actions?.map((act, idx) => (
                      <button
                        key={`${msg.id}-act-${idx}`}
                        type="button"
                        onClick={() => executeAction(act)}
                        className="h-[22px] px-2 rounded-[3px] bg-[#0f2940] hover:bg-[#153a5a] border border-[#275c85] text-[10px] font-semibold text-[#7dd3fc] flex items-center gap-1 transition-colors"
                      >
                        <ArrowRight className="w-2.5 h-2.5" />
                        {act.label}
                      </button>
                    ))}
                    {msg.copyableMemo && (
                      <button
                        type="button"
                        onClick={() => void handleCopyMemo(msg.id, msg.copyableMemo!)}
                        className="h-[22px] px-2 rounded-[3px] bg-[#152420] hover:bg-[#1b332c] border border-emerald-500/50 text-[10px] font-semibold text-emerald-200 flex items-center gap-1 transition-colors"
                      >
                        {copiedId === msg.id ? (
                          <Check className="w-2.5 h-2.5 text-emerald-300" />
                        ) : (
                          <Copy className="w-2.5 h-2.5" />
                        )}
                        {copiedId === msg.id ? 'Copied' : 'Copy Brief'}
                      </button>
                    )}
                  </div>
                )}
              </div>
            ))}

            {busy && (
              <div className="flex items-center gap-2 px-2.5 py-2 rounded-[4px] bg-[#121a26] border border-[#243447] text-[10.5px] text-teal-300 mr-8">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                Evaluating physical site telemetry...
              </div>
            )}

            {/* Quick follow-up chips row */}
            <div className="flex flex-wrap gap-1 pt-1">
              {SMART_CHIPS.map((chip) => (
                <button
                  key={`${chip.id}-mini`}
                  type="button"
                  disabled={busy}
                  onClick={() => void submitPrompt(chip.prompt)}
                  className="px-2 py-0.5 rounded-[3px] bg-[#111924] hover:bg-[#182536] border border-[#223244] text-[9.5px] text-[#94a3b8] hover:text-[#e2e8f0] disabled:opacity-40"
                >
                  {chip.label}
                </button>
              ))}
            </div>
          </>
        )}
        </div>
      </div>

      {/* Prompt Input Form */}
      <form
        id="form-copilot"
        onSubmit={(e) => {
          e.preventDefault();
          void submitPrompt(input);
        }}
        className="p-2 bg-[#0f1621] border-t border-[#223142] flex items-center gap-1.5 shrink-0"
      >
        <input
          ref={inputRef}
          id="input-copilot-prompt"
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask about slope, floods, pads (e.g. 30x20m) or grading cost..."
          className="flex-1 min-w-0 h-[30px] px-2.5 text-[11px] bg-[#090d14] border border-[#253447] focus:border-teal-400 rounded-[4px] text-[#e6edf3] placeholder-[#64748b] outline-none"
        />
        <button
          id="btn-copilot-send"
          type="submit"
          disabled={busy || !input.trim()}
          className="h-[30px] px-2.5 rounded-[4px] bg-teal-950/90 hover:bg-teal-900 border border-teal-400/75 text-teal-100 text-[11px] font-semibold flex items-center gap-1 disabled:opacity-40 shrink-0"
          aria-label="Send prompt"
        >
          <Send className="w-3 h-3" />
          <span className="hidden sm:inline">Ask</span>
        </button>
      </form>
    </aside>
  );
}
