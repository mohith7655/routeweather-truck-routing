import type { RiskLevelSlug } from '../types/routing';

export const RISK_ORDER: RiskLevelSlug[] = [
  'low',
  'moderate',
  'high',
  'severe',
  'no_travel',
];

export interface RiskMeta {
  slug: RiskLevelSlug;
  value: number;
  label: string;
  shortLabel: string;
  color: string;
  bg: string;
  text: string;
}

export const RISK_META: Record<RiskLevelSlug, RiskMeta> = {
  low: {
    slug: 'low',
    value: 0,
    label: 'Low',
    shortLabel: 'Low',
    color: '#10b981',
    bg: '#ecfdf5',
    text: '#047857',
  },
  moderate: {
    slug: 'moderate',
    value: 1,
    label: 'Moderate',
    shortLabel: 'Mod',
    color: '#eab308',
    bg: '#fefce8',
    text: '#a16207',
  },
  high: {
    slug: 'high',
    value: 2,
    label: 'High',
    shortLabel: 'High',
    color: '#f97316',
    bg: '#fff7ed',
    text: '#c2410c',
  },
  severe: {
    slug: 'severe',
    value: 3,
    label: 'Severe',
    shortLabel: 'Severe',
    color: '#dc2626',
    bg: '#fef2f2',
    text: '#b91c1c',
  },
  no_travel: {
    slug: 'no_travel',
    value: 4,
    label: 'No Travel',
    shortLabel: 'No Travel',
    color: '#7c3aed',
    bg: '#f5f3ff',
    text: '#6d28d9',
  },
};

export const UNKNOWN_RISK_COLOR = '#64748b';

export function riskColor(slug: RiskLevelSlug | null | undefined): string {
  return slug ? RISK_META[slug].color : UNKNOWN_RISK_COLOR;
}

export function classifyWindLevel(windMph: number): number {
  if (windMph >= 55) return 4;
  if (windMph >= 45) return 3;
  if (windMph >= 35) return 2;
  if (windMph >= 25) return 1;
  return 0;
}

export function classifyRainLevel(rainInHr: number): number {
  if (rainInHr > 1.0) return 4;
  if (rainInHr >= 0.5) return 3;
  if (rainInHr >= 0.25) return 2;
  if (rainInHr >= 0.1) return 1;
  return 0;
}

export function classifySnowLevel(snowInHr: number): number {
  if (snowInHr > 3.0) return 4;
  if (snowInHr >= 2.0) return 3;
  if (snowInHr >= 1.0) return 2;
  if (snowInHr >= 0.5) return 1;
  return 0;
}

export function classifyLoadWindLevel(windMph: number, loadLb: number): number {
  if (windMph >= 55) return 4;
  if (windMph >= 45 && loadLb > 30_000) return 4;
  if (windMph >= 35 && loadLb > 40_000) return 3;
  return 0;
}

export function classifyCombinedRisk(
  windMph: number,
  rainInHr: number,
  snowInHr: number,
  loadLb: number,
): RiskLevelSlug {
  const maxVal = Math.max(
    classifyWindLevel(windMph),
    classifyRainLevel(rainInHr),
    classifySnowLevel(snowInHr),
    classifyLoadWindLevel(windMph, loadLb),
  );
  return RISK_ORDER[maxVal];
}

/**
 * Continuous [0..4] risk score strictly faithful to every PDF threshold and load rule:
 *   [0.00, 1.00) -> Low
 *   [1.00, 2.00) -> Moderate
 *   [2.00, 3.00) -> High
 *   [3.00, 4.00) -> Severe
 *   4.00         -> No Travel
 *
 * Notice how heavy-load jumps happen RIGHT at the exact threshold (35 mph or 45 mph),
 * never prematurely bleeding into the next risk tier below the threshold:
 *   - >40,000 lb: 25–34.99 mph stays strictly in [1.0, 2.0) (Moderate), jumping to [3.0, 4.0) (Severe) at 35 mph.
 *   - 30,001–40,000 lb: 35–44.99 mph stays strictly in [2.0, 3.0) (High), jumping to 4.0 (No Travel) at 45 mph.
 */
