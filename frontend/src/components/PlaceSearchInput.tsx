import { useEffect, useRef, useState } from 'react';
import { Loader2, X } from 'lucide-react';
import { geocodePlaces } from '../services/api';
import type { PlaceSuggestion } from '../types/routing';
import styles from './PlaceSearchInput.module.css';

interface PlaceSearchInputProps {
  id: string;
  label: string;
  pinColor: string;
  placeholder: string;
  value: PlaceSuggestion | null;
  onChange: (place: PlaceSuggestion | null) => void;
}

export function PlaceSearchInput({
  id,
  label,
  pinColor,
  placeholder,
  value,
  onChange,
}: PlaceSearchInputProps) {
  const [text, setText] = useState(value?.label ?? '');
  const [suggestions, setSuggestions] = useState<PlaceSuggestion[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [activeIdx, setActiveIdx] = useState(-1);
  const [searchError, setSearchError] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  // Track when user is actively editing so clearing `value` via typing never wipes the typed keystroke
  const userTypingRef = useRef(false);

  // Keep input text synced when value changes externally (e.g., swap or demo preset)
  useEffect(() => {
    if (userTypingRef.current) {
      userTypingRef.current = false;
      return;
    }
    setText(value?.label ?? '');
  }, [value]);

  // Close dropdown on outside click
  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  // Debounced geocoding lookup
  useEffect(() => {
    if (!open) return;
    const trimmed = text.trim();
    if (trimmed.length < 2 || (value && trimmed === value.label)) {
      setSuggestions([]);
      setLoading(false);
      setSearchError(null);
      return;
    }

    const controller = new AbortController();
    setLoading(true);
    setSearchError(null);
    const timer = window.setTimeout(async () => {
      try {
        const res = await geocodePlaces(trimmed, controller.signal);
        setSuggestions(res);
        setActiveIdx(res.length > 0 ? 0 : -1);
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          setSearchError('Could not look up places right now.');
          setSuggestions([]);
        }
      } finally {
        setLoading(false);
      }
    }, 240);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [text, open, value]);

  const selectPlace = (place: PlaceSuggestion) => {
    onChange(place);
    setText(place.label);
    setOpen(false);
    setSuggestions([]);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!open || suggestions.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIdx((prev) => (prev + 1) % suggestions.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIdx((prev) => (prev <= 0 ? suggestions.length - 1 : prev - 1));
    } else if (e.key === 'Enter' && activeIdx >= 0) {
      e.preventDefault();
      selectPlace(suggestions[activeIdx]);
    } else if (e.key === 'Escape') {
      setOpen(false);
    }
  };

  return (
    <div className={styles.wrapper} ref={containerRef}>
      <div className={styles.labelRow}>
        <label htmlFor={id}>{label}</label>
        {value && (
          <span className={`${styles.coordsBadge} mono`}>
            {value.lat.toFixed(2)}°, {value.lon.toFixed(2)}°
          </span>
        )}
      </div>

      <div className={styles.inputShell}>
        <span className={styles.pinDot} style={{ background: pinColor }} />
        <input
          id={id}
          type="text"
          className={styles.input}
          value={text}
          placeholder={placeholder}
          autoComplete="off"
          onFocus={() => setOpen(true)}
          onKeyDown={handleKeyDown}
          onChange={(e) => {
            const next = e.target.value;
            setText(next);
            setOpen(true);
            if (value && next !== value.label) {
              userTypingRef.current = true;
              onChange(null);
            }
          }}
        />
        <span className={styles.rightIcon}>
          {loading ? (
            <Loader2 size={15} className="spin" />
          ) : text ? (
            <button
              type="button"
              className={styles.clearBtn}
              aria-label={`Clear ${label}`}
              onClick={() => {
                setText('');
                onChange(null);
                setSuggestions([]);
              }}
            >
              <X size={14} />
            </button>
          ) : null}
        </span>
      </div>

      {open && text.trim().length >= 2 && (!value || text.trim() !== value.label) && (
        <div className={styles.dropdown} role="listbox">
          {loading && suggestions.length === 0 ? (
            <div className={styles.statusRow}>Searching places…</div>
          ) : searchError ? (
            <div className={styles.statusRow}>{searchError}</div>
          ) : suggestions.length === 0 ? (
            <div className={styles.statusRow}>No matching places found</div>
          ) : (
            suggestions.map((item, idx) => (
              <button
                key={`${item.label}-${item.lat}-${item.lon}`}
                type="button"
                role="option"
                aria-selected={idx === activeIdx}
                className={`${styles.option} ${idx === activeIdx ? styles.optionActive : ''}`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  selectPlace(item);
                }}
              >
                <span className={styles.optionTitle}>{item.label}</span>
                {item.subtitle && <span className={styles.optionSub}>{item.subtitle}</span>}
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}
