"""48-hour corridor heatmap forecast matrix service."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from ..providers.weather import fetch_hourly_forecasts, sample_weather_at

HEATMAP_HOURS = 48


def fetch_corridor_heatmap(
    cells: list[tuple[float, float]],
    departure_utc: datetime,
    hours: int = HEATMAP_HOURS,
) -> dict:
    """
    Fetch all `hours + 1` (0..48h) weather frames for the corridor grid in one shot
    so the browser can scrub and animate the 0-48h heatmap at 60 FPS with zero extra calls.
    """
    start_utc = departure_utc.astimezone(UTC)
    end_utc = start_utc + timedelta(hours=hours)
    forecasts = fetch_hourly_forecasts(cells, start_utc, end_utc)
    moments = [start_utc + timedelta(hours=h) for h in range(hours + 1)]

    wind_matrix: list[list[float | None]] = []
    rain_matrix: list[list[float | None]] = []
    snow_matrix: list[list[float | None]] = []

    for coord in cells:
        series = forecasts.get(coord)
        w_row: list[float | None] = []
        r_row: list[float | None] = []
        s_row: list[float | None] = []
        for moment in moments:
            obs = sample_weather_at(series, moment)
            if obs is None:
                w_row.append(None)
                r_row.append(None)
                s_row.append(None)
            else:
                w_row.append(round(obs.wind_mph, 1))
                r_row.append(round(obs.rain_in_hr, 2))
                s_row.append(round(obs.snow_in_hr, 2))
        wind_matrix.append(w_row)
        rain_matrix.append(r_row)
        snow_matrix.append(s_row)

    return {
        "departure_utc": start_utc.isoformat(timespec="minutes"),
        "hours": hours,
        "wind_mph": wind_matrix,
        "rain_in_hr": rain_matrix,
        "snow_in_hr": snow_matrix,
    }
