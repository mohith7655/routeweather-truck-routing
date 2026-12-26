import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, AlertTriangle, Info, ListFilter } from 'lucide-react';
import { CheckpointDrawer } from './components/CheckpointDrawer';
import { CorridorMap } from './components/CorridorMap';
import { ForecastTimeline } from './components/ForecastTimeline';
import { RouteCards } from './components/RouteCards';
import { TripForm } from './components/TripForm';
import { ApiError, analyzeTrip, fetchCorridorHeatmap } from './services/api';
import type {
  CheckpointData,
  HeatmapLayerMode,
  HeatmapMatrixResponse,
  IntervalMiles,
  PlaceSuggestion,
  TripAnalysisResponse,
} from './types/routing';
import {
  DEMO_CORRIDORS,
  type CorridorPreset,
  defaultDepartureInputValue,
} from './utils/format';
import styles from './App.module.css';

const SPEEDS = [1, 2, 4];

export function App() {
  const defaultPreset = DEMO_CORRIDORS[0];

  const [origin, setOrigin] = useState<PlaceSuggestion | null>(defaultPreset.origin);
  const [destination, setDestination] = useState<PlaceSuggestion | null>(defaultPreset.destination);
  const [departure, setDeparture] = useState<string>(() =>
    defaultDepartureInputValue(defaultPreset.originTimeZone),
  );
  const [loadLb, setLoadLb] = useState<number>(defaultPreset.loadLb);
  const [intervalMiles, setIntervalMiles] = useState<IntervalMiles>(defaultPreset.intervalMiles);

  const [trip, setTrip] = useState<TripAnalysisResponse | null>(null);
  const [tripLoading, setTripLoading] = useState(false);
  const [tripError, setTripError] = useState<string | null>(null);

  const [selectedRouteId, setSelectedRouteId] = useState<string | null>(null);
  const [selectedCheckpoint, setSelectedCheckpoint] = useState<{
    routeId: string;
    index: number;
  } | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);

  // 0-48h Corridor Heatmap state
  const [heatmapData, setHeatmapData] = useState<HeatmapMatrixResponse | null>(null);
  const [heatmapLoading, setHeatmapLoading] = useState(false);
  const [heatmapError, setHeatmapError] = useState<string | null>(null);
  const [forecastHour, setForecastHour] = useState<number>(0);
  const [heatmapMode, setHeatmapMode] = useState<HeatmapLayerMode>('risk');
  const [heatmapVisible, setHeatmapVisible] = useState(true);
  const [showTrucks, setShowTrucks] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [speedIdx, setSpeedIdx] = useState(1); // default 2x (4 hours/sec)

  const tripAbortRef = useRef<AbortController | null>(null);
  const heatmapAbortRef = useRef<AbortController | null>(null);

  const loadHeatmapForTrip = useCallback(async (analysis: TripAnalysisResponse) => {
    heatmapAbortRef.current?.abort();
    const controller = new AbortController();
    heatmapAbortRef.current = controller;

    if (!analysis.corridor_grid.cells.length) {
      setHeatmapData(null);
      return;
    }

    setHeatmapLoading(true);
    setHeatmapError(null);
    try {
      const matrix = await fetchCorridorHeatmap(
        analysis.corridor_grid.cells,
        analysis.departure_utc,
        48,
        controller.signal,
      );
      setHeatmapData(matrix);
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
      const msg =
        err instanceof ApiError
          ? err.message
          : 'Could not load 48-hour corridor weather heatmap.';
      setHeatmapError(msg);
    } finally {
      setHeatmapLoading(false);
    }
  }, []);

  const runAnalysis = useCallback(
    async (params?: {
      orig: PlaceSuggestion;
      dest: PlaceSuggestion;
      dep: string;
      weight: number;
      interval: IntervalMiles;
    }) => {
      const orig = params?.orig ?? origin;
      const dest = params?.dest ?? destination;
      const dep = params?.dep ?? departure;
      const weight = params?.weight ?? loadLb;
      const iv = params?.interval ?? intervalMiles;
      if (!orig || !dest || !dep) return;

      tripAbortRef.current?.abort();
      heatmapAbortRef.current?.abort();
      const controller = new AbortController();
      tripAbortRef.current = controller;

      setTripLoading(true);
      setTripError(null);
      setPlaying(false);
      setHeatmapData(null);
      setHeatmapError(null);
      setSelectedCheckpoint(null);

      try {
        const res = await analyzeTrip(
          {
            origin: { lat: orig.lat, lon: orig.lon },
            destination: { lat: dest.lat, lon: dest.lon },
            departure: dep,
            load_lb: weight,
            interval_miles: iv,
          },
          controller.signal,
        );
        setTrip(res);
        setSelectedRouteId(res.routes[0]?.id ?? null);
        setForecastHour(0);
        // Fetch 48-hour corridor weather matrix immediately after routes display
        void loadHeatmapForTrip(res);
      } catch (err) {
        if ((err as Error).name === 'AbortError') return;
        setTripError(
          err instanceof ApiError
            ? err.message
            : 'Unable to analyze routes right now. Please try again.',
        );
      } finally {
        setTripLoading(false);
      }
    },
    [origin, destination, departure, loadLb, intervalMiles, loadHeatmapForTrip],
  );

  // Smooth 60 FPS requestAnimationFrame playback loop for 0-48h forecast slider
  useEffect(() => {
    if (!playing) return;
    const hoursPerSecond = SPEEDS[speedIdx] * 2.2;
    let rafId = 0;
    let lastTs = performance.now();

    const tick = (now: number) => {
      const dtSec = Math.min(0.1, (now - lastTs) / 1000);
      lastTs = now;
      setForecastHour((prev) => {
        const next = prev + dtSec * hoursPerSecond;
        return next > 48 ? 0 : next;
      });
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [playing, speedIdx]);

  // Keyboard scrubbing (Left/Right arrows & Space for Play/Pause)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!trip) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.key === ' ') {
        e.preventDefault();
        setPlaying((p) => !p);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        setPlaying(false);
        setForecastHour((h) => Math.min(48, Math.round((h + (e.shiftKey ? 0.25 : 1)) * 4) / 4));
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setPlaying(false);
        setForecastHour((h) => Math.max(0, Math.round((h - (e.shiftKey ? 0.25 : 1)) * 4) / 4));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [trip]);

  const handleApplyPreset = (preset: CorridorPreset) => {
    const dep = defaultDepartureInputValue(preset.originTimeZone);
    setOrigin(preset.origin);
    setDestination(preset.destination);
    setLoadLb(preset.loadLb);
    setIntervalMiles(preset.intervalMiles);
    setDeparture(dep);
    void runAnalysis({
      orig: preset.origin,
      dest: preset.destination,
      dep,
      weight: preset.loadLb,
      interval: preset.intervalMiles,
    });
  };

  const handleSwap = () => {
    setOrigin(destination);
    setDestination(origin);
    if (destination?.timezone) {
      setDeparture(defaultDepartureInputValue(destination.timezone));
    }
  };

  const handleOriginChange = (place: PlaceSuggestion | null) => {
    setOrigin(place);
    if (place?.timezone) {
      setDeparture(defaultDepartureInputValue(place.timezone));
    }
  };

  const handleSelectRoute = useCallback((routeId: string) => {
    setSelectedRouteId(routeId);
    setSelectedCheckpoint((prev) => (prev && prev.routeId === routeId ? prev : null));
  }, []);

  const handleSelectCheckpoint = useCallback((routeId: string, cp: CheckpointData | null) => {
    setSelectedCheckpoint(cp ? { routeId, index: cp.index } : null);
  }, []);

  const activeRoute = useMemo(
    () => trip?.routes.find((r) => r.id === selectedRouteId) ?? trip?.routes[0] ?? null,
    [trip, selectedRouteId],
  );

  return (
    <div className={styles.shell}>
      <aside className={styles.sidebar}>
        <header className={styles.brandHeader}>
          <div className={styles.brandLeft}>
            <svg
              className={styles.spotterMark}
              width="34"
              height="24"
              viewBox="0 0 34 24"
              fill="none"
              aria-hidden="true"
            >
              <circle cx="5.5" cy="6" r="4.5" fill="#F84960" />
              <circle cx="5.5" cy="18" r="4.5" fill="#008080" />
              <circle cx="17" cy="18" r="4.5" fill="#BCDDDE" />
              <circle cx="28.5" cy="18" r="4.5" fill="#FFFFFF" />
            </svg>
            <div className={styles.brandText}>
              <div className={styles.brandWordmarkRow}>
                <h1 className={styles.brandTitle}>
                  spotter<span className={styles.brandTld}>.ai</span>
                </h1>
              </div>
              <p className={styles.brandSub}>Weather-Aware Truck Routing</p>
            </div>
          </div>
          <span className={styles.brandBadge}>Routing</span>
        </header>

        <div className={styles.sidebarScroll}>
          <TripForm
            origin={origin}
            destination={destination}
            departure={departure}
            loadLb={loadLb}
            intervalMiles={intervalMiles}
            originTimezone={origin?.timezone ?? trip?.origin_timezone ?? null}
            loading={tripLoading}
            onOriginChange={handleOriginChange}
            onDestinationChange={setDestination}
            onSwap={handleSwap}
            onDepartureChange={setDeparture}
            onLoadLbChange={setLoadLb}
            onIntervalChange={setIntervalMiles}
            onApplyPreset={handleApplyPreset}
            onSubmit={() => void runAnalysis()}
          />

          {tripError && (
            <div className={styles.errorBanner} role="alert">
              <AlertCircle size={16} style={{ flexShrink: 0, marginTop: 1 }} />
              <span>{tripError}</span>
            </div>
          )}

          {trip && trip.advisories.length > 0 && (
            <div className={styles.advisoryStack}>
              {trip.advisories.map((adv) => (
                <div
                  key={adv.code}
                  role="status"
                  className={`${styles.advisory} ${
                    adv.severity === 'danger'
                      ? styles.advisoryDanger
                      : adv.severity === 'warning'
                        ? styles.advisoryWarning
                        : styles.advisoryInfo
                  }`}
                >
                  {adv.severity === 'info' ? (
                    <Info size={15} style={{ flexShrink: 0, marginTop: 1 }} />
                  ) : (
                    <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: 1 }} />
                  )}
                  <span>{adv.message}</span>
                </div>
              ))}
            </div>
          )}

          {trip && trip.routes.length > 0 && (
            <section>
              <div className={styles.sectionHeader}>
                <h2 className={styles.sectionTitle}>Route Comparison ({trip.routes.length})</h2>
                <span className={styles.providerMeta}>{trip.provider.attribution}</span>
              </div>
              <RouteCards
                routes={trip.routes}
                selectedRouteId={activeRoute?.id ?? null}
                onSelectRoute={handleSelectRoute}
              />
            </section>
          )}

          <div className={styles.rulesFooter}>
            <strong>Ranking order:</strong> Fewest No Travel → Severe → High miles → Lowest
            distance-weighted avg risk → Shortest travel time. ETAs assume continuous driving
            (FMCSA HOS requires 10h off after 11h driving).
          </div>
        </div>
      </aside>

      <main className={styles.mapStage}>
        <CorridorMap
          trip={trip}
          selectedRouteId={activeRoute?.id ?? null}
          selectedCheckpoint={selectedCheckpoint}
          heatmapData={heatmapData}
          forecastHour={forecastHour}
          heatmapMode={heatmapMode}
          heatmapVisible={heatmapVisible}
          showTrucks={showTrucks}
          playing={playing}
          onSelectRoute={handleSelectRoute}
          onSelectCheckpoint={handleSelectCheckpoint}
        />

        {activeRoute && !drawerOpen && (
          <div className={styles.topRightControls}>
            <button
              type="button"
              className={styles.tableToggleBtn}
              onClick={() => setDrawerOpen(true)}
            >
              <ListFilter size={15} />
              Checkpoints ({activeRoute.checkpoints.length})
            </button>
          </div>
        )}

        {activeRoute && drawerOpen && (
          <CheckpointDrawer
            route={activeRoute}
            selectedCheckpointIndex={
              selectedCheckpoint?.routeId === activeRoute.id ? selectedCheckpoint.index : null
            }
            onSelectCheckpoint={(cp) => handleSelectCheckpoint(activeRoute.id, cp)}
            onClose={() => setDrawerOpen(false)}
          />
        )}

        {trip && (
          <ForecastTimeline
            departureUtc={trip.departure_utc}
            originTimezone={trip.origin_timezone}
            hourOffset={forecastHour}
            maxHours={48}
            playing={playing}
            playbackSpeed={SPEEDS[speedIdx]}
            mode={heatmapMode}
            heatmapVisible={heatmapVisible}
            showTrucks={showTrucks}
            heatmapLoading={heatmapLoading}
            heatmapReady={Boolean(heatmapData)}
            heatmapError={heatmapError}
            heatmapData={heatmapData}
            loadLb={trip.load_lb}
            onHourChange={(h) => {
              setPlaying(false);
              setForecastHour(h);
            }}
            onTogglePlay={() => setPlaying((p) => !p)}
            onCycleSpeed={() => setSpeedIdx((i) => (i + 1) % SPEEDS.length)}
            onModeChange={setHeatmapMode}
            onToggleVisible={() => setHeatmapVisible((v) => !v)}
            onToggleTrucks={() => setShowTrucks((v) => !v)}
            onRetryHeatmap={() => void loadHeatmapForTrip(trip)}
          />
        )}
      </main>
    </div>
  );
}

export default App;
