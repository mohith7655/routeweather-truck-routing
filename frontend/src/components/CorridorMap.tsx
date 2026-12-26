import { useEffect, useRef } from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { CorridorHeatmapRenderer } from '../engine/heatmapRenderer';
import { RISK_META, UNKNOWN_RISK_COLOR, formatRuleLabel, riskColor } from '../engine/riskRules';
import { interpolateTruckPosition } from '../engine/truckProgress';
import type {
  CheckpointData,
  HeatmapLayerMode,
  HeatmapMatrixResponse,
  RouteSummary,
  TripAnalysisResponse,
} from '../types/routing';
import { formatDuration, formatLocalEta, formatMiles } from '../utils/format';
import styles from './CorridorMap.module.css';

interface CorridorMapProps {
  trip: TripAnalysisResponse | null;
  selectedRouteId: string | null;
  selectedCheckpoint: { routeId: string; index: number } | null;
  heatmapData: HeatmapMatrixResponse | null;
  forecastHour: number;
  heatmapMode: HeatmapLayerMode;
  heatmapVisible: boolean;
  showTrucks: boolean;
  playing: boolean;
  onSelectRoute: (routeId: string) => void;
  onSelectCheckpoint: (routeId: string, cp: CheckpointData | null) => void;
}

const BASEMAP_STYLE = 'https://tiles.openfreemap.org/styles/positron';
const US_CENTER: [number, number] = [-97.5, 39.2];

const SRC_HEATMAP = 'weather-corridor-heatmap';
const LYR_HEATMAP = 'weather-corridor-heatmap-layer';
const SRC_ROUTES_ALT = 'routes-alt-src';
const SRC_ROUTES_ACTIVE = 'routes-active-src';
const SRC_CHECKPOINTS = 'checkpoints-src';
const SRC_ENDPOINTS = 'endpoints-src';
const SRC_TRUCKS = 'trucks-src';

function escapeHtml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function buildCheckpointPopupHtml(route: RouteSummary, cp: CheckpointData): string {
  const riskMeta = cp.risk ? RISK_META[cp.risk.level] : null;
  const badgeBg = riskMeta ? riskMeta.bg : '#f1f5f9';
  const badgeText = riskMeta ? riskMeta.text : '#475569';
  const badgeDot = riskMeta ? riskMeta.color : UNKNOWN_RISK_COLOR;
  const badgeLabel = riskMeta ? riskMeta.label : 'No Forecast';

  const wx = cp.weather;
  const etaStr = escapeHtml(formatLocalEta(cp.eta_local, cp.timezone));
  const rulesHtml =
    cp.risk && cp.risk.triggered_rules.length > 0
      ? `<div style="margin-top:8px;display:flex;flex-wrap:wrap;gap:4px;">
          ${cp.risk.triggered_rules
            .map(
              (r) =>
                `<span style="font-size:10.5px;font-weight:600;padding:2px 6px;border-radius:999px;background:#fef2f2;color:#b91c1c;border:1px solid #fecaca;">${escapeHtml(
                  formatRuleLabel(r),
                )}</span>`,
            )
            .join('')}
         </div>`
      : '';

  return `
    <div style="width:265px;background:#fff;color:#0f172a;">
      <div style="padding:10px 12px;border-bottom:1px solid #e2e8f0;background:#f8fafc;">
        <div style="display:flex;align-items:center;gap:6px;margin-bottom:3px;padding-right:18px;">
          <span style="display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:700;background:${badgeBg};color:${badgeText};">
            <span style="width:7px;height:7px;border-radius:50%;background:${badgeDot};"></span>
            ${escapeHtml(badgeLabel)}
          </span>
          <span style="font-size:11.5px;font-weight:700;color:#334155;">Mile ${cp.mile.toFixed(1)}</span>
          <span style="font-size:10.5px;color:#64748b;">(${escapeHtml(route.name)})</span>
        </div>
        <div style="font-size:11.5px;color:#475569;">ETA ${etaStr}</div>
      </div>

      <div style="padding:10px 12px;">
        ${
          wx
            ? `<div style="display:grid;grid-template-columns:1fr 1fr;gap:7px;">
                <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:6px 8px;">
                  <div style="font-size:10px;font-weight:700;color:#64748b;text-transform:uppercase;">Wind / Gust</div>
                  <div style="font-size:13px;font-weight:700;">${wx.wind_mph.toFixed(1)} <span style="font-weight:500;font-size:11px;color:#64748b;">/ ${wx.gust_mph.toFixed(0)} mph</span></div>
                </div>
                <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:6px 8px;">
                  <div style="font-size:10px;font-weight:700;color:#64748b;text-transform:uppercase;">Temp</div>
                  <div style="font-size:13px;font-weight:700;">${wx.temp_f !== null ? `${Math.round(wx.temp_f)}°F` : '—'}</div>
                </div>
                <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:6px 8px;">
                  <div style="font-size:10px;font-weight:700;color:#64748b;text-transform:uppercase;">Rain Rate</div>
                  <div style="font-size:13px;font-weight:700;">${wx.rain_in_hr.toFixed(2)} <span style="font-weight:500;font-size:11px;color:#64748b;">in/hr</span></div>
                </div>
                <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:6px 8px;">
                  <div style="font-size:10px;font-weight:700;color:#64748b;text-transform:uppercase;">Snow Rate</div>
                  <div style="font-size:13px;font-weight:700;">${wx.snow_in_hr.toFixed(2)} <span style="font-weight:500;font-size:11px;color:#64748b;">in/hr</span></div>
                </div>
              </div>`
            : `<div style="font-size:12px;color:#64748b;">No forecast data available for this ETA window.</div>`
        }
        ${rulesHtml}
        <div style="margin-top:8px;font-size:10.5px;color:#64748b;">
          Covers ${cp.segment_miles.toFixed(1)} route miles around (${cp.lat.toFixed(3)}, ${cp.lon.toFixed(3)})
        </div>
      </div>
    </div>
  `;
}

