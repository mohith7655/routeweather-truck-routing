"""URL configuration for Weather-Aware Truck Routing."""

from django.conf import settings
from django.http import FileResponse, Http404
from django.urls import include, path, re_path


def serve_spa(request, path_tail: str = ""):
    """Serve built React assets and SPA fallback when frontend/dist exists (e.g. Docker)."""
    dist = settings.FRONTEND_DIST
    if not dist.exists():
        raise Http404("Frontend build not present. Run Vite dev server or npm run build.")

    if path_tail:
        candidate = (dist / path_tail).resolve()
        if candidate.is_file() and str(candidate).startswith(str(dist.resolve())):
            return FileResponse(candidate.open("rb"))

    index_file = dist / "index.html"
    if not index_file.is_file():
        raise Http404("index.html not found in frontend/dist.")
    return FileResponse(index_file.open("rb"), content_type="text/html")


urlpatterns = [
    path("api/", include("routing_engine.api.urls")),
    re_path(r"^(?P<path_tail>.*)$", serve_spa),
]
