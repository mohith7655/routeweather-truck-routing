"""Geodesic geometry, polyline interpolation, overlap deduplication, and corridor gridding."""

from __future__ import annotations

from bisect import bisect_right
from math import asin, cos, degrees, floor, ceil, radians, sin, sqrt

from .models import Coordinate, RouteOption

EARTH_RADIUS_MILES = 3958.7613
DEFAULT_TRUCK_MAX_SPEED_MPH = 65.0
CORRIDOR_GRID_MAX_POINTS = 180
CORRIDOR_GRID_SPACINGS = (0.08, 0.12, 0.16, 0.22, 0.30, 0.40, 0.55, 0.75, 1.0, 1.5, 2.0, 3.0)


def haversine_miles(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Great-circle distance in statute miles between two WGS84 points."""
    phi1, phi2 = radians(lat1), radians(lat2)
    dphi = radians(lat2 - lat1)
    dlam = radians(lon2 - lon1)
    a = sin(dphi / 2.0) ** 2 + cos(phi1) * cos(phi2) * sin(dlam / 2.0) ** 2
    return 2.0 * EARTH_RADIUS_MILES * asin(min(1.0, sqrt(a)))


def build_cumulative_profile(
    coordinates: list[tuple[float, float]],
    raw_total_seconds: float,
    segment_durations: list[float] | None = None,
    cap_truck_speed_mph: float | None = DEFAULT_TRUCK_MAX_SPEED_MPH,
) -> tuple[list[float], list[float]]:
    """
    Build cumulative miles and cumulative driving seconds for every vertex.

    If `segment_durations` is provided (len == len(coordinates) - 1), uses exact
    per-segment durations from the routing API; otherwise distributes `raw_total_seconds`
    proportionally by geodesic segment distance. Optionally applies a commercial truck
    speed cap (e.g. 65 mph) when routing came from a non-HGV engine.
    """
    if not coordinates:
        return [], []
    if len(coordinates) == 1:
        return [0.0], [0.0]

    seg_miles: list[float] = []
    for (lat1, lon1), (lat2, lon2) in zip(coordinates, coordinates[1:]):
        seg_miles.append(haversine_miles(lat1, lon1, lat2, lon2))

    total_miles = sum(seg_miles)
    if segment_durations and len(segment_durations) == len(seg_miles):
        seg_secs = list(segment_durations)
    elif total_miles > 0.0:
        seg_secs = [raw_total_seconds * (m / total_miles) for m in seg_miles]
    else:
        seg_secs = [0.0] * len(seg_miles)

    if cap_truck_speed_mph and cap_truck_speed_mph > 0:
        capped: list[float] = []
        for m, s in zip(seg_miles, seg_secs, strict=True):
            min_truck_sec = (m / cap_truck_speed_mph) * 3600.0
            capped.append(max(s, min_truck_sec))
        seg_secs = capped

    cum_miles = [0.0]
    cum_secs = [0.0]
    for m, s in zip(seg_miles, seg_secs, strict=True):
        cum_miles.append(cum_miles[-1] + m)
        cum_secs.append(cum_secs[-1] + s)

    return cum_miles, cum_secs


def interpolate_at_mile(route: RouteOption, target_mile: float) -> tuple[float, float, float]:
    """Return (lat, lon, elapsed_seconds) at a specific mile marker along the route."""
    if not route.coordinates:
        raise ValueError("Route has no coordinates")
    if target_mile <= 0.0:
        lat, lon = route.coordinates[0]
        return lat, lon, 0.0
    if target_mile >= route.total_miles:
        lat, lon = route.coordinates[-1]
        return lat, lon, route.total_seconds

    idx = bisect_right(route.cumulative_miles, target_mile) - 1
    idx = max(0, min(idx, len(route.coordinates) - 2))

    m0, m1 = route.cumulative_miles[idx], route.cumulative_miles[idx + 1]
    frac = 0.0 if m1 <= m0 else (target_mile - m0) / (m1 - m0)

    lat0, lon0 = route.coordinates[idx]
    lat1, lon1 = route.coordinates[idx + 1]
    s0, s1 = route.cumulative_seconds[idx], route.cumulative_seconds[idx + 1]

    return (
        lat0 + (lat1 - lat0) * frac,
        lon0 + (lon1 - lon0) * frac,
        s0 + (s1 - s0) * frac,
    )


def slice_polyline(
    route: RouteOption,
    start_mile: float,
    end_mile: float,
) -> list[tuple[float, float]]:
    """Extract the exact sub-polyline between start_mile and end_mile (inclusive)."""
    if not route.coordinates:
        return []
    start_mile = max(0.0, min(start_mile, route.total_miles))
    end_mile = max(start_mile, min(end_mile, route.total_miles))

    start_lat, start_lon, _ = interpolate_at_mile(route, start_mile)
    end_lat, end_lon, _ = interpolate_at_mile(route, end_mile)

    points: list[tuple[float, float]] = [(start_lat, start_lon)]
    first_inner = bisect_right(route.cumulative_miles, start_mile)
    last_inner = bisect_right(route.cumulative_miles, end_mile)

    for i in range(first_inner, last_inner):
        if route.cumulative_miles[i] < end_mile:
            points.append(route.coordinates[i])

    if points[-1] != (end_lat, end_lon):
        points.append((end_lat, end_lon))
    return points


def _point_line_dist_sq(
    p: tuple[float, float], a: tuple[float, float], b: tuple[float, float]
) -> float:
    dx = b[0] - a[0]
    dy = b[1] - a[1]
    if dx == 0.0 and dy == 0.0:
        return (p[0] - a[0]) ** 2 + (p[1] - a[1]) ** 2
    t = max(0.0, min(1.0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)))
    proj_x = a[0] + t * dx
    proj_y = a[1] + t * dy
    return (p[0] - proj_x) ** 2 + (p[1] - proj_y) ** 2


def simplify_polyline(
    points: list[tuple[float, float]],
    epsilon_deg: float = 0.0007,
) -> list[tuple[float, float]]:
    """Iterative Ramer-Douglas-Peucker simplification preserving exact endpoints."""
    if len(points) <= 2:
        return list(points)

    eps_sq = epsilon_deg * epsilon_deg
    keep = [False] * len(points)
    keep[0] = True
    keep[-1] = True

    stack = [(0, len(points) - 1)]
    while stack:
        start, end = stack.pop()
        max_dist_sq = -1.0
        farthest = -1
        a, b = points[start], points[end]
        for i in range(start + 1, end):
            d_sq = _point_line_dist_sq(points[i], a, b)
            if d_sq > max_dist_sq:
                max_dist_sq = d_sq
                farthest = i
        if max_dist_sq > eps_sq and farthest != -1:
            keep[farthest] = True
            stack.append((start, farthest))
            stack.append((farthest, end))

    return [pt for pt, flag in zip(points, keep, strict=True) if flag]


def sample_route_points(route: RouteOption, count: int = 60) -> list[tuple[float, float]]:
    """Sample `count` evenly spaced (lat, lon) coordinates along a route."""
    if count <= 1 or route.total_miles <= 0.0:
        return [route.coordinates[0]] if route.coordinates else []
    step = route.total_miles / (count - 1)
    return [interpolate_at_mile(route, i * step)[:2] for i in range(count)]


def route_overlap_ratio(
    route_a: RouteOption,
    route_b: RouteOption,
    corridor_miles: float | None = None,
    samples: int = 64,
) -> float:
    """
    Fraction of sampled points on `route_a` that lie within `corridor_miles` of `route_b`.

    Adaptive corridor width scales modestly with trip length (minimum 1.5 mi, up to 12 mi
    on cross-country hauls) so near-identical interstates are detected accurately.
    """
    pts_a = sample_route_points(route_a, samples)
    pts_b = sample_route_points(route_b, samples * 2)
    if not pts_a or not pts_b:
        return 0.0

    if corridor_miles is None:
        base_len = min(route_a.total_miles, route_b.total_miles)
        corridor_miles = max(1.5, min(12.0, base_len * 0.015))

    # Fast bounding-box pre-filter in degrees (~69 mi per degree latitude)
    deg_tol = (corridor_miles / 50.0) + 0.05
    matched = 0
    for lat_a, lon_a in pts_a:
        for lat_b, lon_b in pts_b:
            if abs(lat_a - lat_b) > deg_tol or abs(lon_a - lon_b) > deg_tol * 1.6:
                continue
            if haversine_miles(lat_a, lon_a, lat_b, lon_b) <= corridor_miles:
                matched += 1
                break

    return matched / len(pts_a)


def has_backtracking_loop(route: RouteOption, samples: int = 60) -> bool:
    """Detect routes that double back on themselves (e.g., awkward via-waypoint spurs)."""
    if route.total_miles < 20.0:
        return False
    pts = sample_route_points(route, samples)
    step_miles = route.total_miles / (samples - 1)
    # Two points separated by >= 12% of the route shouldn't pass within 1.2 * step_miles
    min_gap = max(5, samples // 8)
    close_threshold = max(1.5, min(8.0, step_miles * 1.1))
    for i in range(len(pts)):
        for j in range(i + min_gap, len(pts)):
            if haversine_miles(pts[i][0], pts[i][1], pts[j][0], pts[j][1]) < close_threshold:
                return True
    return False


def perpendicular_via_candidates(
    origin: Coordinate,
    destination: Coordinate,
) -> list[Coordinate]:
    """
    Generate lateral via-waypoints perpendicular to the origin->destination chord
    on both sides, used to discover truly distinct alternate highway corridors when
    the routing API returns fewer than 3 unique routes.
    """
    mid_lat = (origin.lat + destination.lat) / 2.0
    cos_lat = max(0.2, cos(radians(mid_lat)))

    dx = (destination.lon - origin.lon) * cos_lat
    dy = destination.lat - origin.lat
    chord_deg = sqrt(dx * dx + dy * dy)
    if chord_deg < 0.05:
        return []

    # Unit perpendicular vector in scaled lon/lat space
    px = -dy / chord_deg
    py = dx / chord_deg

    candidates: list[Coordinate] = []
    # Try moderate offsets on left/right at midpoint, then wider & shifted offsets
    specs = [
        (0.50, 0.16),
        (0.50, -0.16),
        (0.50, 0.28),
        (0.50, -0.28),
        (0.35, 0.20),
        (0.65, -0.20),
    ]
    for along, lateral in specs:
        base_lat = origin.lat + (destination.lat - origin.lat) * along
        base_lon = origin.lon + (destination.lon - origin.lon) * along
        via_lat = max(-85.0, min(85.0, base_lat + py * chord_deg * lateral))
        via_lon = max(-179.9, min(179.9, base_lon + (px * chord_deg * lateral) / cos_lat))
        candidates.append(Coordinate(round(via_lat, 5), round(via_lon, 5)))
    return candidates


def build_corridor_grid(
    routes: list[RouteOption],
    max_points: int = CORRIDOR_GRID_MAX_POINTS,
) -> dict:
    """
    Build a regular lat/lon grid masked tightly to the corridor around all routes.

    Returns both the full bounding grid specification (rows, cols, bounds, spacing_deg)
    and the active corridor cells so the backend only queries weather for relevant cells
    while the frontend can perform O(1) bilinear interpolation onto an offscreen canvas.
    """
    sampled: list[tuple[float, float]] = []
    for route in routes:
        step = max(2.0, route.total_miles / 120.0)
        count = max(2, int(ceil(route.total_miles / step)) + 1)
        sampled.extend(sample_route_points(route, count))

    if not sampled:
        return {
            "spacing_deg": 0.25,
            "lat_min": 0.0,
            "lat_max": 0.0,
            "lon_min": 0.0,
            "lon_max": 0.0,
            "rows": 0,
            "cols": 0,
            "cells": [],
        }

    chosen_spacing = CORRIDOR_GRID_SPACINGS[-1]
    chosen_indices: set[tuple[int, int]] = set()

    for spacing in CORRIDOR_GRID_SPACINGS:
        route_cells = {(round(lat / spacing), round(lon / spacing)) for lat, lon in sampled}
        # Expand by 1 ring in all 8 directions so bilinear interpolation has full coverage
        expanded = {
            (r + dr, c + dc)
            for r, c in route_cells
            for dr in (-1, 0, 1)
            for dc in (-1, 0, 1)
        }
        if len(expanded) <= max_points:
            chosen_spacing = spacing
            chosen_indices = expanded
            break

    if not chosen_indices:
        # Fallback for extraordinarily sprawling routes: cover coarsest ring
        spacing = CORRIDOR_GRID_SPACINGS[-1]
        route_cells = {(round(lat / spacing), round(lon / spacing)) for lat, lon in sampled}
        chosen_indices = {
            (r + dr, c + dc)
            for r, c in route_cells
            for dr in (-1, 0, 1)
            for dc in (-1, 0, 1)
        }
        chosen_spacing = spacing

    min_r = min(r for r, _ in chosen_indices)
    max_r = max(r for r, _ in chosen_indices)
    min_c = min(c for _, c in chosen_indices)
    max_c = max(c for _, c in chosen_indices)

    rows = max_r - min_r + 1
    cols = max_c - min_c + 1
    lat_min = round(min_r * chosen_spacing, 4)
    lat_max = round(max_r * chosen_spacing, 4)
    lon_min = round(min_c * chosen_spacing, 4)
    lon_max = round(max_c * chosen_spacing, 4)

    cells = [
        {
            "row": r - min_r,
            "col": c - min_c,
            "lat": round(r * chosen_spacing, 4),
            "lon": round(c * chosen_spacing, 4),
        }
        for r, c in sorted(chosen_indices)
    ]

    return {
        "spacing_deg": chosen_spacing,
        "lat_min": lat_min,
        "lat_max": lat_max,
        "lon_min": lon_min,
        "lon_max": lon_max,
        "rows": rows,
        "cols": cols,
        "cells": cells,
    }
