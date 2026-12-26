import { useEffect, useRef, useState } from 'react';
import { ArrowUpDown, Compass, Loader2 } from 'lucide-react';
import { describeLoadRuleTier } from '../engine/riskRules';
import type { IntervalMiles, PlaceSuggestion } from '../types/routing';
import {
  DEMO_CORRIDORS,
  type CorridorPreset,
  buildDepartureIso,
  parseDepartureParts,
  shortTimeZoneName,
} from '../utils/format';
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

  const parsedDep = parseDepartureParts(departure);
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const [hourText, setHourText] = useState(() => pad2(parsedDep.hour12));
  const [minuteText, setMinuteText] = useState(() => pad2(parsedDep.minute));
  const minuteInputRef = useRef<HTMLInputElement>(null);
  const editingTimeRef = useRef(false);

  // Keep HH / MM text boxes synced when departure changes externally (e.g., preset or origin timezone change)
  useEffect(() => {
    if (editingTimeRef.current) {
      editingTimeRef.current = false;
      return;
    }
    const p = parseDepartureParts(departure);
    setHourText(pad2(p.hour12));
    setMinuteText(pad2(p.minute));
  }, [departure]);

  const commitTime = (next: Partial<typeof parsedDep>) => {
    editingTimeRef.current = true;
    onDepartureChange(
      buildDepartureIso({
        ...parsedDep,
        ...next,
      }),
    );
  };

  const handleHourChange = (raw: string) => {
    const digits = raw.replace(/\D/g, '').slice(0, 2);
    setHourText(digits);
    if (!digits) return;
    const num = Number.parseInt(digits, 10);
    if (num >= 1 && num <= 12) {
      commitTime({ hour12: num });
      if (digits.length === 2) {
        // Defer focus advance until after React flushes state so onBlur never reads a stale closure
        requestAnimationFrame(() => {
          minuteInputRef.current?.focus();
          minuteInputRef.current?.select();
        });
      }
    }
  };

  const handleHourBlur = (rawValue: string) => {
    const num = Number.parseInt(rawValue.replace(/\D/g, ''), 10);
    const valid = Number.isNaN(num) || num < 1 ? parsedDep.hour12 : Math.min(12, num);
    setHourText(pad2(valid));
    commitTime({ hour12: valid });
  };

  const handleMinuteChange = (raw: string) => {
    const digits = raw.replace(/\D/g, '').slice(0, 2);
    setMinuteText(digits);
    if (!digits) return;
    const num = Number.parseInt(digits, 10);
    if (num >= 0 && num <= 59) {
      commitTime({ minute: num });
    }
  };

  const handleMinuteBlur = (rawValue: string) => {
    const num = Number.parseInt(rawValue.replace(/\D/g, ''), 10);
    const valid = Number.isNaN(num) ? parsedDep.minute : Math.max(0, Math.min(59, num));
    setMinuteText(pad2(valid));
    commitTime({ minute: valid });
  };

  const stepHour = (delta: number) => {
    const next = ((parsedDep.hour12 - 1 + delta + 12) % 12) + 1;
    setHourText(pad2(next));
    commitTime({ hour12: next });
  };

  const stepMinute = (delta: number) => {
    const next = (parsedDep.minute + delta + 60) % 60;
    setMinuteText(pad2(next));
    commitTime({ minute: next });
  };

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
          <label htmlFor="departure-date-input">Departure (Origin Local Time)</label>
          {originTimezone && (
            <span className={styles.tzPill}>{shortTimeZoneName(originTimezone)}</span>
          )}
        </div>
        <div className={styles.departureGrid}>
          <input
            id="departure-date-input"
            type="date"
            aria-label="Departure date"
            className={`${styles.dateInput} tabular`}
            value={parsedDep.date}
            onChange={(e) => {
              if (e.target.value) {
                onDepartureChange(buildDepartureIso({ ...parsedDep, date: e.target.value }));
              }
            }}
            required
          />

          <div className={styles.timeBox} aria-label="Departure time">
            <input
              id="departure-hour-input"
              type="text"
              inputMode="numeric"
              aria-label="Departure hour (1 to 12)"
              placeholder="HH"
              maxLength={2}
              className={`${styles.timePartInput} mono`}
              value={hourText}
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => handleHourChange(e.target.value)}
              onBlur={(e) => handleHourBlur(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  stepHour(1);
                } else if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  stepHour(-1);
                }
              }}
            />
            <span className={styles.timeColon} aria-hidden="true">
              :
            </span>
            <input
              ref={minuteInputRef}
              id="departure-minute-input"
              type="text"
              inputMode="numeric"
              aria-label="Departure minute (00 to 59)"
              placeholder="MM"
              maxLength={2}
              className={`${styles.timePartInput} mono`}
              value={minuteText}
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => handleMinuteChange(e.target.value)}
              onBlur={(e) => handleMinuteBlur(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  stepMinute(1);
                } else if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  stepMinute(-1);
                }
              }}
            />

            <div className={styles.meridiemGroup} role="radiogroup" aria-label="AM or PM">
              {(['AM', 'PM'] as const).map((period) => (
                <button
                  key={period}
                  type="button"
                  role="radio"
                  aria-checked={parsedDep.meridiem === period}
                  className={`${styles.meridiemBtn} ${
                    parsedDep.meridiem === period ? styles.meridiemBtnActive : ''
                  }`}
                  onClick={() => commitTime({ meridiem: period })}
                >
                  {period}
                </button>
              ))}
            </div>
          </div>
        </div>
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
