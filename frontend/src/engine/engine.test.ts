import { describe, expect, it } from 'vitest';
import { buildDepartureIso, parseDepartureParts } from '../utils/format';
import { sampleRamp } from './heatmapRenderer';
import {
  classifyCombinedRisk,
  classifyLoadWindLevel,
  classifyRainLevel,
  classifySnowLevel,
  classifyWindLevel,
  continuousRiskScore,
  describeLoadRuleTier,
} from './riskRules';
import { interpolateTruckPosition } from './truckProgress';
import type { RouteSummary } from '../types/routing';

describe('Risk & Load Classification Rules', () => {
  it('classifies wind boundaries accurately', () => {
    expect(classifyWindLevel(24.9)).toBe(0);
    expect(classifyWindLevel(25.0)).toBe(1);
    expect(classifyWindLevel(34.9)).toBe(1);
    expect(classifyWindLevel(35.0)).toBe(2);
    expect(classifyWindLevel(44.9)).toBe(2);
    expect(classifyWindLevel(45.0)).toBe(3);
    expect(classifyWindLevel(54.9)).toBe(3);
    expect(classifyWindLevel(55.0)).toBe(4);
  });

  it('classifies rain and snow boundaries accurately', () => {
    expect(classifyRainLevel(0.09)).toBe(0);
    expect(classifyRainLevel(0.1)).toBe(1);
    expect(classifyRainLevel(0.25)).toBe(2);
    expect(classifyRainLevel(0.5)).toBe(3);
    expect(classifyRainLevel(1.0)).toBe(3);
    expect(classifyRainLevel(1.01)).toBe(4);

    expect(classifySnowLevel(0.49)).toBe(0);
    expect(classifySnowLevel(0.5)).toBe(1);
    expect(classifySnowLevel(1.0)).toBe(2);
    expect(classifySnowLevel(2.0)).toBe(3);
    expect(classifySnowLevel(3.0)).toBe(3);
    expect(classifySnowLevel(3.01)).toBe(4);
  });

  it('enforces exact cargo load-weight wind rules', () => {
    expect(classifyLoadWindLevel(55, 0)).toBe(4);
    expect(classifyLoadWindLevel(45, 30_000)).toBe(0);
    expect(classifyLoadWindLevel(45, 30_001)).toBe(4);
    expect(classifyLoadWindLevel(35, 40_000)).toBe(0);
    expect(classifyLoadWindLevel(35, 40_001)).toBe(3);

    expect(classifyCombinedRisk(38, 0, 0, 40_000)).toBe('high');
    expect(classifyCombinedRisk(38, 0, 0, 42_000)).toBe('severe');
    expect(classifyCombinedRisk(48, 0, 0, 32_000)).toBe('no_travel');
    expect(classifyCombinedRisk(10, 1.2, 0, 5_000)).toBe('no_travel');
  });

  it('computes continuous heatmap risk scores strictly matching PDF load thresholds', () => {
    expect(continuousRiskScore(0, 0, 0, 20_000)).toBe(0);
    expect(continuousRiskScore(35, 0, 0, 25_000)).toBeCloseTo(2.0, 3);
    expect(continuousRiskScore(35, 0, 0, 45_000)).toBeCloseTo(3.0, 3);
    expect(continuousRiskScore(45, 0, 0, 35_000)).toBeCloseTo(4.0, 3);
    expect(continuousRiskScore(10, 1.5, 0, 0)).toBe(4.0);

    // Regression: >40,000 lb with 30-34.9 mph wind MUST stay strictly Moderate (< 2.0), never High
    expect(continuousRiskScore(30, 0, 0, 45_000)).toBeGreaterThanOrEqual(1.0);
    expect(continuousRiskScore(30, 0, 0, 45_000)).toBeLessThan(2.0);
    expect(continuousRiskScore(34.9, 0, 0, 45_000)).toBeLessThan(2.0);
    expect(continuousRiskScore(35.0, 0, 0, 45_000)).toBeGreaterThanOrEqual(3.0);
    expect(continuousRiskScore(44.9, 0, 0, 45_000)).toBeLessThan(4.0);
    expect(continuousRiskScore(45.0, 0, 0, 45_000)).toBe(4.0);

    // Regression: 30,001-40,000 lb with 40-44.9 mph wind MUST stay strictly High (< 3.0), never Severe
    expect(continuousRiskScore(40, 0, 0, 35_000)).toBeGreaterThanOrEqual(2.0);
    expect(continuousRiskScore(40, 0, 0, 35_000)).toBeLessThan(3.0);
    expect(continuousRiskScore(44.9, 0, 0, 35_000)).toBeLessThan(3.0);
    expect(continuousRiskScore(45.0, 0, 0, 35_000)).toBe(4.0);
  });

  it('describes active load tiers clearly', () => {
    expect(describeLoadRuleTier(30_000).tier).toBe('standard');
    expect(describeLoadRuleTier(30_001).tier).toBe('elevated');
    expect(describeLoadRuleTier(40_000).tier).toBe('elevated');
    expect(describeLoadRuleTier(40_001).tier).toBe('heavy');
  });
});

