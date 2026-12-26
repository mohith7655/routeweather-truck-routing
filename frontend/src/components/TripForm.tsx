import { ArrowUpDown, Compass, Loader2 } from 'lucide-react';
import { describeLoadRuleTier } from '../engine/riskRules';
import type { IntervalMiles, PlaceSuggestion } from '../types/routing';
import { DEMO_CORRIDORS, type CorridorPreset, shortTimeZoneName } from '../utils/format';
import { PlaceSearchInput } from './PlaceSearchInput';
import styles from './TripForm.module.css';

interface TripFormProps {
  origin: PlaceSuggestion | null;
  destination: PlaceSuggestion | null;
  departure: string;
  loadLb: number;
  intervalMiles: IntervalMiles;
  originTimezone: string | null;
  loading: boolean;
  onOriginChange: (p: PlaceSuggestion | null) => void;
  onDestinationChange: (p: PlaceSuggestion | null) => void;
  onSwap: () => void;
  onDepartureChange: (val: string) => void;
  onLoadLbChange: (val: number) => void;
  onIntervalChange: (val: IntervalMiles) => void;
  onApplyPreset: (preset: CorridorPreset) => void;
  onSubmit: () => void;
}

const INTERVALS: IntervalMiles[] = [10, 25, 50];

export function TripForm({
  origin,
  destination,
  departure,
  loadLb,
  intervalMiles,
  originTimezone,
  loading,
  onOriginChange,
  onDestinationChange,
  onSwap,
  onDepartureChange,
  onLoadLbChange,
  onIntervalChange,
  onApplyPreset,
  onSubmit,
}: TripFormProps) {
  const loadRule = describeLoadRuleTier(loadLb);
  const canSubmit = Boolean(origin && destination && departure && !loading);

  const loadBannerClass =
    loadRule.tier === 'heavy'
      ? styles.loadBannerHeavy
      : loadRule.tier === 'elevated'
        ? styles.loadBannerElevated
        : styles.loadBannerStandard;

  return (
    <form
      className={styles.form}
      onSubmit={(e) => {
        e.preventDefault();
        if (canSubmit) onSubmit();
      }}
    >
      <div className={styles.presetRow} aria-label="Sample US freight corridors">
        {DEMO_CORRIDORS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            className={styles.presetChip}
            onClick={() => onApplyPreset(preset)}
          >
            {preset.label}
          </button>
        ))}
      </div>

      <div className={styles.locationGroup}>
        <PlaceSearchInput
          id="origin-input"
          label="Origin"
          pinColor="#0284c7"
          placeholder="Search origin city or address…"
          value={origin}
          onChange={onOriginChange}
        />

        <div className={styles.swapDivider}>
          <span className={styles.swapLine} />
          <button
            type="button"
            className={styles.swapBtn}
            title="Swap origin and destination"
            aria-label="Swap origin and destination"
            onClick={onSwap}
          >
            <ArrowUpDown size={11} />
            Swap
          </button>
          <span className={styles.swapLine} />
        </div>

        <PlaceSearchInput
          id="destination-input"
          label="Destination"
          pinColor="#0f172a"
          placeholder="Search destination city or address…"
          value={destination}
          onChange={onDestinationChange}
        />
      </div>

      <div className={styles.field}>
        <div className={styles.fieldHeader}>
          <label htmlFor="departure-input">Departure (Origin Local Time)</label>
          {originTimezone && (
            <span className={styles.tzPill}>{shortTimeZoneName(originTimezone)}</span>
          )}
        </div>
        <input
          id="departure-input"
          type="datetime-local"
          className={`${styles.dateInput} tabular`}
          value={departure}
          onChange={(e) => onDepartureChange(e.target.value)}
          required
        />
      </div>

      <div className={styles.field}>
        <div className={styles.fieldHeader}>
          <label htmlFor="load-input">Cargo Load Weight</label>
          <span className="tabular" style={{ color: '#0f172a' }}>
            {Math.round(loadLb).toLocaleString('en-US')} lb
          </span>
        </div>

        <div className={styles.loadRow}>
          <input
            type="range"
            min={0}
            max={80000}
            step={1000}
            value={loadLb}
            aria-label="Cargo load weight slider"
            className={styles.loadSlider}
            onChange={(e) => onLoadLbChange(Number(e.target.value))}
          />
          <div className={styles.loadNumberBox}>
            <input
              id="load-input"
              type="number"
              min={0}
              max={80000}
              step={500}
              value={loadLb}
              className={`${styles.loadInput} tabular`}
              onChange={(e) => {
                const n = Number(e.target.value);
                if (!Number.isNaN(n)) {
                  onLoadLbChange(Math.max(0, Math.min(80000, n)));
                }
              }}
            />
            <span className={styles.unitTag}>lb</span>
          </div>
        </div>

        <div className={`${styles.loadBanner} ${loadBannerClass}`}>
          <span className={styles.loadBannerTitle}>{loadRule.title}</span>
          <span>{loadRule.detail}</span>
        </div>
      </div>

      <div className={styles.field}>
        <div className={styles.fieldHeader}>
          <span>Weather Sampling Interval</span>
        </div>
        <div className={styles.intervalGroup} role="radiogroup" aria-label="Checkpoint interval">
          {INTERVALS.map((iv) => (
            <button
              key={iv}
              type="button"
              role="radio"
              aria-checked={intervalMiles === iv}
              className={`${styles.intervalBtn} ${
                intervalMiles === iv ? styles.intervalBtnActive : ''
              }`}
              onClick={() => onIntervalChange(iv)}
            >
              Every {iv} mi
            </button>
          ))}
        </div>
      </div>

      <button type="submit" className={styles.submitBtn} disabled={!canSubmit}>
        {loading ? (
          <>
            <Loader2 size={16} className="spin" />
            Analyzing 3 Routes &amp; Weather…
          </>
        ) : (
          <>
            <Compass size={16} />
            Compare Routes
          </>
        )}
      </button>
    </form>
  );
}