function bandFraction(val: number, low: number, high: number): number {
  if (high <= low) return 0;
  return Math.max(0, Math.min(0.99, ((val - low) / (high - low)) * 0.99));
}

export function continuousRiskScore(
  windMph: number,
  rainInHr: number,
  snowInHr: number,
  loadLb: number,
): number {
  // 1. Wind + Load Weight rules (strict per-band mapping)
  let windScore: number;
  if (windMph >= 55) {
    windScore = 4.0;
  } else if (windMph >= 45) {
    windScore = loadLb > 30_000 ? 4.0 : 3.0 + bandFraction(windMph, 45, 55);
  } else if (windMph >= 35) {
    windScore =
      loadLb > 40_000
        ? 3.0 + bandFraction(windMph, 35, 45)
        : 2.0 + bandFraction(windMph, 35, 45);
  } else if (windMph >= 25) {
    windScore = 1.0 + bandFraction(windMph, 25, 35);
  } else {
    windScore = bandFraction(windMph, 0, 25);
  }

  // 2. Rain thresholds: <0.10 Low, [0.10,0.25) Mod, [0.25,0.50) High, [0.50,1.00] Severe, >1.00 No Travel
  let rainScore: number;
  if (rainInHr > 1.0) {
    rainScore = 4.0;
  } else if (rainInHr >= 0.5) {
    rainScore = 3.0 + bandFraction(rainInHr, 0.5, 1.0);
  } else if (rainInHr >= 0.25) {
    rainScore = 2.0 + bandFraction(rainInHr, 0.25, 0.5);
  } else if (rainInHr >= 0.1) {
    rainScore = 1.0 + bandFraction(rainInHr, 0.1, 0.25);
  } else {
    rainScore = bandFraction(rainInHr, 0, 0.1);
  }

  // 3. Snow thresholds: <0.5 Low, [0.5,1.0) Mod, [1.0,2.0) High, [2.0,3.0] Severe, >3.0 No Travel
  let snowScore: number;
  if (snowInHr > 3.0) {
    snowScore = 4.0;
  } else if (snowInHr >= 2.0) {
    snowScore = 3.0 + bandFraction(snowInHr, 2.0, 3.0);
  } else if (snowInHr >= 1.0) {
    snowScore = 2.0 + bandFraction(snowInHr, 1.0, 2.0);
  } else if (snowInHr >= 0.5) {
    snowScore = 1.0 + bandFraction(snowInHr, 0.5, 1.0);
  } else {
    snowScore = bandFraction(snowInHr, 0, 0.5);
  }

  return Math.max(windScore, rainScore, snowScore);
}

export interface LoadRuleSummary {
  tier: 'standard' | 'elevated' | 'heavy';
  title: string;
  detail: string;
}

export function describeLoadRuleTier(loadLb: number): LoadRuleSummary {
  if (loadLb > 40_000) {
    return {
      tier: 'heavy',
      title: 'Heavy Load Wind Rules Active',
      detail: '35–44 mph wind → Severe · 45+ mph wind → No Travel',
    };
  }
  if (loadLb > 30_000) {
    return {
      tier: 'elevated',
      title: 'Elevated Wind Cutoff Active',
      detail: '45–54 mph wind → No Travel · ≥55 mph → No Travel',
    };
  }
  return {
    tier: 'standard',
    title: 'Standard Wind Thresholds',
    detail: '≥55 mph wind → No Travel for any load weight',
  };
}

export function formatRuleLabel(rule: string): string {
  switch (rule) {
    case 'wind':
      return 'High Wind';
    case 'rain':
      return 'Heavy Rain';
    case 'snow':
      return 'Snowfall';
    case 'load_30k_no_travel':
      return 'Load >30k lb (45+ mph → No Travel)';
    case 'load_40k_severe':
      return 'Load >40k lb (35+ mph → Severe)';
    default:
      return rule;
  }
}
