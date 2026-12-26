"""Tests for route scoring, lexicographic recommendation hierarchy, and advisories."""

from datetime import UTC, datetime

import pytest

from routing_engine.domain.models import Checkpoint, RiskAssessment, RiskLevel, RouteScore
from routing_engine.domain.ranking import rank_routes, score_route


def _make_checkpoint(idx: int, segment_miles: float, level: RiskLevel | None) -> Checkpoint:
    now = datetime(2026, 12, 26, 12, 0, tzinfo=UTC)
    assessment = (
        RiskAssessment(
            level=level,
            wind_risk=level,
            rain_risk=RiskLevel.LOW,
            snow_risk=RiskLevel.LOW,
            load_risk=RiskLevel.LOW,
            load_escalated=False,
        )
        if level is not None
        else None
    )
    return Checkpoint(
        index=idx,
        mile=idx * 25.0,
        segment_miles=segment_miles,
        lat=40.0,
        lon=-100.0,
        eta_utc=now,
        eta_local=now,
        timezone="UTC",
        assessment=assessment,
    )


def _score(
    *,
    low=0.0,
    mod=0.0,
    high=0.0,
    severe=0.0,
    no_travel=0.0,
    missing=0.0,
    seconds=3600.0,
) -> RouteScore:
    miles_by_risk = {
        RiskLevel.LOW: low,
        RiskLevel.MODERATE: mod,
        RiskLevel.HIGH: high,
        RiskLevel.SEVERE: severe,
        RiskLevel.NO_TRAVEL: no_travel,
    }
    known = sum(miles_by_risk.values())
    avg = (
        sum(int(lvl) * m for lvl, m in miles_by_risk.items()) / known if known > 0 else None
    )
    return RouteScore(
        miles_by_risk=miles_by_risk,
        missing_forecast_miles=missing,
        average_risk=avg,
        total_miles=known + missing,
        total_seconds=seconds,
    )


def test_score_route_distance_weighted_average():
    cps = [
        _make_checkpoint(0, 10.0, RiskLevel.LOW),       # 10 * 0 = 0
        _make_checkpoint(1, 30.0, RiskLevel.HIGH),      # 30 * 2 = 60
        _make_checkpoint(2, 10.0, RiskLevel.SEVERE),    # 10 * 3 = 30
    ]
    score = score_route(cps, total_seconds=5400.0)
    assert score.total_miles == pytest.approx(50.0)
    assert score.low_miles == pytest.approx(10.0)
    assert score.high_miles == pytest.approx(30.0)
    assert score.severe_miles == pytest.approx(10.0)
    # Weighted mean = (0 + 60 + 30) / 50 = 1.8
    assert score.average_risk == pytest.approx(1.8)
    assert score.total_minutes == 90


def test_ranking_priority_order():
    # 1) No Travel beats Severe (drivable route always beats No Travel route)
    res = rank_routes([
        _score(low=90, no_travel=10, seconds=3600),
        _score(low=50, severe=50, seconds=7200),
    ])
    assert res.ordered_indices == [1, 0]
    assert res.recommended_index == 1
    assert "No Travel" in res.reasons_by_index[1]

    # 2) Fewest Severe miles beats fewer High miles & shorter time
    res = rank_routes([
        _score(low=80, severe=20, seconds=3000),
        _score(low=40, high=60, severe=0, seconds=5000),
    ])
    assert res.ordered_indices == [1, 0]
    assert res.recommended_index == 1
    assert "Severe miles" in res.reasons_by_index[1]

    # 3) Equal Severe -> Fewest High miles wins
    res = rank_routes([
        _score(low=70, high=30, severe=10, seconds=3000),
        _score(low=20, mod=60, high=10, severe=10, seconds=4500),
    ])
    assert res.ordered_indices == [1, 0]
    assert "High miles" in res.reasons_by_index[1]

    # 4a) Equal Severe & High, fewer Moderate miles -> explain avoiding Moderate miles
    res = rank_routes([
        _score(low=50, mod=50, seconds=3000),   # avg = 0.50, 50m
        _score(low=80, mod=20, seconds=4200),   # avg = 0.20, 70m (+20m longer)
    ])
    assert res.ordered_indices == [1, 0]
    assert "average risk" in res.reasons_by_index[1]
    assert "20m longer" in res.reasons_by_index[1]
    assert "avoids Moderate risk miles" in res.reasons_by_index[1]
    assert "20 mi vs 50 mi" in res.reasons_by_index[1]

    # 4b) Equal Severe, High & Moderate, longer Low stretch dilutes average -> explain extra Low-risk miles
    res_dilute = rank_routes([
        _score(low=50, mod=50, seconds=3000),   # avg = 0.50, 50m
        _score(low=100, mod=50, seconds=4200),  # avg = 0.33, 70m (+20m longer)
    ])
    assert res_dilute.ordered_indices == [1, 0]
    assert "extra Low-risk miles" in res_dilute.reasons_by_index[1]

    # 5) Equal risk across the board -> Shortest travel time wins
    res = rank_routes([
        _score(low=100, seconds=7200),
        _score(low=100, seconds=5400),
    ])
    assert res.ordered_indices == [1, 0]
    assert "travel time" in res.reasons_by_index[1]


def test_all_routes_no_travel_triggers_advisory():
    res = rank_routes([
        _score(low=80, no_travel=25, seconds=3600),
        _score(low=90, no_travel=10, seconds=4000),
    ])
    assert res.all_routes_blocked is True
    assert res.recommended_index is None
    assert res.least_risky_index == 1
    assert res.ordered_indices == [1, 0]
    assert "Do Not Travel" in res.reasons_by_index[1]


def test_incomplete_forecast_withholds_recommendation():
    res = rank_routes([
        _score(low=100, missing=0, seconds=3600),
        _score(low=80, missing=25, seconds=3400),
    ])
    assert res.incomplete_forecast is True
    assert res.recommended_index is None
    assert res.least_risky_index is None
    assert "25 mi" in res.reasons_by_index[1]