function buildSegmentsGeoJson(
  routes: RouteSummary[],
  selectedRouteId: string | null,
  activeOnly: boolean,
): GeoJSON.FeatureCollection {
  const features: GeoJSON.Feature[] = [];
  for (const route of routes) {
    const isSelected = route.id === selectedRouteId;
    if (activeOnly !== isSelected) continue;

    for (const cp of route.checkpoints) {
      if (cp.segment_coords.length < 2) continue;
      features.push({
        type: 'Feature',
        properties: {
          routeId: route.id,
          color: riskColor(cp.risk?.level),
          riskValue: cp.risk?.level_value ?? -1,
        },
        geometry: {
          type: 'LineString',
          coordinates: cp.segment_coords,
        },
      });
    }
  }
  return { type: 'FeatureCollection', features };
}

function buildCheckpointsGeoJson(
  routes: RouteSummary[],
  selectedRouteId: string | null,
  selectedCp: { routeId: string; index: number } | null,
): GeoJSON.FeatureCollection {
  const features: GeoJSON.Feature[] = [];
  for (const route of routes) {
    const isSelected = route.id === selectedRouteId;
    for (const cp of route.checkpoints) {
      const isFocused =
        selectedCp !== null && selectedCp.routeId === route.id && selectedCp.index === cp.index;
      features.push({
        type: 'Feature',
        properties: {
          routeId: route.id,
          cpIndex: cp.index,
          color: riskColor(cp.risk?.level),
          riskValue: cp.risk?.level_value ?? -1,
          isSelectedRoute: isSelected ? 1 : 0,
          isFocused: isFocused ? 1 : 0,
          // Sort high-risk and selected checkpoints cleanly on top
          sortKey: (isFocused ? 100 : 0) + (isSelected ? 20 : 0) + (cp.risk?.level_value ?? 0) * 3,
        },
        geometry: {
          type: 'Point',
          coordinates: [cp.lon, cp.lat],
        },
      });
    }
  }
  return { type: 'FeatureCollection', features };
}

function buildEndpointsGeoJson(routes: RouteSummary[]): GeoJSON.FeatureCollection {
  const firstRoute = routes[0];
  if (!firstRoute || firstRoute.checkpoints.length === 0) {
    return { type: 'FeatureCollection', features: [] };
  }
  const start = firstRoute.checkpoints[0];
  const end = firstRoute.checkpoints[firstRoute.checkpoints.length - 1];
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { role: 'Origin', color: '#0284c7' },
        geometry: { type: 'Point', coordinates: [start.lon, start.lat] },
      },
      {
        type: 'Feature',
        properties: { role: 'Dest', color: '#0f172a' },
        geometry: { type: 'Point', coordinates: [end.lon, end.lat] },
      },
    ],
  };
}

