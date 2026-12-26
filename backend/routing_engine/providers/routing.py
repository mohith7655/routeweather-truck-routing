"""
Multi-provider Truck Routing Service.

Guarantees up to 3 genuinely distinct routes:
  1. Queries the active routing API (OSRM zero-key default, OpenRouteService HGV,
     or TomTom Commercial Truck) for native route alternatives.
  2. Deduplicates overlapping highway corridors (>= 78% overlap) and rejects
     backtracking spurs or extreme detours (> 2.25x fastest duration).
  3. If fewer than 3 distinct routes exist, synthesizes lateral perpendicular
     via-waypoints to uncover alternate highway corridors.
"""

from __future__ import annotations

from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass

from django.conf import settings

from ..domain.geometry import (
    DEFAULT_TRUCK_MAX_SPEED_MPH,
    build_cumulative_profile,
    has_backtracking_loop,
    haversine_miles,
    perpendicular_via_candidates,
    route_overlap_ratio,
)
from ..domain.models import Coordinate, RouteOption
from .errors import NoRouteFoundError, ProviderError
from .http import request_json

TARGET_ROUTE_COUNT = 3
OVERLAP_DUPLICATE_THRESHOLD = 0.78
MAX_DURATION_RATIO = 2.25
TARE_TRUCK_WEIGHT_LB = 35_000.0
LB_TO_KG = 0.45359237

OSRM_BASE_URL = "https://router.project-osrm.org/route/v1/driving"
ORS_HGV_URL = "https://api.openrouteservice.org/v2/directions/driving-hgv/geojson"
TOMTOM_BASE_URL = "https://api.tomtom.com/routing/1/calculateRoute"


@dataclass(frozen=True)
class ProviderMetadata:
    id: str
    label: str
    truck_profile: bool
    attribution: str


def active_provider_metadata() -> ProviderMetadata:
    choice = getattr(settings, "ROUTING_PROVIDER", "auto")
    tomtom_key = getattr(settings, "TOMTOM_API_KEY", "")
    ors_key = getattr(settings, "ORS_API_KEY", "")

    if choice == "tomtom" or (choice == "auto" and tomtom_key):
        if tomtom_key:
            return ProviderMetadata(
                id="tomtom",
                label="TomTom Commercial Truck Routing",
                truck_profile=True,
                attribution="Routing by TomTom",
            )
    if choice == "ors" or (choice == "auto" and ors_key):
        if ors_key:
            return ProviderMetadata(
                id="ors",
                label="OpenRouteService HGV Truck Routing",
                truck_profile=True,
                attribution="Routing by OpenRouteService (OSM)",
            )
    return ProviderMetadata(
        id="osrm",
        label="OSRM Highway Routing (65 mph truck speed cap)",
        truck_profile=False,
        attribution="Routing by OSRM / OpenStreetMap",
    )


def _extract_osrm_summary(route_json: dict) -> str:
    """Summarize the major highway corridors (e.g., 'I-80 E · I-76 E') by distance."""
    road_distances: dict[str, float] = defaultdict(float)
    for leg in route_json.get("legs") or []:
        for step in leg.get("steps") or []:
            dist = float(step.get("distance") or 0.0)
            ref = (step.get("ref") or "").split(";")[0].strip()
            name = (step.get("name") or "").strip()
            label = ref or name
            if label and dist > 0:
                road_distances[label] += dist

    if not road_distances:
        leg_summaries = [
            (leg.get("summary") or "").strip()
            for leg in (route_json.get("legs") or [])
            if leg.get("summary")
        ]
        return " · ".join(dict.fromkeys(leg_summaries)) or "Highway Corridor"

    top = sorted(road_distances.items(), key=lambda kv: kv[1], reverse=True)
    primary_names = [name for name, _ in top[:3]]
    return " · ".join(primary_names)


def _parse_osrm_route(route_json: dict) -> RouteOption | None:
    geom = route_json.get("geometry") or {}
    raw_coords = geom.get("coordinates") or []
    if len(raw_coords) < 2:
        return None

    coords = [(float(lat), float(lon)) for lon, lat in raw_coords]
    # Flatten per-segment annotation durations when available across legs
    seg_durations: list[float] = []
    for leg in route_json.get("legs") or []:
        ann = (leg.get("annotation") or {}).get("duration")
        if isinstance(ann, list):
            seg_durations.extend(float(d) for d in ann)

    use_seg_durations = seg_durations if len(seg_durations) == len(coords) - 1 else None
    raw_seconds = float(route_json.get("duration") or 0.0)
    cum_miles, cum_secs = build_cumulative_profile(
        coords,
        raw_total_seconds=raw_seconds,
        segment_durations=use_seg_durations,
        cap_truck_speed_mph=DEFAULT_TRUCK_MAX_SPEED_MPH,
    )
    return RouteOption(
        provider="osrm",
        summary=_extract_osrm_summary(route_json),
        coordinates=coords,
        cumulative_miles=cum_miles,
        cumulative_seconds=cum_secs,
        truck_profile=False,
    )


