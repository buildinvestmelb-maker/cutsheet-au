import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Map as MapLibreMap,
  Marker,
  NavigationControl,
  ScaleControl,
  setWorkerUrl,
  type GeoJSONSource,
  type ImageSource,
  type MapMouseEvent,
} from 'maplibre-gl';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { Check, Droplets, Layers, Loader2, Mountain, Play, Upload, X } from 'lucide-react';
import { DEFAULT_AU_CENTER, DEFAULT_AU_ZOOM } from '../data/auCities';
import {
  AU_CADASTRE_RASTER_OVERLAYS,
  fetchActCadastreViewportGeoJson,
} from '../engine/auCadastreClient';
import { computeWgs84PolygonAreaM2, metricToWgs84 } from '../engine/crs';
import { ensureMapTerrainProtocolRegistered, setActiveMapDemGrid } from '../engine/mapTerrainProtocol';
import { MapThreeOverlayLayer } from '../engine/mapThreeLayer';
import { detectAustralianState, StateOverlayRegistry } from '../engine/stateOverlayRegistry';
import { parseSurveyDxfPoints } from '../engine/surveySurfaceParser';
import { sampleGridAtLngLat } from '../engine/terrainMath';
import { useAppStore } from '../store/useAppStore';
import type { AustralianStateCode } from '../types/terrain';

setWorkerUrl(maplibreWorkerUrl);
ensureMapTerrainProtocolRegistered();

interface MapViewportProps {
  onMapReady?: (captureSnapshot: () => string | null) => void;
}

const EMPTY_FC: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

// Seamless even-length MapLibre dash patterns (period 7.2 = dash 2.4 + gap 4.8)
// advancing strictly forward along vertex order (upstream -> downstream).
const FLOW_DASH_FRAMES: number[][] = [
  [2.4, 4.8],
  [0, 0.4, 2.4, 4.4],
  [0, 0.8, 2.4, 4.0],
  [0, 1.2, 2.4, 3.6],
  [0, 1.6, 2.4, 3.2],
  [0, 2.0, 2.4, 2.8],
  [0, 2.4, 2.4, 2.4],
  [0, 2.8, 2.4, 2.0],
  [0, 3.2, 2.4, 1.6],
  [0, 3.6, 2.4, 1.2],
  [0, 4.0, 2.4, 0.8],
  [0, 4.4, 2.4, 0.4],
  [0, 4.8, 2.4, 0],
  [0.4, 4.8, 2.0, 0],
  [0.8, 4.8, 1.6, 0],
  [1.2, 4.8, 1.2, 0],
  [1.6, 4.8, 0.8, 0],
  [2.0, 4.8, 0.4, 0],
];

function makeRectRing(a: [number, number], b: [number, number]): [number, number][] {
  const minLng = Math.min(a[0], b[0]);
  const maxLng = Math.max(a[0], b[0]);
  const minLat = Math.min(a[1], b[1]);
  const maxLat = Math.max(a[1], b[1]);
  return [
    [minLng, maxLat],
    [maxLng, maxLat],
    [maxLng, minLat],
    [minLng, minLat],
  ];
}

function ringToPolygonGeoJson(ring: [number, number][]): GeoJSON.FeatureCollection {
  if (ring.length < 3) return EMPTY_FC;
  const closed = [...ring, ring[0]];
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: {},
        geometry: { type: 'Polygon', coordinates: [closed] },
      },
    ],
  };
}

