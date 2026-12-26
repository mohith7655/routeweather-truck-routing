"""
Open-Meteo Hourly Forecast Provider.

- Batches up to 90 unique coordinates per HTTP request with bounded concurrency.
- Verifies returned `hourly_units` dynamically (converting cm -> inches if ever needed).
- Combines stratiform `rain` + convective `showers` into total rain in/hr.
- Interpolates instantaneous `wind_speed_10m` / `temperature_2m` at exact minute ETA,
  and selects the enclosing 1-hour accumulation bucket for rain, snow, and gusts.
- Caches responses per coordinate + date window for 45 minutes in Django cache.
"""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, date, datetime, timedelta
from math import ceil, floor

from django.core.cache import cache

from ..domain.models import Checkpoint, WeatherObservation
from .http import request_json

OPEN_METEO_URL = "https://api.open-meteo.com/v1/forecast"
FORECAST_HORIZON_DAYS = 16
BATCH_SIZE = 90
MAX_WORKERS = 4
CACHE_TTL_SECONDS = 45 * 60
MAX_UNIQUE_CHECKPOINT_COORDS = 360
CM_PER_INCH = 2.54


def forecast_horizon_end_date() -> date:
    """Last UTC calendar date covered by Open-Meteo's 16-day forecast."""
    return datetime.now(UTC).date() + timedelta(days=FORECAST_HORIZON_DAYS - 1)


def _snap_coord(lat: float, lon: float, step_deg: float) -> tuple[float, float]:
    return (
        round(round(lat / step_deg) * step_deg, 3),
        round(round(lon / step_deg) * step_deg, 3),
    )


def _parse_hourly_series(payload: dict) -> dict:
    hourly = payload.get("hourly") or {}
    units = payload.get("hourly_units") or {}
    times = hourly.get("time") or []
    if not times:
        return {}

    start_dt = datetime.fromisoformat(times[0]).replace(tzinfo=UTC)
    rain_raw = hourly.get("rain") or []
    showers_raw = hourly.get("showers") or []
    snow_raw = hourly.get("snowfall") or []

    # Defensive unit verification against Open-Meteo hourly_units
    rain_scale = 1.0 / 25.4 if units.get("rain") == "mm" else 1.0
    snow_unit = (units.get("snowfall") or "inch").lower()
    snow_scale = 1.0 / CM_PER_INCH if snow_unit == "cm" else (1.0 / 25.4 if snow_unit == "mm" else 1.0)

    rain_total: list[float | None] = []
    for r, sh in zip(rain_raw, showers_raw, strict=False):
        if r is None or sh is None:
            rain_total.append(None)
        else:
            rain_total.append(round((float(r) + float(sh)) * rain_scale, 3))

    snow_in: list[float | None] = [
        None if s is None else round(float(s) * snow_scale, 3) for s in snow_raw
    ]

    return {
        "start_utc": start_dt,
        "wind_mph": hourly.get("wind_speed_10m") or [],
        "gust_mph": hourly.get("wind_gusts_10m") or [],
        "rain_in_hr": rain_total,
        "snow_in_hr": snow_in,
        "temp_f": hourly.get("temperature_2m") or [],
        "weather_code": hourly.get("weather_code") or [],
    }


def _fetch_batch(
    coords: list[tuple[float, float]],
    start_day: date,
    end_day: date,
) -> dict[tuple[float, float], dict]:
    params = {
        "latitude": ",".join(f"{lat:.3f}" for lat, _ in coords),
        "longitude": ",".join(f"{lon:.3f}" for _, lon in coords),
        "hourly": "wind_speed_10m,wind_gusts_10m,rain,showers,snowfall,temperature_2m,weather_code",
        "wind_speed_unit": "mph",
        "precipitation_unit": "inch",
        "temperature_unit": "fahrenheit",
        "timezone": "GMT",
        "start_date": start_day.isoformat(),
        "end_date": end_day.isoformat(),
    }
    raw = request_json("Open-Meteo weather service", OPEN_METEO_URL, params=params, timeout=18.0, retries=1)
    items = raw if isinstance(raw, list) else [raw]
    return {
        coord: _parse_hourly_series(item)
        for coord, item in zip(coords, items, strict=True)
    }


