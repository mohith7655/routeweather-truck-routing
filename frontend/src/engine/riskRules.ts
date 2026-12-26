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
 * Continuous [0..4] risk score mirroring exact PDF thresholds + load weight rules,
 * used by the 60 FPS heatmap canvas so gradients transition smoothly across fronts
 * while hitting exact color stops right at every assignment threshold.
 */
function piecewiseScore(val: number, breaks: [number, number, number, number]): number {
  const [b1, b2, b3, b4] = breaks;
  if (val <= 0) return 0;
  if (val < b1) return val / b1; // 0..1 (Low -> Moderate edge)
  if (val < b2) return 1 + (val - b1) / (b2 - b1); // 1..2 (Moderate -> High edge)
  if (val < b3) return 2 + (val - b2) / (b3 - b2); // 2..3 (High -> Severe edge)
  if (val < b4) return 3 + (val - b3) / (b4 - b3); // 3..4 (Severe -> No Travel edge)
  return 4;
}

export function continuousRiskScore(
  windMph: number,
  rainInHr: number,
  snowInHr: number,
  loadLb: number,
): number {
  // Base continuous wind score aligned to [25, 35, 45, 55]
  let windScore = piecewiseScore(windMph, [25, 35, 45, 55]);
  // Apply load-weight wind escalations smoothly while guaranteeing exact cutoff behavior
  if (loadLb > 40_000) {
    // 35 mph -> Severe (3.0), 45 mph -> No Travel (4.0)
    if (windMph >= 45) {
      windScore = 4.0;
    } else if (windMph >= 35) {
      windScore = 3.0 + (windMph - 35) / 10;
    } else if (windMph >= 25) {
      windScore = 1.0 + ((windMph - 25) / 10) * 2.0;
    }
  } else if (loadLb > 30_000) {
    // 45 mph -> No Travel (4.0)
    if (windMph >= 45) {
      windScore = 4.0;
    } else if (windMph >= 35) {
      windScore = 2.0 + ((windMph - 35) / 10) * 2.0;
    }
  }

  const rainScore = piecewiseScore(rainInHr, [0.1, 0.25, 0.5, 1.0]);
  const snowScore = piecewiseScore(snowInHr, [0.5, 1.0, 2.0, 3.0]);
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