def _query_osrm(waypoints: list[Coordinate], *, alternatives: bool) -> list[RouteOption]:
    coord_str = ";".join(f"{pt.lon:.5f},{pt.lat:.5f}" for pt in waypoints)
    url = f"{OSRM_BASE_URL}/{coord_str}"
    params = {
        "overview": "full",
        "geometries": "geojson",
        "steps": "true",
        "annotations": "duration",
        "alternatives": "3" if alternatives else "false",
    }
    data = request_json("OSRM routing service", url, params=params, timeout=18.0, retries=1)
    if data.get("code") != "Ok":
        return []
    routes: list[RouteOption] = []
    for item in data.get("routes") or []:
        parsed = _parse_osrm_route(item)
        if parsed and parsed.total_miles > 0.1:
            routes.append(parsed)
    return routes


def _query_ors(
    waypoints: list[Coordinate],
    load_lb: float,
    *,
    alternatives: bool,
) -> list[RouteOption]:
    api_key = settings.ORS_API_KEY
    gross_tons = round((TARE_TRUCK_WEIGHT_LB + load_lb) * LB_TO_KG / 1000.0, 2)
    body: dict = {
        "coordinates": [[pt.lon, pt.lat] for pt in waypoints],
        "instructions": True,
        "options": {
            "vehicle_type": "hgv",
            "profile_params": {
                "restrictions": {
                    "weight": min(40.0, max(3.5, gross_tons)),
                    "height": 4.12,
                    "length": 21.95,
                    "width": 2.59,
                    "axleload": 9.0,
                }
            },
        },
    }
    if alternatives and len(waypoints) == 2:
        body["alternative_routes"] = {
            "target_count": 3,
            "share_factor": 0.65,
            "weight_factor": 1.6,
        }

    data = request_json(
        "OpenRouteService HGV routing",
        ORS_HGV_URL,
        method="POST",
        json_body=body,
        headers={"Authorization": api_key, "Content-Type": "application/json"},
        timeout=20.0,
        retries=1,
    )
    routes: list[RouteOption] = []
    for feat in data.get("features") or []:
        raw_coords = (feat.get("geometry") or {}).get("coordinates") or []
        if len(raw_coords) < 2:
            continue
        coords = [(float(c[1]), float(c[0])) for c in raw_coords]
        props = feat.get("properties") or {}
        summary_info = props.get("summary") or {}
        raw_secs = float(summary_info.get("duration") or 0.0)
        # Extract top road names from segments/steps
        road_dist: dict[str, float] = defaultdict(float)
        for seg in props.get("segments") or []:
            for step in seg.get("steps") or []:
                name = (step.get("name") or "").strip()
                if name and name != "-":
                    road_dist[name] += float(step.get("distance") or 0.0)
        top_roads = [n for n, _ in sorted(road_dist.items(), key=lambda kv: kv[1], reverse=True)[:3]]
        cum_miles, cum_secs = build_cumulative_profile(
            coords,
            raw_total_seconds=raw_secs,
            cap_truck_speed_mph=DEFAULT_TRUCK_MAX_SPEED_MPH,
        )
        routes.append(
            RouteOption(
                provider="ors",
                summary=" · ".join(top_roads) or "Truck Corridor",
                coordinates=coords,
                cumulative_miles=cum_miles,
                cumulative_seconds=cum_secs,
                truck_profile=True,
            )
        )
    return routes


