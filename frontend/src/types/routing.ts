export type RiskLevelSlug = 'low' | 'moderate' | 'high' | 'severe' | 'no_travel';

export type IntervalMiles = 10 | 25 | 50;

export type HeatmapLayerMode = 'risk' | 'wind' | 'rain' | 'snow';

export interface PlaceSuggestion {
  label: string;
  subtitle: string;
  lat: number;
  lon: number;
  timezone?: string;
}

export interface WeatherSnapshot {
  wind_mph: number;
  gust_mph: number;
  rain_in_hr: number;
  snow_in_hr: number;
  temp_f: number | null;
  weather_code: number | null;
}

export interface CheckpointRisk {
  level: RiskLevelSlug;
  level_value: number;
  label: string;
  wind_risk: RiskLevelSlug;
  rain_risk: RiskLevelSlug;
  snow_risk: RiskLevelSlug;
  load_risk: RiskLevelSlug;
  load_escalated: boolean;
  triggered_rules: string[];
}

export interface CheckpointData {
  index: number;
  mile: number;
  segment_miles: number;
  lat: number;
  lon: number;
  eta_utc: string;
  eta_local: string;
  timezone: string;
  weather: WeatherSnapshot | null;
  risk: CheckpointRisk | null;
  segment_coords: [number, number][]; // [lon, lat]
}

export interface RouteMilesByRisk {
  low: number;
  moderate: number;
  high: number;
  severe: number;
  no_travel: number;
}

export interface RouteSummary {
  id: string;
  rank: number;
  name: string;
  summary: string;
  crosses_border?: boolean;
  truck_profile?: boolean;
  recommended: boolean;
  least_risky: boolean;
  reason: string;
  total_miles: number;
  total_minutes: number;
  total_seconds: number;
  arrival_eta_local: string;
  arrival_eta_utc: string;
  arrival_timezone: string;
  average_risk: number | null;
  max_risk: RiskLevelSlug | null;
  miles_by_risk: RouteMilesByRisk;
  missing_forecast_miles: number;
  label_anchor: [number, number]; // [lon, lat]
  checkpoints: CheckpointData[];
}

export interface AdvisoryNotice {
  severity: 'info' | 'warning' | 'danger';
  code: string;
  message: string;
}

export interface CorridorGridCell {
  row: number;
  col: number;
  lat: number;
  lon: number;
}

export interface CorridorGridSpec {
  spacing_deg: number;
  lat_min: number;
  lat_max: number;
  lon_min: number;
  lon_max: number;
  rows: number;
  cols: number;
  cells: CorridorGridCell[];
}

export interface TripAnalysisResponse {
  departure_utc: string;
  origin_timezone: string;
  load_lb: number;
  interval_miles: IntervalMiles;
  provider: {
    id: string;
    label: string;
    truck_profile: boolean;
    attribution: string;
  };
  advisories: AdvisoryNotice[];
  routes: RouteSummary[];
  corridor_grid: CorridorGridSpec;
}

export interface HeatmapMatrixResponse {
  departure_utc: string;
  hours: number;
  wind_mph: (number | null)[][];
  rain_in_hr: (number | null)[][];
  snow_in_hr: (number | null)[][];
}

export interface TripRequestPayload {
  origin: { lat: number; lon: number };
  destination: { lat: number; lon: number };
  departure: string;
  load_lb: number;
  interval_miles: IntervalMiles;
}
