"""Trip orchestration service: routing -> checkpoints -> ETA weather -> risk -> ranking."""

from __future__ import annotations

from datetime import datetime

from ..domain.checkpoints import sample_checkpoints
from ..domain.geometry import build_corridor_grid, haversine_miles, interpolate_at_mile, sample_route_points
from ..domain.models import Checkpoint, Coordinate, RiskLevel, RouteOption
from ..domain.ranking import format_display_miles, rank_routes, score_route
from ..domain.risk import evaluate_checkpoint_risk
from ..providers.routing import TARGET_ROUTE_COUNT, fetch_distinct_routes
from ..providers.weather import forecast_horizon_end_date, populate_checkpoint_weather


def _pick_label_anchors(routes: list[RouteOption]) -> list[list[float]]:
    """
    Choose a clean [lon, lat] label anchor on each route that maximizes separation
    from both the other routes and already-placed route badges so pills never collide.
    """
    if not routes:
        return []
    if len(routes) == 1:
        lat, lon, _ = interpolate_at_mile(routes[0], routes[0].total_miles * 0.5)
        return [[round(lon, 5), round(lat, 5)]]

    sampled_others = [sample_route_points(r, 40) for r in routes]
    placed: list[tuple[float, float]] = []
    anchors: list[list[float]] = []

    for idx, route in enumerate(routes):
        best_pt = interpolate_at_mile(route, route.total_miles * 0.5)[:2]
        best_score = -1.0
        for frac in (0.22, 0.30, 0.38, 0.46, 0.54, 0.62, 0.70, 0.78):
            lat, lon, _ = interpolate_at_mile(route, route.total_miles * frac)
            min_route_dist = float("inf")
            for other_idx, other_pts in enumerate(sampled_others):
                if other_idx == idx:
                    continue
                for olat, olon in other_pts:
                    d = haversine_miles(lat, lon, olat, olon)
                    if d < min_route_dist:
                        min_route_dist = d
            min_anchor_dist = (
                min(haversine_miles(lat, lon, alat, alon) for alat, alon in placed)
                if placed
                else min_route_dist
            )
            # Balance clearance from other polylines and from already-placed badges
            score = min(min_route_dist, min_anchor_dist * 0.65)
            if score > best_score:
                best_score = score
                best_pt = (lat, lon)
        placed.append(best_pt)
        anchors.append([round(best_pt[1], 5), round(best_pt[0], 5)])
    return anchors


def _serialize_checkpoint(cp: Checkpoint) -> dict:
    weather_data = None
    if cp.weather is not None:
        weather_data = {
            "wind_mph": cp.weather.wind_mph,
            "gust_mph": cp.weather.gust_mph,
            "rain_in_hr": cp.weather.rain_in_hr,
            "snow_in_hr": cp.weather.snow_in_hr,
            "temp_f": cp.weather.temp_f,
            "weather_code": cp.weather.weather_code,
        }

    assessment_data = None
    if cp.assessment is not None:
        assessment_data = {
            "level": cp.assessment.level.slug,
            "level_value": int(cp.assessment.level),
            "label": cp.assessment.level.label,
            "wind_risk": cp.assessment.wind_risk.slug,
            "rain_risk": cp.assessment.rain_risk.slug,
            "snow_risk": cp.assessment.snow_risk.slug,
            "load_risk": cp.assessment.load_risk.slug,
            "load_escalated": cp.assessment.load_escalated,
            "triggered_rules": list(cp.assessment.triggered_rules),
        }

    return {
        "index": cp.index,
        "mile": round(cp.mile, 1),
        "segment_miles": round(cp.segment_miles, 2),
        "lat": round(cp.lat, 5),
        "lon": round(cp.lon, 5),
        "eta_utc": cp.eta_utc.isoformat(timespec="minutes"),
        "eta_local": cp.eta_local.isoformat(timespec="minutes"),
        "timezone": cp.timezone,
        "weather": weather_data,
        "risk": assessment_data,
        "segment_coords": cp.segment_coords,
    }


