"""Route checkpoint sampling, Voronoi segment ownership, and timezone-aware ETA modeling."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from itertools import pairwise
from math import floor
from zoneinfo import ZoneInfo

from tzfpy import get_tz

from .geometry import interpolate_at_mile, simplify_polyline, slice_polyline
from .models import Checkpoint, RouteOption


def timezone_for_coord(lat: float, lon: float) -> ZoneInfo:
    """Resolve the IANA timezone at (lat, lon), safely defaulting to UTC over open ocean."""
    tz_name = get_tz(lon, lat)
    if not tz_name:
        return ZoneInfo("UTC")
    try:
        return ZoneInfo(tz_name)
    except Exception:
        return ZoneInfo("UTC")


def local_departure_to_utc(origin_lat: float, origin_lon: float, departure: datetime) -> tuple[datetime, str]:
    """
    Interpret a naive departure timestamp in the origin's local IANA timezone,
    or preserve an already-aware timestamp, returning (utc_datetime, origin_tz_name).
    """
    origin_tz = timezone_for_coord(origin_lat, origin_lon)
    if departure.tzinfo is None:
        aware = departure.replace(tzinfo=origin_tz)
    else:
        aware = departure
    return aware.astimezone(UTC), origin_tz.key


def sample_checkpoints(
    route: RouteOption,
    interval_miles: int,
    departure_utc: datetime,
) -> list[Checkpoint]:
    """
    Place checkpoints at mile 0, every `interval_miles`, and the exact destination mile.

    Each checkpoint represents the contiguous highway stretch halfway to its neighboring
    checkpoints so the sum of `segment_miles` across all checkpoints equals `route.total_miles`
    with zero gaps or overlaps.
    """
    if interval_miles not in (10, 25, 50):
        raise ValueError(f"Unsupported checkpoint interval: {interval_miles}")

    total = route.total_miles
    if total <= 0.0:
        lat, lon = route.coordinates[0]
        tz = timezone_for_coord(lat, lon)
        eta_utc = departure_utc.astimezone(UTC)
        return [
            Checkpoint(
                index=0,
                mile=0.0,
                segment_miles=0.0,
                lat=lat,
                lon=lon,
                eta_utc=eta_utc,
                eta_local=eta_utc.astimezone(tz),
                timezone=tz.key,
                segment_coords=[[round(lon, 5), round(lat, 5)]],
            )
        ]

    # Build milestone markers: 0, interval, 2*interval, ..., total
    num_full_steps = floor(total / interval_miles)
    milestones = [float(step * interval_miles) for step in range(num_full_steps + 1)]
    if total - milestones[-1] > 0.05:
        milestones.append(total)
    else:
        milestones[-1] = total

    # Voronoi midpoint boundaries between adjacent checkpoints
    borders = [0.0, *((a + b) / 2.0 for a, b in pairwise(milestones)), total]
    dep_utc = departure_utc.astimezone(UTC)

    # Slightly stronger simplification on very long routes keeps payloads crisp
    epsilon = 0.0006 if total < 600 else 0.0012

    checkpoints: list[Checkpoint] = []
    for idx, (mile, (seg_start, seg_end)) in enumerate(
        zip(milestones, pairwise(borders), strict=True)
    ):
        lat, lon, elapsed_sec = interpolate_at_mile(route, mile)
        eta_utc = dep_utc + timedelta(seconds=elapsed_sec)
        tz = timezone_for_coord(lat, lon)
        eta_local = eta_utc.astimezone(tz)

        # Simplify each half separately around `mile` so the checkpoint lies on the rendered line
        left_half = simplify_polyline(slice_polyline(route, seg_start, mile), epsilon)
        right_half = simplify_polyline(slice_polyline(route, mile, seg_end), epsilon)
        combined = left_half + right_half[1:] if len(right_half) > 1 else left_half
        geojson_coords = [[round(pt_lon, 5), round(pt_lat, 5)] for pt_lat, pt_lon in combined]

        checkpoints.append(
            Checkpoint(
                index=idx,
                mile=mile,
                segment_miles=seg_end - seg_start,
                lat=lat,
                lon=lon,
                eta_utc=eta_utc,
                eta_local=eta_local,
                timezone=tz.key,
                segment_coords=geojson_coords,
            )
        )

    return checkpoints
