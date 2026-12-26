"""
Multi-provider Commercial Truck Routing Service.

Provider priority (ROUTING_PROVIDER=auto):
  1. TomTom Commercial Truck (if TOMTOM_API_KEY is set)      -> truck_profile=True
  2. OpenRouteService HGV Truck (if ORS_API_KEY is set)      -> truck_profile=True
  3. FOSSGIS Valhalla Native Truck (zero-key default <=925mi)-> truck_profile=True
  4. OSRM Highway Fallback (>925 mi without key, 65 mph cap) -> truck_profile=False

Safety & quality invariants:
  - Origin/Destination Snap Check: rejects any route whose snapped start/end is >30 mi
    from the requested origin/destination (prevents bogus ocean-spanning routes such as
    Dallas -> London snapping to Portugal).
  - Domestic US Border Guard: when both origin & destination lie in the contiguous US,
    applies strong border crossing penalties and prefers domestic US corridors (e.g.
    Detroit -> Buffalo via I-90 south of Lake Erie), flagging any remaining international
    crossing explicitly via `crosses_border=True`.
  - 3 Distinct Routes: combines native alternatives, Valhalla `exclude_locations`, and
    road-relative perpendicular via-waypoints to discover up to 3 distinct corridors
    even on peninsulas and coastal highways.
"""

from __future__ import annotations

import threading
import time
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass

from django.conf import settings

from ..domain.checkpoints import is_contiguous_us, is_outside_us_land
from ..domain.geometry import (
    DEFAULT_TRUCK_MAX_SPEED_MPH,
    build_cumulative_profile,
    decode_polyline6,
    has_backtracking_loop,
    haversine_miles,
    interpolate_at_mile,
    perpendicular_via_candidates,
    route_overlap_ratio,
    route_relative_via_candidates,
    sample_route_points,
)
from ..domain.models import Coordinate, RouteOption
from .errors import NoRouteFoundError, ProviderError
from .http import request_json

TARGET_ROUTE_COUNT = 3
OVERLAP_DUPLICATE_THRESHOLD = 0.86
MAX_DURATION_RATIO = 2.35
MAX_ENDPOINT_SNAP_MILES = 30.0
VALHALLA_MAX_STRAIGHT_MILES = 925.0
TARE_TRUCK_WEIGHT_LB = 35_000.0
LB_TO_KG = 0.45359237

VALHALLA_URL = "https://valhalla1.openstreetmap.de/route"
OSRM_BASE_URL = "https://router.project-osrm.org/route/v1/driving"
ORS_HGV_URL = "https://api.openrouteservice.org/v2/directions/driving-hgv/geojson"
TOMTOM_BASE_URL = "https://api.tomtom.com/routing/1/calculateRoute"

_VALHALLA_LOCK = threading.Lock()
_VALHALLA_LAST_CALL = 0.0
_VALHALLA_MIN_GAP_SEC = 0.85


@dataclass(frozen=True)
class ProviderMetadata:
    id: str
    label: str
    truck_profile: bool
    attribution: str


def _meta_valhalla() -> ProviderMetadata:
    return ProviderMetadata(
        id="valhalla",
        label="Valhalla Commercial Truck Routing (72ft, 13.5ft, 5-axle)",
        truck_profile=True,
        attribution="Truck routing by Valhalla / OSM",
    )


def _meta_osrm() -> ProviderMetadata:
    return ProviderMetadata(
        id="osrm",
        label="OSRM Highway Routing (65 mph truck speed cap; no road truck limits)",
        truck_profile=False,
        attribution="Highway routing by OSRM / OSM",
    )


def _meta_ors() -> ProviderMetadata:
    return ProviderMetadata(
        id="ors",
        label="OpenRouteService HGV Truck Routing",
        truck_profile=True,
        attribution="Truck routing by OpenRouteService",
    )


def _meta_tomtom() -> ProviderMetadata:
    return ProviderMetadata(
        id="tomtom",
        label="TomTom Commercial Truck Routing",
        truck_profile=True,
        attribution="Truck routing by TomTom",
    )


