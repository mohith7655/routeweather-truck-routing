import type {
  CorridorGridCell,
  HeatmapMatrixResponse,
  PlaceSuggestion,
  TripAnalysisResponse,
  TripRequestPayload,
} from '../types/routing';

const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/$/, '');

export class ApiError extends Error {
  status: number;
  code?: string;
  retryAfter?: number;

  constructor(message: string, status: number, code?: string, retryAfter?: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

async function parseErrorResponse(res: Response): Promise<ApiError> {
  let message = `Request failed (${res.status})`;
  let code: string | undefined;
  let retryAfter: number | undefined;

  try {
    const body = await res.json();
    if (typeof body?.error === 'string') {
      message = body.error;
      code = body.code;
      retryAfter = body.retry_after;
    } else if (body && typeof body === 'object') {
      // Flatten DRF serializer field errors nicely
      const firstKey = Object.keys(body)[0];
      const val = body[firstKey];
      if (Array.isArray(val) && val.length > 0) {
        message = String(val[0]);
      } else if (typeof val === 'string') {
        message = val;
      }
    }
  } catch {
    // keep default HTTP status message
  }

  return new ApiError(message, res.status, code, retryAfter);
}

export async function geocodePlaces(
  query: string,
  signal?: AbortSignal,
): Promise<PlaceSuggestion[]> {
  const trimmed = query.trim();
  if (trimmed.length < 2) return [];

  const res = await fetch(
    `${API_BASE}/api/geocode/?q=${encodeURIComponent(trimmed)}`,
    { signal },
  );
  if (!res.ok) {
    throw await parseErrorResponse(res);
  }
  const data = (await res.json()) as { results: PlaceSuggestion[] };
  return data.results ?? [];
}

export async function analyzeTrip(
  payload: TripRequestPayload,
  signal?: AbortSignal,
): Promise<TripAnalysisResponse> {
  const res = await fetch(`${API_BASE}/api/trips/analyze/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  if (!res.ok) {
    throw await parseErrorResponse(res);
  }
  return (await res.json()) as TripAnalysisResponse;
}

export async function fetchCorridorHeatmap(
  cells: CorridorGridCell[],
  departureUtc: string,
  hours = 48,
  signal?: AbortSignal,
): Promise<HeatmapMatrixResponse> {
  const res = await fetch(`${API_BASE}/api/trips/heatmap/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      cells: cells.map((c) => ({ lat: c.lat, lon: c.lon })),
      departure_utc: departureUtc,
      hours,
    }),
    signal,
  });
  if (!res.ok) {
    throw await parseErrorResponse(res);
  }
  return (await res.json()) as HeatmapMatrixResponse;
}