describe('Heatmap Color Ramp & Truck Progress Interpolation', () => {
  it('interpolates RGBA color stops smoothly', () => {
    const stops = [
      { t: 0, r: 0, g: 100, b: 200, a: 50 },
      { t: 10, r: 100, g: 200, b: 0, a: 250 },
    ];
    expect(sampleRamp(-5, stops)).toEqual([0, 100, 200, 50]);
    expect(sampleRamp(5, stops)).toEqual([50, 150, 100, 150]);
    expect(sampleRamp(20, stops)).toEqual([100, 200, 0, 250]);
  });

  it('interpolates truck position along checkpoints across time', () => {
    const mockRoute: RouteSummary = {
      id: 'route-1',
      rank: 1,
      name: 'Route 1',
      summary: 'I-80 E',
      recommended: true,
      least_risky: false,
      reason: 'Recommended',
      total_miles: 120,
      total_minutes: 120,
      total_seconds: 7200,
      arrival_eta_local: '2026-12-26T14:00:00Z',
      arrival_eta_utc: '2026-12-26T14:00:00Z',
      arrival_timezone: 'UTC',
      average_risk: 0.5,
      max_risk: 'moderate',
      miles_by_risk: { low: 60, moderate: 60, high: 0, severe: 0, no_travel: 0 },
      missing_forecast_miles: 0,
      label_anchor: [-100, 40],
      checkpoints: [
        {
          index: 0,
          mile: 0,
          segment_miles: 60,
          lat: 40,
          lon: -102,
          eta_utc: '2026-12-26T12:00:00Z',
          eta_local: '2026-12-26T12:00:00Z',
          timezone: 'UTC',
          weather: null,
          risk: {
            level: 'low',
            level_value: 0,
            label: 'Low',
            wind_risk: 'low',
            rain_risk: 'low',
            snow_risk: 'low',
            load_risk: 'low',
            load_escalated: false,
            triggered_rules: [],
          },
          segment_coords: [
            [-102, 40],
            [-101, 40],
          ],
        },
        {
          index: 1,
          mile: 120,
          segment_miles: 60,
          lat: 40,
          lon: -100,
          eta_utc: '2026-12-26T14:00:00Z',
          eta_local: '2026-12-26T14:00:00Z',
          timezone: 'UTC',
          weather: null,
          risk: {
            level: 'moderate',
            level_value: 1,
            label: 'Moderate',
            wind_risk: 'moderate',
            rain_risk: 'low',
            snow_risk: 'low',
            load_risk: 'low',
            load_escalated: false,
            triggered_rules: ['wind'],
          },
          segment_coords: [
            [-101, 40],
            [-100, 40],
          ],
        },
      ],
    };

    const start = interpolateTruckPosition(mockRoute, '2026-12-26T12:00:00Z', 0);
    expect(start?.mile).toBe(0);
    expect(start?.status).toBe('en_route');

    const mid = interpolateTruckPosition(mockRoute, '2026-12-26T12:00:00Z', 1.0);
    expect(mid?.mile).toBeCloseTo(60, 1);
    expect(mid?.lon).toBeCloseTo(-101, 1);
    expect(mid?.progress).toBeCloseTo(0.5, 2);

    const end = interpolateTruckPosition(mockRoute, '2026-12-26T12:00:00Z', 5.0);
    expect(end?.mile).toBe(120);
    expect(end?.status).toBe('arrived');
    expect(end?.activeRisk).toBe('moderate');
  });

  it('parses and formats 12-hour AM/PM departure inputs accurately', () => {
    expect(parseDepartureParts('2026-12-26T00:00')).toEqual({
      date: '2026-12-26',
      hour12: 12,
      minute: 0,
      meridiem: 'AM',
    });
    expect(parseDepartureParts('2026-12-26T12:30')).toEqual({
      date: '2026-12-26',
      hour12: 12,
      minute: 30,
      meridiem: 'PM',
    });
    expect(parseDepartureParts('2026-12-25T21:15')).toEqual({
      date: '2026-12-25',
      hour12: 9,
      minute: 15,
      meridiem: 'PM',
    });
    expect(
      buildDepartureIso({ date: '2026-12-26', hour12: 12, minute: 0, meridiem: 'AM' }),
    ).toBe('2026-12-26T00:00');
    expect(
      buildDepartureIso({ date: '2026-12-26', hour12: 12, minute: 30, meridiem: 'PM' }),
    ).toBe('2026-12-26T12:30');
    expect(
      buildDepartureIso({ date: '2026-12-25', hour12: 9, minute: 15, meridiem: 'PM' }),
    ).toBe('2026-12-25T21:15');
  });
});
