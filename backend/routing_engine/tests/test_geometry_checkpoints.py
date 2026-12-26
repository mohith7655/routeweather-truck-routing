"""Tests for geodesic geometry, checkpoint Voronoi miles, timezones/DST, and corridor grid."""

from datetime import UTC, datetime

import pytest

from routing_engine.domain.checkpoints import local_departure_to_utc, sample_checkpoints
from routing_engine.domain.geometry import (
    CORRIDOR_GRID_MAX_POINTS,
    build_corridor_grid,
    build_cumulative_profile,
    has_backtracking_loop,
    haversine_miles,
    perpendicular_via_candidates,
    route_overlap_ratio,
)
from routing_engine.domain.models import Coordinate, RouteOption


def _straight_route(lat1, lon1, lat2, lon2, steps=100, speed_mph=60.0) -> RouteOption:
    coords = [
        (lat1 + (lat2 - lat1) * i / steps, lon1 + (lon2 - lon1) * i / steps)
        for i in range(steps + 1)
    ]
    total_mi = haversine_miles(lat1, lon1, lat2, lon2)
    raw_secs = (total_mi / speed_mph) * 3600.0
    cum_mi, cum_sec = build_cumulative_profile(coords, raw_total_seconds=raw_secs, cap_truck_speed_mph=65.0)
    return RouteOption(
        provider="osrm",
        summary="I-80 E",
        coordinates=coords,
        cumulative_miles=cum_mi,
        cumulative_seconds=cum_sec,
    )


def test_haversine_known_distance():
    # NYC (40.7128, -74.0060) to LA (34.0522, -118.2437) is ~2,446 miles
    miles = haversine_miles(40.7128, -74.0060, 34.0522, -118.2437)
    assert 2435.0 <= miles <= 2460.0


def test_truck_speed_cap_limits_excessive_car_speeds():
    # Simulate an 85 mph car estimate over ~130 miles -> truck cap at 65 mph should extend duration
    route = _straight_route(39.7392, -104.9903, 41.1400, -104.8202, steps=40, speed_mph=85.0)
    avg_speed_mph = route.total_miles / (route.total_seconds / 3600.0)
    assert avg_speed_mph == pytest.approx(65.0, abs=0.2)


@pytest.mark.parametrize("interval", [10, 25, 50])
def test_checkpoint_intervals_and_voronoi_conservation(interval):
    # Denver to Omaha (~485 mi straight line)
    route = _straight_route(39.7392, -104.9903, 41.2565, -95.9345, steps=120, speed_mph=60.0)
    dep = datetime(2026, 12, 26, 15, 0, tzinfo=UTC)
    cps = sample_checkpoints(route, interval, dep)

    assert cps[0].mile == 0.0
    assert cps[-1].mile == pytest.approx(route.total_miles, abs=1e-6)
    # Interior checkpoints align exactly to multiples of interval
    for i, cp in enumerate(cps[:-1]):
        assert cp.mile == pytest.approx(i * interval)

    # Sum of Voronoi segment miles equals exact total route distance
    total_owned = sum(cp.segment_miles for cp in cps)
    assert total_owned == pytest.approx(route.total_miles, abs=1e-6)

    # Every checkpoint has a valid non-empty GeoJSON segment
    for cp in cps:
        assert len(cp.segment_coords) >= 1


def test_cross_timezone_and_dst_eta_accuracy():
    # Denver (America/Denver) -> Chicago (America/Chicago) crossing Spring Forward DST on 2026-03-08
    # Depart 2026-03-08 00:30 local Mountain Time (UTC-7 = 07:30 UTC)
    dep_utc, origin_tz = local_departure_to_utc(39.7392, -104.9903, datetime(2026, 3, 8, 0, 30))
    assert origin_tz == "America/Denver"
    assert dep_utc == datetime(2026, 3, 8, 7, 30, tzinfo=UTC)

    route = _straight_route(39.7392, -104.9903, 41.8781, -87.6298, steps=120, speed_mph=60.0)
    cps = sample_checkpoints(route, 50, dep_utc)

    assert cps[0].timezone == "America/Denver"
    assert cps[-1].timezone == "America/Chicago"
    # Elapsed UTC time must match route duration accurately across both timezone & DST jumps
    actual_elapsed = (cps[-1].eta_utc - cps[0].eta_utc).total_seconds()
    assert actual_elapsed == pytest.approx(route.total_seconds, abs=1.0)
    # After 2026-03-08 08:00 UTC, Chicago is on CDT (UTC-5)
    assert cps[-1].eta_local.utcoffset().total_seconds() == -5 * 3600


def test_route_overlap_and_loop_detection():
    r1 = _straight_route(39.7392, -104.9903, 41.8781, -87.6298, steps=80)
    r2_same = _straight_route(39.7400, -104.9900, 41.8780, -87.6300, steps=80)
    # Different corridor bowed south through Kansas/Missouri
    coords_south = [
        (39.7392, -104.9903),
        (38.5000, -98.0000),
        (39.0997, -94.5786),
        (41.8781, -87.6298),
    ]
    cum_m, cum_s = build_cumulative_profile(coords_south, raw_total_seconds=60_000.0)
    r3_distinct = RouteOption("osrm", "I-70 E", coords_south, cum_m, cum_s)

    assert route_overlap_ratio(r1, r2_same) > 0.95
    assert route_overlap_ratio(r1, r3_distinct) < 0.35

    # Deliberate backtracking spur: go east 100 mi, double back 95 mi, go east 100 mi
    loop_coords = [(40.0, -100.0), (40.0, -98.0), (40.0, -99.9), (40.0, -97.0)]
    lm, ls = build_cumulative_profile(loop_coords, raw_total_seconds=20_000.0)
    loop_route = RouteOption("osrm", "Spur", loop_coords, lm, ls)
    assert has_backtracking_loop(loop_route) is True
    assert has_backtracking_loop(r1) is False


def test_corridor_grid_respects_point_budget_and_via_candidates():
    r1 = _straight_route(34.0522, -118.2437, 40.7128, -74.0060, steps=150)  # Coast-to-coast
    grid = build_corridor_grid([r1])
    assert 0 < len(grid["cells"]) <= CORRIDOR_GRID_MAX_POINTS
    assert grid["rows"] >= 3 and grid["cols"] >= 3

    vias = perpendicular_via_candidates(Coordinate(39.7392, -104.9903), Coordinate(41.8781, -87.6298))
    assert len(vias) == 6
    # First two candidates should be on opposite sides of the midpoint latitude
    mid_lat = (39.7392 + 41.8781) / 2.0
    assert (vias[0].lat - mid_lat) * (vias[1].lat - mid_lat) < 0
