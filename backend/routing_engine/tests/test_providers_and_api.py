"""Mocked provider tests (routing, weather, geocoding) and DRF API integration tests."""

from datetime import UTC, datetime, timedelta
from unittest.mock import patch

import pytest
from django.core.cache import cache
from rest_framework.test import APIClient

from routing_engine.domain.geometry import build_cumulative_profile
from routing_engine.domain.models import Coordinate, RouteOption
from routing_engine.providers.errors import ProviderError, RateLimitError
from routing_engine.providers.geocoding import search_places
from routing_engine.providers.routing import fetch_distinct_routes
from routing_engine.providers.weather import _parse_hourly_series, sample_weather_at


@pytest.fixture(autouse=True)
def clear_django_cache():
    cache.clear()
    yield
    cache.clear()


def _fake_route(coords, summary="I-80 E", duration=14400.0):
    cum_m, cum_s = build_cumulative_profile(coords, raw_total_seconds=duration, cap_truck_speed_mph=65.0)
    return RouteOption("osrm", summary, coords, cum_m, cum_s)


def test_weather_series_cm_snow_conversion_and_subhour_sampling():
    payload = {
        "hourly_units": {"rain": "inch", "showers": "inch", "snowfall": "cm"},
        "hourly": {
            "time": ["2026-12-26T12:00", "2026-12-26T13:00", "2026-12-26T14:00"],
            "wind_speed_10m": [20.0, 40.0, 30.0],
            "wind_gusts_10m": [25.0, 48.0, 35.0],
            "rain": [0.0, 0.20, 0.0],
            "showers": [0.0, 0.15, 0.0],
            "snowfall": [0.0, 2.54, 0.0],  # 2.54 cm == 1.00 inch
            "temperature_2m": [30.0, 34.0, 32.0],
            "weather_code": [3, 73, 3],
        },
    }
    series = _parse_hourly_series(payload)
    # 12:30 UTC -> halfway between 12:00 (20 mph) and 13:00 (40 mph) = 30.0 mph;
    # enclosing precip bucket for 12:00-13:00 is timestamp 13:00 (index 1)
    obs = sample_weather_at(series, datetime(2026, 12, 26, 12, 30, tzinfo=UTC))
    assert obs is not None
    assert obs.wind_mph == pytest.approx(30.0)
    assert obs.gust_mph == pytest.approx(48.0)
    assert obs.rain_in_hr == pytest.approx(0.35)   # 0.20 rain + 0.15 showers
    assert obs.snow_in_hr == pytest.approx(1.0)    # 2.54 cm converted to inches
    assert obs.temp_f == pytest.approx(32.0)

    # Past end of forecast returns None
    assert sample_weather_at(series, datetime(2026, 12, 26, 15, 0, tzinfo=UTC)) is None


def test_fetch_distinct_routes_synthesizes_via_corridors_when_needed():
    r_direct = _fake_route([(39.74, -104.99), (40.5, -100.0), (41.26, -95.93)], "I-80 E", 28000.0)
    r_north = _fake_route([(39.74, -104.99), (42.3, -100.0), (41.26, -95.93)], "US-20 E", 31000.0)
    r_south = _fake_route([(39.74, -104.99), (38.3, -100.0), (41.26, -95.93)], "I-70 E", 32000.0)

    def fake_dispatch(provider, waypoints, load_lb, *, alternatives, domestic_us=False, exclude_locations=None, is_extra_probe=False):
        if len(waypoints) == 2 and not exclude_locations:
            return [r_direct]
        if exclude_locations:
            return [r_north] if len(exclude_locations) <= 3 else [r_south]
        via = waypoints[1]
        return [r_north if via.lat > 40.5 else r_south]

    with patch("routing_engine.providers.routing._dispatch_query", side_effect=fake_dispatch):
        routes, meta = fetch_distinct_routes(
            Coordinate(39.74, -104.99),
            Coordinate(41.26, -95.93),
            load_lb=40_000.0,
        )
    assert len(routes) == 3
    assert {r.summary for r in routes} == {"I-80 E", "US-20 E", "I-70 E"}
    assert meta.id == "valhalla"
    assert meta.truck_profile is True


