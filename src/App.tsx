import { Component, lazy, Suspense, useCallback, useEffect, useRef, type ErrorInfo, type ReactNode } from 'react';
import { useStudioOsBridge } from './bridge/useStudioOsBridge';
import { FieldStakeoutHud } from './components/FieldStakeoutHud';
import { InspectorDrawer } from './components/InspectorDrawer';
import { MapFooter } from './components/MapFooter';
import { MapViewport } from './components/MapViewport';
import { ProfileDrawer } from './components/ProfileDrawer';
import { SavedSitesModal } from './components/SavedSitesModal';
import { SiteCopilot } from './components/SiteCopilot';
import { ToolRail } from './components/ToolRail';
import { TopBar } from './components/TopBar';
import { useAppStore } from './store/useAppStore';

const Terrain3DModal = lazy(() =>
  import('./components/Terrain3DModal').then((m) => ({ default: m.Terrain3DModal })),
);

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

class AppErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  constructor(props: { children: ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const message = error instanceof Error ? error.message : 'An unexpected rendering error occurred.';
    return { hasError: true, message };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[Map Lab. DA] Unhandled UI error:', error, info.componentStack);
  }

  handleReset = () => {
    try {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
      useAppStore.getState().clearSite();
    } catch {
      // ignore reset errors
    }
    this.setState({ hasError: false, message: '' });
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="w-screen h-screen bg-[#0c1016] text-[#e6edf3] flex items-center justify-center p-6">
          <div className="max-w-md w-full rounded-[6px] bg-[#11161f] border border-[#25303f] p-5 space-y-3 shadow-2xl">
            <h1 className="text-[15px] font-semibold text-[#f8fafc]">
              Map Lab. DA encountered a display error
            </h1>
            <p className="text-[12px] text-[#94a3b8] leading-relaxed">
              The active site payload or WebGL view could not be rendered cleanly. Your workspace can be
              reset safely without losing browser session state.
            </p>
            {this.state.message && (
              <div className="text-[11px] font-mono-num text-amber-300 bg-[#1a150e] border border-amber-500/40 rounded-[4px] px-2.5 py-1.5 break-words">
                {this.state.message}
              </div>
            )}
            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={this.handleReset}
                className="px-3 py-1.5 rounded-[4px] bg-[#0f2940] hover:bg-[#143757] border border-[#246394] text-[12px] font-semibold text-[#7dd3fc]"
              >
                Reset Site &amp; Continue
              </button>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="px-3 py-1.5 rounded-[4px] bg-[#17202c] hover:bg-[#1e2a39] border border-[#2a384a] text-[12px] font-medium text-[#cbd5e1]"
              >
                Reload App
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function MapLabAppShell() {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const snapshotGetterRef = useRef<() => string | null>(() => null);

  const loadLocalSurveyFile = useAppStore((s) => s.loadLocalSurveyFile);
  const restoreFromShareHash = useAppStore((s) => s.restoreFromShareHash);
  const toast = useAppStore((s) => s.toast);

  const {
    status: bridgeStatus,
    syncPreview,
    isPatchInFlight,
    isCurrentPreviewSynced,
    lastSyncedRevision,
    lastSyncNotice,
    errorMessage: bridgeErrorMessage,
    snapProjectParcel,
    sendToLabProject,
  } = useStudioOsBridge();

  useEffect(() => {
    restoreFromShareHash();
    const onHashChange = () => restoreFromShareHash();
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [restoreFromShareHash]);

  // Global keyboard shortcuts: Cmd/Ctrl+K (Ask Site), Cmd/Ctrl+Z (Undo), Cmd+Shift+Z / Ctrl+Y (Redo)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if ((e.metaKey || e.ctrlKey) && key === 'k') {
        e.preventDefault();
        const st = useAppStore.getState();
        if (!st.demGrid) {
          st.showToast('Draw a boundary, snap a parcel, or drop a survey first to ask the Site Copilot.', 'info');
          return;
        }
        st.setCopilotOpen(!st.copilotOpen);
        return;
      }

      const target = e.target as HTMLElement | null;
      const isEditingText =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);
      if (isEditingText) return;

      if ((e.metaKey || e.ctrlKey) && key === 'z' && !e.shiftKey) {
        const st = useAppStore.getState();
        if (st.undoStack.length > 0) {
          e.preventDefault();
          st.undo();
        }
      } else if ((e.metaKey || e.ctrlKey) && ((key === 'z' && e.shiftKey) || key === 'y')) {
        const st = useAppStore.getState();
        if (st.redoStack.length > 0) {
          e.preventDefault();
          st.redo();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleMapReady = useCallback((captureFn: () => string | null) => {
    snapshotGetterRef.current = captureFn;
  }, []);

  const handleTriggerFileUpload = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      void loadLocalSurveyFile(file);
    }
    e.target.value = '';
  };

  // Auto-dismiss transient toast notifications
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => {
      if (useAppStore.getState().toast?.nonce === toast.nonce) {
        useAppStore.setState({ toast: null });
      }
    }, 4200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  return (
    <div
      id="app-root"
      data-bridge-status={bridgeStatus}
      className="w-screen h-screen flex flex-col overflow-hidden bg-[#0c1016] text-[#e6edf3]"
    >
      {/* Hidden local GeoTIFF / ESRI .ASC / Drone LAS / Surveyor CSV / 3D DXF / Patch JSON picker */}
      <input
        ref={fileInputRef}
        id="input-local-geotiff"
        type="file"
        accept=".tif,.tiff,.asc,.csv,.txt,.xyz,.dxf,.las,.laz,.json"
        onChange={handleFileChange}
        className="hidden"
      />

      <TopBar />

      <main className="flex-1 flex min-h-0 min-w-0 relative overflow-hidden">
        <ToolRail onTriggerFileUpload={handleTriggerFileUpload} />

        {/* Map Canvas + Collapsible Bottom Elevation Cross-Section */}
        <div className="flex-1 flex flex-col min-w-0 min-h-0 relative">
          <MapViewport onMapReady={handleMapReady} />
          <FieldStakeoutHud />
          <ProfileDrawer />
        </div>

        <InspectorDrawer
          onTriggerFileUpload={handleTriggerFileUpload}
          onCaptureMapSnapshot={() => snapshotGetterRef.current()}
          onSendToFeasibility={sendToLabProject}
          onSnapProjectParcel={snapProjectParcel}
          syncPreview={syncPreview}
          isPatchInFlight={isPatchInFlight}
          isCurrentPreviewSynced={isCurrentPreviewSynced}
          lastSyncedRevision={lastSyncedRevision}
          lastSyncNotice={lastSyncNotice}
          bridgeErrorMessage={bridgeErrorMessage}
        />

        <SiteCopilot onCaptureMapSnapshot={() => snapshotGetterRef.current()} />

        {/* Compact Top-Center Toast Notification (never overlaps Copilot prompt or bottom HUDs) */}
        {toast && (
          <div
            role="status"
            className={`fixed top-12 left-1/2 -translate-x-1/2 z-50 px-3 py-1.5 rounded-[4px] border text-[11.5px] font-medium shadow-xl pointer-events-none max-w-[92vw] text-center ${
              toast.tone === 'error'
                ? 'bg-[#2a1215]/95 border-red-500/60 text-red-200'
                : toast.tone === 'success'
                  ? 'bg-[#0e2620]/95 border-emerald-500/50 text-emerald-200'
                  : 'bg-[#121c28]/95 border-[#38bdf8]/50 text-[#e0f2fe]'
            }`}
          >
            {toast.text}
          </div>
        )}
      </main>

      <MapFooter />

      <SavedSitesModal />

      <Suspense fallback={null}>
        <Terrain3DModal />
      </Suspense>
    </div>
  );
}

export function App() {
  return (
    <AppErrorBoundary>
      <MapLabAppShell />
    </AppErrorBoundary>
  );
}

export default App;
