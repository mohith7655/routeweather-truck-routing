"""DRF API views for geocoding, trip analysis, 48h heatmap matrix, and health checks."""

from __future__ import annotations

from rest_framework.decorators import api_view, throttle_classes
from rest_framework.response import Response

from ..providers.geocoding import search_places
from ..providers.routing import active_provider_metadata
from ..services.heatmap_service import fetch_corridor_heatmap
from ..services.trip_service import analyze_trip
from .serializers import HeatmapRequestSerializer, TripAnalyzeSerializer


@api_view(["GET"])
@throttle_classes([])
def health_view(request):
    provider = active_provider_metadata()
    return Response(
        {
            "status": "ok",
            "routing_provider": provider.id,
            "routing_label": provider.label,
        }
    )


@api_view(["GET"])
def geocode_view(request):
    query = request.query_params.get("q", "").strip()
    if len(query) < 2:
        return Response({"results": []})
    return Response({"results": search_places(query)})


@api_view(["POST"])
def analyze_trip_view(request):
    serializer = TripAnalyzeSerializer(data=request.data)
    serializer.is_valid(raise_exception=True)
    data = serializer.validated_data
    result = analyze_trip(
        origin=data["origin"],
        destination=data["destination"],
        departure_utc=data["departure_utc"],
        origin_timezone=data["origin_timezone"],
        load_lb=data["load_lb"],
        interval_miles=data["interval_miles"],
    )
    return Response(result)


@api_view(["POST"])
def heatmap_view(request):
    serializer = HeatmapRequestSerializer(data=request.data)
    serializer.is_valid(raise_exception=True)
    data = serializer.validated_data
    coords = [(c.lat, c.lon) for c in data["cells"]]
    result = fetch_corridor_heatmap(
        cells=coords,
        departure_utc=data["departure_utc"],
        hours=data["hours"],
    )
    return Response(result)