def _query_tomtom(
    waypoints: list[Coordinate],
    load_lb: float,
    *,
    alternatives: bool,
) -> list[RouteOption]:
    api_key = settings.TOMTOM_API_KEY
    locs = ":".join(f"{pt.lat:.5f},{pt.lon:.5f}" for pt in waypoints)
    url = f"{TOMTOM_BASE_URL}/{locs}/json"
    gross_kg = int(round((TARE_TRUCK_WEIGHT_LB + load_lb) * LB_TO_KG))
    params: dict = {
        "key": api_key,
        "travelMode": "truck",
        "vehicleCommercial": "true",
        "vehicleWeight": gross_kg,
        "vehicleLength": 21.95,
        "vehicleHeight": 4.12,
        "vehicleWidth": 2.59,
        "vehicleMaxSpeed": 105,
        "instructionsType": "text",
        "routeRepresentation": "polyline",
        "computeTravelTimeFor": "none",
    }
    if alternatives and len(waypoints) == 2:
        params["maxAlternatives"] = 2

    data = request_json("TomTom Truck routing", url, params=params, timeout=20.0, retries=1)
    routes: list[RouteOption] = []
    for item in data.get("routes") or []:
        coords: list[tuple[float, float]] = []
        for leg in item.get("legs") or []:
            pts = leg.get("points") or []
            for p in pts:
                pt = (float(p["latitude"]), float(p["longitude"]))
                if not coords or coords[-1] != pt:
                    coords.append(pt)
        if len(coords) < 2:
            continue
        raw_secs = float((item.get("summary") or {}).get("travelTimeInSeconds") or 0.0)
        road_dist: dict[str, float] = defaultdict(float)
        guidance = (item.get("guidance") or {}).get("instructions") or []
        prev_offset = 0.0
        prev_road = ""
        for instr in guidance:
            offset = float(instr.get("routeOffsetInMeters") or 0.0)
            if prev_road and offset > prev_offset:
                road_dist[prev_road] += offset - prev_offset
            roads = instr.get("roadNumbers") or []
            prev_road = roads[0] if roads else (instr.get("street") or "")
            prev_offset = offset
        top_roads = [n for n, _ in sorted(road_dist.items(), key=lambda kv: kv[1], reverse=True)[:3]]
        cum_miles, cum_secs = build_cumulative_profile(
            coords,
            raw_total_seconds=raw_secs,
            cap_truck_speed_mph=None,
        )
        routes.append(
            RouteOption(
                provider="tomtom",
                summary=" · ".join(top_roads) or "Truck Corridor",
                coordinates=coords,
                cumulative_miles=cum_miles,
                cumulative_seconds=cum_secs,
                truck_profile=True,
            )
        )
    return routes


def _dispatch_query(
    provider: ProviderMetadata,
    waypoints: list[Coordinate],
    load_lb: float,
    *,
    alternatives: bool,
) -> list[RouteOption]:
    if provider.id == "tomtom":
        return _query_tomtom(waypoints, load_lb, alternatives=alternatives)
    if provider.id == "ors":
        return _query_ors(waypoints, load_lb, alternatives=alternatives)
    return _query_osrm(waypoints, alternatives=alternatives)


def _is_distinct_and_sane(
    candidate: RouteOption,
    accepted: list[RouteOption],
    fastest_seconds: float,
) -> bool:
    if candidate.total_miles < 0.5:
        return False
    if fastest_seconds > 0 and candidate.total_seconds > fastest_seconds * MAX_DURATION_RATIO:
        return False
    if has_backtracking_loop(candidate):
        return False
    for existing in accepted:
        overlap_ab = route_overlap_ratio(candidate, existing)
        overlap_ba = route_overlap_ratio(existing, candidate)
        if max(overlap_ab, overlap_ba) >= OVERLAP_DUPLICATE_THRESHOLD:
            return False
    return True


def fetch_distinct_routes(
    origin: Coordinate,
    destination: Coordinate,
    load_lb: float,
) -> tuple[list[RouteOption], ProviderMetadata]:
    """
    Fetch up to 3 genuinely distinct routes between origin and destination.

    Uses direct multi-route queries first, then fills any remaining slots with
    lateral perpendicular via-waypoints if needed.
    """
    provider = active_provider_metadata()
    straight_miles = haversine_miles(origin.lat, origin.lon, destination.lat, destination.lon)
    # On very long hauls (>900 mi straight line), OSRM native alternatives=3 can be slow;
    # fetch the primary route quickly and explore perpendicular corridors in parallel.
    ask_direct_alts = not (provider.id in ("osrm", "tomtom") and straight_miles > 900.0)

    primary_candidates = _dispatch_query(
        provider, [origin, destination], load_lb, alternatives=ask_direct_alts
    )
    if not primary_candidates:
        raise NoRouteFoundError()

    primary_candidates.sort(key=lambda r: r.total_seconds)
    accepted: list[RouteOption] = [primary_candidates[0]]
    fastest_seconds = accepted[0].total_seconds

    for cand in primary_candidates[1:]:
        if len(accepted) >= TARGET_ROUTE_COUNT:
            break
        if _is_distinct_and_sane(cand, accepted, fastest_seconds):
            accepted.append(cand)

    if len(accepted) < TARGET_ROUTE_COUNT:
        via_points = perpendicular_via_candidates(origin, destination)
        via_routes: list[RouteOption] = []

        # Query perpendicular via-waypoints in small bounded parallel batches
        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = {
                pool.submit(
                    _dispatch_query,
                    provider,
                    [origin, via, destination],
                    load_lb,
                    alternatives=False,
                ): via
                for via in via_points
            }
            for future in as_completed(futures):
                try:
                    found = future.result()
                    via_routes.extend(found)
                except ProviderError:
                    # A single lateral point landing in water/mountain wilderness is expected
                    continue

        via_routes.sort(key=lambda r: r.total_seconds)
        for cand in via_routes:
            if len(accepted) >= TARGET_ROUTE_COUNT:
                break
            if _is_distinct_and_sane(cand, accepted, fastest_seconds):
                accepted.append(cand)

    return accepted, provider
