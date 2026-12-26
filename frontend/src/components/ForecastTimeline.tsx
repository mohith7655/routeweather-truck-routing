import { useMemo } from 'react';
import {
  CloudRain,
  CloudSnow,
  Eye,
  EyeOff,
  Loader2,
  Pause,
  Play,
  ShieldAlert,
  Truck,
  Wind,
} from 'lucide-react';
import { computeCorridorPeakAtHour } from '../engine/heatmapRenderer';
import {
  RISK_META,
  RISK_ORDER,
  classifyLoadWindLevel,
  classifyRainLevel,
  classifySnowLevel,
  classifyWindLevel,
} from '../engine/riskRules';
import type { HeatmapLayerMode, HeatmapMatrixResponse } from '../types/routing';
import { formatForecastMoment } from '../utils/format';
import styles from './ForecastTimeline.module.css';

interface ForecastTimelineProps {
  departureUtc: string;
  originTimezone: string;
  hourOffset: number;
  maxHours: number;
  playing: boolean;
  playbackSpeed: number;
  mode: HeatmapLayerMode;
  heatmapVisible: boolean;
  showTrucks: boolean;
  heatmapLoading: boolean;
  heatmapReady: boolean;
  heatmapError: string | null;
  heatmapData: HeatmapMatrixResponse | null;
  loadLb: number;
  onHourChange: (hour: number) => void;
  onTogglePlay: () => void;
  onCycleSpeed: () => void;
  onModeChange: (mode: HeatmapLayerMode) => void;
  onToggleVisible: () => void;
  onToggleTrucks: () => void;
  onRetryHeatmap: () => void;
}

const MODES: { id: HeatmapLayerMode; label: string; icon: typeof ShieldAlert }[] = [
  { id: 'risk', label: 'Risk', icon: ShieldAlert },
  { id: 'wind', label: 'Wind', icon: Wind },
  { id: 'rain', label: 'Rain', icon: CloudRain },
  { id: 'snow', label: 'Snow', icon: CloudSnow },
];

function LegendStops({ mode }: { mode: HeatmapLayerMode }) {
  if (mode === 'risk') {
    return (
      <div className={styles.legendScale}>
        {RISK_ORDER.map((slug) => (
          <span key={slug} className={styles.legendItem}>
            <span className={styles.swatch} style={{ background: RISK_META[slug].color }} />
            {RISK_META[slug].label}
          </span>
        ))}
      </div>
    );
  }
  if (mode === 'wind') {
    const items = [
      { label: '<25 mph', color: '#14b8a6' },
      { label: '25–34', color: '#eab308' },
      { label: '35–44', color: '#f97316' },
      { label: '45–54', color: '#dc2626' },
      { label: '≥55 mph', color: '#7c3aed' },
    ];
    return (
      <div className={styles.legendScale}>
        {items.map((it) => (
          <span key={it.label} className={styles.legendItem}>
            <span className={styles.swatch} style={{ background: it.color }} />
            {it.label}
          </span>
        ))}
      </div>
    );
  }
  if (mode === 'rain') {
    const items = [
      { label: '0.10 in/hr', color: '#0ea5e9' },
      { label: '0.25', color: '#2563eb' },
      { label: '0.50', color: '#9333ea' },
      { label: '>1.00 in/hr', color: '#c026d3' },
    ];
    return (
      <div className={styles.legendScale}>
        {items.map((it) => (
          <span key={it.label} className={styles.legendItem}>
            <span className={styles.swatch} style={{ background: it.color }} />
            {it.label}
          </span>
        ))}
      </div>
    );
  }
  const items = [
    { label: '0.5 in/hr', color: '#60a5fa' },
    { label: '1.0', color: '#6366f1' },
    { label: '2.0', color: '#a855f7' },
    { label: '>3.0 in/hr', color: '#d946ef' },
  ];
  return (
    <div className={styles.legendScale}>
      {items.map((it) => (
        <span key={it.label} className={styles.legendItem}>
          <span className={styles.swatch} style={{ background: it.color }} />
          {it.label}
        </span>
      ))}
    </div>
  );
}

