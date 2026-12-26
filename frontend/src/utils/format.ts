import type { PlaceSuggestion } from '../types/routing';

export function formatDuration(totalMinutes: number): string {
  const mins = Math.max(0, Math.round(totalMinutes));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

export function formatMiles(miles: number): string {
  if (miles >= 1000) {
    return `${miles.toLocaleString('en-US', { maximumFractionDigits: 0 })} mi`;
  }
  return `${miles.toFixed(1).replace(/\.0$/, '')} mi`;
}

export function formatWeight(lb: number): string {
  return `${Math.round(lb).toLocaleString('en-US')} lb`;
}

export function formatLocalEta(isoString: string, timeZone: string): string {
  try {
    const dt = new Date(isoString);
    return new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'short',
      hour: 'numeric',
      minute: '2-digit',
      timeZoneName: 'short',
    }).format(dt);
  } catch {
    return isoString.replace('T', ' ').slice(0, 16);
  }
}

export function formatShortClock(isoString: string, timeZone: string): string {
  try {
    const dt = new Date(isoString);
    return new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour: 'numeric',
      minute: '2-digit',
      timeZoneName: 'short',
    }).format(dt);
  } catch {
    return isoString.slice(11, 16);
  }
}

export function formatForecastMoment(
  departureUtcIso: string,
  hourOffset: number,
  timeZone: string,
): { offsetLabel: string; clockLabel: string } {
  const whole = Math.floor(hourOffset);
  const mins = Math.round((hourOffset - whole) * 60);
  const offsetLabel =
    mins === 0 ? `+${whole}h` : `+${whole}h ${String(mins).padStart(2, '0')}m`;

  try {
    const ms = Date.parse(departureUtcIso) + hourOffset * 3_600_000;
    const dt = new Date(ms);
    const clockLabel = new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZoneName: 'short',
    }).format(dt);
    return { offsetLabel, clockLabel };
  } catch {
    return { offsetLabel, clockLabel: '' };
  }
}

export interface DepartureParts {
  date: string; // YYYY-MM-DD
  hour12: number; // 1..12
  minute: number; // 0..59
  meridiem: 'AM' | 'PM';
}

export function parseDepartureParts(isoLocal: string): DepartureParts {
  const [datePart = '', timePart = '08:00'] = isoLocal.split('T');
  const [hRaw = '8', mRaw = '0'] = timePart.split(':');
  const h24 = Math.max(0, Math.min(23, Number.parseInt(hRaw, 10) || 0));
  const minute = Math.max(0, Math.min(59, Number.parseInt(mRaw, 10) || 0));
  const meridiem: 'AM' | 'PM' = h24 >= 12 ? 'PM' : 'AM';
  const hour12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return { date: datePart, hour12, minute, meridiem };
}

export function buildDepartureIso(parts: DepartureParts): string {
  const clampedH12 = Math.max(1, Math.min(12, Math.round(parts.hour12)));
  const clampedMin = Math.max(0, Math.min(59, Math.round(parts.minute)));
  let h24 = clampedH12 % 12;
  if (parts.meridiem === 'PM') h24 += 12;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${parts.date}T${pad(h24)}:${pad(clampedMin)}`;
}

export function defaultDepartureInputValue(timeZone?: string): string {
  const now = new Date();
  now.setMinutes(Math.ceil(now.getMinutes() / 15) * 15, 0, 0);
  if (timeZone) {
    try {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).formatToParts(now);
      const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
      return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`;
    } catch {
      // fall back to local browser time
    }
  }
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(
    now.getHours(),
  )}:${pad(now.getMinutes())}`;
}

export function shortTimeZoneName(timeZone: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      timeZoneName: 'short',
    }).formatToParts(new Date());
    return parts.find((p) => p.type === 'timeZoneName')?.value ?? timeZone;
  } catch {
    return timeZone;
  }
}

export interface CorridorPreset {
  id: string;
  label: string;
  originTimeZone: string;
  origin: PlaceSuggestion;
  destination: PlaceSuggestion;
  loadLb: number;
  intervalMiles: 10 | 25 | 50;
}

export const DEMO_CORRIDORS: CorridorPreset[] = [
  {
    id: 'den-chi',
    label: 'Denver → Chicago',
    originTimeZone: 'America/Denver',
    origin: {
      label: 'Denver, CO',
      subtitle: 'Colorado, United States',
      lat: 39.7392,
      lon: -104.9903,
      timezone: 'America/Denver',
    },
    destination: {
      label: 'Chicago, IL',
      subtitle: 'Illinois, United States',
      lat: 41.8781,
      lon: -87.6298,
      timezone: 'America/Chicago',
    },
    loadLb: 42000,
    intervalMiles: 25,
  },
  {
    id: 'sac-rno',
    label: 'Sacramento → Reno',
    originTimeZone: 'America/Los_Angeles',
    origin: {
      label: 'Sacramento, CA',
      subtitle: 'California, United States',
      lat: 38.5816,
      lon: -121.4944,
      timezone: 'America/Los_Angeles',
    },
    destination: {
      label: 'Reno, NV',
      subtitle: 'Nevada, United States',
      lat: 39.5296,
      lon: -119.8138,
      timezone: 'America/Los_Angeles',
    },
    loadLb: 44000,
    intervalMiles: 10,
  },
  {
    id: 'sea-slc',
    label: 'Seattle → Salt Lake',
    originTimeZone: 'America/Los_Angeles',
    origin: {
      label: 'Seattle, WA',
      subtitle: 'Washington, United States',
      lat: 47.6062,
      lon: -122.3321,
      timezone: 'America/Los_Angeles',
    },
    destination: {
      label: 'Salt Lake City, UT',
      subtitle: 'Utah, United States',
      lat: 40.7608,
      lon: -111.891,
      timezone: 'America/Denver',
    },
    loadLb: 36000,
    intervalMiles: 25,
  },
  {
    id: 'dal-atl',
    label: 'Dallas → Atlanta',
    originTimeZone: 'America/Chicago',
    origin: {
      label: 'Dallas, TX',
      subtitle: 'Texas, United States',
      lat: 32.7767,
      lon: -96.797,
      timezone: 'America/Chicago',
    },
    destination: {
      label: 'Atlanta, GA',
      subtitle: 'Georgia, United States',
      lat: 33.749,
      lon: -84.388,
      timezone: 'America/New_York',
    },
    loadLb: 28000,
    intervalMiles: 50,
  },
];
