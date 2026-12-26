"""
Weather & Load-Weight Risk Classification Engine.

Implements exact Spotter assignment thresholds without premature rounding:
- Shared numeric boundaries (e.g. 0.25 in/hr rain, 1.0 in/hr snow) resolve to
  the more conservative (higher) risk tier.
- Strict upper bounds in the spec (>1.00 in/hr rain, >3.0 in/hr snow, >=55 mph wind,
  >30,000 lb and >40,000 lb load rules) are followed verbatim.
"""

from __future__ import annotations

from .models import RiskAssessment, RiskLevel

HEAVY_WIND_NO_TRAVEL_LB = 30_000.0
HEAVY_WIND_SEVERE_LB = 40_000.0


def classify_wind(wind_mph: float) -> RiskLevel:
    """
    Wind thresholds (mph):
      < 25       -> Low
      25 to < 35 -> Moderate (25-34)
      35 to < 45 -> High     (35-44)
      45 to < 55 -> Severe   (45-54)
      >= 55      -> No Travel
    """
    if wind_mph >= 55.0:
        return RiskLevel.NO_TRAVEL
    if wind_mph >= 45.0:
        return RiskLevel.SEVERE
    if wind_mph >= 35.0:
        return RiskLevel.HIGH
    if wind_mph >= 25.0:
        return RiskLevel.MODERATE
    return RiskLevel.LOW


def classify_rain(rain_in_hr: float) -> RiskLevel:
    """
    Rain thresholds (in/hr):
      < 0.10         -> Low
      0.10 to < 0.25 -> Moderate
      0.25 to < 0.50 -> High
      0.50 to 1.00   -> Severe
      > 1.00         -> No Travel
    """
    if rain_in_hr > 1.00:
        return RiskLevel.NO_TRAVEL
    if rain_in_hr >= 0.50:
        return RiskLevel.SEVERE
    if rain_in_hr >= 0.25:
        return RiskLevel.HIGH
    if rain_in_hr >= 0.10:
        return RiskLevel.MODERATE
    return RiskLevel.LOW


def classify_snow(snow_in_hr: float) -> RiskLevel:
    """
    Snow thresholds (in/hr):
      < 0.5        -> Low
      0.5 to < 1.0 -> Moderate
      1.0 to < 2.0 -> High
      2.0 to 3.0   -> Severe
      > 3.0        -> No Travel
    """
    if snow_in_hr > 3.0:
        return RiskLevel.NO_TRAVEL
    if snow_in_hr >= 2.0:
        return RiskLevel.SEVERE
    if snow_in_hr >= 1.0:
        return RiskLevel.HIGH
    if snow_in_hr >= 0.5:
        return RiskLevel.MODERATE
    return RiskLevel.LOW


def classify_load_wind_rule(wind_mph: float, load_lb: float) -> RiskLevel:
    """
    Load weight wind-escalation rules:
      - >= 55 mph                      -> No Travel (for any load)
      - 45-54 mph (>=45) + >30,000 lb  -> No Travel
      - 35-44 mph (>=35) + >40,000 lb  -> Severe
    """
    if wind_mph >= 55.0:
        return RiskLevel.NO_TRAVEL
    if wind_mph >= 45.0 and load_lb > HEAVY_WIND_NO_TRAVEL_LB:
        return RiskLevel.NO_TRAVEL
    if wind_mph >= 35.0 and load_lb > HEAVY_WIND_SEVERE_LB:
        return RiskLevel.SEVERE
    return RiskLevel.LOW


def evaluate_checkpoint_risk(
    wind_mph: float,
    rain_in_hr: float,
    snow_in_hr: float,
    load_lb: float,
) -> RiskAssessment:
    """Compute overall checkpoint risk and identify which rules triggered the final tier."""
    w_risk = classify_wind(wind_mph)
    r_risk = classify_rain(rain_in_hr)
    s_risk = classify_snow(snow_in_hr)
    l_risk = classify_load_wind_rule(wind_mph, load_lb)

    base_weather_risk = max(w_risk, r_risk, s_risk)
    final_level = max(base_weather_risk, l_risk)
    load_escalated = l_risk > w_risk and l_risk == final_level and l_risk > base_weather_risk

    triggered: list[str] = []
    if final_level > RiskLevel.LOW:
        if w_risk == final_level:
            triggered.append("wind")
        if r_risk == final_level:
            triggered.append("rain")
        if s_risk == final_level:
            triggered.append("snow")
        if l_risk == final_level and l_risk > w_risk:
            if wind_mph >= 45.0 and load_lb > HEAVY_WIND_NO_TRAVEL_LB:
                triggered.append("load_30k_no_travel")
            elif wind_mph >= 35.0 and load_lb > HEAVY_WIND_SEVERE_LB:
                triggered.append("load_40k_severe")

    return RiskAssessment(
        level=final_level,
        wind_risk=w_risk,
        rain_risk=r_risk,
        snow_risk=s_risk,
        load_risk=l_risk,
        load_escalated=load_escalated,
        triggered_rules=tuple(triggered),
    )