def active_provider_metadata() -> ProviderMetadata:
    choice = getattr(settings, "ROUTING_PROVIDER", "auto")
    tomtom_key = getattr(settings, "TOMTOM_API_KEY", "")
    ors_key = getattr(settings, "ORS_API_KEY", "")

    if choice == "tomtom" and tomtom_key:
        return _meta_tomtom()
    if choice == "ors" and ors_key:
        return _meta_ors()
    if choice == "osrm":
        return _meta_osrm()
    if choice == "valhalla":
        return _meta_valhalla()

    # Auto selection: commercial keyed truck routers first, else zero-key Valhalla truck
    if tomtom_key:
        return _meta_tomtom()
    if ors_key:
        return _meta_ors()
    return _meta_valhalla()


def _valhalla_polite_wait() -> None:
    """Respect FOSSGIS public Valhalla's ~1 req/s fair-use rate limit."""
    global _VALHALLA_LAST_CALL
    with _VALHALLA_LOCK:
        now = time.monotonic()
        wait = _VALHALLA_MIN_GAP_SEC - (now - _VALHALLA_LAST_CALL)
        if wait > 0:
            time.sleep(wait)
        _VALHALLA_LAST_CALL = time.monotonic()


def _extract_valhalla_summary(trip_json: dict) -> str:
    road_dist: dict[str, float] = defaultdict(float)
    for leg in trip_json.get("legs") or []:
        for man in leg.get("maneuvers") or []:
            dist = float(man.get("length") or 0.0)
            names = man.get("street_names") or []
            label = str(names[0]).strip() if names else ""
            if label and dist > 0:
                road_dist[label] += dist
    if not road_dist:
        return "Truck Corridor"
    top = sorted(road_dist.items(), key=lambda kv: kv[1], reverse=True)
    return " · ".join(name for name, _ in top[:3])


def _parse_valhalla_trip(trip_json: dict) -> RouteOption | None:
    legs = trip_json.get("legs") or []
    if not legs:
        return None

    all_coords: list[tuple[float, float]] = []
    seg_durations: list[float] = []

    for leg in legs:
        shape = leg.get("shape")
        if not shape:
            continue
        leg_coords = decode_polyline6(shape)
        if len(leg_coords) < 2:
            continue

        # Map Valhalla maneuver times onto exact sub-polyline vertex ranges
        maneuvers = leg.get("maneuvers") or []
        leg_seg_secs = [0.0] * (len(leg_coords) - 1)
        leg_total_time = float((leg.get("summary") or {}).get("time") or 0.0)

        assigned = False
        for man in maneuvers:
            b = int(man.get("begin_shape_index", 0))
            e = int(man.get("end_shape_index", b))
            t = float(man.get("time") or 0.0)
            if e > b and e < len(leg_coords):
                seg_lens = [
                    haversine_miles(
                        leg_coords[i][0], leg_coords[i][1], leg_coords[i + 1][0], leg_coords[i + 1][1]
                    )
                    for i in range(b, e)
                ]
                sub_total = sum(seg_lens)
                if sub_total > 0:
                    for idx_offset, m_len in enumerate(seg_lens):
                        leg_seg_secs[b + idx_offset] = t * (m_len / sub_total)
                    assigned = True
                elif e > b:
                    per = t / (e - b)
                    for i in range(b, e):
                        leg_seg_secs[i] = per
                    assigned = True

        if not assigned and leg_total_time > 0:
            leg_lens = [
                haversine_miles(
                    leg_coords[i][0], leg_coords[i][1], leg_coords[i + 1][0], leg_coords[i + 1][1]
                )
                for i in range(len(leg_coords) - 1)
            ]
            sub_total = sum(leg_lens)
            if sub_total > 0:
                leg_seg_secs = [leg_total_time * (m / sub_total) for m in leg_lens]

        if all_coords:
            all_coords.extend(leg_coords[1:])
        else:
            all_coords.extend(leg_coords)
        seg_durations.extend(leg_seg_secs)

    if len(all_coords) < 2:
        return None

    raw_total_secs = float((trip_json.get("summary") or {}).get("time") or sum(seg_durations))
    use_seg = seg_durations if len(seg_durations) == len(all_coords) - 1 else None
    cum_miles, cum_secs = build_cumulative_profile(
        all_coords,
        raw_total_seconds=raw_total_secs,
        segment_durations=use_seg,
        cap_truck_speed_mph=DEFAULT_TRUCK_MAX_SPEED_MPH,
    )
    return RouteOption(
        provider="valhalla",
        summary=_extract_valhalla_summary(trip_json),
        coordinates=all_coords,
        cumulative_miles=cum_miles,
        cumulative_seconds=cum_secs,
        truck_profile=True,
    )