def test_ocean_snapped_intercontinental_route_rejected():
    from routing_engine.providers.errors import NoRouteFoundError

    # Simulate an upstream router snapping Dallas -> London onto Lisbon -> London
    bogus_europe = _fake_route([(38.7223, -9.1393), (48.8566, 2.3522), (51.5072, -0.1276)], "A1", 72000.0)
    with patch("routing_engine.providers.routing._dispatch_query", return_value=[bogus_europe]):
        with pytest.raises(NoRouteFoundError):
            fetch_distinct_routes(
                Coordinate(32.7767, -96.7970),  # Dallas, TX
                Coordinate(51.5072, -0.1276),   # London, UK
                load_lb=30_000.0,
            )


def test_domestic_us_route_preferred_over_canada_shortcut():
    # Detroit -> Buffalo: Canada shortcut passes London, ON; US route hugs I-90 south of Lake Erie
    r_canada = _fake_route([(42.3314, -83.0458), (42.9849, -81.2453), (42.8864, -78.8784)], "ON-401", 15000.0)
    r_us = _fake_route(
        [
            (42.3314, -83.0458),
            (42.2000, -83.2500),  # Southgate / Taylor, MI (I-75)
            (41.6528, -83.5379),  # Toledo, OH
            (41.4993, -81.6944),  # Cleveland, OH
            (42.1292, -80.0851),  # Erie, PA
            (42.5500, -79.1000),  # Fredonia / Dunkirk, NY (I-90)
            (42.8864, -78.8784),  # Buffalo, NY
        ],
        "I-90 E",
        20000.0,
    )

    def fake_dispatch(provider, waypoints, load_lb, *, alternatives, domestic_us=False, exclude_locations=None, is_extra_probe=False):
        if len(waypoints) == 2 and not exclude_locations:
            return [r_canada, r_us]
        return []

    with patch("routing_engine.providers.routing._dispatch_query", side_effect=fake_dispatch):
        routes, _ = fetch_distinct_routes(
            Coordinate(42.3314, -83.0458),
            Coordinate(42.8864, -78.8784),
            load_lb=40_000.0,
        )
    assert len(routes) == 1
    assert routes[0].summary == "I-90 E"
    assert routes[0].crosses_border is False


def test_geocoding_falls_back_to_open_meteo_and_includes_timezone():
    om_resp = {
        "results": [
            {
                "name": "Denver",
                "latitude": 39.7392,
                "longitude": -104.9903,
                "country_code": "US",
                "country": "United States",
                "admin1": "Colorado",
                "timezone": "America/Denver",
            }
        ]
    }
    with (
        patch("routing_engine.providers.geocoding._search_photon", side_effect=ProviderError("down")),
        patch("routing_engine.providers.geocoding.request_json", return_value=om_resp) as mock_req,
    ):
        first = search_places("Denver")
        second = search_places("denver")
    assert len(first) == 1
    assert first[0]["label"] == "Denver, CO"
    assert first[0]["timezone"] == "America/Denver"
    assert second == first
    assert mock_req.call_count == 1  # served from cache on second call


def test_api_health_and_validation_errors():
    client = APIClient()
    health = client.get("/api/health/")
    assert health.status_code == 200
    assert health.json()["status"] == "ok"

    # Reject identical origin & destination
    future = (datetime.now(UTC) + timedelta(hours=4)).strftime("%Y-%m-%dT%H:%M")
    bad = client.post(
        "/api/trips/analyze/",
        data={
            "origin": {"lat": 39.74, "lon": -104.99},
            "destination": {"lat": 39.74, "lon": -104.99},
            "departure": future,
            "load_lb": 42000,
            "interval_miles": 25,
        },
        format="json",
    )
    assert bad.status_code == 400

    # Reject unsupported interval
    bad_interval = client.post(
        "/api/trips/analyze/",
        data={
            "origin": {"lat": 39.74, "lon": -104.99},
            "destination": {"lat": 41.26, "lon": -95.93},
            "departure": future,
            "load_lb": 42000,
            "interval_miles": 15,
        },
        format="json",
    )
    assert bad_interval.status_code == 400


