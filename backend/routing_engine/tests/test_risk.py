"""Exhaustive boundary tests for Wind, Rain, Snow, and Load-Weight risk rules."""

import pytest

from routing_engine.domain.models import RiskLevel
from routing_engine.domain.risk import (
    classify_load_wind_rule,
    classify_rain,
    classify_snow,
    classify_wind,
    evaluate_checkpoint_risk,
)


@pytest.mark.parametrize(
    ("wind_mph", "expected"),
    [
        (0.0, RiskLevel.LOW),
        (24.99, RiskLevel.LOW),
        (25.0, RiskLevel.MODERATE),
        (34.0, RiskLevel.MODERATE),
        (34.99, RiskLevel.MODERATE),
        (35.0, RiskLevel.HIGH),
        (44.0, RiskLevel.HIGH),
        (44.99, RiskLevel.HIGH),
        (45.0, RiskLevel.SEVERE),
        (54.0, RiskLevel.SEVERE),
        (54.99, RiskLevel.SEVERE),
        (55.0, RiskLevel.NO_TRAVEL),
        (78.5, RiskLevel.NO_TRAVEL),
    ],
)
def test_wind_thresholds(wind_mph, expected):
    assert classify_wind(wind_mph) is expected


@pytest.mark.parametrize(
    ("rain_in_hr", "expected"),
    [
        (0.0, RiskLevel.LOW),
        (0.099, RiskLevel.LOW),
        (0.10, RiskLevel.MODERATE),
        (0.249, RiskLevel.MODERATE),
        (0.25, RiskLevel.HIGH),
        (0.499, RiskLevel.HIGH),
        (0.50, RiskLevel.SEVERE),
        (1.00, RiskLevel.SEVERE),
        (1.001, RiskLevel.NO_TRAVEL),
        (2.50, RiskLevel.NO_TRAVEL),
    ],
)
def test_rain_thresholds(rain_in_hr, expected):
    assert classify_rain(rain_in_hr) is expected


@pytest.mark.parametrize(
    ("snow_in_hr", "expected"),
    [
        (0.0, RiskLevel.LOW),
        (0.499, RiskLevel.LOW),
        (0.5, RiskLevel.MODERATE),
        (0.999, RiskLevel.MODERATE),
        (1.0, RiskLevel.HIGH),
        (1.999, RiskLevel.HIGH),
        (2.0, RiskLevel.SEVERE),
        (3.0, RiskLevel.SEVERE),
        (3.001, RiskLevel.NO_TRAVEL),
        (5.5, RiskLevel.NO_TRAVEL),
    ],
)
def test_snow_thresholds(snow_in_hr, expected):
    assert classify_snow(snow_in_hr) is expected


@pytest.mark.parametrize(
    ("wind_mph", "load_lb", "expected"),
    [
        # >= 55 mph -> No Travel for ANY load (even empty trailer / 0 lb)
        (55.0, 0.0, RiskLevel.NO_TRAVEL),
        (60.0, 10_000.0, RiskLevel.NO_TRAVEL),
        # 45-54 mph + > 30,000 lb -> No Travel
        (45.0, 30_000.0, RiskLevel.LOW),
        (45.0, 30_001.0, RiskLevel.NO_TRAVEL),
        (54.9, 35_000.0, RiskLevel.NO_TRAVEL),
        (54.9, 50_000.0, RiskLevel.NO_TRAVEL),
        # 35-44 mph + > 40,000 lb -> Severe
        (35.0, 40_000.0, RiskLevel.LOW),
        (35.0, 40_001.0, RiskLevel.SEVERE),
        (44.9, 45_000.0, RiskLevel.SEVERE),
        # Below 35 mph -> no load rule escalation even at max load
        (34.9, 80_000.0, RiskLevel.LOW),
    ],
)
def test_load_wind_rules(wind_mph, load_lb, expected):
    assert classify_load_wind_rule(wind_mph, load_lb) is expected


def test_combined_risk_load_escalation_attribution():
    # 38 mph wind is High normally, but >40,000 lb escalates it to Severe
    light = evaluate_checkpoint_risk(wind_mph=38.0, rain_in_hr=0.0, snow_in_hr=0.0, load_lb=40_000.0)
    heavy = evaluate_checkpoint_risk(wind_mph=38.0, rain_in_hr=0.0, snow_in_hr=0.0, load_lb=42_000.0)
    assert light.level is RiskLevel.HIGH
    assert light.load_escalated is False
    assert heavy.level is RiskLevel.SEVERE
    assert heavy.load_escalated is True
    assert "load_40k_severe" in heavy.triggered_rules

    # 48 mph wind with 32,000 lb escalates Severe -> No Travel
    mid_heavy = evaluate_checkpoint_risk(wind_mph=48.0, rain_in_hr=0.0, snow_in_hr=0.0, load_lb=32_000.0)
    assert mid_heavy.level is RiskLevel.NO_TRAVEL
    assert mid_heavy.load_escalated is True
    assert "load_30k_no_travel" in mid_heavy.triggered_rules


def test_load_rule_never_downgrades_severe_rain_or_snow():
    # Light load (5,000 lb) still gets No Travel from extreme rain (> 1.00 in/hr)
    extreme_rain = evaluate_checkpoint_risk(wind_mph=10.0, rain_in_hr=1.25, snow_in_hr=0.0, load_lb=5_000.0)
    assert extreme_rain.level is RiskLevel.NO_TRAVEL
    assert extreme_rain.triggered_rules == ("rain",)
    assert extreme_rain.load_escalated is False

    # Heavy load + 38 mph wind (load -> Severe), but 3.5 in/hr snow -> No Travel still wins
    blizzard = evaluate_checkpoint_risk(wind_mph=38.0, rain_in_hr=0.0, snow_in_hr=3.5, load_lb=45_000.0)
    assert blizzard.level is RiskLevel.NO_TRAVEL
    assert blizzard.triggered_rules == ("snow",)
    assert blizzard.load_escalated is False