def _query_valhalla(
    waypoints: list[Coordinate],
    load_lb: float,
    *,
    alternatives: bool,
    domestic_us: bool = False,
    exclude_locations: list[Coordinate] | None = None,
) -> list[RouteOption]:
    _valhalla_polite_wait()
    gross_metric_tons = round((TARE_TRUCK_WEIGHT_LB + load_lb) * LB_TO_KG / 1000.0, 2)
    truck_opts: dict = {
        "length": 21.95,      # 72 ft US semi-trailer
        "height": 4.12,       # 13.5 ft standard height
        "width": 2.59,        # 8.5 ft standard width
        "weight": min(40.0, max(5.0, gross_metric_tons)),
        "axle_count": 5,
        "top_speed": 105,     # ~65 mph fleet governor
        "use_ferry": 0.0,
    }
    if domestic_us:
        # Strongly discourage Canada/Mexico shortcuts for US-to-US freight
        truck_opts["country_crossing_penalty"] = 43200
        truck_opts["country_crossing_cost"] = 43200

    locs = []
    for idx, pt in enumerate(waypoints):
        loc: dict = {"lat": pt.lat, "lon": pt.lon}
        if 0 < idx < len(waypoints) - 1:
            loc["type"] = "through"
            loc["radius"] = 200
        else:
            # 500m radius lets city-center geocodes (e.g. pedestrian town squares) snap to truck-legal arterials
            loc["radius"] = 500
        locs.append(loc)

    body: dict = {
        "locations": locs,
        "costing": "truck",
        "costing_options": {"truck": truck_opts},
        "units": "miles",
    }
    if alternatives and len(waypoints) == 2:
        body["alternates"] = 2
    if exclude_locations:
        body["exclude_locations"] = [{"lat": p.lat, "lon": p.lon} for p in exclude_locations]

    data = request_json(
        "Valhalla truck routing",
        VALHALLA_URL,
        method="POST",
        json_body=body,
        timeout=20.0,
        retries=1,
    )

    routes: list[RouteOption] = []
    if isinstance(data, dict) and data.get("trip"):
        main_route = _parse_valhalla_trip(data["trip"])
        if main_route and main_route.total_miles > 0.1:
            routes.append(main_route)
        for alt in data.get("alternates") or []:
            alt_trip = alt.get("trip") if isinstance(alt, dict) else None
            if alt_trip:
                parsed = _parse_valhalla_trip(alt_trip)
                if parsed and parsed.total_miles > 0.1:
                    routes.append(parsed)
    return routes


def _extract_osrm_summary(route_json: dict) -> str:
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
    return " · ".join(name for name, _ in top[:3])


def _parse_osrm_route(route_json: dict) -> RouteOption | None:
    geom = route_json.get("geometry") or {}
    raw_coords = geom.get("coordinates") or []
    if len(raw_coords) < 2:
        return None

    coords = [(float(lat), float(lon)) for lon, lat in raw_coords]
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