export function ForecastTimeline({
  departureUtc,
  originTimezone,
  hourOffset,
  maxHours,
  playing,
  playbackSpeed,
  mode,
  heatmapVisible,
  showTrucks,
  heatmapLoading,
  heatmapReady,
  heatmapError,
  heatmapData,
  loadLb,
  onHourChange,
  onTogglePlay,
  onCycleSpeed,
  onModeChange,
  onToggleVisible,
  onToggleTrucks,
  onRetryHeatmap,
}: ForecastTimelineProps) {
  const { offsetLabel, clockLabel } = formatForecastMoment(
    departureUtc,
    hourOffset,
    originTimezone,
  );
  const hourPeak = useMemo(
    () => computeCorridorPeakAtHour(heatmapData, hourOffset),
    [heatmapData, hourOffset],
  );
  const peakWindSlug = hourPeak
    ? RISK_ORDER[Math.max(classifyWindLevel(hourPeak.windMph), classifyLoadWindLevel(hourPeak.windMph, loadLb))]
    : 'low';
  const peakRainSlug = hourPeak ? RISK_ORDER[classifyRainLevel(hourPeak.rainInHr)] : 'low';
  const peakSnowSlug = hourPeak ? RISK_ORDER[classifySnowLevel(hourPeak.snowInHr)] : 'low';

  return (
    <section className={styles.hud} aria-label="48-hour corridor weather forecast slider">
      <div className={styles.topBar}>
        <div className={styles.timeReadout}>
          <span className={`${styles.offsetPill} mono`}>{offsetLabel}</span>
          <span className={`${styles.clockText} tabular`}>{clockLabel}</span>
        </div>

        <div className={styles.controlsRight}>
          <div className={styles.modeGroup} role="radiogroup" aria-label="Heatmap metric">
            {MODES.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={mode === id}
                title={
                  id === 'risk'
                    ? 'Combined Risk (Wind + Rain + Snow + Load rules)'
                    : `${label} intensity along corridor`
                }
                className={`${styles.modeBtn} ${mode === id ? styles.modeBtnActive : ''}`}
                onClick={() => onModeChange(id)}
              >
                <Icon size={12} />
                {label}
              </button>
            ))}
          </div>

          <button
            type="button"
            className={`${styles.iconToggle} ${heatmapVisible ? styles.iconToggleActive : ''}`}
            onClick={onToggleVisible}
            title="Toggle weather corridor heatmap"
          >
            {heatmapVisible ? <Eye size={13} /> : <EyeOff size={13} />}
            Heatmap
          </button>

          <button
            type="button"
            className={`${styles.iconToggle} ${showTrucks ? styles.iconToggleActive : ''}`}
            onClick={onToggleTrucks}
            title="Show simulated truck positions at selected forecast hour"
          >
            <Truck size={13} />
            Trucks
          </button>
        </div>
      </div>

      <div className={styles.sliderRow}>
        <button
          type="button"
          className={styles.playBtn}
          aria-label={playing ? 'Pause forecast animation' : 'Play forecast animation'}
          onClick={onTogglePlay}
          disabled={!heatmapReady && !showTrucks}
        >
          {playing ? <Pause size={15} /> : <Play size={15} style={{ marginLeft: 1 }} />}
        </button>

        <button
          type="button"
          className={`${styles.speedBtn} mono`}
          title="Change playback speed"
          onClick={onCycleSpeed}
        >
          {playbackSpeed}x
        </button>

        <div className={styles.sliderWrap}>
          <input
            type="range"
            min={0}
            max={maxHours}
            step={0.25}
            value={hourOffset}
            aria-label="Forecast hour slider (0 to 48 hours after departure)"
            className={styles.slider}
            onChange={(e) => onHourChange(Number(e.target.value))}
          />
          <div className={`${styles.ticks} mono`}>
            <span>0h (Depart)</span>
            <span>+12h</span>
            <span>+24h</span>
            <span>+36h</span>
            <span>+48h</span>
          </div>
        </div>
      </div>

      <div className={styles.bottomLegend}>
        <LegendStops mode={mode} />

        <div>
          {heatmapLoading && (
            <span className={styles.statusBadge}>
              <Loader2 size={12} className="spin" />
              Loading 48h corridor heatmap…
            </span>
          )}
          {!heatmapLoading && heatmapError && (
            <span className={styles.statusBadge} style={{ color: '#fca5a5' }}>
              {heatmapError}
              <button type="button" className={styles.retryBtn} onClick={onRetryHeatmap}>
                Retry
              </button>
            </span>
          )}
          {!heatmapLoading && !heatmapError && heatmapReady && mode === 'risk' && hourPeak && (
            <div
              className={`${styles.factorStrip} tabular`}
              aria-label="Current hour corridor peak wind, rain, and snow"
            >
              <span className={styles.factorLabel}>Peak:</span>
              <span
                className={styles.factorChip}
                title="Peak wind across corridor (with load rule applied)"
              >
                <span
                  className={styles.factorDot}
                  style={{ background: RISK_META[peakWindSlug].color }}
                />
                Wind {hourPeak.windMph.toFixed(1)} mph
              </span>
              <span className={styles.factorChip} title="Peak rain rate across corridor">
                <span
                  className={styles.factorDot}
                  style={{ background: RISK_META[peakRainSlug].color }}
                />
                Rain {hourPeak.rainInHr.toFixed(2)}&quot;
              </span>
              <span className={styles.factorChip} title="Peak snow rate across corridor">
                <span
                  className={styles.factorDot}
                  style={{ background: RISK_META[peakSnowSlug].color }}
                />
                Snow {hourPeak.snowInHr.toFixed(2)}&quot;
              </span>
            </div>
          )}
          {!heatmapLoading && !heatmapError && heatmapReady && mode !== 'risk' && (
            <span style={{ color: '#94a3b8' }}>
              Corridor forecast · hover map for all 3
            </span>
          )}
        </div>
      </div>
    </section>
  );
}