function buildTrucksGeoJson(
  trip: TripAnalysisResponse | null,
  selectedRouteId: string | null,
  forecastHour: number,
  showTrucks: boolean,
): GeoJSON.FeatureCollection {
  if (!trip || !showTrucks) {
    return { type: 'FeatureCollection', features: [] };
  }
  const features: GeoJSON.Feature[] = [];
  for (const route of trip.routes) {
    const pos = interpolateTruckPosition(route, trip.departure_utc, forecastHour);
    if (!pos) continue;
    features.push({
      type: 'Feature',
      properties: {
        routeId: route.id,
        label: `R${route.rank}`,
        isSelected: route.id === selectedRouteId ? 1 : 0,
        color: riskColor(pos.activeRisk),
        arrived: pos.status === 'arrived' ? 1 : 0,
      },
      geometry: {
        type: 'Point',
        coordinates: [pos.lon, pos.lat],
      },
    });
  }
  return { type: 'FeatureCollection', features };
}

export function CorridorMap({
  trip,
  selectedRouteId,
  selectedCheckpoint,
  heatmapData,
  forecastHour,
  heatmapMode,
  heatmapVisible,
  showTrucks,
  playing,
  onSelectRoute,
  onSelectCheckpoint,
}: CorridorMapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const mapReadyRef = useRef(false);
  const popupRef = useRef<maplibregl.Popup | null>(null);
  const routeMarkersRef = useRef<maplibregl.Marker[]>([]);
  const rendererRef = useRef<CorridorHeatmapRenderer | null>(null);
  const hoverTooltipRef = useRef<HTMLDivElement>(null);

  // Keep latest callbacks, trip & forecast state accessible inside MapLibre listeners without re-binding
  const latestRef = useRef({
    trip,
    forecastHour,
    heatmapVisible,
    onSelectRoute,
    onSelectCheckpoint,
  });
  latestRef.current = {
    trip,
    forecastHour,
    heatmapVisible,
    onSelectRoute,
    onSelectCheckpoint,
  };

  // 1. Initialize MapLibre GL map once
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = new maplibregl.Map({
      container: containerRef.current,
      style: BASEMAP_STYLE,
      center: US_CENTER,
      zoom: 3.7,
      attributionControl: { compact: true },
    });

    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-left');
    map.addControl(new maplibregl.ScaleControl({ unit: 'imperial' }), 'top-left');

    const emptyCollection: GeoJSON.FeatureCollection = {
      type: 'FeatureCollection',
      features: [],
    };

    map.on('load', () => {
      mapReadyRef.current = true;

      map.addSource(SRC_ROUTES_ALT, { type: 'geojson', data: emptyCollection });
      map.addSource(SRC_ROUTES_ACTIVE, { type: 'geojson', data: emptyCollection });
      map.addSource(SRC_CHECKPOINTS, { type: 'geojson', data: emptyCollection });
      map.addSource(SRC_ENDPOINTS, { type: 'geojson', data: emptyCollection });
      map.addSource(SRC_TRUCKS, { type: 'geojson', data: emptyCollection });

      // Alternate routes casing + color
      map.addLayer({
        id: 'routes-alt-casing',
        type: 'line',
        source: SRC_ROUTES_ALT,
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': '#ffffff',
          'line-width': 7.5,
          'line-opacity': 0.72,
        },
      });
      map.addLayer({
        id: 'routes-alt-line',
        type: 'line',
        source: SRC_ROUTES_ALT,
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': ['get', 'color'],
          'line-width': 4,
          'line-opacity': 0.58,
        },
      });

      // Selected route bold casing + vivid risk-colored highway line
      map.addLayer({
        id: 'routes-active-casing',
        type: 'line',
        source: SRC_ROUTES_ACTIVE,
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': '#0f172a',
          'line-width': 10,
          'line-opacity': 0.22,
        },
      });
      map.addLayer({
        id: 'routes-active-halo',
        type: 'line',
        source: SRC_ROUTES_ACTIVE,
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': '#ffffff',
          'line-width': 8.2,
          'line-opacity': 0.96,
        },
      });
      map.addLayer({
        id: 'routes-active-line',
        type: 'line',
        source: SRC_ROUTES_ACTIVE,
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': ['get', 'color'],
          'line-width': 5.2,
          'line-opacity': 0.98,
        },
      });

      // WebGL Checkpoint dots sorted so higher risk levels stay visible above calm checkpoints
      map.addLayer({
        id: 'checkpoints-circles',
        type: 'circle',
        source: SRC_CHECKPOINTS,
        layout: {
          'circle-sort-key': ['get', 'sortKey'],
        },
        paint: {
          'circle-radius': [
            'interpolate',
            ['linear'],
            ['zoom'],
            4,
            [
              'case',
              ['==', ['get', 'isFocused'], 1],
              8.5,
              ['==', ['get', 'isSelectedRoute'], 1],
              4.4,
              2.8,
            ],
            7,
            [
              'case',
              ['==', ['get', 'isFocused'], 1],
              10,
              ['==', ['get', 'isSelectedRoute'], 1],
              5.8,
              3.8,
            ],
            10,
            [
              'case',
              ['==', ['get', 'isFocused'], 1],
              11.5,
              ['==', ['get', 'isSelectedRoute'], 1],
              7.2,
              4.8,
            ],
          ],
          'circle-color': ['get', 'color'],
          'circle-stroke-color': [
            'case',
            ['==', ['get', 'isFocused'], 1],
            '#0f172a',
            '#ffffff',
          ],
          'circle-stroke-width': [
            'case',
            ['==', ['get', 'isFocused'], 1],
            3,
            ['==', ['get', 'isSelectedRoute'], 1],
            1.8,
            1.1,
          ],
          'circle-opacity': ['case', ['==', ['get', 'isSelectedRoute'], 1], 0.98, 0.55],
        },
      });

      // Origin & destination endpoint pins
      map.addLayer({
        id: 'endpoints-circles',
        type: 'circle',
        source: SRC_ENDPOINTS,
        paint: {
          'circle-radius': 8.5,
          'circle-color': ['get', 'color'],
          'circle-stroke-color': '#ffffff',
          'circle-stroke-width': 3,
        },
      });

      // Synchronized live truck markers (move smoothly as 0-48h slider scrubs!)
      map.addLayer({
        id: 'trucks-halo',
        type: 'circle',
        source: SRC_TRUCKS,
        paint: {
          'circle-radius': ['case', ['==', ['get', 'isSelected'], 1], 14, 11],
          'circle-color': '#0f172a',
          'circle-stroke-color': ['get', 'color'],
          'circle-stroke-width': 3,
          'circle-opacity': ['case', ['==', ['get', 'isSelected'], 1], 0.96, 0.72],
        },
      });
      map.addLayer({
        id: 'trucks-labels',
        type: 'symbol',
        source: SRC_TRUCKS,
        layout: {
          'text-field': ['get', 'label'],
          'text-size': 10,
          'text-font': ['Noto Sans Bold'],
          'text-allow-overlap': true,
          'text-ignore-placement': true,
        },
        paint: {
          'text-color': '#ffffff',
        },
      });

      // Interactive pointer & click handlers
      const clickableLayers = ['checkpoints-circles', 'routes-alt-line', 'routes-active-line'];
      for (const layerId of clickableLayers) {
        map.on('mouseenter', layerId, () => {
          map.getCanvas().style.cursor = 'pointer';
        });
        map.on('mouseleave', layerId, () => {
          map.getCanvas().style.cursor = '';
        });
      }

      map.on('click', (e) => {
        // Generous 10px tolerance around checkpoint dots so clicking any marker feels effortless
        const bbox: [maplibregl.PointLike, maplibregl.PointLike] = [
          [e.point.x - 10, e.point.y - 10],
          [e.point.x + 10, e.point.y + 10],
        ];
        const cpHits = map.queryRenderedFeatures(bbox, { layers: ['checkpoints-circles'] });
        if (cpHits.length > 0 && cpHits[0].properties) {
          const routeId = String(cpHits[0].properties.routeId);
          const cpIndex = Number(cpHits[0].properties.cpIndex);
          const currentTrip = latestRef.current.trip;
          const route = currentTrip?.routes.find((r) => r.id === routeId);
          const cp = route?.checkpoints.find((c) => c.index === cpIndex);
          if (route && cp) {
            latestRef.current.onSelectRoute(route.id);
            latestRef.current.onSelectCheckpoint(route.id, cp);
            return;
          }
        }
        const altHits = map.queryRenderedFeatures(bbox, { layers: ['routes-alt-line'] });
        if (altHits.length > 0 && altHits[0].properties) {
          latestRef.current.onSelectRoute(String(altHits[0].properties.routeId));
        }
      });

      // Live hover readout showing Wind, Rain, Snow & Risk cause at cursor with zero React re-renders
      map.on('mousemove', (e) => {
        const el = hoverTooltipRef.current;
        const renderer = rendererRef.current;
        const { trip: curTrip, forecastHour: curHour, heatmapVisible: curVis } = latestRef.current;
        if (!el || !renderer || !curTrip || !curVis) {
          if (el) el.style.display = 'none';
          return;
        }
        const sample = renderer.sampleAtLngLat(
          e.lngLat.lng,
          e.lngLat.lat,
          curHour,
          curTrip.load_lb,
        );
        if (!sample) {
          el.style.display = 'none';
          return;
        }
        const meta = RISK_META[sample.level];
        const wColor = RISK_META[sample.windLevel].color;
        const rColor = RISK_META[sample.rainLevel].color;
        const sColor = RISK_META[sample.snowLevel].color;
        const wLabel = RISK_META[sample.windLevel].shortLabel;
        const rLabel = RISK_META[sample.rainLevel].shortLabel;
        const sLabel = RISK_META[sample.snowLevel].shortLabel;

        // Keep tooltip inside viewport edges near right/bottom of map
        const cw = map.getContainer().clientWidth;
        const ch = map.getContainer().clientHeight;
        const tx = e.point.x + 215 > cw ? Math.max(8, e.point.x - 210) : e.point.x + 14;
        const ty = e.point.y + 115 > ch ? Math.max(8, e.point.y - 108) : e.point.y + 14;
        el.style.transform = `translate(${Math.round(tx)}px, ${Math.round(ty)}px)`;
        el.style.display = 'block';
        el.innerHTML = `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:5px;padding-bottom:4px;border-bottom:1px solid rgba(148,163,184,0.22);">
            <span style="display:inline-flex;align-items:center;gap:5px;font-weight:700;color:#fff;">
              <span style="width:8px;height:8px;border-radius:50%;background:${meta.color};"></span>
              ${escapeHtml(meta.label)} Risk
            </span>
            <span style="font-size:10px;font-weight:600;color:#cbd5e1;">${escapeHtml(sample.drivers.join(' + '))}</span>
          </div>
          <div style="display:grid;grid-template-columns:auto 1fr auto;gap:3px 8px;align-items:center;font-variant-numeric:tabular-nums;">
            <span style="color:#94a3b8;">Wind</span>
            <strong style="color:#fff;text-align:right;">${sample.windMph.toFixed(1)} mph</strong>
            <span style="font-size:10px;font-weight:700;color:${wColor};">${wLabel}</span>
            <span style="color:#94a3b8;">Rain</span>
            <strong style="color:#fff;text-align:right;">${sample.rainInHr.toFixed(2)} in/hr</strong>
            <span style="font-size:10px;font-weight:700;color:${rColor};">${rLabel}</span>
            <span style="color:#94a3b8;">Snow</span>
            <strong style="color:#fff;text-align:right;">${sample.snowInHr.toFixed(2)} in/hr</strong>
            <span style="font-size:10px;font-weight:700;color:${sColor};">${sLabel}</span>
          </div>
        `;
      });

      map.on('mouseleave', () => {
        if (hoverTooltipRef.current) hoverTooltipRef.current.style.display = 'none';
      });
    });

    mapRef.current = map;

    const resizeObserver = new ResizeObserver(() => {
      map.resize();
    });
    resizeObserver.observe(containerRef.current);

    return () => {
      resizeObserver.disconnect();
      popupRef.current?.remove();
      routeMarkersRef.current.forEach((m) => m.remove());
      routeMarkersRef.current = [];
      map.remove();
      mapRef.current = null;
      mapReadyRef.current = false;
    };
  }, []);

  // 2. Sync routes, checkpoints, endpoints, floating route summary pills, and fit map bounds
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const applyData = () => {
      const altSrc = map.getSource(SRC_ROUTES_ALT) as maplibregl.GeoJSONSource | undefined;
      const activeSrc = map.getSource(SRC_ROUTES_ACTIVE) as maplibregl.GeoJSONSource | undefined;
      const cpSrc = map.getSource(SRC_CHECKPOINTS) as maplibregl.GeoJSONSource | undefined;
      const endSrc = map.getSource(SRC_ENDPOINTS) as maplibregl.GeoJSONSource | undefined;

      if (!altSrc || !activeSrc || !cpSrc || !endSrc) return;

      if (!trip) {
        const empty: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };
        altSrc.setData(empty);
        activeSrc.setData(empty);
        cpSrc.setData(empty);
        endSrc.setData(empty);
        routeMarkersRef.current.forEach((m) => m.remove());
        routeMarkersRef.current = [];
        popupRef.current?.remove();
        return;
      }

      altSrc.setData(buildSegmentsGeoJson(trip.routes, selectedRouteId, false));
      activeSrc.setData(buildSegmentsGeoJson(trip.routes, selectedRouteId, true));
      cpSrc.setData(buildCheckpointsGeoJson(trip.routes, selectedRouteId, selectedCheckpoint));
      endSrc.setData(buildEndpointsGeoJson(trip.routes));

      // Rebuild non-overlapping route summary pills at backend-computed label_anchor coords
      routeMarkersRef.current.forEach((m) => m.remove());
      routeMarkersRef.current = trip.routes.map((route) => {
        const el = document.createElement('button');
        el.type = 'button';
        const isSelectedPill = route.id === selectedRouteId;
        el.className = `${styles.routePill} ${isSelectedPill ? styles.routePillSelected : ''}`;
        el.style.zIndex = isSelectedPill ? '5' : '2';
        const peakColor = riskColor(route.max_risk);
        el.innerHTML = `
          <span class="${styles.routePillDot}" style="background:${peakColor}"></span>
          ${route.recommended ? `<span class="${styles.routePillStar}">★</span>` : ''}
          <span>${escapeHtml(route.name)} · ${escapeHtml(formatDuration(route.total_minutes))}</span>
          <span class="${styles.routePillSub}">${escapeHtml(formatMiles(route.total_miles))}</span>
        `;
        el.addEventListener('click', (ev) => {
          ev.stopPropagation();
          onSelectRoute(route.id);
        });
        return new maplibregl.Marker({ element: el, anchor: 'center' })
          .setLngLat(route.label_anchor)
          .addTo(map);
      });
    };

    if (mapReadyRef.current) {
      applyData();
    } else {
      map.once('load', applyData);
    }
  }, [trip, selectedRouteId, selectedCheckpoint, onSelectRoute]);

  // 3. Fit viewport bounds nicely whenever a brand-new trip arrives
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !trip || trip.routes.length === 0) return;

    const fit = () => {
      const bounds = new maplibregl.LngLatBounds();
      for (const route of trip.routes) {
        for (const cp of route.checkpoints) {
          bounds.extend([cp.lon, cp.lat]);
        }
      }
      if (!bounds.isEmpty()) {
        map.fitBounds(bounds, {
          padding: { top: 76, right: 120, bottom: 185, left: 72 },
          duration: 650,
          maxZoom: 11,
        });
      }
    };

    if (mapReadyRef.current) {
      fit();
    } else {
      map.once('load', fit);
    }
  }, [trip]);

  // 4. Mount / replace the high-speed CanvasSource when a new 48h heatmap matrix arrives
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const removeExisting = () => {
      if (map.getLayer(LYR_HEATMAP)) map.removeLayer(LYR_HEATMAP);
      if (map.getSource(SRC_HEATMAP)) map.removeSource(SRC_HEATMAP);
      rendererRef.current = null;
    };

    const mountHeatmap = () => {
      removeExisting();
      if (!trip || !heatmapData || trip.corridor_grid.cells.length === 0) return;

      const renderer = new CorridorHeatmapRenderer(
        trip.corridor_grid,
        heatmapData,
        trip.routes,
        240,
      );
      renderer.drawFrame(forecastHour, heatmapMode, trip.load_lb);
      rendererRef.current = renderer;

      map.addSource(SRC_HEATMAP, {
        type: 'canvas',
        canvas: renderer.canvas,
        coordinates: renderer.coordinates,
        animate: false,
      });

      // Place corridor heatmap underneath all road lines & checkpoints
      const beforeLayer = map.getLayer('routes-alt-casing') ? 'routes-alt-casing' : undefined;
      map.addLayer(
        {
          id: LYR_HEATMAP,
          type: 'raster',
          source: SRC_HEATMAP,
          layout: {
            visibility: heatmapVisible ? 'visible' : 'none',
          },
          paint: {
            'raster-opacity': 0.88,
            'raster-resampling': 'linear',
            'raster-fade-duration': 0,
          },
        },
        beforeLayer,
      );
    };

    if (mapReadyRef.current) {
      mountHeatmap();
    } else {
      map.once('load', mountHeatmap);
    }

    return () => {
      if (mapRef.current && mapReadyRef.current) {
        removeExisting();
      }
    };
    // Intentionally rebuild renderer only when trip or heatmapData changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trip, heatmapData]);

  // 5. Fast-path GPU frame redraw on slider scrub / animation / mode switch (~1-2 ms!)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReadyRef.current) return;

    // Update heatmap canvas texture directly in WebGL
    const renderer = rendererRef.current;
    if (renderer && trip) {
      if (map.getLayer(LYR_HEATMAP)) {
        map.setLayoutProperty(
          LYR_HEATMAP,
          'visibility',
          heatmapVisible ? 'visible' : 'none',
        );
      }

      if (heatmapVisible) {
        renderer.drawFrame(forecastHour, heatmapMode, trip.load_lb);
        const src = map.getSource(SRC_HEATMAP) as maplibregl.CanvasSource | undefined;
        if (src) {
          if (playing) {
            if (!src._playing) src.play();
          } else {
            src.play();
            map.once('render', () => {
              src.pause();
            });
            map.triggerRepaint();
          }
        }
      }
    }

    // Update live truck positions along all routes at the current forecast hour
    const trucksSrc = map.getSource(SRC_TRUCKS) as maplibregl.GeoJSONSource | undefined;
    if (trucksSrc) {
      trucksSrc.setData(buildTrucksGeoJson(trip, selectedRouteId, forecastHour, showTrucks));
    }
  }, [trip, selectedRouteId, forecastHour, heatmapMode, heatmapVisible, showTrucks, playing]);

  // Pause CanvasSource cleanly whenever Play stops
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReadyRef.current || playing) return;
    const src = map.getSource(SRC_HEATMAP) as maplibregl.CanvasSource | undefined;
    if (src) src.pause();
  }, [playing]);

  // 6. Open/update rich checkpoint popup when selected from map or table
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReadyRef.current) return;

    popupRef.current?.remove();
    popupRef.current = null;

    if (!trip || !selectedCheckpoint) return;
    const route = trip.routes.find((r) => r.id === selectedCheckpoint.routeId);
    const cp = route?.checkpoints.find((c) => c.index === selectedCheckpoint.index);
    if (!route || !cp) return;

    const popup = new maplibregl.Popup({
      offset: 12,
      closeOnClick: false,
      maxWidth: '280px',
    })
      .setLngLat([cp.lon, cp.lat])
      .setHTML(buildCheckpointPopupHtml(route, cp))
      .addTo(map);

    if (!map.getBounds().contains([cp.lon, cp.lat])) {
      map.easeTo({ center: [cp.lon, cp.lat], duration: 380 });
    }

    popup.on('close', () => {
      latestRef.current.onSelectCheckpoint(route.id, null);
    });

    popupRef.current = popup;
  }, [trip, selectedCheckpoint]);

  return (
    <div className={styles.mapRoot}>
      <div ref={containerRef} className={styles.mapCanvas} />
      <div ref={hoverTooltipRef} className={styles.hoverTooltip} aria-hidden="true" />

      {!trip && (
        <div className={styles.emptyOverlay}>
          <h2 className={styles.emptyTitle}>Weather-Aware Truck Routing</h2>
          <p className={styles.emptyBody}>
            Choose an origin, destination, departure time, and cargo weight—or click a
            sample freight corridor on the left—to compare 3 routes with ETA-synced
            weather risk and a 48-hour corridor heatmap.
          </p>
        </div>
      )}
    </div>
  );
}