def test_api_analyze_and_heatmap_end_to_end():
    client = APIClient()
    future_dep = (datetime.now(UTC) + timedelta(hours=3)).replace(minute=0, second=0, microsecond=0)

    r1 = _fake_route([(39.74, -104.99), (40.50, -102.50), (41.26, -95.93)], "I-76 E · I-80 E", 29000.0)
    r2 = _fake_route([(39.74, -104.99), (38.80, -101.00), (41.26, -95.93)], "I-70 E · US-75 N", 31000.0)
    r3 = _fake_route([(39.74, -104.99), (42.10, -101.50), (41.26, -95.93)], "US-20 E", 33000.0)

    start_iso = future_dep.replace(hour=0).strftime("%Y-%m-%dT%H:%M")
    hours_count = 72
    times = [(future_dep.replace(hour=0) + timedelta(hours=h)).strftime("%Y-%m-%dT%H:%M") for h in range(hours_count)]

    def fake_weather(coords, start_utc, end_utc):
        out = {}
        for lat, lon in coords:
            # Make northern corridor windy (40 mph -> Severe for 45,000 lb!)
            wind = 40.0 if lat > 41.4 else (18.0 if lat < 39.5 else 28.0)
            out[(lat, lon)] = {
                "start_utc": datetime.fromisoformat(start_iso).replace(tzinfo=UTC),
                "wind_mph": [wind] * hours_count,
                "gust_mph": [wind + 8.0] * hours_count,
                "rain_in_hr": [0.0] * hours_count,
                "snow_in_hr": [0.0] * hours_count,
                "temp_f": [38.0] * hours_count,
                "weather_code": [2] * hours_count,
            }
        return out

    with (
        patch("routing_engine.services.trip_service.fetch_distinct_routes", return_value=([r1, r2, r3], type("M", (), {"id": "osrm", "label": "OSRM", "truck_profile": False, "attribution": "OSRM"})())),
        patch("routing_engine.providers.weather.fetch_hourly_forecasts", side_effect=fake_weather),
        patch("routing_engine.services.heatmap_service.fetch_hourly_forecasts", side_effect=fake_weather),
    ):
        resp = client.post(
            "/api/trips/analyze/",
            data={
                "origin": {"lat": 39.74, "lon": -104.99},
                "destination": {"lat": 41.26, "lon": -95.93},
                "departure": future_dep.isoformat(),
                "load_lb": 45000,
                "interval_miles": 50,
            },
            format="json",
        )
        assert resp.status_code == 200
        body = resp.json()
        assert len(body["routes"]) == 3
        # Route with lowest risk (south, 18 mph Low wind) should win over windy north (Severe via load rule)
        assert body["routes"][0]["recommended"] is True
        assert body["routes"][0]["summary"] == "I-70 E · US-75 N"
        assert body["routes"][-1]["summary"] == "US-20 E"
        assert body["routes"][-1]["miles_by_risk"]["severe"] > 0

        # Now request the 48-hour corridor heatmap using the returned corridor_grid
        cells = [{"lat": c["lat"], "lon": c["lon"]} for c in body["corridor_grid"]["cells"]]
        hm_resp = client.post(
            "/api/trips/heatmap/",
            data={"cells": cells, "departure_utc": body["departure_utc"], "hours": 48},
            format="json",
        )
        assert hm_resp.status_code == 200
        hm = hm_resp.json()
        assert len(hm["wind_mph"]) == len(cells)
        assert len(hm["wind_mph"][0]) == 49


def test_rate_limit_exception_maps_to_429():
    client = APIClient()
    with patch("routing_engine.api.views.search_places", side_effect=RateLimitError("Open-Meteo", retry_after=45)):
        resp = client.get("/api/geocode/?q=Denver")
    assert resp.status_code == 429
    assert resp["Retry-After"] == "45"
    assert resp.json()["code"] == "rate_limited"


def test_naive_departure_interpreted_in_origin_timezone():
    """Naive departure timestamps from HTML datetime-local must use origin's local IANA timezone."""
    from zoneinfo import ZoneInfo

    from routing_engine.api.serializers import TripAnalyzeSerializer

    # Pick a guaranteed future local wall-clock time in America/Los_Angeles
    la_tz = ZoneInfo("America/Los_Angeles")
    future_la = (datetime.now(la_tz) + timedelta(hours=3)).replace(second=0, microsecond=0)
    naive_str = future_la.strftime("%Y-%m-%dT%H:%M")

    ser = TripAnalyzeSerializer(
        data={
            "origin": {"lat": 38.5816, "lon": -121.4944},       # Sacramento, CA
            "destination": {"lat": 39.5296, "lon": -119.8138},  # Reno, NV
            "departure": naive_str,
            "load_lb": 44000,
            "interval_miles": 10,
        }
    )
    assert ser.is_valid(), ser.errors
    assert ser.validated_data["origin_timezone"] == "America/Los_Angeles"
    assert ser.validated_data["departure_utc"] == future_la.astimezone(UTC)
