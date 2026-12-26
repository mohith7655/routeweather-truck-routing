import type { RiskLevelSlug, RouteSummary } from '../types/routing';

export interface TruckPositionState {
  routeId: string;
  routeName: string;
  rank: number;
  lon: number;
  lat: number;
  mile: number;
  progress: number; // 0..1
  status: 'en_route' | 'arrived';
  activeRisk: RiskLevelSlug | null;
}

/**
 * Interpolate a truck's live geographic position along a route at `hoursAfterDeparture`
 * so scrubbing or playing the 0-48h forecast slider reveals where each truck actually
 * is when weather systems cross the corridor.
 */
export function interpolateTruckPosition(
  route: RouteSummary,
  departureUtcIso: string,
  hoursAfterDeparture: number,
): TruckPositionState | null {
  const cps = route.checkpoints;
  if (!cps.length) return null;

  const depMs = Date.parse(departureUtcIso);
  const targetMs = depMs + hoursAfterDeparture * 3_600_000;

  const first = cps[0];
  const last = cps[cps.length - 1];
  const lastMs = Date.parse(last.eta_utc);

  if (targetMs <= depMs || cps.length === 1) {
    return {
      routeId: route.id,
      routeName: route.name,
      rank: route.rank,
      lon: first.lon,
      lat: first.lat,
      mile: 0,
      progress: 0,
      status: cps.length === 1 ? 'arrived' : 'en_route',
      activeRisk: first.risk?.level ?? null,
    };
  }

  if (targetMs >= lastMs) {
    return {
      routeId: route.id,
      routeName: route.name,
      rank: route.rank,
      lon: last.lon,
      lat: last.lat,
      mile: route.total_miles,
      progress: 1,
      status: 'arrived',
      activeRisk: last.risk?.level ?? null,
    };
  }

  // Binary search enclosing checkpoint interval [lo, lo + 1]
  let lo = 0;
  let hi = cps.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (Date.parse(cps[mid].eta_utc) <= targetMs) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const a = cps[lo];
  const b = cps[lo + 1];
  const tA = Date.parse(a.eta_utc);
  const tB = Date.parse(b.eta_utc);
  const frac = tB > tA ? Math.max(0, Math.min(1, (targetMs - tA) / (tB - tA))) : 0;

  const mile = a.mile + (b.mile - a.mile) * frac;
  const active = frac < 0.5 ? a : b;

  // Walk the fine-grained GeoJSON polyline between checkpoint a and b when available
  const segA = a.segment_coords;
  const segB = b.segment_coords;
  const lon = a.lon + (b.lon - a.lon) * frac;
  const lat = a.lat + (b.lat - a.lat) * frac;

  // Prefer an exact point along the checkpoint's road polyline so the truck hugs curves cleanly
  const poly = frac < 0.5 ? segA : segB;
  if (poly && poly.length >= 2) {
    const localFrac = frac < 0.5 ? 0.5 + frac : frac - 0.5;
    const clamped = Math.max(0, Math.min(1, localFrac));
    const idxFloat = clamped * (poly.length - 1);
    const i0 = Math.floor(idxFloat);
    const i1 = Math.min(poly.length - 1, i0 + 1);
    const f = idxFloat - i0;
    return {
      routeId: route.id,
      routeName: route.name,
      rank: route.rank,
      lon: poly[i0][0] + (poly[i1][0] - poly[i0][0]) * f,
      lat: poly[i0][1] + (poly[i1][1] - poly[i0][1]) * f,
      mile: Math.round(mile * 10) / 10,
      progress: route.total_miles > 0 ? Math.min(1, mile / route.total_miles) : 0,
      status: 'en_route',
      activeRisk: active.risk?.level ?? null,
    };
  }

  return {
    routeId: route.id,
    routeName: route.name,
    rank: route.rank,
    lon,
    lat,
    mile: Math.round(mile * 10) / 10,
    progress: route.total_miles > 0 ? Math.min(1, mile / route.total_miles) : 0,
    status: 'en_route',
    activeRisk: active.risk?.level ?? null,
  };
}