export function MapViewport({ onMapReady }: MapViewportProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const threeLayerRef = useRef<MapThreeOverlayLayer | null>(null);
  const sandboxMarkersRef = useRef<Marker[]>([]);
  const zoneLabelMarkersRef = useRef<Marker[]>([]);
  const retainingMarkersRef = useRef<Marker[]>([]);
  const spotDepthMarkersRef = useRef<Marker[]>([]);
  const boreholeMarkersRef = useRef<Marker[]>([]);
  const inflowMarkersRef = useRef<Marker[]>([]);
  const gpsMarkerRef = useRef<Marker | null>(null);
  const losBlockerMarkerRef = useRef<Marker | null>(null);
  const lastLensRevRef = useRef<number>(-1);
  const lastFlyNonceRef = useRef<number>(-1);
  const [mapLoaded, setMapLoaded] = useState(false);

  const toolMode = useAppStore((s) => s.toolMode);
  const basemapMode = useAppStore((s) => s.basemapMode);
  const sitePolygon = useAppStore((s) => s.sitePolygon);
  const draftVertices = useAppStore((s) => s.draftVertices);
  const profileLine = useAppStore((s) => s.profileLine);
  const profileDraftStart = useAppStore((s) => s.profileDraftStart);
  const profileHoverPoint = useAppStore((s) => s.profileHoverPoint);
  const profileBlockerLngLat = useAppStore((s) => s.profileBlockerLngLat);
  const demGrid = useAppStore((s) => s.demGrid);
  const demRevision = useAppStore((s) => s.demRevision);
  const proposedGrid = useAppStore((s) => s.proposedGrid);
  const retainingSummary = useAppStore((s) => s.retainingSummary);
  const spotDepthGridGeoJson = useAppStore((s) => s.spotDepthGridGeoJson);
  const showRetainingWalls = useAppStore((s) => s.showRetainingWalls);
  const showSpotDepthGrid = useAppStore((s) => s.showSpotDepthGrid);
  const geotechConfig = useAppStore((s) => s.geotechConfig);
  const externalCatchment = useAppStore((s) => s.externalCatchment);
  const progressReconciliation = useAppStore((s) => s.progressReconciliation);
  const showProgressDiff = useAppStore((s) => s.showProgressDiff);
  const fieldStakeoutActive = useAppStore((s) => s.fieldStakeoutActive);
  const fieldGpsFix = useAppStore((s) => s.fieldGpsFix);
  const map3DEnabled = useAppStore((s) => s.map3DEnabled);
  const map3DExaggeration = useAppStore((s) => s.map3DExaggeration);
  const map3DShowDesignPlane = useAppStore((s) => s.map3DShowDesignPlane);
  const map3DShowFlowParticles = useAppStore((s) => s.map3DShowFlowParticles);
  const modal3DOpen = useAppStore((s) => s.modal3DOpen);
  const setMap3DExaggeration = useAppStore((s) => s.setMap3DExaggeration);
  const setMap3DShowDesignPlane = useAppStore((s) => s.setMap3DShowDesignPlane);
  const setMap3DShowFlowParticles = useAppStore((s) => s.setMap3DShowFlowParticles);
  const lensImageUrl = useAppStore((s) => s.lensImageUrl);
  const lensOpacity = useAppStore((s) => s.lensOpacity);
  const showContours = useAppStore((s) => s.showContours);
  const contoursGeoJson = useAppStore((s) => s.contoursGeoJson);
  const showStreamlines = useAppStore((s) => s.showStreamlines);
  const showBasins = useAppStore((s) => s.showBasins);
  const hydrology = useAppStore((s) => s.hydrology);
  const showCadastreLines = useAppStore((s) => s.showCadastreLines);
  const isSnappingParcel = useAppStore((s) => s.isSnappingParcel);
  const hoverSample = useAppStore((s) => s.hoverSample);
  const flyTo = useAppStore((s) => s.flyTo);
  const isAnalysing = useAppStore((s) => s.isAnalysing);
  const statusMessage = useAppStore((s) => s.statusMessage);
  const errorMessage = useAppStore((s) => s.errorMessage);
  const clearError = useAppStore((s) => s.clearError);
  const analyseSite = useAppStore((s) => s.analyseSite);
  const loadLocalSurveyFile = useAppStore((s) => s.loadLocalSurveyFile);
  const uploadSandboxPlanFile = useAppStore((s) => s.uploadSandboxPlanFile);
  const setToolMode = useAppStore((s) => s.setToolMode);

  // Site Geometry Overlays (Site Amalgamation, Sandbox Plan, Custom Graded Building Pads)
  const amalgamationSummary = useAppStore((s) => s.amalgamationSummary);
  const applyAmalgamatedSite = useAppStore((s) => s.applyAmalgamatedSite);
  const sandboxPlan = useAppStore((s) => s.sandboxPlan);
  const designPads = useAppStore((s) => s.designPads);
  const selectedPadId = useAppStore((s) => s.selectedPadId);

  const [mousePos, setMousePos] = useState<[number, number] | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [mapZoom, setMapZoom] = useState<number>(DEFAULT_AU_ZOOM);
  const [viewportState, setViewportState] = useState<AustralianStateCode | null>(null);
  const [isLoadingCadastre, setIsLoadingCadastre] = useState(false);

  // Initialize MapLibre GL map once
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = new MapLibreMap({
      container: containerRef.current,
      center: DEFAULT_AU_CENTER,
      zoom: DEFAULT_AU_ZOOM,
      maxZoom: 19,
      minZoom: 3.2,
      attributionControl: false,
      canvasContextAttributes: { preserveDrawingBuffer: true },
      style: {
        version: 8,
        sources: {
          'esri-satellite': {
            type: 'raster',
            tiles: [
              'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
            ],
            tileSize: 256,
            maxzoom: 18,
          },
          'esri-dark': {
            type: 'raster',
            tiles: [
              'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}',
            ],
            tileSize: 256,
            maxzoom: 16,
          },
          'esri-labels': {
            type: 'raster',
            tiles: [
              'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
            ],
            tileSize: 256,
            maxzoom: 16,
          },
        },
        layers: [
          {
            id: 'basemap-satellite',
            type: 'raster',
            source: 'esri-satellite',
            layout: { visibility: 'visible' },
          },
          {
            id: 'basemap-dark',
            type: 'raster',
            source: 'esri-dark',
            layout: { visibility: 'none' },
          },
          {
            id: 'basemap-labels',
            type: 'raster',
            source: 'esri-labels',
            paint: { 'raster-opacity': 0.78 },
          },
        ],
      },
    });

    map.addControl(new NavigationControl({ showCompass: true }), 'bottom-left');
    map.addControl(new ScaleControl({ maxWidth: 110, unit: 'metric' }), 'bottom-left');

    map.on('load', () => {
      // Register crisp high-DPI downhill directional water-flow chevron sprite (pointing +X = downstream)
      if (!map.hasImage('flow-arrow')) {
        const arrowCanvas = document.createElement('canvas');
        arrowCanvas.width = 24;
        arrowCanvas.height = 24;
        const actx = arrowCanvas.getContext('2d');
        if (actx) {
          actx.lineCap = 'round';
          actx.lineJoin = 'round';
          // Deep ocean halo keeps flow chevrons razor-sharp over bright satellite imagery
          actx.strokeStyle = 'rgba(2, 44, 74, 0.88)';
          actx.lineWidth = 5.6;
          actx.beginPath();
          actx.moveTo(7, 5);
          actx.lineTo(17, 12);
          actx.lineTo(7, 19);
          actx.stroke();

          actx.strokeStyle = '#e0faff';
          actx.lineWidth = 2.8;
          actx.beginPath();
          actx.moveTo(7, 5);
          actx.lineTo(17, 12);
          actx.lineTo(7, 19);
          actx.stroke();

          const imgData = actx.getImageData(0, 0, 24, 24);
          map.addImage('flow-arrow', imgData, { pixelRatio: 2 });
        }
      }

      // Australia-Wide Cadastral Parcel Boundaries (512px tiles reduce state GIS load by 75%)
      for (const overlay of AU_CADASTRE_RASTER_OVERLAYS) {
        map.addSource(overlay.sourceId, {
          type: 'raster',
          tiles: [overlay.tileUrl],
          tileSize: 512,
          bounds: overlay.bounds,
          minzoom: 14,
          maxzoom: 19,
        });
        map.addLayer({
          id: overlay.layerId,
          type: 'raster',
          source: overlay.sourceId,
          layout: { visibility: 'none' },
          paint: {
            'raster-opacity': 0.86,
            'raster-fade-duration': 0,
          },
        });
      }

      map.addSource('cadastre-parcels-source', { type: 'geojson', data: EMPTY_FC });
      map.addLayer({
        id: 'cadastre-parcels-casing',
        type: 'line',
        source: 'cadastre-parcels-source',
        layout: { visibility: 'none' },
        paint: {
          'line-color': '#0f172a',
          'line-width': 2.5,
          'line-opacity': 0.45,
        },
      });
      map.addLayer({
        id: 'cadastre-parcels-outline',
        type: 'line',
        source: 'cadastre-parcels-source',
        layout: { visibility: 'none' },
        paint: {
          'line-color': '#facc15',
          'line-width': 1.35,
          'line-opacity': 0.92,
        },
      });

      // Vector sources (ordered cleanly bottom -> top)
      map.addSource('contours-source', { type: 'geojson', data: EMPTY_FC });
      map.addSource('basins-source', { type: 'geojson', data: EMPTY_FC });
      map.addSource('basin-points-source', { type: 'geojson', data: EMPTY_FC });
      map.addSource('streamlines-source', { type: 'geojson', data: EMPTY_FC });
      map.addSource('sandbox-vector-source', { type: 'geojson', data: EMPTY_FC });
      map.addSource('design-pads-source', { type: 'geojson', data: EMPTY_FC });
      map.addSource('retaining-walls-source', { type: 'geojson', data: EMPTY_FC });
      map.addSource('amalgamation-lots-source', { type: 'geojson', data: EMPTY_FC });
      map.addSource('site-polygon-source', { type: 'geojson', data: EMPTY_FC });
      map.addSource('draft-source', { type: 'geojson', data: EMPTY_FC });
      map.addSource('profile-line-source', { type: 'geojson', data: EMPTY_FC });
      map.addSource('profile-marker-source', { type: 'geojson', data: EMPTY_FC });

      // Marching-squares contours
      map.addLayer({
        id: 'contours-minor',
        type: 'line',
        source: 'contours-source',
        filter: ['!=', ['get', 'isMajor'], true],
        paint: {
          'line-color': '#e2e8f0',
          'line-width': 0.8,
          'line-opacity': 0.42,
        },
      });
      map.addLayer({
        id: 'contours-major',
        type: 'line',
        source: 'contours-source',
        filter: ['==', ['get', 'isMajor'], true],
        paint: {
          'line-color': '#f8fafc',
          'line-width': 1.5,
          'line-opacity': 0.72,
        },
      });

      // Natural low-point depressions (potential retarding basins)
      map.addLayer({
        id: 'basins-fill',
        type: 'fill',
        source: 'basins-source',
        paint: {
          'fill-color': '#f59e0b',
          'fill-opacity': 0.28,
        },
      });
      map.addLayer({
        id: 'basins-outline',
        type: 'line',
        source: 'basins-source',
        paint: {
          'line-color': '#fbbf24',
          'line-width': 1.5,
          'line-dasharray': [3, 2],
        },
      });
      map.addLayer({
        id: 'basin-points',
        type: 'circle',
        source: 'basin-points-source',
        paint: {
          'circle-radius': 4.5,
          'circle-color': '#f59e0b',
          'circle-stroke-color': '#0f172a',
          'circle-stroke-width': 1.5,
        },
      });

      // Overland Stormwater Flow Channels (Chaikin-smoothed, tapered by catchment, animated downhill + directional chevrons)
      map.addLayer({
        id: 'streamlines-glow',
        type: 'line',
        source: 'streamlines-source',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#0369a1',
          'line-width': ['+', ['*', ['get', 'weight'], 1.15], 2.4],
          'line-opacity': 0.42,
          'line-blur': 1.4,
        },
      });
      map.addLayer({
        id: 'streamlines-line',
        type: 'line',
        source: 'streamlines-source',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': [
            'interpolate',
            ['linear'],
            ['get', 'weight'],
            1,
            '#38bdf8',
            2.5,
            '#06b6d4',
            4.5,
            '#22d3ee',
          ],
          'line-width': ['+', ['*', ['get', 'weight'], 0.65], 0.95],
          'line-opacity': 0.92,
        },
      });
      map.addLayer({
        id: 'streamlines-flow-pulse',
        type: 'line',
        source: 'streamlines-source',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#e0faff',
          'line-width': ['+', ['*', ['get', 'weight'], 0.34], 0.65],
          'line-opacity': 0.85,
          'line-dasharray': FLOW_DASH_FRAMES[0],
        },
      });
      map.addLayer({
        id: 'streamlines-arrows',
        type: 'symbol',
        source: 'streamlines-source',
        layout: {
          'symbol-placement': 'line',
          'symbol-spacing': 74,
          'icon-image': 'flow-arrow',
          'icon-size': ['interpolate', ['linear'], ['get', 'weight'], 1, 0.72, 4.5, 1.06],
          'icon-rotation-alignment': 'map',
          'icon-pitch-alignment': 'map',
          'icon-padding': 5,
          'icon-allow-overlap': false,
        },
        paint: {
          'icon-opacity': 0.94,
        },
      });

      // Custom Site Sandbox Vector Plan Overlay (.DXF / .GeoJSON)
      map.addLayer({
        id: 'sandbox-vector-fill',
        type: 'fill',
        source: 'sandbox-vector-source',
        filter: ['==', ['geometry-type'], 'Polygon'],
        paint: {
          'fill-color': '#e879f9',
          'fill-opacity': 0.14,
        },
      });
      map.addLayer({
        id: 'sandbox-vector-line',
        type: 'line',
        source: 'sandbox-vector-source',
        paint: {
          'line-color': '#f0abfc',
          'line-width': 1.5,
          'line-opacity': 0.9,
        },
      });

      // Custom Graded Building Pads (Gold/Amber footprints with bright cyan highlight when selected)
      map.addLayer({
        id: 'design-pads-fill',
        type: 'fill',
        source: 'design-pads-source',
        paint: {
          'fill-color': ['case', ['==', ['get', 'selected'], true], '#38bdf8', '#f59e0b'],
          'fill-opacity': ['case', ['==', ['get', 'selected'], true], 0.32, 0.22],
        },
      });
      map.addLayer({
        id: 'design-pads-outline',
        type: 'line',
        source: 'design-pads-source',
        paint: {
          'line-color': ['case', ['==', ['get', 'selected'], true], '#7dd3fc', '#fbbf24'],
          'line-width': ['case', ['==', ['get', 'selected'], true], 2.4, 1.8],
          'line-opacity': 0.96,
        },
      });

      // Structural Retaining Wall Highlights (>1.0m Amber Engineer Threshold · >2.0m Crimson Heavy Retaining)
      map.addLayer({
        id: 'retaining-walls-batter-step',
        type: 'line',
        source: 'retaining-walls-source',
        filter: ['!=', ['get', 'isVerticalWall'], true],
        paint: {
          'line-color': ['case', ['==', ['get', 'tier'], 'gt2m'], '#ef4444', '#f59e0b'],
          'line-width': 3.0,
          'line-dasharray': [2.2, 1.6],
          'line-opacity': 0.88,
        },
      });
      map.addLayer({
        id: 'retaining-walls-vertical',
        type: 'line',
        source: 'retaining-walls-source',
        filter: ['==', ['get', 'isVerticalWall'], true],
        paint: {
          'line-color': ['case', ['==', ['get', 'tier'], 'gt2m'], '#ef4444', '#f59e0b'],
          'line-width': ['case', ['==', ['get', 'tier'], 'gt2m'], 4.8, 3.8],
          'line-opacity': 0.98,
        },
      });

      // Site Amalgamation Constituent Lots (amber fill + dashed original internal title lines)
      map.addLayer({
        id: 'amalgamation-lots-fill',
        type: 'fill',
        source: 'amalgamation-lots-source',
        paint: {
          'fill-color': '#f59e0b',
          'fill-opacity': 0.16,
        },
      });
      map.addLayer({
        id: 'amalgamation-lots-outline',
        type: 'line',
        source: 'amalgamation-lots-source',
        paint: {
          'line-color': '#fbbf24',
          'line-width': 1.6,
          'line-dasharray': [3, 2],
          'line-opacity': 0.9,
        },
      });

      // Site polygon fill & outline
      map.addLayer({
        id: 'site-polygon-fill',
        type: 'fill',
        source: 'site-polygon-source',
        paint: {
          'fill-color': '#38bdf8',
          'fill-opacity': 0.12,
        },
      });
      map.addLayer({
        id: 'site-polygon-outline',
        type: 'line',
        source: 'site-polygon-source',
        paint: {
          'line-color': '#38bdf8',
          'line-width': 2.2,
        },
      });

      // Draft drawing preview
      map.addLayer({
        id: 'draft-fill',
        type: 'fill',
        source: 'draft-source',
        filter: ['==', ['geometry-type'], 'Polygon'],
        paint: {
          'fill-color': '#38bdf8',
          'fill-opacity': 0.16,
        },
      });
      map.addLayer({
        id: 'draft-line',
        type: 'line',
        source: 'draft-source',
        paint: {
          'line-color': '#7dd3fc',
          'line-width': 2,
          'line-dasharray': [4, 3],
        },
      });
      map.addLayer({
        id: 'draft-points',
        type: 'circle',
        source: 'draft-source',
        filter: ['==', ['geometry-type'], 'Point'],
        paint: {
          'circle-radius': 4,
          'circle-color': '#38bdf8',
          'circle-stroke-color': '#0f172a',
          'circle-stroke-width': 1.5,
        },
      });

      // Cross-section profile line + synchronized hover marker
      map.addLayer({
        id: 'profile-line-casing',
        type: 'line',
        source: 'profile-line-source',
        paint: {
          'line-color': '#0f172a',
          'line-width': 4.5,
        },
      });
      map.addLayer({
        id: 'profile-line',
        type: 'line',
        source: 'profile-line-source',
        paint: {
          'line-color': '#fbbf24',
          'line-width': 2.2,
          'line-dasharray': [4, 2],
        },
      });
      map.addLayer({
        id: 'profile-marker',
        type: 'circle',
        source: 'profile-marker-source',
        paint: {
          'circle-radius': 5.5,
          'circle-color': '#fbbf24',
          'circle-stroke-color': '#0f172a',
          'circle-stroke-width': 2,
        },
      });

      // Allow state overlay adapters registered in StateOverlayRegistry to mount optional cadastre/planning layers
      for (const provider of Object.values(StateOverlayRegistry)) {
        provider.registerBasemapOverlays?.(map);
      }

      setMapLoaded(true);
    });

    // Pointer move: live hover readout + drawing rubberband
    map.on('mousemove', (e: MapMouseEvent) => {
      const lng = e.lngLat.lng;
      const lat = e.lngLat.lat;
      setMousePos([lng, lat]);

      const st = useAppStore.getState();
      const sample = st.demGrid
        ? sampleGridAtLngLat(
            lng,
            lat,
            st.demGrid,
            st.slopePct,
            st.cutFillGrid,
            st.hydrology?.flowAccum ?? null,
          )
        : null;
      st.setCursorState([lng, lat], sample);
    });

    map.on('mouseout', () => {
      setMousePos(null);
      useAppStore.getState().setCursorState(null, null);
    });

    // Click handler for drawing, parcel snap & multi-parcel Site Amalgamation tools
    map.on('click', (e: MapMouseEvent) => {
      const pt: [number, number] = [e.lngLat.lng, e.lngLat.lat];
      const st = useAppStore.getState();

      if (st.toolMode === 'snap-parcel') {
        if (!st.isSnappingParcel && !st.isAnalysing) {
          void st.snapParcelAtPoint(pt[0], pt[1]);
        }
      } else if (st.toolMode === 'amalgamate') {
        if (!st.isSnappingParcel && !st.isAnalysing) {
          void st.toggleAmalgamateParcelAtPoint(pt[0], pt[1]);
        }
      } else if (st.toolMode === 'draw-polygon') {
        const nextVerts = [...st.draftVertices, pt];
        st.setDraftVertices(nextVerts);
      } else if (st.toolMode === 'draw-rect') {
        if (st.draftVertices.length === 0) {
          st.setDraftVertices([pt]);
        } else {
          const ring = makeRectRing(st.draftVertices[0], pt);
          st.setSitePolygon({ ring, name: 'Drawn Site Parcel' });
          st.setToolMode('inspect');
        }
      } else if (st.toolMode === 'draw-profile') {
        if (!st.profileDraftStart) {
          st.setProfileDraftStart(pt);
        } else {
          st.setProfileLine([st.profileDraftStart, pt]);
          st.setToolMode('inspect');
        }
      } else if (st.toolMode === 'add-borehole') {
        st.addGeotechBoreholeAtLngLat(pt[0], pt[1]);
      }
    });

    // Double-click completes polygon drawing cleanly
    map.on('dblclick', (e: MapMouseEvent) => {
      const st = useAppStore.getState();
      if (st.toolMode === 'draw-polygon') {
        e.preventDefault();
        // MapLibre fires two clicks before dblclick; deduplicate trailing close point
        const verts = [...st.draftVertices];
        if (verts.length >= 2) {
          const a = verts[verts.length - 1];
          const b = verts[verts.length - 2];
          if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6) {
            verts.pop();
          }
        }
        if (verts.length >= 3) {
          st.setSitePolygon({ ring: verts, name: 'Drawn Site Parcel' });
          st.setToolMode('inspect');
        }
      }
    });

    mapRef.current = map;

    onMapReady?.(() => {
      try {
        map.triggerRepaint();
        return map.getCanvas().toDataURL('image/png');
      } catch {
        return null;
      }
    });

    // Resize observer so map adapts cleanly inside resizable OS windows or inspector toggles
    const resizeObs = new ResizeObserver(() => {
      map.resize();
    });
    resizeObs.observe(containerRef.current);

    return () => {
      resizeObs.disconnect();
      map.remove();
      mapRef.current = null;
      setMapLoaded(false);
    };
  }, [onMapReady]);

  // Keyboard shortcuts during drawing (Enter to finish polygon, Backspace to undo vertex, Escape to cancel)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
      const st = useAppStore.getState();
      if (e.key === 'Escape') {
        if (st.toolMode !== 'inspect') {
          st.setToolMode('inspect');
        }
      } else if (e.key === 'Enter' && st.toolMode === 'draw-polygon' && st.draftVertices.length >= 3) {
        st.setSitePolygon({ ring: st.draftVertices, name: 'Drawn Site Parcel' });
        st.setToolMode('inspect');
      } else if (e.key === 'Backspace' && st.toolMode === 'draw-polygon' && st.draftVertices.length > 0) {
        st.setDraftVertices(st.draftVertices.slice(0, -1));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Cursor style based on active tool mode
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const canvas = map.getCanvas();
    canvas.style.cursor = toolMode === 'inspect' ? '' : 'crosshair';
    if (toolMode === 'draw-polygon') {
      map.doubleClickZoom.disable();
    } else {
      map.doubleClickZoom.enable();
    }
  }, [toolMode]);

  // Basemap toggle
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;
    if (map.getLayer('basemap-satellite') && map.getLayer('basemap-dark')) {
      map.setLayoutProperty(
        'basemap-satellite',
        'visibility',
        basemapMode === 'satellite' ? 'visible' : 'none',
      );
      map.setLayoutProperty(
        'basemap-dark',
        'visibility',
        basemapMode === 'dark' ? 'visible' : 'none',
      );
    }
  }, [basemapMode, mapLoaded]);

  // FlyTo handler (waits for mapLoaded so cold-boot share links & OS_INIT never race; preserves 3D pitch)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded || !flyTo) return;
    if (lastFlyNonceRef.current === flyTo.nonce) return;
    lastFlyNonceRef.current = flyTo.nonce;
    const keep3D = useAppStore.getState().map3DEnabled;
    try {
      if (flyTo.bounds) {
        const [[minLng, minLat], [maxLng, maxLat]] = flyTo.bounds;
        const validBounds =
          Number.isFinite(minLng) &&
          Number.isFinite(minLat) &&
          Number.isFinite(maxLng) &&
          Number.isFinite(maxLat) &&
          minLng >= -180 &&
          maxLng <= 180 &&
          minLat >= -85 &&
          maxLat <= 85;
        if (validBounds) {
          map.fitBounds(flyTo.bounds, {
            padding: 72,
            duration: 850,
            maxZoom: 16,
            pitch: keep3D ? 56 : 0,
          });
        }
      } else if (flyTo.center) {
        const [lng, lat] = flyTo.center;
        if (
          Number.isFinite(lng) &&
          Number.isFinite(lat) &&
          lng >= -180 &&
          lng <= 180 &&
          lat >= -85 &&
          lat <= 85
        ) {
          map.flyTo({
            center: flyTo.center,
            zoom: flyTo.zoom ?? 14,
            pitch: keep3D ? 56 : 0,
            duration: 850,
          });
        }
      }
    } catch {
      // Prevent malformed bounds from throwing unhandled MapLibre exceptions
    }
  }, [flyTo, mapLoaded]);

  // Sync Terrain Lens ImageSource (clean recreate on new site demRevision; fast in-place update on slider drag)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;

    const removeLens = () => {
      if (map.getLayer('terrain-lens-layer')) map.removeLayer('terrain-lens-layer');
      if (map.getSource('terrain-lens-source')) map.removeSource('terrain-lens-source');
      lastLensRevRef.current = -1;
    };

    if (!demGrid || !lensImageUrl) {
      removeLens();
      return;
    }

    const coords = demGrid.wgs84Corners;
    const isNewSite = lastLensRevRef.current !== demRevision;
    const existing = map.getSource('terrain-lens-source') as ImageSource | undefined;

    if (existing && !isNewSite) {
      existing.updateImage({ url: lensImageUrl, coordinates: coords });
    } else {
      removeLens();
      map.addSource('terrain-lens-source', {
        type: 'image',
        url: lensImageUrl,
        coordinates: coords,
      });
      const beforeId = map.getLayer('basemap-labels') ? 'basemap-labels' : undefined;
      map.addLayer(
        {
          id: 'terrain-lens-layer',
          type: 'raster',
          source: 'terrain-lens-source',
          paint: {
            'raster-opacity': lensOpacity,
            'raster-fade-duration': 0,
            'raster-resampling': 'linear',
          },
        },
        beforeId,
      );
      lastLensRevRef.current = demRevision;
    }
  }, [demGrid, demRevision, lensImageUrl, mapLoaded]);

  // Sync Lens Opacity
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;
    if (map.getLayer('terrain-lens-layer')) {
      map.setPaintProperty('terrain-lens-layer', 'raster-opacity', lensOpacity);
    }
  }, [lensOpacity, mapLoaded]);

  // Sync Site Polygon GeoJSON
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;
    const src = map.getSource('site-polygon-source') as GeoJSONSource | undefined;
    if (!src) return;
    src.setData(sitePolygon ? ringToPolygonGeoJson(sitePolygon.ring) : EMPTY_FC);
    if (map.getLayer('site-polygon-fill')) {
      map.setPaintProperty('site-polygon-fill', 'fill-opacity', demGrid ? 0 : 0.16);
    }
  }, [sitePolygon, demGrid, mapLoaded]);

  // Sync Contours GeoJSON & visibility
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;
    const src = map.getSource('contours-source') as GeoJSONSource | undefined;
    if (src) src.setData(contoursGeoJson ?? EMPTY_FC);
    const vis = showContours && contoursGeoJson ? 'visible' : 'none';
    if (map.getLayer('contours-minor')) map.setLayoutProperty('contours-minor', 'visibility', vis);
    if (map.getLayer('contours-major')) map.setLayoutProperty('contours-major', 'visibility', vis);
  }, [contoursGeoJson, showContours, mapLoaded]);

  // Sync Australia-Wide Cadastral Parcel Boundaries (visible when Parcels toggle OR 1-Click Parcel Snap active at z >= 14)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;

    const cadastreActive = showCadastreLines || toolMode === 'snap-parcel' || toolMode === 'amalgamate';
    const vis = cadastreActive ? 'visible' : 'none';

    for (const overlay of AU_CADASTRE_RASTER_OVERLAYS) {
      if (map.getLayer(overlay.layerId)) {
        map.setLayoutProperty(overlay.layerId, 'visibility', vis);
      }
    }
    for (const id of ['cadastre-parcels-casing', 'cadastre-parcels-outline']) {
      if (map.getLayer(id)) {
        map.setLayoutProperty(id, 'visibility', vis);
      }
    }

    const syncViewportMeta = () => {
      const z = map.getZoom();
      const c = map.getCenter();
      setMapZoom(z);
      setViewportState(detectAustralianState(c.lng, c.lat));
      return { z, c };
    };

    if (!cadastreActive) {
      setIsLoadingCadastre(false);
      const src = map.getSource('cadastre-parcels-source') as GeoJSONSource | undefined;
      if (src) src.setData(EMPTY_FC);
      return;
    }

    let timer: number | null = null;
    let activeAbort: AbortController | null = null;
    let seq = 0;

    const loadActParcelsIfVisible = () => {
      const { z } = syncViewportMeta();
      const src = map.getSource('cadastre-parcels-source') as GeoJSONSource | undefined;
      if (!src) return;

      if (z < 14) {
        activeAbort?.abort();
        src.setData(EMPTY_FC);
        setIsLoadingCadastre(false);
        return;
      }

      activeAbort?.abort();
      const ctrl = new AbortController();
      activeAbort = ctrl;
      const mySeq = ++seq;

      const b = map.getBounds();
      const bbox: [number, number, number, number] = [
        b.getWest(),
        b.getSouth(),
        b.getEast(),
        b.getNorth(),
      ];

      setIsLoadingCadastre(true);
      void fetchActCadastreViewportGeoJson(bbox, ctrl.signal)
        .then((fc) => {
          if (ctrl.signal.aborted || mySeq !== seq) return;
          const liveSrc = map.getSource('cadastre-parcels-source') as GeoJSONSource | undefined;
          if (liveSrc) liveSrc.setData(fc);
          setIsLoadingCadastre(false);
        })
        .catch(() => {
          if (ctrl.signal.aborted || mySeq !== seq) return;
          setIsLoadingCadastre(false);
        });
    };

    const scheduleLoad = () => {
      syncViewportMeta();
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(loadActParcelsIfVisible, 250);
    };

    loadActParcelsIfVisible();
    map.on('moveend', scheduleLoad);

    return () => {
      map.off('moveend', scheduleLoad);
      if (timer !== null) window.clearTimeout(timer);
      activeAbort?.abort();
      setIsLoadingCadastre(false);
    };
  }, [showCadastreLines, toolMode, mapLoaded]);

  // Sync Hydrology Streamlines & Retarding Basins
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;
    const streamSrc = map.getSource('streamlines-source') as GeoJSONSource | undefined;
    const basinSrc = map.getSource('basins-source') as GeoJSONSource | undefined;
    const basinPtSrc = map.getSource('basin-points-source') as GeoJSONSource | undefined;

    if (streamSrc) streamSrc.setData(hydrology?.streamlinesGeoJson ?? EMPTY_FC);
    if (basinSrc) basinSrc.setData(hydrology?.basinsGeoJson ?? EMPTY_FC);
    if (basinPtSrc) basinPtSrc.setData(hydrology?.basinPointsGeoJson ?? EMPTY_FC);

    const streamVis = showStreamlines && hydrology ? 'visible' : 'none';
    const basinVis = showBasins && hydrology ? 'visible' : 'none';

    if (map.getLayer('streamlines-glow')) map.setLayoutProperty('streamlines-glow', 'visibility', streamVis);
    if (map.getLayer('streamlines-line')) map.setLayoutProperty('streamlines-line', 'visibility', streamVis);
    if (map.getLayer('streamlines-flow-pulse')) {
      map.setLayoutProperty('streamlines-flow-pulse', 'visibility', streamVis);
    }
    if (map.getLayer('streamlines-arrows')) {
      map.setLayoutProperty('streamlines-arrows', 'visibility', streamVis);
    }
    if (map.getLayer('basins-fill')) map.setLayoutProperty('basins-fill', 'visibility', basinVis);
    if (map.getLayer('basins-outline')) map.setLayoutProperty('basins-outline', 'visibility', basinVis);
    if (map.getLayer('basin-points')) map.setLayoutProperty('basin-points', 'visibility', basinVis);
  }, [hydrology, showStreamlines, showBasins, mapLoaded]);

  // Lightweight animated downhill water-flow pulse along active overland channels (~12 fps in 2D;
  // paused during Live 3D Map terrain drape and when 3D Studio modal is open to avoid terrain tile re-draping)
  useEffect(() => {
    const map = mapRef.current;
    const hasStreams = Boolean(
      hydrology && hydrology.streamlinesGeoJson.features.length > 0,
    );
    if (!map || !mapLoaded || !showStreamlines || !hasStreams || modal3DOpen || map3DEnabled) {
      return;
    }

    let rafId = 0;
    let frameIdx = 0;
    let lastStepMs = 0;

    const tick = (now: number) => {
      if (now - lastStepMs >= 80) {
        lastStepMs = now;
        frameIdx = (frameIdx + 1) % FLOW_DASH_FRAMES.length;
        if (map.getLayer('streamlines-flow-pulse')) {
          map.setPaintProperty(
            'streamlines-flow-pulse',
            'line-dasharray',
            FLOW_DASH_FRAMES[frameIdx],
          );
        }
      }
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [mapLoaded, showStreamlines, hydrology, modal3DOpen, map3DEnabled]);

  // Sync Draft drawing preview (polygon / rectangle / profile rubberband)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;
    const src = map.getSource('draft-source') as GeoJSONSource | undefined;
    if (!src) return;

    const features: GeoJSON.Feature[] = [];

    if (toolMode === 'draw-polygon' && draftVertices.length > 0) {
      const pts = mousePos ? [...draftVertices, mousePos] : draftVertices;
      if (pts.length >= 3) {
        features.push({
          type: 'Feature',
          properties: {},
          geometry: { type: 'Polygon', coordinates: [[...pts, pts[0]]] },
        });
      } else if (pts.length === 2) {
        features.push({
          type: 'Feature',
          properties: {},
          geometry: { type: 'LineString', coordinates: pts },
        });
      }
      for (const v of draftVertices) {
        features.push({
          type: 'Feature',
          properties: {},
          geometry: { type: 'Point', coordinates: v },
        });
      }
    } else if (toolMode === 'draw-rect' && draftVertices.length === 1 && mousePos) {
      const ring = makeRectRing(draftVertices[0], mousePos);
      features.push({
        type: 'Feature',
        properties: {},
        geometry: { type: 'Polygon', coordinates: [[...ring, ring[0]]] },
      });
    } else if (toolMode === 'draw-profile' && profileDraftStart && mousePos) {
      features.push({
        type: 'Feature',
        properties: {},
        geometry: { type: 'LineString', coordinates: [profileDraftStart, mousePos] },
      });
      features.push({
        type: 'Feature',
        properties: {},
        geometry: { type: 'Point', coordinates: profileDraftStart },
      });
    }

    src.setData({ type: 'FeatureCollection', features });
  }, [toolMode, draftVertices, profileDraftStart, mousePos, mapLoaded]);

  // Sync Profile Line & Hover Marker
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;
    const lineSrc = map.getSource('profile-line-source') as GeoJSONSource | undefined;
    const markerSrc = map.getSource('profile-marker-source') as GeoJSONSource | undefined;

    if (lineSrc) {
      lineSrc.setData(
        profileLine
          ? {
              type: 'FeatureCollection',
              features: [
                {
                  type: 'Feature',
                  properties: {},
                  geometry: { type: 'LineString', coordinates: profileLine },
                },
              ],
            }
          : EMPTY_FC,
      );
    }

    if (markerSrc) {
      markerSrc.setData(
        profileHoverPoint
          ? {
              type: 'FeatureCollection',
              features: [
                {
                  type: 'Feature',
                  properties: {},
                  geometry: {
                    type: 'Point',
                    coordinates: [profileHoverPoint.lng, profileHoverPoint.lat],
                  },
                },
              ],
            }
          : EMPTY_FC,
      );
    }
  }, [profileLine, profileHoverPoint, mapLoaded]);

  // Sync live 3D Pitched MapLibre Terrain (cutsheet-dem:// Terrarium protocol) & embedded Three.js layer
  useEffect(() => {
    setActiveMapDemGrid(demGrid);
    const map = mapRef.current;
    if (!map || !mapLoaded) return;

    const DEM_SRC = 'cutsheet-dem-source';
    const THREE_LAYER = 'cutsheet-three-3d';

    const tearDown3D = () => {
      if (map.getTerrain()) {
        map.setTerrain(null);
      }
      if (map.getLayer(THREE_LAYER)) {
        map.removeLayer(THREE_LAYER);
      }
      threeLayerRef.current = null;
      if (map.getSource(DEM_SRC)) {
        map.removeSource(DEM_SRC);
      }
    };

    if (!map3DEnabled || !demGrid) {
      tearDown3D();
      if (map.getPitch() > 1) {
        map.easeTo({ pitch: 0, bearing: 0, duration: 550 });
      }
      return;
    }

    // Recreate raster-dem source cleanly when DEM revision changes so MapLibre fetches fresh tiles
    if (map.getTerrain()) map.setTerrain(null);
    if (map.getSource(DEM_SRC)) map.removeSource(DEM_SRC);

    map.addSource(DEM_SRC, {
      type: 'raster-dem',
      tiles: [`cutsheet-dem://r${demRevision}/{z}/{x}/{y}`],
      tileSize: 256,
      encoding: 'terrarium',
      maxzoom: 16,
    });

    map.setTerrain({
      source: DEM_SRC,
      exaggeration: map3DExaggeration,
    });

    if (!map.getLayer(THREE_LAYER)) {
      const layer = new MapThreeOverlayLayer();
      threeLayerRef.current = layer;
      map.addLayer(layer);
    }

    threeLayerRef.current?.updateState({
      grid: demGrid,
      proposedGrid,
      exaggeration: map3DExaggeration,
      showDesignPlane: map3DShowDesignPlane,
      showFlowParticles: map3DShowFlowParticles,
      paused: modal3DOpen,
    });

    if (map.getPitch() < 25) {
      map.easeTo({ pitch: 56, bearing: -18, duration: 750 });
    }
  }, [map3DEnabled, demGrid, demRevision, mapLoaded]);

  // Fast updates to 3D Map exaggeration, proposedGrid (Best-Fit / Auto-Terrace / Ratio), & overlays
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded || !map3DEnabled || !demGrid) return;
    if (map.getSource('cutsheet-dem-source')) {
      map.setTerrain({
        source: 'cutsheet-dem-source',
        exaggeration: map3DExaggeration,
      });
    }
    threeLayerRef.current?.updateState({
      grid: demGrid,
      proposedGrid,
      exaggeration: map3DExaggeration,
      showDesignPlane: map3DShowDesignPlane,
      showFlowParticles: map3DShowFlowParticles,
      paused: modal3DOpen,
    });
  }, [
    mapLoaded,
    map3DEnabled,
    demGrid,
    proposedGrid,
    map3DExaggeration,
    map3DShowDesignPlane,
    map3DShowFlowParticles,
    modal3DOpen,
  ]);

  // Sync Site Amalgamation Constituent Lot Rings (dashed internal boundaries + amber highlights)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;
    const src = map.getSource('amalgamation-lots-source') as GeoJSONSource | undefined;
    if (!src) return;
    if (!amalgamationSummary || amalgamationSummary.constituentRings.length === 0) {
      src.setData(EMPTY_FC);
      return;
    }
    const features: GeoJSON.Feature<GeoJSON.Polygon>[] = amalgamationSummary.constituentRings.map(
      (lot) => ({
        type: 'Feature',
        properties: { id: lot.id, name: lot.name, spi: lot.spi },
        geometry: {
          type: 'Polygon',
          coordinates: [[...lot.ring, lot.ring[0]]],
        },
      }),
    );
    src.setData({ type: 'FeatureCollection', features });
  }, [amalgamationSummary, mapLoaded]);

  // Sync Custom Graded Building Pads (2D footprints + crisp RL label badges)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;

    const src = map.getSource('design-pads-source') as GeoJSONSource | undefined;
    for (const m of zoneLabelMarkersRef.current) m.remove();
    zoneLabelMarkersRef.current = [];

    if (!demGrid || designPads.length === 0) {
      if (src) src.setData(EMPTY_FC);
      return;
    }

    const features: GeoJSON.Feature<GeoJSON.Polygon>[] = [];
    const placedCenters: [number, number][] = [];
    for (const pad of designPads) {
      const rad = (pad.rotationDeg * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const hw = pad.widthM * 0.5;
      const hd = pad.depthM * 0.5;
      const localCorners: [number, number][] = [
        [-hw, -hd],
        [hw, -hd],
        [hw, hd],
        [-hw, hd],
        [-hw, -hd],
      ];
      const wgsRing = localCorners.map(([lx, ly]) =>
        metricToWgs84(
          pad.centerEasting + lx * cos - ly * sin,
          pad.centerNorthing + lx * sin + ly * cos,
          demGrid.epsg,
        ),
      );
      features.push({
        type: 'Feature',
        properties: {
          id: pad.id,
          name: pad.name,
          selected: pad.id === selectedPadId,
        },
        geometry: {
          type: 'Polygon',
          coordinates: [wgsRing],
        },
      });

      // Count nearby previously-placed pad labels so co-located pads stack vertically with zero overlap
      let nearCount = 0;
      for (const [pe, pn] of placedCenters) {
        if (Math.hypot(pad.centerEasting - pe, pad.centerNorthing - pn) < 42) {
          nearCount++;
        }
      }
      placedCenters.push([pad.centerEasting, pad.centerNorthing]);

      const [cLng, cLat] = metricToWgs84(pad.centerEasting, pad.centerNorthing, demGrid.epsg);
      const el = document.createElement('div');
      const isSel = pad.id === selectedPadId;
      el.style.zIndex = isSel ? '20' : '10';
      el.className = `pointer-events-none select-none px-1.5 py-[2px] rounded-[3px] text-[9px] font-mono-num font-bold whitespace-nowrap shadow-md border ${
        isSel
          ? 'bg-sky-950/95 border-sky-400 text-sky-100'
          : 'bg-amber-950/90 border-amber-400/80 text-amber-100'
      }`;
      el.textContent = `${pad.name} · RL ${pad.targetElevationM.toFixed(1)}m`;
      const offsetY = nearCount === 0 ? 0 : nearCount % 2 === 1 ? -22 * Math.ceil(nearCount / 2) : 22 * (nearCount / 2);
      const marker = new Marker({ element: el, anchor: 'center', offset: [0, offsetY] })
        .setLngLat([cLng, cLat])
        .addTo(map);
      zoneLabelMarkersRef.current.push(marker);
    }

    if (src) {
      src.setData({ type: 'FeatureCollection', features });
    }

    return () => {
      for (const m of zoneLabelMarkersRef.current) m.remove();
      zoneLabelMarkersRef.current = [];
    };
  }, [designPads, selectedPadId, demGrid, mapLoaded]);

  // Sync Structural Retaining Wall Highlights (>1.0m Amber · >2.0m Crimson) & Height Callout Badges
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;

    const src = map.getSource('retaining-walls-source') as GeoJSONSource | undefined;
    for (const m of retainingMarkersRef.current) m.remove();
    retainingMarkersRef.current = [];

    if (!demGrid || !showRetainingWalls || !retainingSummary || retainingSummary.segments.length === 0) {
      if (src) src.setData(EMPTY_FC);
      return;
    }

    if (src) src.setData(retainingSummary.geoJson);

    for (const feat of retainingSummary.labelPointsGeoJson.features.slice(0, 18)) {
      const coords = feat.geometry.coordinates as [number, number];
      const props = feat.properties ?? {};
      const isGt2 = props.tier === 'gt2m';
      const isVert = props.isVerticalWall === true;
      const el = document.createElement('div');
      el.className = `pointer-events-none px-1 py-[1px] rounded-[2px] text-[8.5px] font-mono-num font-bold whitespace-nowrap shadow-md border ${
        isGt2
          ? isVert
            ? 'bg-red-950/95 border-red-400 text-red-100'
            : 'bg-red-950/85 border-red-400/70 text-red-200 border-dashed'
          : isVert
            ? 'bg-amber-950/95 border-amber-400 text-amber-100'
            : 'bg-amber-950/85 border-amber-400/70 text-amber-200 border-dashed'
      }`;
      el.textContent = String(props.label ?? '');
      const marker = new Marker({ element: el, anchor: 'center' })
        .setLngLat(coords)
        .addTo(map);
      retainingMarkersRef.current.push(marker);
    }

    return () => {
      for (const m of retainingMarkersRef.current) m.remove();
      retainingMarkersRef.current = [];
    };
  }, [retainingSummary, showRetainingWalls, demGrid, mapLoaded]);

  // Sync Cut/Fill Spot-Depth Grid Annotations (C 2.4m / F 1.6m / 0.0m)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;

    for (const m of spotDepthMarkersRef.current) m.remove();
    spotDepthMarkersRef.current = [];

    if (!demGrid || !showSpotDepthGrid || !spotDepthGridGeoJson) return;

    for (const feat of spotDepthGridGeoJson.features) {
      const coords = feat.geometry.coordinates as [number, number];
      const props = feat.properties ?? {};
      const kind = props.kind as string;
      const el = document.createElement('div');
      el.className = `pointer-events-none px-1 py-[0.5px] rounded-[2px] text-[8.5px] font-mono-num font-semibold whitespace-nowrap border shadow-sm ${
        kind === 'cut'
          ? 'bg-[#2a0c0e]/90 border-red-500/70 text-red-200'
          : kind === 'fill'
            ? 'bg-[#0b1f38]/90 border-blue-400/70 text-blue-200'
            : 'bg-[#121923]/85 border-[#475569]/70 text-[#cbd5e1]'
      }`;
      el.textContent = String(props.label ?? '');
      const marker = new Marker({ element: el, anchor: 'center' })
        .setLngLat(coords)
        .addTo(map);
      spotDepthMarkersRef.current.push(marker);
    }

    return () => {
      for (const m of spotDepthMarkersRef.current) m.remove();
      spotDepthMarkersRef.current = [];
    };
  }, [spotDepthGridGeoJson, showSpotDepthGrid, demGrid, mapLoaded]);

  // Sync Custom Site Sandbox Plan Overlay (Raster ImageSource + 4 Draggable Anchor Pins OR Vector DXF/GeoJSON)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;

    const clearMarkers = () => {
      for (const m of sandboxMarkersRef.current) m.remove();
      sandboxMarkersRef.current = [];
    };

    const removeRasterPlan = () => {
      if (map.getLayer('sandbox-plan-image-layer')) map.removeLayer('sandbox-plan-image-layer');
      if (map.getSource('sandbox-plan-image-source')) map.removeSource('sandbox-plan-image-source');
    };

    const vecSrc = map.getSource('sandbox-vector-source') as GeoJSONSource | undefined;

    if (!sandboxPlan || !sandboxPlan.visible) {
      removeRasterPlan();
      clearMarkers();
      if (vecSrc) vecSrc.setData(EMPTY_FC);
      return;
    }

    if (sandboxPlan.kind === 'vector') {
      removeRasterPlan();
      clearMarkers();
      if (vecSrc) vecSrc.setData(sandboxPlan.vectorGeoJson ?? EMPTY_FC);
      if (map.getLayer('sandbox-vector-line')) {
        map.setPaintProperty('sandbox-vector-line', 'line-opacity', sandboxPlan.opacity);
      }
      if (map.getLayer('sandbox-vector-fill')) {
        map.setPaintProperty('sandbox-vector-fill', 'fill-opacity', sandboxPlan.opacity * 0.22);
      }
      return;
    }

    // Raster PNG/JPG site plan overlay
    if (vecSrc) vecSrc.setData(EMPTY_FC);
    if (!sandboxPlan.imageUrl || !sandboxPlan.corners) {
      removeRasterPlan();
      clearMarkers();
      return;
    }

    const existingImg = map.getSource('sandbox-plan-image-source') as ImageSource | undefined;
    if (existingImg) {
      existingImg.updateImage({
        url: sandboxPlan.imageUrl,
        coordinates: sandboxPlan.corners,
      });
    } else {
      map.addSource('sandbox-plan-image-source', {
        type: 'image',
        url: sandboxPlan.imageUrl,
        coordinates: sandboxPlan.corners,
      });
      const beforeId = map.getLayer('design-pads-fill') ? 'design-pads-fill' : undefined;
      map.addLayer(
        {
          id: 'sandbox-plan-image-layer',
          type: 'raster',
          source: 'sandbox-plan-image-source',
          paint: {
            'raster-opacity': sandboxPlan.opacity,
            'raster-fade-duration': 0,
          },
        },
        beforeId,
      );
    }

    if (map.getLayer('sandbox-plan-image-layer')) {
      map.setPaintProperty('sandbox-plan-image-layer', 'raster-opacity', sandboxPlan.opacity);
    }

    // Render 4 draggable cyan anchor pins (TL, TR, BR, BL) when unlocked
    clearMarkers();
    if (!sandboxPlan.locked && sandboxPlan.editPins) {
      const labels = ['TL', 'TR', 'BR', 'BL'] as const;
      sandboxPlan.corners.forEach((coord, idx) => {
        const el = document.createElement('div');
        el.className =
          'w-6 h-6 rounded-full bg-[#082f49] border-2 border-[#22d3ee] text-[#e0f2fe] text-[9px] font-mono font-bold flex items-center justify-center shadow-lg cursor-grab active:cursor-grabbing select-none';
        el.textContent = labels[idx];
        el.title = `Drag ${labels[idx]} corner pin to align site plan`;
        const marker = new Marker({ element: el, draggable: true })
          .setLngLat(coord)
          .addTo(map);
        marker.on('dragend', () => {
          const pos = marker.getLngLat();
          useAppStore
            .getState()
            .setSandboxPlanCorner(idx as 0 | 1 | 2 | 3, [pos.lng, pos.lat]);
        });
        sandboxMarkersRef.current.push(marker);
      });
    }

    return () => {
      clearMarkers();
    };
  }, [sandboxPlan, mapLoaded]);

  // Drag & Drop local Survey Surface (.tif/.csv/.xyz/.txt/3D .dxf) OR Site Plan (.png/.jpg/2D .dxf/.geojson) onto map
  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    if (!isDraggingFile) setIsDraggingFile(true);
  }, [isDraggingFile]);

  // Sync Two-Survey Progress Diff Heatmap Overlay (Red=Excavated, Blue=Filled, Gold=Stockpile)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;

    const removeProgressLayer = () => {
      if (map.getLayer('progress-diff-layer')) map.removeLayer('progress-diff-layer');
      if (map.getSource('progress-diff-source')) map.removeSource('progress-diff-source');
    };

    if (!demGrid || !showProgressDiff || !progressReconciliation?.diffHeatmapUrl) {
      removeProgressLayer();
      return;
    }

    const existing = map.getSource('progress-diff-source') as ImageSource | undefined;
    if (existing) {
      existing.updateImage({
        url: progressReconciliation.diffHeatmapUrl,
        coordinates: demGrid.wgs84Corners,
      });
    } else {
      removeProgressLayer();
      map.addSource('progress-diff-source', {
        type: 'image',
        url: progressReconciliation.diffHeatmapUrl,
        coordinates: demGrid.wgs84Corners,
      });
      const beforeId = map.getLayer('site-polygon-outline') ? 'site-polygon-outline' : undefined;
      map.addLayer(
        {
          id: 'progress-diff-layer',
          type: 'raster',
          source: 'progress-diff-source',
          paint: { 'raster-opacity': 0.85, 'raster-fade-duration': 0 },
        },
        beforeId,
      );
    }

    return () => {
      // Layer updated/cleaned cleanly via state transitions
    };
  }, [demGrid, showProgressDiff, progressReconciliation, mapLoaded]);

  // Sync Geotech Borehole Pins (HTML markers — no MapLibre symbol glyph server required)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;
    for (const m of boreholeMarkersRef.current) m.remove();
    boreholeMarkersRef.current = [];

    if (!geotechConfig.enabled || geotechConfig.boreholes.length === 0) return;

    for (const bh of geotechConfig.boreholes) {
      const el = document.createElement('div');
      el.className =
        'pointer-events-none select-none flex items-center gap-1 px-1.5 py-[2px] rounded-[3px] bg-fuchsia-950/92 border border-fuchsia-400 text-fuchsia-100 text-[9px] font-mono-num font-bold shadow-md whitespace-nowrap';
      el.textContent = `${bh.label} · HR ${bh.hardRockDepthM.toFixed(1)}m`;
      const marker = new Marker({ element: el, anchor: 'bottom' })
        .setLngLat([bh.lng, bh.lat])
        .addTo(map);
      boreholeMarkersRef.current.push(marker);
    }
  }, [geotechConfig.enabled, geotechConfig.boreholes, mapLoaded]);

  // Sync Off-Site External Catchment Inflow Portals (cyan directional arrow + ha badge)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;
    for (const m of inflowMarkersRef.current) m.remove();
    inflowMarkersRef.current = [];

    if (!showStreamlines || !externalCatchment || externalCatchment.inflows.length === 0) return;

    for (const inf of externalCatchment.inflows) {
      const el = document.createElement('div');
      el.className =
        'pointer-events-none select-none flex items-center gap-1 px-1.5 py-[2px] rounded-[3px] bg-cyan-950/92 border border-cyan-400/90 text-cyan-100 text-[8.5px] font-mono-num font-bold shadow-md whitespace-nowrap';
      el.textContent = `↘ +${inf.externalCatchmentHa.toFixed(2)} ha inflow`;
      const marker = new Marker({ element: el, anchor: 'center' })
        .setLngLat([inf.lng, inf.lat])
        .addTo(map);
      inflowMarkersRef.current.push(marker);
    }
  }, [showStreamlines, externalCatchment, mapLoaded]);

  // Sync Live Field GPS Stakeout Reticle
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;
    if (!fieldStakeoutActive || !fieldGpsFix) {
      gpsMarkerRef.current?.remove();
      gpsMarkerRef.current = null;
      return;
    }

    if (!gpsMarkerRef.current) {
      const el = document.createElement('div');
      el.className = 'pointer-events-none relative flex items-center justify-center w-6 h-6';
      const ring = document.createElement('span');
      ring.className = 'absolute inset-0 rounded-full bg-cyan-400/35 border border-cyan-300 animate-ping';
      const dot = document.createElement('span');
      dot.className = 'relative w-3 h-3 rounded-full bg-cyan-300 border-2 border-[#08131d] shadow-lg';
      el.appendChild(ring);
      el.appendChild(dot);
      gpsMarkerRef.current = new Marker({ element: el, anchor: 'center' })
        .setLngLat([fieldGpsFix.lng, fieldGpsFix.lat])
        .addTo(map);
    } else {
      gpsMarkerRef.current.setLngLat([fieldGpsFix.lng, fieldGpsFix.lat]);
    }
  }, [fieldStakeoutActive, fieldGpsFix, mapLoaded]);

  // Render amber HTML Marker at first Profile Sightline LOS terrain blocker
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;
    if (!profileBlockerLngLat) {
      losBlockerMarkerRef.current?.remove();
      losBlockerMarkerRef.current = null;
      return;
    }
    if (!losBlockerMarkerRef.current) {
      const el = document.createElement('div');
      el.className =
        'pointer-events-none flex items-center gap-1 px-1.5 py-0.5 rounded-[3px] bg-[#241606]/95 border border-amber-400 text-[9.5px] font-mono-num font-bold text-amber-200 shadow-lg whitespace-nowrap';
      el.textContent = '▲ LOS Blocker';
      losBlockerMarkerRef.current = new Marker({ element: el, anchor: 'bottom' })
        .setLngLat(profileBlockerLngLat)
        .addTo(map);
    } else {
      losBlockerMarkerRef.current.setLngLat(profileBlockerLngLat);
    }
  }, [profileBlockerLngLat, mapLoaded]);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    if (e.currentTarget === e.target) setIsDraggingFile(false);
  }, []);

  const handleDrop = useCallback(
    async (e: React.DragEvent) => {
      e.preventDefault();
      setIsDraggingFile(false);
      const files = Array.from(e.dataTransfer.files);
      const surfaceFile = files.find((f) => /\.(tif|tiff|asc|las|laz|csv|txt|xyz)$/i.test(f.name));
      if (surfaceFile) {
        void loadLocalSurveyFile(surfaceFile);
        return;
      }
      const patchFile = files.find((f) => /\.cutsheet\.json$/i.test(f.name));
      if (patchFile) {
        void loadLocalSurveyFile(patchFile);
        return;
      }
      const dxfFile = files.find((f) => /\.dxf$/i.test(f.name));
      if (dxfFile) {
        try {
          const text = await dxfFile.text();
          const pts3d = parseSurveyDxfPoints(text);
          if (pts3d.length >= 4) {
            void loadLocalSurveyFile(dxfFile);
            return;
          }
        } catch {
          // fall through to 2D vector plan overlay
        }
        void uploadSandboxPlanFile(dxfFile);
        return;
      }
      const planFile = files.find((f) => /\.(png|jpe?g|webp|geojson|json)$/i.test(f.name));
      if (planFile) {
        void uploadSandboxPlanFile(planFile);
      }
    },
    [loadLocalSurveyFile, uploadSandboxPlanFile],
  );

  const finishPolygon = () => {
    if (draftVertices.length >= 3) {
      useAppStore.getState().setSitePolygon({ ring: draftVertices, name: 'Drawn Site Parcel' });
      setToolMode('inspect');
    }
  };

  // Live preview area while drawing
  const draftAreaHa = (() => {
    if (toolMode === 'draw-polygon' && draftVertices.length >= 2 && mousePos) {
      return computeWgs84PolygonAreaM2([...draftVertices, mousePos]) / 10000;
    }
    if (toolMode === 'draw-rect' && draftVertices.length === 1 && mousePos) {
      return computeWgs84PolygonAreaM2(makeRectRing(draftVertices[0], mousePos)) / 10000;
    }
    return null;
  })();

  return (
    <div
      className="relative flex-1 h-full w-full overflow-hidden bg-[#0c1016]"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <div ref={containerRef} id="map-viewport" className="w-full h-full" />

      {/* Drawing / Parcel Snap / Site Amalgamation Mode Instruction HUD */}
      {toolMode !== 'inspect' && !isAnalysing && !isSnappingParcel && (
        <div className="absolute top-2.5 left-1/2 -translate-x-1/2 z-20 gis-panel rounded-[4px] px-3 py-1.5 flex items-center gap-2.5 text-[11.5px] max-w-[92%]">
          <span
            className={`w-2 h-2 rounded-full shrink-0 ${
              toolMode === 'snap-parcel' || toolMode === 'amalgamate'
                ? 'bg-amber-400'
                : 'bg-[#38bdf8]'
            }`}
          />
          {toolMode === 'snap-parcel' && (
            <span className="text-[#e2e8f0] whitespace-nowrap">
              {viewportState === 'SA'
                ? mapZoom >= 14
                  ? 'SA parcel lines shown (Location SA) · Trace with Draw Polygon'
                  : 'SA: zoom in (z14+) to view parcel lines, then trace with Draw Polygon'
                : mapZoom >= 14
                  ? `Click any ${viewportState ? `${viewportState} ` : ''}property parcel to snap its legal boundary${
                      isLoadingCadastre ? ' · Loading…' : ''
                    }`
                  : `Click any ${viewportState ? `${viewportState} ` : 'AU '}parcel to snap — zoom in (z14+) for lot lines`}
            </span>
          )}
          {toolMode === 'amalgamate' && (
            <>
              <span className="text-amber-100 whitespace-nowrap">
                {amalgamationSummary
                  ? `Amalgamating ${amalgamationSummary.lotCount} ${
                      amalgamationSummary.lotCount === 1 ? 'lot' : 'lots'
                    } (${
                      amalgamationSummary.totalAreaHa >= 1
                        ? `${amalgamationSummary.totalAreaHa.toFixed(2)} ha`
                        : `${Math.round(amalgamationSummary.totalAreaM2).toLocaleString('en-AU')} m²`
                    } · ${amalgamationSummary.frontageM.toFixed(0)}×${amalgamationSummary.depthM.toFixed(0)}m) — click adjacent lots to toggle`
                  : mapZoom >= 14
                    ? 'Site Amalgamation: click multiple adjoining parcels to fuse into one super-lot'
                    : 'Site Amalgamation: zoom in (z14+) and click adjoining parcels to merge'}
              </span>
              {amalgamationSummary && amalgamationSummary.isContiguous && (
                <button
                  id="btn-hud-analyse-amalg"
                  type="button"
                  onClick={() => void applyAmalgamatedSite()}
                  className="px-2 py-0.5 rounded-[3px] bg-amber-500 hover:bg-amber-400 text-[#0a0f16] text-[10.5px] font-semibold flex items-center gap-1 shrink-0"
                >
                  <Play className="w-2.5 h-2.5 fill-current" />
                  Analyse Super-Lot
                </button>
              )}
            </>
          )}
          {toolMode === 'snap-parcel' && viewportState === 'SA' && (
            <button
              type="button"
              onClick={() => setToolMode('draw-polygon')}
              className="px-2 py-0.5 rounded-[3px] bg-[#0284c7] hover:bg-[#0369a1] text-white text-[10.5px] font-medium shrink-0"
            >
              Draw Polygon
            </button>
          )}
          {toolMode === 'draw-polygon' && (
            <span className="text-[#e2e8f0]">
              Click vertices to outline site ({draftVertices.length} pts
              {draftAreaHa !== null && draftAreaHa > 0.01 ? ` · ~${draftAreaHa.toFixed(1)} ha` : ''})
              — double-click or press Enter to finish
            </span>
          )}
          {toolMode === 'draw-rect' && (
            <span className="text-[#e2e8f0]">
              {draftVertices.length === 0
                ? 'Click first corner of site rectangle'
                : `Click opposite corner${draftAreaHa !== null ? ` (~${draftAreaHa.toFixed(1)} ha)` : ''}`}
            </span>
          )}
          {toolMode === 'draw-profile' && (
            <span className="text-[#e2e8f0]">
              {profileDraftStart
                ? 'Click cross-section end point'
                : 'Click start point on site to draw elevation profile'}
            </span>
          )}
          {toolMode === 'add-borehole' && (
            <span className="text-fuchsia-200">
              Click anywhere on site to drop a Geotech Borehole pin (BH-{geotechConfig.boreholes.length + 1}) for IDW rock strata interpolation
            </span>
          )}
          {toolMode === 'draw-polygon' && draftVertices.length >= 3 && (
            <button
              id="btn-finish-polygon"
              type="button"
              onClick={finishPolygon}
              className="px-2 py-0.5 rounded-[3px] bg-[#0284c7] hover:bg-[#0369a1] text-white text-[11px] font-medium flex items-center gap-1"
            >
              <Check className="w-3 h-3" />
              Finish
            </button>
          )}
          <button
            type="button"
            onClick={() => setToolMode('inspect')}
            className="text-[#94a3b8] hover:text-white shrink-0"
            title="Cancel (Esc)"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Subtle zoom-in hint when Parcels overlay is toggled ON while zoomed out */}
      {showCadastreLines &&
        toolMode === 'inspect' &&
        mapZoom < 14 &&
        !isAnalysing &&
        !isSnappingParcel && (
          <div className="absolute top-2.5 left-1/2 -translate-x-1/2 z-20 gis-panel rounded-[4px] px-2.5 py-1 flex items-center gap-2 text-[11px] text-amber-200/90 pointer-events-none">
            <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
            <span>Zoom in closer (z14+) to view Australia-wide parcel boundaries</span>
          </div>
        )}

      {/* Pending Polygon -> Floating "Analyse Site" Action Pill */}
      {sitePolygon && !demGrid && !isAnalysing && !isSnappingParcel && toolMode === 'inspect' && (
        <div className="absolute top-2.5 left-1/2 -translate-x-1/2 z-20 gis-panel rounded-[4px] px-3 py-2 flex items-center gap-3">
          <div className="text-[11.5px] text-[#cbd5e1]">
            Site outlined (
            <span className="font-mono-num text-[#7dd3fc]">
              {(computeWgs84PolygonAreaM2(sitePolygon.ring) / 10000).toFixed(2)} ha
            </span>
            )
          </div>
          <button
            id="btn-analyse-site-floating"
            type="button"
            onClick={() => void analyseSite()}
            className="px-3 py-1 rounded-[3px] bg-[#0284c7] hover:bg-[#0369a1] text-white text-[11.5px] font-semibold flex items-center gap-1.5 transition-colors"
          >
            <Play className="w-3 h-3 fill-current" />
            Analyse Site (GEM-15)
          </button>
        </div>
      )}

      {/* Streaming / Parcel Snap / Worker Computation Progress Pill */}
      {(isAnalysing || isSnappingParcel) && (
        <div className="absolute top-2.5 left-1/2 -translate-x-1/2 z-30 gis-panel rounded-[4px] px-3.5 py-2 flex items-center gap-2.5 text-[11.5px] border-[#38bdf8]/60">
          <Loader2 className="w-3.5 h-3.5 text-[#38bdf8] animate-spin shrink-0" />
          <span className="text-[#e6edf3] font-medium">
            {statusMessage || 'Analysing terrain...'}
          </span>
        </div>
      )}

      {/* Error Banner */}
      {errorMessage && !isAnalysing && (
        <div className="absolute top-2.5 left-1/2 -translate-x-1/2 z-30 bg-[#2a1215]/95 border border-red-500/60 rounded-[4px] px-3 py-2 flex items-center gap-2.5 text-[11.5px] text-red-200 max-w-[480px] shadow-lg">
          <span className="leading-snug">{errorMessage}</span>
          <button
            type="button"
            onClick={clearError}
            className="text-red-300 hover:text-white shrink-0"
            aria-label="Dismiss error"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Live Hover Terrain Readout Chip (top-left of map, strictly inside selected site) */}
      {hoverSample && hoverSample.insideSite && hoverSample.dtmM !== null && (
        <div
          id="hud-hover-readout"
          className="absolute top-2.5 left-2.5 z-10 gis-panel rounded-[4px] px-2.5 py-1.5 pointer-events-none"
        >
          <div className="flex items-center gap-3 text-[11px] font-mono-num">
            <div>
              <span className="text-[#68788c] mr-1">DTM</span>
              <span className="text-[#f8fafc] font-semibold">{hoverSample.dtmM.toFixed(2)}m</span>
            </div>
            {hoverSample.slopePct !== null && (
              <div>
                <span className="text-[#68788c] mr-1">SLOPE</span>
                <span
                  className={
                    hoverSample.slopePct >= 15
                      ? 'text-red-400 font-semibold'
                      : hoverSample.slopePct >= 10
                        ? 'text-orange-400 font-semibold'
                        : hoverSample.slopePct >= 5
                          ? 'text-amber-300 font-semibold'
                          : 'text-emerald-400 font-semibold'
                  }
                >
                  {hoverSample.slopePct.toFixed(1)}%
                </span>
              </div>
            )}
            {hoverSample.ndsmM !== null && (
              <div>
                <span className="text-[#68788c] mr-1">nDSM</span>
                <span className={hoverSample.ndsmM >= 2 ? 'text-amber-300 font-semibold' : 'text-[#cbd5e1]'}>
                  {hoverSample.ndsmM.toFixed(1)}m
                </span>
              </div>
            )}
            {hoverSample.cutFillM !== null && hoverSample.insideSite && (
              <div>
                <span className="text-[#68788c] mr-1">
                  {hoverSample.cutFillM >= 0 ? 'CUT' : 'FILL'}
                </span>
                <span
                  className={
                    hoverSample.cutFillM >= 0
                      ? 'text-red-400 font-semibold'
                      : 'text-blue-400 font-semibold'
                  }
                >
                  {hoverSample.cutFillM >= 0 ? '+' : ''}
                  {hoverSample.cutFillM.toFixed(2)}m
                </span>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Floating 3D Map Controls HUD (bottom-right when 3D Map mode is active) */}
      {map3DEnabled && demGrid && (
        <div
          id="hud-3d-map-controls"
          className="absolute bottom-3 right-3 z-20 gis-panel rounded-[4px] p-2.5 w-[235px] space-y-2 border-amber-500/40"
        >
          <div className="flex items-center justify-between text-[10.5px]">
            <span className="font-semibold text-amber-300 flex items-center gap-1.5">
              <Mountain className="w-3.5 h-3.5" />
              Live 3D Map + Three.js
            </span>
            <span className="font-mono-num text-[#7dd3fc]">{map3DExaggeration.toFixed(1)}×</span>
          </div>

          <div className="space-y-1">
            <div className="flex justify-between text-[10px] text-[#94a3b8]">
              <span>Terrain Relief Scale</span>
              <span className="font-mono-num">Right-drag to orbit</span>
            </div>
            <input
              id="slider-map3d-exag"
              type="range"
              min={1}
              max={6}
              step={0.2}
              value={map3DExaggeration}
              onChange={(e) => setMap3DExaggeration(Number(e.target.value))}
              className="gis-slider"
            />
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <button
              id="btn-map3d-plane"
              type="button"
              onClick={() => setMap3DShowDesignPlane(!map3DShowDesignPlane)}
              className={`h-[24px] rounded-[3px] text-[10.5px] font-medium border flex items-center justify-center gap-1 transition-colors ${
                map3DShowDesignPlane
                  ? 'bg-amber-950/60 border-amber-500/70 text-amber-200'
                  : 'bg-[#151d28] border-[#25303f] text-[#94a3b8]'
              }`}
            >
              <Layers className="w-3 h-3" />
              Grade Plane
            </button>
            <button
              id="btn-map3d-flow"
              type="button"
              onClick={() => setMap3DShowFlowParticles(!map3DShowFlowParticles)}
              className={`h-[24px] rounded-[3px] text-[10.5px] font-medium border flex items-center justify-center gap-1 transition-colors ${
                map3DShowFlowParticles
                  ? 'bg-cyan-950/60 border-cyan-500/70 text-cyan-200'
                  : 'bg-[#151d28] border-[#25303f] text-[#94a3b8]'
              }`}
            >
              <Droplets className="w-3 h-3" />
              Runoff Flow
            </button>
          </div>
        </div>
      )}

      {/* Drag & Drop Local Survey Surface (.tif, .csv, .xyz, 3D .dxf) or Site Plan Overlay */}
      {isDraggingFile && (
        <div className="absolute inset-3 z-40 rounded-[6px] bg-[#0c141f]/90 border-2 border-dashed border-[#38bdf8] flex flex-col items-center justify-center gap-2 pointer-events-none">
          <Upload className="w-8 h-8 text-[#38bdf8]" />
          <div className="text-[14px] font-semibold text-[#f8fafc] text-center px-4">
            Drop Survey Surface (.tif, .asc, .las, .csv, .xyz, 3D .dxf), Grading Patch (.cutsheet.json), or Site Plan
          </div>
          <div className="text-[11.5px] text-[#94a3b8]">
            Parsed &amp; gridded 100% locally in browser memory — zero server upload
          </div>
        </div>
      )}
    </div>
  );
}
