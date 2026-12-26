"""DRF input validation serializers for trip analysis and corridor heatmap requests."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from rest_framework import serializers

from ..domain.checkpoints import local_departure_to_utc
from ..domain.geometry import CORRIDOR_GRID_MAX_POINTS, haversine_miles
from ..domain.models import Coordinate

MAX_LOAD_WEIGHT_LB = 80_000.0


class CoordinateSerializer(serializers.Serializer):
    lat = serializers.FloatField(min_value=-90.0, max_value=90.0)
    lon = serializers.FloatField(min_value=-180.0, max_value=180.0)

    def validate(self, attrs):
        return Coordinate(lat=float(attrs["lat"]), lon=float(attrs["lon"]))


class NaiveOrAwareDateTimeField(serializers.CharField):
    """Parse ISO-8601 datetimes without DRF silently coercing naive strings into UTC."""

    def to_internal_value(self, data):
        raw = super().to_internal_value(data).strip()
        try:
            return datetime.fromisoformat(raw.replace("Z", "+00:00"))
        except ValueError as exc:
            raise serializers.ValidationError(
                "Invalid departure datetime. Use ISO-8601 format (e.g. 2026-12-26T08:30)."
            ) from exc


class TripAnalyzeSerializer(serializers.Serializer):
    origin = CoordinateSerializer()
    destination = CoordinateSerializer()
    departure = NaiveOrAwareDateTimeField()
    load_lb = serializers.FloatField(min_value=0.0, max_value=MAX_LOAD_WEIGHT_LB)
    interval_miles = serializers.ChoiceField(choices=[10, 25, 50], default=25)

    def validate(self, attrs):
        origin: Coordinate = attrs["origin"]
        destination: Coordinate = attrs["destination"]
        if haversine_miles(origin.lat, origin.lon, destination.lat, destination.lon) < 1.0:
            raise serializers.ValidationError(
                {"destination": "Origin and destination must be at least 1 mile apart."}
            )

        departure_utc, origin_tz = local_departure_to_utc(origin.lat, origin.lon, attrs["departure"])
        # Allow a 2-hour grace window so "Leave Now" works cleanly across clock skew
        if departure_utc < datetime.now(UTC) - timedelta(hours=2):
            raise serializers.ValidationError(
                {"departure": "Departure time cannot be in the past (in the origin's local timezone)."}
            )

        attrs["departure_utc"] = departure_utc
        attrs["origin_timezone"] = origin_tz
        return attrs


class HeatmapRequestSerializer(serializers.Serializer):
    cells = CoordinateSerializer(many=True, min_length=1, max_length=CORRIDOR_GRID_MAX_POINTS)
    departure_utc = serializers.DateTimeField()
    hours = serializers.IntegerField(min_value=1, max_value=48, default=48)