def _query_osrm(
    waypoints: list[Coordinate],
    *,
    alternatives: bool,
    timeout: float = 12.0,
    retries: int = 1,
) -> list[RouteOption]:
    coord_str = ";".join(f"{pt.lon:.5f},{pt.lat:.5f}" for pt in waypoints)
    url = f"{OSRM_BASE_URL}/{coord_str}"
    params = {
        "overview": "full",
        "geometries": "geojson",
        "steps": "true",
        "annotations": "duration",
        "alternatives": "3" if alternatives else "false",
    }
    data = request_json("OSRM routing service", url, params=params, timeout=timeout, retries=retries)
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
            for p in leg.get("points") or []:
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
    domestic_us: bool = False,
    exclude_locations: list[Coordinate] | None = None,
    is_extra_probe: bool = False,
) -> list[RouteOption]:
    if provider.id == "tomtom":
        return _query_tomtom(waypoints, load_lb, alternatives=alternatives)
    if provider.id == "ors":
        return _query_ors(waypoints, load_lb, alternatives=alternatives)
    if provider.id == "valhalla":
        return _query_valhalla(
            waypoints,
            load_lb,
            alternatives=alternatives,
            domestic_us=domestic_us,
            exclude_locations=exclude_locations,
        )
    # Cap extra via-probe timeouts sharply so one slow alternate never stalls the whole trip
    return _query_osrm(
        waypoints,
        alternatives=alternatives,
        timeout=7.5 if is_extra_probe else 12.0,
        retries=0 if is_extra_probe else 1,
    )


def _endpoints_match(route: RouteOption, origin: Coordinate, destination: Coordinate) -> bool:
    """Reject disconnected ocean-snapped routes (e.g., Dallas -> London snapping to Portugal)."""
    if not route.coordinates:
        return False
    start_lat, start_lon = route.coordinates[0]
    end_lat, end_lon = route.coordinates[-1]
    start_gap = haversine_miles(origin.lat, origin.lon, start_lat, start_lon)
    end_gap = haversine_miles(destination.lat, destination.lon, end_lat, end_lon)
    return start_gap <= MAX_ENDPOINT_SNAP_MILES and end_gap <= MAX_ENDPOINT_SNAP_MILES


def _detect_border_crossing(route: RouteOption, domestic_us: bool) -> bool:
    """Check whether a route genuinely crosses an international border (e.g. Canada or Mexico)."""
    pts = sample_route_points(route, 48)
    if len(pts) < 2:
        return False
    # Ignore 1 stray river/lake timezone polygon jag at border cities (Detroit, Buffalo, El Paso)
    interior_foreign = sum(1 for lat, lon in pts[1:-1] if is_outside_us_land(lat, lon))
    if domestic_us:
        return interior_foreign >= 2
    start_us = not is_outside_us_land(pts[0][0], pts[0][1])
    end_us = not is_outside_us_land(pts[-1][0], pts[-1][1])
    if start_us != end_us:
        return True
    # Alaska <-> Lower 48 crosses Canada
    return interior_foreign >= 2 if (start_us and end_us) else False


def _is_distinct_and_sane(
    candidate: RouteOption,
    accepted: list[RouteOption],
    fastest_seconds: float,
    origin: Coordinate,
    destination: Coordinate,
) -> bool:
    if candidate.total_miles < 0.5:
        return False
    if not _endpoints_match(candidate, origin, destination):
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


def _choose_provider_for_trip(
    origin: Coordinate,
    destination: Coordinate,
) -> tuple[ProviderMetadata, bool]:
    """
    Pick the routing provider for this specific trip.
    Returns (provider_meta, fell_back_from_valhalla_distance).
    """
    default_provider = active_provider_metadata()
    choice = getattr(settings, "ROUTING_PROVIDER", "auto")
    straight_miles = haversine_miles(origin.lat, origin.lon, destination.lat, destination.lon)

    # Zero-key Valhalla truck server caps trips at ~1,500 km (~932 mi) straight line.
    # For coast-to-coast hauls without a TomTom/ORS key, transparently fall back to OSRM.
    if choice == "auto" and default_provider.id == "valhalla" and straight_miles > VALHALLA_MAX_STRAIGHT_MILES:
        return _meta_osrm(), True
    return default_provider, False


