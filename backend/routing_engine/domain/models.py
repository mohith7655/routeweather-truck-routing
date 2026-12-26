"""Core domain data structures for Weather-Aware Truck Routing."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from enum import IntEnum


class RiskLevel(IntEnum):
    """Ordered weather risk classifications (higher value = worse hazard)."""

    LOW = 0
    MODERATE = 1
    HIGH = 2
    SEVERE = 3
    NO_TRAVEL = 4

    @property
    def slug(self) -> str:
        return self.name.lower()

    @property
    def label(self) -> str:
        return {
            RiskLevel.LOW: "Low",
            RiskLevel.MODERATE: "Moderate",
            RiskLevel.HIGH: "High",
            RiskLevel.SEVERE: "Severe",
            RiskLevel.NO_TRAVEL: "No Travel",
        }[self]


@dataclass(frozen=True)
class Coordinate:
    lat: float
    lon: float


@dataclass(frozen=True)
class WeatherObservation:
    wind_mph: float
    gust_mph: float
    rain_in_hr: float
    snow_in_hr: float
    temp_f: float | None = None
    weather_code: int | None = None


@dataclass(frozen=True)
class RiskAssessment:
    level: RiskLevel
    wind_risk: RiskLevel
    rain_risk: RiskLevel
    snow_risk: RiskLevel
    load_risk: RiskLevel
    load_escalated: bool
    triggered_rules: tuple[str, ...] = ()


@dataclass
class RouteOption:
    """A single candidate route geometry with cumulative distance and travel time."""

    provider: str
    summary: str
    coordinates: list[tuple[float, float]]  # (lat, lon)
    cumulative_miles: list[float]
    cumulative_seconds: list[float]
    truck_profile: bool = False  # True if returned natively by HGV/truck router
    crosses_border: bool = False  # True if route crosses an international border

    @property
    def total_miles(self) -> float:
        return self.cumulative_miles[-1] if self.cumulative_miles else 0.0

    @property
    def total_seconds(self) -> float:
        return self.cumulative_seconds[-1] if self.cumulative_seconds else 0.0


@dataclass
class Checkpoint:
    """A weather-evaluated point along a route."""

    index: int
    mile: float
    segment_miles: float
    lat: float
    lon: float
    eta_utc: datetime
    eta_local: datetime
    timezone: str
    # GeoJSON order [lon, lat] for direct MapLibre GL rendering
    segment_coords: list[list[float]] = field(default_factory=list)
    weather: WeatherObservation | None = None
    assessment: RiskAssessment | None = None


@dataclass
class RouteScore:
    """Aggregated weather risk metrics and travel duration for ranking."""

    miles_by_risk: dict[RiskLevel, float]
    missing_forecast_miles: float
    average_risk: float | None
    total_miles: float
    total_seconds: float

    @property
    def no_travel_miles(self) -> float:
        return self.miles_by_risk[RiskLevel.NO_TRAVEL]

    @property
    def severe_miles(self) -> float:
        return self.miles_by_risk[RiskLevel.SEVERE]

    @property
    def high_miles(self) -> float:
        return self.miles_by_risk[RiskLevel.HIGH]

    @property
    def moderate_miles(self) -> float:
        return self.miles_by_risk[RiskLevel.MODERATE]

    @property
    def low_miles(self) -> float:
        return self.miles_by_risk[RiskLevel.LOW]

    @property
    def has_no_travel(self) -> bool:
        return self.no_travel_miles > 0.0

    @property
    def has_missing_forecast(self) -> bool:
        return self.missing_forecast_miles > 0.0

    @property
    def total_minutes(self) -> int:
        return round(self.total_seconds / 60.0)

    def sort_key(self) -> tuple[float, float, float, float, float]:
        """
        Lexicographic priority (lower is better):
          0. Fewest No Travel miles (hard safety invariant)
          1. Fewest Severe miles
          2. Fewest High miles
          3. Lowest distance-weighted average risk
          4. Shortest travel time
        """
        return (
            self.no_travel_miles,
            self.severe_miles,
            self.high_miles,
            self.average_risk if self.average_risk is not None else float("inf"),
            self.total_seconds,
        )
