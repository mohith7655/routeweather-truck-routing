"""API URL routing for routing_engine."""

from django.urls import path

from . import views

urlpatterns = [
    path("health/", views.health_view, name="api-health"),
    path("geocode/", views.geocode_view, name="api-geocode"),
    path("trips/analyze/", views.analyze_trip_view, name="api-trips-analyze"),
    path("trips/heatmap/", views.heatmap_view, name="api-trips-heatmap"),
]