def fetch_distinct_routes(
    origin: Coordinate,
    destination: Coordinate,
    load_lb: float,
) -> tuple[list[RouteOption], ProviderMetadata]:
    """
    Fetch up to 3 genuinely distinct routes between origin and destination.
    """
    provider, _ = _choose_provider_for_trip(origin, destination)
    straight_miles = haversine_miles(origin.lat, origin.lon, destination.lat, destination.lon)
    domestic_us = is_contiguous_us(origin.lat, origin.lon) and is_contiguous_us(
        destination.lat, destination.lon
    )

    ask_direct_alts = not (provider.id in ("osrm", "tomtom") and straight_miles > 900.0)

    try:
        raw_primary = _dispatch_query(
            provider,
            [origin, destination],
            load_lb,
            alternatives=ask_direct_alts,
            domestic_us=domestic_us,
        )
    except ProviderError as exc:
        # If Valhalla rejects distance > 1500 km (or transient server error) in auto mode,
        # retry with OSRM ONLY if endpoints are plausibly land-connected (< 4,000 mi).
        choice = getattr(settings, "ROUTING_PROVIDER", "auto")
        if choice == "auto" and provider.id == "valhalla" and straight_miles <= 4000.0:
            provider = _meta_osrm()
            raw_primary = _dispatch_query(
                provider,
                [origin, destination],
                load_lb,
                alternatives=straight_miles <= 900.0,
                domestic_us=domestic_us,
            )
        else:
            raise NoRouteFoundError(
                "No continuous drivable highway route connects this origin and destination."
            ) from exc

    # Filter out any ocean-snapped / bogus routes immediately
    valid_primary = [r for r in raw_primary if _endpoints_match(r, origin, destination)]
    if not valid_primary:
        raise NoRouteFoundError(
            "No continuous drivable highway route connects this origin and destination "
            "(the locations may be separated by an ocean or lack truck-accessible roads)."
        )

    # Guard against US pene-exclaves (e.g., Bellingham, WA -> Point Roberts, WA) where the only
    # practical road passes through Canada and a 12-hour domestic border penalty forces an absurd detour.
    shortest_primary_miles = min(r.total_miles for r in valid_primary)
    if (
        domestic_us
        and provider.id == "valhalla"
        and shortest_primary_miles > max(120.0, straight_miles * 3.5)
    ):
        try:
            unpenalized = [
                r
                for r in _dispatch_query(
                    provider,
                    [origin, destination],
                    load_lb,
                    alternatives=True,
                    domestic_us=False,
                )
                if _endpoints_match(r, origin, destination)
            ]
            if unpenalized and min(r.total_miles for r in unpenalized) < shortest_primary_miles * 0.5:
                valid_primary = unpenalized
                domestic_us = False
        except ProviderError:
            pass

    for r in valid_primary:
        r.crosses_border = _detect_border_crossing(r, domestic_us)

    # For contiguous US trips, prefer domestic routes first so Detroit -> Buffalo stays in the US
    valid_primary.sort(key=lambda r: (1 if (domestic_us and r.crosses_border) else 0, r.total_seconds))

    accepted: list[RouteOption] = []
    # Keep domestic routes first; only accept a border-crossing primary if none are domestic yet
    domestic_primaries = [r for r in valid_primary if not (domestic_us and r.crosses_border)]
    seed_pool = domestic_primaries if domestic_primaries else valid_primary

    fastest_seconds = min(r.total_seconds for r in seed_pool)
    accepted.append(seed_pool[0])
    for cand in seed_pool[1:]:
        if len(accepted) >= TARGET_ROUTE_COUNT:
            break
        if _is_distinct_and_sane(cand, accepted, fastest_seconds, origin, destination):
            accepted.append(cand)

    # Stage 2: Valhalla native `exclude_locations` blocks a stretch of already-found highways
    # (3 spread points per route so Valhalla switches to a parallel highway rather than a 1-mi frontage bypass)
    if provider.id == "valhalla" and len(accepted) < TARGET_ROUTE_COUNT:
        for center_frac in (0.35, 0.55):
            if len(accepted) >= TARGET_ROUTE_COUNT:
                break
            excl_pts: list[Coordinate] = []
            for r in accepted:
                for df in (-0.06, 0.0, 0.06):
                    f = max(0.12, min(0.88, center_frac + df))
                    excl_pts.append(Coordinate(*interpolate_at_mile(r, r.total_miles * f)[:2]))
            try:
                alt_found = _dispatch_query(
                    provider,
                    [origin, destination],
                    load_lb,
                    alternatives=False,
                    domestic_us=domestic_us,
                    exclude_locations=excl_pts,
                )
            except ProviderError:
                continue
            for cand in alt_found:
                if len(accepted) >= TARGET_ROUTE_COUNT:
                    break
                if not _endpoints_match(cand, origin, destination):
                    continue
                cand.crosses_border = _detect_border_crossing(cand, domestic_us)
                if domestic_us and cand.crosses_border:
                    continue
                if _is_distinct_and_sane(cand, accepted, fastest_seconds, origin, destination):
                    accepted.append(cand)

    # Stage 3: Via-waypoints to uncover remaining distinct highway corridors.
    # On long corridors (>500 mi) or OSRM fallback, wide chord-perpendicular offsets (14%-26%
    # = 150-650 mi) find truly separate interstates (e.g. I-80 vs I-70 vs I-40 coast-to-coast);
    # on shorter/peninsula corridors, road-relative tight/wide offsets stay cleanly on land.
    if len(accepted) < TARGET_ROUTE_COUNT:
        chord_vias = perpendicular_via_candidates(origin, destination)
        rel_vias = route_relative_via_candidates(accepted[0])
        via_points = (
            chord_vias + rel_vias
            if (straight_miles > 500.0 or provider.id == "osrm")
            else rel_vias + chord_vias
        )
        if domestic_us:
            domestic_vias = [v for v in via_points if not is_outside_us_land(v.lat, v.lon)]
            via_points = domestic_vias if domestic_vias else via_points

        probe_vias = via_points[:6]
        via_routes: list[RouteOption] = []

        if provider.id == "valhalla":
            for via in probe_vias:
                if len(accepted) >= TARGET_ROUTE_COUNT:
                    break
                try:
                    found = _dispatch_query(
                        provider,
                        [origin, via, destination],
                        load_lb,
                        alternatives=False,
                        domestic_us=domestic_us,
                    )
                except ProviderError:
                    continue
                for cand in found:
                    if not _endpoints_match(cand, origin, destination):
                        continue
                    cand.crosses_border = _detect_border_crossing(cand, domestic_us)
                    if domestic_us and cand.crosses_border:
                        continue
                    if _is_distinct_and_sane(cand, accepted, fastest_seconds, origin, destination):
                        accepted.append(cand)
                        break
        else:
            # Run all 6 OSRM probes in parallel with a tight 8.5s wall-clock budget so one
            # slow lookup can never stall the whole response (was 17-18s in production logs).
            pool = ThreadPoolExecutor(max_workers=6)
            futures = {
                pool.submit(
                    _dispatch_query,
                    provider,
                    [origin, via, destination],
                    load_lb,
                    alternatives=False,
                    domestic_us=domestic_us,
                    is_extra_probe=True,
                ): via
                for via in probe_vias
            }
            try:
                for future in as_completed(futures, timeout=8.5):
                    try:
                        via_routes.extend(future.result())
                    except ProviderError:
                        continue
            except TimeoutError:
                pass
            finally:
                pool.shutdown(wait=False, cancel_futures=True)

            via_routes.sort(key=lambda r: r.total_seconds)
            for cand in via_routes:
                if len(accepted) >= TARGET_ROUTE_COUNT:
                    break
                if not _endpoints_match(cand, origin, destination):
                    continue
                cand.crosses_border = _detect_border_crossing(cand, domestic_us)
                if domestic_us and cand.crosses_border:
                    continue
                if _is_distinct_and_sane(cand, accepted, fastest_seconds, origin, destination):
                    accepted.append(cand)

    # If the initial seed had to cross a border (e.g., Detroit -> Buffalo via OSRM direct)
    # but Stage 3 discovered domestic US routes, drop the foreign shortcut in favor of domestic!
    if domestic_us and any(not r.crosses_border for r in accepted):
        accepted = [r for r in accepted if not r.crosses_border]

    return accepted, provider
