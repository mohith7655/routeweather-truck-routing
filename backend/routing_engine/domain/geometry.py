"""Geodesic geometry, polyline6 decoding, interpolation, deduplication, and corridor gridding."""

from __future__ import annotations

from bisect import bisect_right
from math import asin, ceil, cos, radians, sin, sqrt

from .models import Coordinate, RouteOption

EARTH_RADIUS_MILES = 3958.7613
DEFAULT_TRUCK_MAX_SPEED_MPH = 65.0
CORRIDOR_GRID_MAX_POINTS = 240
CORRIDOR_GRID_SPACINGS = (0.06, 0.09, 0.12, 0.16, 0.22, 0.30, 0.40, 0.55, 0.75, 1.0, 1.5, 2.0)


def decode_polyline6(encoded: str, precision: float = 1e6) -> list[tuple[float, float]]:
    """Decode a Valhalla precision-6 (or Google precision-5) encoded polyline into (lat, lon)."""
    coords: list[tuple[float, float]] = []
    index = 0
    lat = 0
    lon = 0
    length = len(encoded)

    while index < length:
        for is_lon in (False, True):
            result = 0
            shift = 0
            while index < length:
                b = ord(encoded[index]) - 63
                index += 1
                result |= (b & 0x1F) << shift
                shift += 5
                if b < 0x20:
                    break
            delta = ~(result >> 1) if (result & 1) else (result >> 1)
            if is_lon:
                lon += delta
            else:
                lat += delta
        coords.append((lat / precision, lon / precision))

    return coords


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
    """
    pts_a = sample_route_points(route_a, samples)
    pts_b = sample_route_points(route_b, samples * 2)
    if not pts_a or not pts_b:
        return 0.0

    if corridor_miles is None:
        base_len = min(route_a.total_miles, route_b.total_miles)
        corridor_miles = max(1.0, min(10.0, base_len * 0.012))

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


def has_backtracking_loop(route: RouteOption, samples: int = 64) -> bool:
    """
    Detect true out-and-back spur loops (e.g., driving up a dead-end side road and
    returning along the same road) without rejecting natural coastal bay curves.
    """
    if route.total_miles < 15.0:
        return False
    pts = sample_route_points(route, samples)
    step_miles = route.total_miles / (samples - 1)
    min_gap = max(4, samples // 10)
    tight_threshold = max(0.75, min(3.5, step_miles * 0.65))
    for i in range(len(pts)):
        for j in range(i + min_gap, len(pts)):
            if haversine_miles(pts[i][0], pts[i][1], pts[j][0], pts[j][1]) < tight_threshold:
                # Confirm it doubled back tightly along a corridor (at least 2 adjacent close pairs)
                if i + 1 < j - 1 and (
                    haversine_miles(pts[i + 1][0], pts[i + 1][1], pts[j - 1][0], pts[j - 1][1])
                    < tight_threshold * 1.4
                ):
                    return True
    return False


def perpendicular_via_candidates(
    origin: Coordinate,
    destination: Coordinate,
) -> list[Coordinate]:
    """Generate lateral via-waypoints perpendicular to the origin->destination chord."""
    mid_lat = (origin.lat + destination.lat) / 2.0
    cos_lat = max(0.2, cos(radians(mid_lat)))

    dx = (destination.lon - origin.lon) * cos_lat
    dy = destination.lat - origin.lat
    chord_deg = sqrt(dx * dx + dy * dy)
    if chord_deg < 0.04:
        return []

    px = -dy / chord_deg
    py = dx / chord_deg

    candidates: list[Coordinate] = []
    specs = [
        (0.50, 0.14),
        (0.50, -0.14),
        (0.50, 0.25),
        (0.50, -0.25),
        (0.32, 0.18),
        (0.68, -0.18),
    ]
    for along, lateral in specs:
        base_lat = origin.lat + (destination.lat - origin.lat) * along
        base_lon = origin.lon + (destination.lon - origin.lon) * along
        via_lat = max(-85.0, min(85.0, base_lat + py * chord_deg * lateral))
        via_lon = max(-179.9, min(179.9, base_lon + (px * chord_deg * lateral) / cos_lat))
        candidates.append(Coordinate(round(via_lat, 5), round(via_lon, 5)))
    return candidates


def route_relative_via_candidates(route: RouteOption) -> list[Coordinate]:
    """
    Generate lateral via-waypoints offset perpendicular to the actual primary highway
    at both tight (narrow islands/peninsulas like Long Island) and wider (parallel
    valley/mountain highways like CA-128 / CA-29) lateral scales.
    """
    total = route.total_miles
    if total < 10.0:
        return []

    tight_mi = max(3.5, min(25.0, total * 0.06))
    wide_mi = max(14.0, min(85.0, total * 0.22))
    candidates: list[Coordinate] = []

    for frac, offset_mi in ((0.35, tight_mi), (0.45, wide_mi), (0.22, wide_mi)):
        lat_a, lon_a, _ = interpolate_at_mile(route, max(0.0, total * (frac - 0.06)))
        lat_b, lon_b, _ = interpolate_at_mile(route, min(total, total * (frac + 0.06)))
        mid_lat, mid_lon, _ = interpolate_at_mile(route, total * frac)

        cos_lat = max(0.2, cos(radians(mid_lat)))
        tx = (lon_b - lon_a) * cos_lat
        ty = lat_b - lat_a
        norm = sqrt(tx * tx + ty * ty)
        if norm < 1e-6:
            continue

        px = -ty / norm
        py = tx / norm
        offset_deg = offset_mi / 69.0

        for sign in (1.0, -1.0):
            v_lat = max(-85.0, min(85.0, mid_lat + sign * py * offset_deg))
            v_lon = max(-179.9, min(179.9, mid_lon + (sign * px * offset_deg) / cos_lat))
            candidates.append(Coordinate(round(v_lat, 5), round(v_lon, 5)))

    return candidates


def build_corridor_grid(
    routes: list[RouteOption],
    max_points: int = CORRIDOR_GRID_MAX_POINTS,
) -> dict:
    """
    Build a regular lat/lon grid masked tightly to the corridor around all routes.
    """
    sampled: list[tuple[float, float]] = []
    for route in routes:
        step = max(2.0, route.total_miles / 140.0)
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
