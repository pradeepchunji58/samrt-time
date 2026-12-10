import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import markerIcon2x from 'leaflet/dist/images/marker-icon-2x.png';
import markerIcon from 'leaflet/dist/images/marker-icon.png';
import markerShadow from 'leaflet/dist/images/marker-shadow.png';
import {
  Circle as CircleIcon,
  LocateFixed,
  Maximize,
  Minimize,
  Minus,
  PenTool,
  Plus,
  RotateCcw,
  Scan,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import type { GeocodeResultDTO, GeofenceZoneDTO, LatLng } from '../types/api';
import styles from './MapView.module.css';

// Ensure bundled Leaflet default icon assets resolve properly in Vite production builds
L.Icon.Default.mergeOptions({
  iconRetinaUrl: markerIcon2x,
  iconUrl: markerIcon,
  shadowUrl: markerShadow,
});

export interface MapMarker {
  id: string;
  label: string;
  lat: number;
  lng: number;
  accuracyMeters?: number;
  tone?: 'primary' | 'success' | 'warning' | 'danger';
}

export interface MapPolyline {
  id: string;
  points: LatLng[];
  tone?: 'primary' | 'success' | 'warning' | 'danger';
  label?: string;
}

export interface DraftZoneState {
  id?: string | null;
  shape: 'circle' | 'polygon';
  centerLat: number;
  centerLng: number;
  radiusMeters: number;
  vertices: LatLng[];
}

export interface MapViewProps {
  zones?: GeofenceZoneDTO[];
  markers?: MapMarker[];
  polylines?: MapPolyline[];
  fallbackCenter?: LatLng;
  defaultZoom?: number;
  height?: number;
  attribution?: string;
  tileUrlTemplate?: string;
  maxZoom?: number;
  fitTrigger?: number;
  editable?: boolean;
  selectedZoneId?: string | null;
  draftZone?: DraftZoneState | null;
  saving?: boolean;
  onDraftChange?: (next: DraftZoneState) => void;
  onSelectZone?: (zone: GeofenceZoneDTO) => void;
  onSaveDraft?: () => void;
  onCancelDraft?: () => void;
  onDeleteZone?: (zoneId: string) => void;
  onMyLocation?: (coords: { lat: number; lng: number; accuracyMeters: number }) => void;
  onSearchSelect?: (result: GeocodeResultDTO) => void;
  disableGeolocation?: boolean;
}

const DEFAULT_CENTER: LatLng = { lat: 24.7136, lng: 46.6753 };

interface MapThemePalette {
  primary: string;
  success: string;
  warning: string;
  warningFill: string;
  danger: string;
  selectedStroke: string;
  zoneFill: string;
  surface: string;
  pinRing: string;
  pinLabelBg: string;
  pinLabelText: string;
  pinLabelBorder: string;
  pinShadow: string;
}

function readToken(name: string): string {
  if (typeof window === 'undefined' || typeof document === 'undefined') return '';
  return window.getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function getMapThemePalette(): MapThemePalette {
  return {
    primary: readToken('--color-primary'),
    success: readToken('--color-success'),
    warning: readToken('--color-warning'),
    warningFill: readToken('--color-warning-fill'),
    danger: readToken('--color-danger'),
    selectedStroke: readToken('--color-map-selected-stroke'),
    zoneFill: readToken('--color-map-zone-fill'),
    surface: readToken('--color-surface'),
    pinRing: readToken('--color-pin-ring'),
    pinLabelBg: readToken('--color-pin-label-bg'),
    pinLabelText: readToken('--color-pin-label-text'),
    pinLabelBorder: readToken('--color-pin-label-border'),
    pinShadow: readToken('--color-pin-shadow'),
  };
}

function toneColor(palette: MapThemePalette, tone?: MapMarker['tone']): string {
  switch (tone) {
    case 'success':
      return palette.success;
    case 'warning':
      return palette.warning;
    case 'danger':
      return palette.danger;
    default:
      return palette.primary;
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function createPinIcon(label: string, color: string, palette: MapThemePalette): L.DivIcon {
  const safeLabel = escapeHtml(label);
  return L.divIcon({
    className: 'sa-map-pin-icon',
    iconSize: [24, 24],
    iconAnchor: [12, 12],
    html: `<div style="position:relative;width:24px;height:24px;display:flex;align-items:center;justify-content:center;">
      <span style="width:14px;height:14px;border-radius:9999px;background:${color};border:2.5px solid ${palette.pinRing};box-shadow:0 1px 4px ${palette.pinShadow};display:block;"></span>
      ${
        safeLabel
          ? `<span style="position:absolute;left:22px;top:2px;white-space:nowrap;background:${palette.pinLabelBg};color:${palette.pinLabelText};font-size:11px;font-weight:600;padding:1px 5px;border-radius:4px;border:1px solid ${palette.pinLabelBorder};box-shadow:0 1px 2px ${palette.pinShadow};pointer-events:none;">${safeLabel}</span>`
          : ''
      }
    </div>`,
  });
}

function createHandleIcon(color: string, palette: MapThemePalette, label?: string): L.DivIcon {
  const safe = label ? escapeHtml(label) : '';
  return L.divIcon({
    className: 'sa-map-handle-icon',
    iconSize: [20, 20],
    iconAnchor: [10, 10],
    html: `<div style="width:20px;height:20px;border-radius:9999px;background:${palette.surface};border:3px solid ${color};box-shadow:0 1px 4px ${palette.pinShadow};display:flex;align-items:center;justify-content:center;font-size:9px;font-weight:700;color:${color};cursor:grab;">${safe}</div>`,
  });
}

function circleBoundsCorners(lat: number, lng: number, radiusMeters: number): [LatLng, LatLng] {
  const r = Math.max(20, radiusMeters);
  const dLat = r / 111320;
  const cosLat = Math.max(0.1, Math.cos((lat * Math.PI) / 180));
  const dLng = r / (111320 * cosLat);
  return [
    { lat: lat - dLat, lng: lng - dLng },
    { lat: lat + dLat, lng: lng + dLng },
  ];
}

function polygonCentroid(vertices: LatLng[]): LatLng | null {
  if (vertices.length === 0) return null;
  let latSum = 0;
  let lngSum = 0;
  for (const v of vertices) {
    latSum += v.lat;
    lngSum += v.lng;
  }
  return {
    lat: Number((latSum / vertices.length).toFixed(6)),
    lng: Number((lngSum / vertices.length).toFixed(6)),
  };
}

export function MapView({
  zones = [],
  markers = [],
  polylines = [],
  fallbackCenter = DEFAULT_CENTER,
  defaultZoom = 13,
  height = 360,
  attribution = '© OpenStreetMap contributors',
  tileUrlTemplate = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  maxZoom = 19,
  fitTrigger = 0,
  editable = false,
  selectedZoneId = null,
  draftZone = null,
  saving = false,
  onDraftChange,
  onSelectZone,
  onSaveDraft,
  onCancelDraft,
  onDeleteZone,
  onMyLocation,
  onSearchSelect,
  disableGeolocation = false,
}: MapViewProps) {
  const shellRef = useRef<HTMLDivElement | null>(null);
  const canvasHostRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const zonesLayerRef = useRef<L.LayerGroup | null>(null);
  const markersLayerRef = useRef<L.LayerGroup | null>(null);
  const draftLayerRef = useRef<L.LayerGroup | null>(null);
  const searchLayerRef = useRef<L.LayerGroup | null>(null);
  const myLocLayerRef = useRef<L.LayerGroup | null>(null);

  const [zoomLevel, setZoomLevel] = useState(defaultZoom);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [themeTick, setThemeTick] = useState(0);

  const [searchQuery, setSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchResults, setSearchResults] = useState<GeocodeResultDTO[]>([]);
  const [searchAttribution, setSearchAttribution] = useState<string | null>(null);
  const [activeSearchPin, setActiveSearchPin] = useState<GeocodeResultDTO | null>(null);

  const [locating, setLocating] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);
  const [myLocation, setMyLocation] = useState<{ lat: number; lng: number; accuracyMeters: number } | null>(null);

  useEffect(() => {
    if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') return;
    const obs = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.attributeName === 'data-theme') {
          setThemeTick((t) => t + 1);
          break;
        }
      }
    });
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => obs.disconnect();
  }, []);

  const editableRef = useRef(editable);
  const draftZoneRef = useRef(draftZone);
  const onDraftChangeRef = useRef(onDraftChange);
  const onSelectZoneRef = useRef(onSelectZone);
  const internalCoordsRef = useRef<{ lat: number; lng: number } | null>(null);
  editableRef.current = editable;
  draftZoneRef.current = draftZone;
  onDraftChangeRef.current = onDraftChange;
  onSelectZoneRef.current = onSelectZone;

  const hasData = useMemo(
    () =>
      zones.length > 0 ||
      markers.length > 0 ||
      polylines.length > 0 ||
      Boolean(draftZone && (draftZone.shape === 'circle' || draftZone.vertices.length > 0)),
    [zones.length, markers.length, polylines.length, draftZone],
  );

  const fitAllFeatures = useCallback(
    (animate = true) => {
      const map = mapRef.current;
      if (!map) return;

      const bounds = L.latLngBounds([]);

      for (const z of zones) {
        if (z.shape === 'polygon' && z.vertices.length >= 3) {
          for (const v of z.vertices) {
            bounds.extend([v.lat, v.lng]);
          }
        } else {
          const [sw, ne] = circleBoundsCorners(z.centerLat, z.centerLng, z.radiusMeters);
          bounds.extend([sw.lat, sw.lng]);
          bounds.extend([ne.lat, ne.lng]);
        }
      }

      for (const m of markers) {
        if (m.accuracyMeters && m.accuracyMeters > 0) {
          const [sw, ne] = circleBoundsCorners(m.lat, m.lng, m.accuracyMeters);
          bounds.extend([sw.lat, sw.lng]);
          bounds.extend([ne.lat, ne.lng]);
        } else {
          bounds.extend([m.lat, m.lng]);
        }
      }

      if (draftZone) {
        if (draftZone.shape === 'polygon') {
          for (const v of draftZone.vertices) {
            bounds.extend([v.lat, v.lng]);
          }
        } else {
          const [sw, ne] = circleBoundsCorners(
            draftZone.centerLat,
            draftZone.centerLng,
            draftZone.radiusMeters || 250,
          );
          bounds.extend([sw.lat, sw.lng]);
          bounds.extend([ne.lat, ne.lng]);
        }
      }

      for (const p of polylines) {
        for (const pt of p.points) {
          bounds.extend([pt.lat, pt.lng]);
        }
      }

      if (myLocation) {
        bounds.extend([myLocation.lat, myLocation.lng]);
      }

      if (bounds.isValid()) {
        map.fitBounds(bounds, {
          padding: [36, 36],
          maxZoom: 16,
          animate,
        });
      } else {
        map.setView([fallbackCenter.lat, fallbackCenter.lng], defaultZoom, { animate });
      }
    },
    [zones, markers, polylines, draftZone, myLocation, fallbackCenter.lat, fallbackCenter.lng, defaultZoom],
  );

  // Initialize Leaflet map once
  useEffect(() => {
    const el = canvasHostRef.current;
    if (!el || mapRef.current) return;

    const map = L.map(el, {
      center: [fallbackCenter.lat, fallbackCenter.lng],
      zoom: defaultZoom,
      minZoom: 2,
      maxZoom,
      zoomControl: false, // Accessible + / - buttons sit cleanly in the toolbar above the canvas
      scrollWheelZoom: true,
      doubleClickZoom: true,
      touchZoom: true,
      boxZoom: true,
      dragging: true,
      keyboard: true,
      attributionControl: true,
    });

    map.attributionControl.setPrefix(false);

    const tileLayer = L.tileLayer(tileUrlTemplate, {
      attribution,
      maxZoom,
      crossOrigin: 'anonymous',
    }).addTo(map);

    const zonesLayer = L.layerGroup().addTo(map);
    const markersLayer = L.layerGroup().addTo(map);
    const draftLayer = L.layerGroup().addTo(map);
    const searchLayer = L.layerGroup().addTo(map);
    const myLocLayer = L.layerGroup().addTo(map);

    mapRef.current = map;
    tileLayerRef.current = tileLayer;
    zonesLayerRef.current = zonesLayer;
    markersLayerRef.current = markersLayer;
    draftLayerRef.current = draftLayer;
    searchLayerRef.current = searchLayer;
    myLocLayerRef.current = myLocLayer;

    setZoomLevel(map.getZoom());

    map.on('zoomend', () => {
      setZoomLevel(map.getZoom());
    });

    map.on('click', (ev: L.LeafletMouseEvent) => {
      if (!editableRef.current || !draftZoneRef.current || !onDraftChangeRef.current) return;
      const lat = Number(ev.latlng.lat.toFixed(6));
      const lng = Number(ev.latlng.lng.toFixed(6));
      const current = draftZoneRef.current;
      if (current.shape === 'polygon') {
        onDraftChangeRef.current({
          ...current,
          vertices: [...current.vertices, { lat, lng }],
        });
      } else {
        internalCoordsRef.current = { lat, lng };
        onDraftChangeRef.current({
          ...current,
          centerLat: lat,
          centerLng: lng,
        });
      }
    });

    const invalidate = () => {
      if (mapRef.current) {
        mapRef.current.invalidateSize({ pan: false });
      }
    };

    const rafId = requestAnimationFrame(invalidate);
    const timerId = window.setTimeout(invalidate, 150);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => {
        invalidate();
      });
      observer.observe(el);
    }

    const onWinResize = () => invalidate();
    window.addEventListener('resize', onWinResize);

    return () => {
      cancelAnimationFrame(rafId);
      window.clearTimeout(timerId);
      window.removeEventListener('resize', onWinResize);
      observer?.disconnect();
      map.remove();
      mapRef.current = null;
      tileLayerRef.current = null;
      zonesLayerRef.current = null;
      markersLayerRef.current = null;
      draftLayerRef.current = null;
      searchLayerRef.current = null;
      myLocLayerRef.current = null;
    };
  }, []);

  // Update tile URL or attribution cleanly if company config changes
  useEffect(() => {
    const map = mapRef.current;
    const prevLayer = tileLayerRef.current;
    if (!map || !prevLayer) return;
    prevLayer.setUrl(tileUrlTemplate);
  }, [tileUrlTemplate]);

  // Re-measure Leaflet whenever height, fullscreen, or document fullscreen changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const raf = requestAnimationFrame(() => map.invalidateSize({ pan: false }));
    const t = window.setTimeout(() => map.invalidateSize({ pan: false }), 160);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(t);
    };
  }, [height, isFullscreen]);

  // Sync browser Fullscreen API state + Escape key exit
  useEffect(() => {
    const onFsChange = () => {
      if (!document.fullscreenElement && isFullscreen) {
        setIsFullscreen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isFullscreen) {
        if (document.fullscreenElement) {
          void document.exitFullscreen().catch(() => undefined);
        }
        setIsFullscreen(false);
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isFullscreen]);

  // Auto-fit on first load (both initial markers/fallback and async loaded zones) + after saving (fitTrigger)
  const initialMountFittedRef = useRef(false);
  const initialZonesFittedRef = useRef(false);
  const lastFitTriggerRef = useRef(fitTrigger);

  useEffect(() => {
    if (!mapRef.current) return;
    if (fitTrigger !== lastFitTriggerRef.current) {
      lastFitTriggerRef.current = fitTrigger;
      fitAllFeatures(true);
      return;
    }
    if (!initialMountFittedRef.current) {
      initialMountFittedRef.current = true;
      if (zones.length > 0) {
        initialZonesFittedRef.current = true;
      }
      fitAllFeatures(false);
      return;
    }
    if (!initialZonesFittedRef.current && zones.length > 0) {
      initialZonesFittedRef.current = true;
      fitAllFeatures(false);
    }
  }, [zones.length, markers.length, polylines.length, fitTrigger, fitAllFeatures]);

  // Render persisted geofence zones
  useEffect(() => {
    const layer = zonesLayerRef.current;
    if (!layer) return;
    layer.clearLayers();
    const palette = getMapThemePalette();

    for (const z of zones) {
      // Skip rendering the static saved version of the zone currently being live-edited as draft
      if (editable && draftZone?.id && z.id === draftZone.id) {
        continue;
      }
      const isSelected = selectedZoneId === z.id;
      const stroke = isSelected ? palette.selectedStroke : palette.primary;
      const fill = isSelected ? palette.primary : palette.zoneFill;
      const styleOptions: L.PathOptions = {
        color: stroke,
        weight: isSelected ? 3 : 2,
        fillColor: fill,
        fillOpacity: isSelected ? 0.22 : 0.14,
      };

      const shapeLayer =
        z.shape === 'polygon' && z.vertices.length >= 3
          ? L.polygon(
              z.vertices.map((v) => [v.lat, v.lng] as [number, number]),
              styleOptions,
            )
          : L.circle([z.centerLat, z.centerLng], {
              ...styleOptions,
              radius: Math.max(20, z.radiusMeters),
            });

      const shapeSummary =
        z.shape === 'polygon'
          ? `Polygon (${z.vertices.length} pts)`
          : `Circle · ${z.radiusMeters} m`;
      shapeLayer.bindTooltip(`${escapeHtml(z.name)} (${shapeSummary})`, { sticky: true });

      if (editable && onSelectZoneRef.current) {
        shapeLayer.on('click', (ev) => {
          L.DomEvent.stopPropagation(ev);
          onSelectZoneRef.current?.(z);
        });
      }
      shapeLayer.addTo(layer);
    }
  }, [zones, editable, selectedZoneId, draftZone?.id, themeTick]);

  // Render site / employee / point markers & movement trails
  useEffect(() => {
    const layer = markersLayerRef.current;
    if (!layer) return;
    layer.clearLayers();
    const palette = getMapThemePalette();

    for (const p of polylines) {
      if (p.points.length < 2) continue;
      const color = toneColor(palette, p.tone);
      const line = L.polyline(
        p.points.map((pt) => [pt.lat, pt.lng] as [number, number]),
        {
          color,
          weight: 3,
          dashArray: '6 4',
          opacity: 0.85,
        },
      ).addTo(layer);
      if (p.label) {
        line.bindTooltip(escapeHtml(p.label), { sticky: true });
      }
      for (let i = 0; i < p.points.length - 1; i += 1) {
        const pt = p.points[i];
        L.circleMarker([pt.lat, pt.lng], {
          radius: 4,
          color,
          fillColor: palette.surface,
          fillOpacity: 1,
          weight: 2,
          interactive: false,
        }).addTo(layer);
      }
    }

    for (const m of markers) {
      const color = toneColor(palette, m.tone);
      if (m.accuracyMeters && m.accuracyMeters > 0) {
        L.circle([m.lat, m.lng], {
          radius: m.accuracyMeters,
          color,
          weight: 1.5,
          dashArray: '4 4',
          fillColor: color,
          fillOpacity: 0.1,
          interactive: false,
        }).addTo(layer);
      }

      L.marker([m.lat, m.lng], {
        icon: createPinIcon(m.label, color, palette),
        interactive: false,
      }).addTo(layer);
    }
  }, [markers, polylines, themeTick]);

  // Render active editable draft zone (draggable circle center OR draggable polygon vertices + centroid move handle)
  useEffect(() => {
    const layer = draftLayerRef.current;
    if (!layer) return;
    layer.clearLayers();
    if (!editable || !draftZone) return;
    const palette = getMapThemePalette();

    if (draftZone.shape === 'circle') {
      const circle = L.circle([draftZone.centerLat, draftZone.centerLng], {
        radius: Math.max(20, draftZone.radiusMeters || 250),
        color: palette.warning,
        weight: 2.5,
        dashArray: '6 4',
        fillColor: palette.warningFill,
        fillOpacity: 0.18,
      }).addTo(layer);
      circle.bindTooltip('Drag center pin or click map to move circle', { sticky: true });

      const centerMarker = L.marker([draftZone.centerLat, draftZone.centerLng], {
        draggable: true,
        icon: createHandleIcon(palette.warning, palette, '+'),
        title: 'Drag to move circle zone center',
      }).addTo(layer);

      centerMarker.on('dragend', () => {
        const ll = centerMarker.getLatLng();
        const lat = Number(ll.lat.toFixed(6));
        const lng = Number(ll.lng.toFixed(6));
        internalCoordsRef.current = { lat, lng };
        onDraftChangeRef.current?.({
          ...draftZone,
          centerLat: lat,
          centerLng: lng,
        });
      });

      const prevInternal = internalCoordsRef.current;
      const isValidCoord =
        Number.isFinite(draftZone.centerLat) &&
        Number.isFinite(draftZone.centerLng) &&
        draftZone.centerLat >= -90 &&
        draftZone.centerLat <= 90 &&
        draftZone.centerLng >= -180 &&
        draftZone.centerLng <= 180;
      const matchedInternal =
        prevInternal &&
        Math.abs(prevInternal.lat - draftZone.centerLat) < 1e-6 &&
        Math.abs(prevInternal.lng - draftZone.centerLng) < 1e-6;
      if (isValidCoord && !matchedInternal && mapRef.current) {
        const currentCenter = mapRef.current.getCenter();
        if (
          Math.abs(currentCenter.lat - draftZone.centerLat) > 0.0005 ||
          Math.abs(currentCenter.lng - draftZone.centerLng) > 0.0005
        ) {
          mapRef.current.panTo([draftZone.centerLat, draftZone.centerLng], { animate: true });
        }
      }
      internalCoordsRef.current = null;
    } else {
      const pts = draftZone.vertices;
      if (pts.length >= 3) {
        L.polygon(
          pts.map((v) => [v.lat, v.lng] as [number, number]),
          {
            color: palette.warning,
            weight: 2.5,
            dashArray: '6 4',
            fillColor: palette.warningFill,
            fillOpacity: 0.18,
          },
        ).addTo(layer);

        // Centroid drag handle allows moving the entire polygon cleanly
        const centroid = polygonCentroid(pts);
        if (centroid) {
          const moveMarker = L.marker([centroid.lat, centroid.lng], {
            draggable: true,
            icon: createHandleIcon(palette.selectedStroke, palette, 'M'),
            title: 'Drag to move entire polygon',
          }).addTo(layer);

          moveMarker.on('dragend', () => {
            const nextPos = moveMarker.getLatLng();
            const dLat = nextPos.lat - centroid.lat;
            const dLng = nextPos.lng - centroid.lng;
            const moved = pts.map((v) => ({
              lat: Number((v.lat + dLat).toFixed(6)),
              lng: Number((v.lng + dLng).toFixed(6)),
            }));
            const nextCentroid = polygonCentroid(moved);
            onDraftChangeRef.current?.({
              ...draftZone,
              centerLat: nextCentroid?.lat ?? draftZone.centerLat,
              centerLng: nextCentroid?.lng ?? draftZone.centerLng,
              vertices: moved,
            });
          });
        }
      } else if (pts.length === 2) {
        L.polyline(
          pts.map((v) => [v.lat, v.lng] as [number, number]),
          {
            color: palette.warning,
            weight: 2.5,
            dashArray: '6 4',
          },
        ).addTo(layer);
      }

      pts.forEach((v, idx) => {
        const vm = L.marker([v.lat, v.lng], {
          draggable: true,
          icon: createHandleIcon(palette.warning, palette, String(idx + 1)),
          title: `Vertex ${idx + 1} (drag to move)`,
        }).addTo(layer);

        vm.on('dragend', () => {
          const ll = vm.getLatLng();
          const updated = pts.map((existing, i) =>
            i === idx ? { lat: Number(ll.lat.toFixed(6)), lng: Number(ll.lng.toFixed(6)) } : existing,
          );
          const nextCentroid = polygonCentroid(updated);
          onDraftChangeRef.current?.({
            ...draftZone,
            centerLat: nextCentroid?.lat ?? draftZone.centerLat,
            centerLng: nextCentroid?.lng ?? draftZone.centerLng,
            vertices: updated,
          });
        });
      });
    }
  }, [editable, draftZone, themeTick]);

  // Render search marker
  useEffect(() => {
    const layer = searchLayerRef.current;
    if (!layer) return;
    layer.clearLayers();
    if (!activeSearchPin) return;
    const palette = getMapThemePalette();
    L.marker([activeSearchPin.lat, activeSearchPin.lng], {
      icon: createPinIcon(activeSearchPin.displayName.split(',')[0] || 'Search Result', palette.selectedStroke, palette),
    }).addTo(layer);
  }, [activeSearchPin, themeTick]);

  // Render "My Location" marker + accuracy ring
  useEffect(() => {
    const layer = myLocLayerRef.current;
    if (!layer) return;
    layer.clearLayers();
    if (!myLocation) return;
    const palette = getMapThemePalette();

    L.circle([myLocation.lat, myLocation.lng], {
      radius: Math.max(10, myLocation.accuracyMeters),
      color: palette.success,
      weight: 1.5,
      dashArray: '4 4',
      fillColor: palette.success,
      fillOpacity: 0.12,
      interactive: false,
    }).addTo(layer);

    L.marker([myLocation.lat, myLocation.lng], {
      icon: createPinIcon(`My Location (±${myLocation.accuracyMeters}m)`, palette.success, palette),
      interactive: false,
    }).addTo(layer);
  }, [myLocation, themeTick]);

  function handleZoomIn() {
    mapRef.current?.zoomIn();
  }

  function handleZoomOut() {
    mapRef.current?.zoomOut();
  }

  function focusResult(item: GeocodeResultDTO) {
    setActiveSearchPin(item);
    onSearchSelect?.(item);
    const map = mapRef.current;
    if (map) {
      map.setView([item.lat, item.lng], Math.max(map.getZoom(), 15), { animate: true });
    }
  }

  async function handleSearchSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      setSearchError('Enter a place name or "lat, lng"');
      return;
    }
    setSearching(true);
    setSearchError(null);
    setSearchResults([]);
    try {
      const res = await api.geocodeLocation(trimmed);
      setSearchAttribution(res.attribution);
      if (res.results.length === 0) {
        setSearchError(`No locations found for "${trimmed}".`);
        return;
      }
      setSearchResults(res.results);
      focusResult(res.results[0]);
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : 'Location search failed');
    } finally {
      setSearching(false);
    }
  }

  function handleMyLocation() {
    if (disableGeolocation) return;
    setLocationError(null);
    if (!navigator.geolocation) {
      setLocationError('Geolocation is not supported in this browser.');
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        const next = {
          lat: Number(pos.coords.latitude.toFixed(6)),
          lng: Number(pos.coords.longitude.toFixed(6)),
          accuracyMeters: Math.round(pos.coords.accuracy || 20),
        };
        setMyLocation(next);
        onMyLocation?.(next);
        const map = mapRef.current;
        if (map) {
          map.setView([next.lat, next.lng], Math.max(map.getZoom(), 16), { animate: true });
        }
      },
      (err) => {
        setLocating(false);
        setLocationError(err.message || 'Unable to retrieve browser location.');
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 },
    );
  }

  function handleToggleFullscreen() {
    const next = !isFullscreen;
    setIsFullscreen(next);
    if (next) {
      shellRef.current?.requestFullscreen?.().catch(() => undefined);
    } else if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => undefined);
    }
  }

  return (
    <div
      ref={shellRef}
      className={`${styles.mapShell} ${isFullscreen ? styles.fullscreenShell : ''}`}
      data-testid="map-view"
    >
      {/* Top Map Toolbar: Search (submit only) + Navigation Controls */}
      <div className={styles.toolbar}>
        <form className={styles.searchForm} onSubmit={handleSearchSubmit} role="search">
          <input
            type="text"
            className={styles.searchInput}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder='Search place or "24.7136, 46.6753"'
            aria-label="Search place name or coordinates"
            autoComplete="off"
          />
          <button
            type="submit"
            className={`${styles.toolBtn} ${styles.toolBtnPrimary}`}
            disabled={searching}
            aria-label="Search location"
            title="Search on submit"
          >
            <Search size={15} aria-hidden="true" />
            <span className={styles.btnLabelDesktop}>{searching ? 'Searching...' : 'Search'}</span>
          </button>
        </form>

        <div className={styles.controlsGroup}>
          <button
            type="button"
            className={styles.toolBtn}
            onClick={handleZoomIn}
            aria-label="Zoom in"
            title="Zoom in"
          >
            <Plus size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={styles.toolBtn}
            onClick={handleZoomOut}
            aria-label="Zoom out"
            title="Zoom out"
          >
            <Minus size={15} aria-hidden="true" />
          </button>
          <span className={styles.zoomReadout} title="Current map zoom level">
            Z{zoomLevel}
          </span>
          <button
            type="button"
            className={styles.toolBtn}
            onClick={() => fitAllFeatures(true)}
            aria-label="Auto-fit all zones and markers"
            title={hasData ? 'Fit all zones and markers' : 'Reset to default view'}
          >
            <Scan size={15} aria-hidden="true" />
            <span className={styles.btnLabelDesktop}>Fit</span>
          </button>
          {!disableGeolocation && (
            <button
              type="button"
              className={styles.toolBtn}
              onClick={handleMyLocation}
              disabled={locating}
              aria-label="My location"
              title="Center on my location"
            >
              <LocateFixed size={15} aria-hidden="true" />
              <span className={styles.btnLabelDesktop}>{locating ? 'Locating...' : 'Me'}</span>
            </button>
          )}
          <button
            type="button"
            className={styles.toolBtn}
            onClick={handleToggleFullscreen}
            aria-label={isFullscreen ? 'Exit full screen' : 'Full screen'}
            title={isFullscreen ? 'Exit full screen (Esc)' : 'Full screen'}
          >
            {isFullscreen ? <Minimize size={15} aria-hidden="true" /> : <Maximize size={15} aria-hidden="true" />}
          </button>
        </div>
      </div>

      {/* Editable Zone Authoring Toolbar (Circle / Polygon / Radius / Save / Cancel / Delete) */}
      {editable && draftZone && onDraftChange && (
        <div className={styles.editorBar}>
          <div className={styles.editorTools}>
            <button
              type="button"
              className={`${styles.toolBtn} ${draftZone.shape === 'circle' ? styles.activeModeBtn : ''}`}
              onClick={() => onDraftChange({ ...draftZone, shape: 'circle' })}
              title="Draw or move Circle geofence"
            >
              <CircleIcon size={14} aria-hidden="true" />
              <span>Circle</span>
            </button>
            <button
              type="button"
              className={`${styles.toolBtn} ${draftZone.shape === 'polygon' ? styles.activeModeBtn : ''}`}
              onClick={() => onDraftChange({ ...draftZone, shape: 'polygon' })}
              title="Draw or edit Polygon vertices"
            >
              <PenTool size={14} aria-hidden="true" />
              <span>Polygon ({draftZone.vertices.length})</span>
            </button>

            {draftZone.shape === 'circle' ? (
              <label className={styles.radiusField}>
                <span>Radius (m)</span>
                <input
                  type="number"
                  min={20}
                  max={50000}
                  step={10}
                  className={styles.radiusInput}
                  aria-label="Zone radius in metres"
                  value={draftZone.radiusMeters}
                  onChange={(e) =>
                    onDraftChange({
                      ...draftZone,
                      radiusMeters: Math.max(20, Number(e.target.value) || 20),
                    })
                  }
                />
              </label>
            ) : (
              <>
                <button
                  type="button"
                  className={styles.toolBtn}
                  disabled={draftZone.vertices.length === 0}
                  onClick={() =>
                    onDraftChange({
                      ...draftZone,
                      vertices: draftZone.vertices.slice(0, -1),
                    })
                  }
                  title="Undo last polygon vertex"
                >
                  <RotateCcw size={13} aria-hidden="true" />
                  <span>Undo</span>
                </button>
                <button
                  type="button"
                  className={styles.toolBtn}
                  disabled={draftZone.vertices.length === 0}
                  onClick={() => onDraftChange({ ...draftZone, vertices: [] })}
                  title="Clear polygon vertices"
                >
                  <X size={13} aria-hidden="true" />
                  <span>Clear</span>
                </button>
              </>
            )}
          </div>

          <div className={styles.editorTools}>
            {activeSearchPin && (
              <button
                type="button"
                className={styles.toolBtn}
                onClick={() => {
                  if (draftZone.shape === 'polygon') {
                    onDraftChange({
                      ...draftZone,
                      vertices: [...draftZone.vertices, { lat: activeSearchPin.lat, lng: activeSearchPin.lng }],
                    });
                  } else {
                    onDraftChange({
                      ...draftZone,
                      centerLat: activeSearchPin.lat,
                      centerLng: activeSearchPin.lng,
                    });
                  }
                }}
                title="Use searched location in active zone"
              >
                <span>{draftZone.shape === 'polygon' ? 'Add Searched Point' : 'Move Center Here'}</span>
              </button>
            )}

            {draftZone.id && onDeleteZone && (
              <button
                type="button"
                className={`${styles.toolBtn} ${styles.toolBtnDanger}`}
                disabled={saving}
                onClick={() => onDeleteZone(draftZone.id!)}
                title="Delete selected zone"
              >
                <Trash2 size={14} aria-hidden="true" />
                <span>Delete</span>
              </button>
            )}

            {onCancelDraft && (
              <button
                type="button"
                className={styles.toolBtn}
                disabled={saving}
                onClick={onCancelDraft}
              >
                Cancel
              </button>
            )}

            {onSaveDraft && (
              <button
                type="button"
                className={`${styles.toolBtn} ${styles.toolBtnPrimary}`}
                disabled={saving}
                onClick={onSaveDraft}
              >
                {saving ? 'Saving...' : draftZone.id ? 'Save Zone' : 'Save New'}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Search Results / Status Strip (never overlaps map controls) */}
      {(searchError || locationError) && (
        <div className={styles.statusStrip}>
          <span className={styles.statusError}>{searchError || locationError}</span>
          <button
            type="button"
            className={styles.toolBtn}
            style={{ height: 24, minWidth: 24, padding: '0 6px' }}
            onClick={() => {
              setSearchError(null);
              setLocationError(null);
            }}
            aria-label="Dismiss map notice"
          >
            <X size={12} aria-hidden="true" />
          </button>
        </div>
      )}

      {searchResults.length > 0 && (
        <div className={styles.searchResultsBar}>
          <div className={styles.searchResultsHeader}>
            <span>
              {searchResults.length} result(s){searchAttribution ? ` · ${searchAttribution}` : ''}
            </span>
            <button
              type="button"
              className={styles.toolBtn}
              style={{ height: 24, minWidth: 24, padding: '0 6px' }}
              onClick={() => {
                setSearchResults([]);
                setActiveSearchPin(null);
              }}
              aria-label="Clear search results"
            >
              <X size={12} aria-hidden="true" />
            </button>
          </div>
          <div className={styles.searchResultList}>
            {searchResults.map((item, idx) => (
              <button
                key={`${item.lat}-${item.lng}-${idx}`}
                type="button"
                className={styles.searchResultItem}
                onClick={() => focusResult(item)}
                title={`${item.displayName} (${item.lat}, ${item.lng})`}
              >
                {item.displayName}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Explicit-height Leaflet Map Container */}
      <div
        className={styles.canvasWrap}
        style={isFullscreen ? undefined : { height: `${height}px` }}
      >
        <div ref={canvasHostRef} className={styles.mapCanvas} />
      </div>

      {/* Clear Instruction & Coordinate Footer */}
      <div className={styles.mapFooter}>
        <span>
          {editable
            ? draftZone?.shape === 'polygon'
              ? 'Click map to add polygon vertices; drag numbered pins or "M" center to move.'
              : 'Click map or drag "+" pin to move circle center; adjust Radius (m) directly.'
            : 'Scroll, double-click, pinch, or use + / - to zoom. Search runs on submit.'}
        </span>
        <span style={{ fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums' }}>
          {zones.length} zone{zones.length === 1 ? '' : 's'}
          {myLocation ? ` · GPS ${myLocation.lat}, ${myLocation.lng}` : ''}
        </span>
      </div>
    </div>
  );
}