def fetch_hourly_forecasts(
    coords: list[tuple[float, float]],
    start_utc: datetime,
    end_utc: datetime,
) -> dict[tuple[float, float], dict]:
    """Fetch and cache hourly forecast arrays for many unique coordinates."""
    unique_coords = list(dict.fromkeys(coords))
    if not unique_coords:
        return {}

    first_day = start_utc.astimezone(UTC).date()
    last_day = min((end_utc.astimezone(UTC) + timedelta(hours=1)).date(), forecast_horizon_end_date())
    if first_day > last_day:
        return {}

    cache_keys = {
        coord: f"wx:v1:{coord[0]:.3f},{coord[1]:.3f}:{first_day.isoformat()}:{last_day.isoformat()}"
        for coord in unique_coords
    }
    cached = cache.get_many(cache_keys.values())
    results: dict[tuple[float, float], dict] = {
        coord: cached[key] for coord, key in cache_keys.items() if key in cached
    }

    missing = [coord for coord in unique_coords if coord not in results]
    if not missing:
        return results

    batches = [missing[i : i + BATCH_SIZE] for i in range(0, len(missing), BATCH_SIZE)]

    def run_batch(batch: list[tuple[float, float]]) -> dict[tuple[float, float], dict]:
        fetched = _fetch_batch(batch, first_day, last_day)
        cache.set_many({cache_keys[c]: v for c, v in fetched.items()}, CACHE_TTL_SECONDS)
        return fetched

    if len(batches) == 1:
        results.update(run_batch(batches[0]))
    else:
        with ThreadPoolExecutor(max_workers=min(MAX_WORKERS, len(batches))) as pool:
            for batch_res in pool.map(run_batch, batches):
                results.update(batch_res)

    return results


def sample_weather_at(series: dict | None, moment_utc: datetime) -> WeatherObservation | None:
    """
    Evaluate weather at an exact UTC timestamp from an Open-Meteo hourly series.

    - `wind_speed_10m` and `temperature_2m` are instantaneous hourly values -> linearly
      interpolated between bracketing hours for smooth sub-hour ETA precision.
    - `rain`, `snowfall`, and `wind_gusts_10m` cover the preceding hour (e.g. timestamp 15:00
      accumulates 14:00-15:00), so arrival at 14:20 reads index floor(hours) + 1.
    """
    if not series or "start_utc" not in series:
        return None

    wind_arr = series["wind_mph"]
    gust_arr = series["gust_mph"]
    rain_arr = series["rain_in_hr"]
    snow_arr = series["snow_in_hr"]
    temp_arr = series.get("temp_f") or []
    code_arr = series.get("weather_code") or []

    n = len(wind_arr)
    if n == 0:
        return None

    hours = (moment_utc.astimezone(UTC) - series["start_utc"]).total_seconds() / 3600.0
    if hours < -0.5 or hours > n - 1:
        return None

    lo = max(0, min(n - 1, floor(hours)))
    hi = max(0, min(n - 1, ceil(hours)))
    frac = max(0.0, min(1.0, hours - lo))

    # Accumulation bucket for [floor(h), floor(h)+1) is stamped at floor(h)+1
    bucket_idx = min(n - 1, floor(hours) + 1) if hours >= 0 else 0

    w0, w1 = wind_arr[lo], wind_arr[hi]
    gust = gust_arr[bucket_idx] if bucket_idx < len(gust_arr) else None
    rain = rain_arr[bucket_idx] if bucket_idx < len(rain_arr) else None
    snow = snow_arr[bucket_idx] if bucket_idx < len(snow_arr) else None

    if None in (w0, w1, gust, rain, snow):
        return None

    wind_mph = round(float(w0) + (float(w1) - float(w0)) * frac, 1)
    gust_mph = round(max(float(gust), wind_mph), 1)
    rain_in_hr = round(max(0.0, float(rain)), 3)
    snow_in_hr = round(max(0.0, float(snow)), 3)

    temp_f: float | None = None
    if lo < len(temp_arr) and hi < len(temp_arr) and temp_arr[lo] is not None and temp_arr[hi] is not None:
        temp_f = round(float(temp_arr[lo]) + (float(temp_arr[hi]) - float(temp_arr[lo])) * frac, 1)

    weather_code: int | None = None
    nearest = max(0, min(n - 1, round(hours)))
    if nearest < len(code_arr) and code_arr[nearest] is not None:
        weather_code = int(code_arr[nearest])

    return WeatherObservation(
        wind_mph=wind_mph,
        gust_mph=gust_mph,
        rain_in_hr=rain_in_hr,
        snow_in_hr=snow_in_hr,
        temp_f=temp_f,
        weather_code=weather_code,
    )


def populate_checkpoint_weather(checkpoints: list[Checkpoint]) -> None:
    """Fetch and assign ETA-matched weather forecasts onto all checkpoints across all routes."""
    if not checkpoints:
        return

    step_deg = 0.02
    while len({_snap_coord(cp.lat, cp.lon, step_deg) for cp in checkpoints}) > MAX_UNIQUE_CHECKPOINT_COORDS:
        step_deg = round(step_deg + 0.03, 3)

    snapped_coords = [_snap_coord(cp.lat, cp.lon, step_deg) for cp in checkpoints]
    etas = [cp.eta_utc for cp in checkpoints]
    forecasts = fetch_hourly_forecasts(snapped_coords, min(etas), max(etas))

    for cp, coord in zip(checkpoints, snapped_coords, strict=True):
        cp.weather = sample_weather_at(forecasts.get(coord), cp.eta_utc)