def analyze_trip(
    *,
    origin: Coordinate,
    destination: Coordinate,
    departure_utc: datetime,
    origin_timezone: str,
    load_lb: float,
    interval_miles: int,
) -> dict:
    """Run the full end-to-end trip analysis pipeline and return structured API JSON."""
    routes, provider_meta = fetch_distinct_routes(origin, destination, load_lb)
    route_checkpoints = [
        sample_checkpoints(route, interval_miles, departure_utc) for route in routes
    ]

    all_checkpoints = [cp for cps in route_checkpoints for cp in cps]
    populate_checkpoint_weather(all_checkpoints)

    for cp in all_checkpoints:
        if cp.weather is not None:
            cp.assessment = evaluate_checkpoint_risk(
                wind_mph=cp.weather.wind_mph,
                rain_in_hr=cp.weather.rain_in_hr,
                snow_in_hr=cp.weather.snow_in_hr,
                load_lb=load_lb,
            )

    scores = [
        score_route(cps, route.total_seconds)
        for route, cps in zip(routes, route_checkpoints, strict=True)
    ]
    ranking = rank_routes(scores)
    anchors = _pick_label_anchors(routes)

    advisories: list[dict[str, str]] = []
    if ranking.incomplete_forecast:
        horizon = forecast_horizon_end_date()
        advisories.append(
            {
                "severity": "warning",
                "code": "incomplete_forecast",
                "message": (
                    "Part of this trip extends beyond the 16-day weather forecast horizon "
                    f"(ends {horizon:%b %d, %Y}). No route is recommended."
                ),
            }
        )
    elif ranking.all_routes_blocked:
        advisories.append(
            {
                "severity": "danger",
                "code": "do_not_travel",
                "message": (
                    "Do Not Travel Advisory: Every available route crosses No Travel weather "
                    "conditions for this load weight. Delay departure or adjust staging."
                ),
            }
        )
    if any(r.crosses_border for r in routes):
        advisories.append(
            {
                "severity": "warning",
                "code": "border_crossing",
                "message": (
                    "One or more routes cross an international border (e.g., Canada/Mexico). "
                    "Commercial customs documentation and cross-border permits are required."
                ),
            }
        )
    if not provider_meta.truck_profile:
        advisories.append(
            {
                "severity": "info",
                "code": "non_truck_profile",
                "message": (
                    "Long-haul fallback: using OSRM highway routing with a 65 mph truck speed cap "
                    "(native bridge height/weight truck restrictions apply up to 900 mi via Valhalla, "
                    "or coast-to-coast when a TomTom/ORS API key is configured)."
                ),
            }
        )
    if len(routes) < TARGET_ROUTE_COUNT:
        route_noun = "truck route" if provider_meta.truck_profile else "highway route"
        noun = (
            f"only 1 distinct {route_noun}"
            if len(routes) == 1
            else f"only {len(routes)} distinct {route_noun}s"
        )
        advisories.append(
            {
                "severity": "info",
                "code": "fewer_routes",
                "message": (
                    f"Found {noun} for this corridor; other candidates overlapped >86% "
                    "or required excessive detours."
                ),
            }
        )

    serialized_routes: list[dict] = []
    for display_rank, orig_idx in enumerate(ranking.ordered_indices, start=1):
        route = routes[orig_idx]
        cps = route_checkpoints[orig_idx]
        score = scores[orig_idx]
        known_levels = [cp.assessment.level for cp in cps if cp.assessment is not None]
        max_level = max(known_levels) if known_levels else None
        dest_cp = cps[-1]

        serialized_routes.append(
            {
                "id": f"route-{display_rank}",
                "rank": display_rank,
                "name": f"Route {display_rank}",
                "summary": route.summary,
                "crosses_border": route.crosses_border,
                "truck_profile": route.truck_profile,
                "recommended": orig_idx == ranking.recommended_index,
                "least_risky": orig_idx == ranking.least_risky_index,
                "reason": ranking.reasons_by_index.get(orig_idx, ""),
                "total_miles": round(route.total_miles, 1),
                "total_minutes": score.total_minutes,
                "total_seconds": round(route.total_seconds),
                "arrival_eta_local": dest_cp.eta_local.isoformat(timespec="minutes"),
                "arrival_eta_utc": dest_cp.eta_utc.isoformat(timespec="minutes"),
                "arrival_timezone": dest_cp.timezone,
                "average_risk": round(score.average_risk, 2) if score.average_risk is not None else None,
                "max_risk": max_level.slug if max_level is not None else None,
                "miles_by_risk": {
                    level.slug: format_display_miles(score.miles_by_risk[level])
                    for level in RiskLevel
                },
                "missing_forecast_miles": format_display_miles(score.missing_forecast_miles),
                "label_anchor": anchors[orig_idx],
                "checkpoints": [_serialize_checkpoint(cp) for cp in cps],
            }
        )

    return {
        "departure_utc": departure_utc.isoformat(timespec="minutes"),
        "origin_timezone": origin_timezone,
        "load_lb": load_lb,
        "interval_miles": interval_miles,
        "provider": {
            "id": provider_meta.id,
            "label": provider_meta.label,
            "truck_profile": provider_meta.truck_profile,
            "attribution": provider_meta.attribution,
        },
        "advisories": advisories,
        "routes": serialized_routes,
        "corridor_grid": build_corridor_grid(routes),
    }
