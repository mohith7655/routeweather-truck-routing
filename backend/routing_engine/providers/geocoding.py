"""Place geocoding autocomplete using Photon with automatic Nominatim fallback."""

from __future__ import annotations

from django.core.cache import cache

from .errors import ProviderError
from .http import request_json

PHOTON_URL = "https://photon.komoot.io/api"
NOMINATIM_URL = "https://nominatim.openstreetmap.org/search"
CACHE_TTL_SECONDS = 24 * 60 * 60
MAX_RESULTS = 6

US_STATES = {
    "Alabama": "AL", "Alaska": "AK", "Arizona": "AZ", "Arkansas": "AR",
    "California": "CA", "Colorado": "CO", "Connecticut": "CT", "Delaware": "DE",
    "District of Columbia": "DC", "Florida": "FL", "Georgia": "GA", "Hawaii": "HI",
    "Idaho": "ID", "Illinois": "IL", "Indiana": "IN", "Iowa": "IA", "Kansas": "KS",
    "Kentucky": "KY", "Louisiana": "LA", "Maine": "ME", "Maryland": "MD",
    "Massachusetts": "MA", "Michigan": "MI", "Minnesota": "MN", "Mississippi": "MS",
    "Missouri": "MO", "Montana": "MT", "Nebraska": "NE", "Nevada": "NV",
    "New Hampshire": "NH", "New Jersey": "NJ", "New Mexico": "NM", "New York": "NY",
    "North Carolina": "NC", "North Dakota": "ND", "Ohio": "OH", "Oklahoma": "OK",
    "Oregon": "OR", "Pennsylvania": "PA", "Rhode Island": "RI", "South Carolina": "SC",
    "South Dakota": "SD", "Tennessee": "TN", "Texas": "TX", "Utah": "UT",
    "Vermont": "VT", "Virginia": "VA", "Washington": "WA", "West Virginia": "WV",
    "Wisconsin": "WI", "Wyoming": "WY",
}


def _short_state(state: str | None) -> str:
    if not state:
        return ""
    return US_STATES.get(state, state)


def _format_photon_feature(feature: dict) -> dict | None:
    props = feature.get("properties") or {}
    coords = (feature.get("geometry") or {}).get("coordinates")
    if not coords or len(coords) < 2:
        return None

    country_code = (props.get("countrycode") or "").upper()
    name = (props.get("name") or props.get("city") or "").strip()
    if not name:
        return None

    city = (props.get("city") or "").strip()
    state = _short_state(props.get("state"))
    country = (props.get("country") or "").strip()

    parts = [name]
    if city and city.lower() != name.lower():
        parts.append(city)
    if state and state.lower() != name.lower():
        parts.append(state)
    elif country and country_code != "US" and country.lower() != name.lower():
        parts.append(country)

    label = ", ".join(parts)
    subtitle_parts = [p for p in (props.get("county"), props.get("state"), country) if p and p != name]
    return {
        "label": label,
        "subtitle": ", ".join(dict.fromkeys(subtitle_parts)),
        "lat": round(float(coords[1]), 5),
        "lon": round(float(coords[0]), 5),
        "country_code": country_code,
    }


def _search_photon(query: str) -> list[dict]:
    data = request_json(
        "Place search (Photon)",
        PHOTON_URL,
        params={
            "q": query,
            "limit": 14,
            "lang": "en",
            # Bias toward continental US freight corridors
            "lat": 39.8283,
            "lon": -98.5795,
        },
        timeout=8.0,
        retries=1,
    )
    features = data.get("features") or []
    us_matches: list[dict] = []
    other_matches: list[dict] = []
    seen_labels: set[str] = set()

    for feat in features:
        parsed = _format_photon_feature(feat)
        if not parsed:
            continue
        key = parsed["label"].lower()
        if key in seen_labels:
            continue
        seen_labels.add(key)
        if parsed["country_code"] == "US":
            us_matches.append(parsed)
        else:
            other_matches.append(parsed)

    # Prefer US matches first for US trucking workflows, falling back to North America/global
    combined = us_matches + other_matches
    return [
        {k: v for k, v in item.items() if k != "country_code"}
        for item in combined[:MAX_RESULTS]
    ]


def _search_nominatim(query: str) -> list[dict]:
    data = request_json(
        "Place search (Nominatim)",
        NOMINATIM_URL,
        params={
            "q": query,
            "format": "jsonv2",
            "addressdetails": 1,
            "limit": MAX_RESULTS,
            "countrycodes": "us,ca,mx",
        },
        timeout=8.0,
        retries=0,
    )
    results: list[dict] = []
    seen: set[str] = set()
    for item in data if isinstance(data, list) else []:
        addr = item.get("address") or {}
        primary = (
            addr.get("city")
            or addr.get("town")
            or addr.get("village")
            or item.get("name")
            or item.get("display_name", "").split(",")[0]
        ).strip()
        state = _short_state(addr.get("state"))
        label = f"{primary}, {state}" if state and state.lower() != primary.lower() else primary
        if not label or label.lower() in seen:
            continue
        seen.add(label.lower())
        results.append(
            {
                "label": label,
                "subtitle": item.get("display_name", ""),
                "lat": round(float(item["lat"]), 5),
                "lon": round(float(item["lon"]), 5),
            }
        )
    return results[:MAX_RESULTS]


def search_places(query: str) -> list[dict]:
    """Return up to 6 geocoded place suggestions, cached for 24 hours."""
    normalized = " ".join(query.strip().lower().split())
    if len(normalized) < 2:
        return []

    cache_key = f"geocode:v1:{normalized}"
    cached = cache.get(cache_key)
    if cached is not None:
        return cached

    try:
        results = _search_photon(query.strip())
    except ProviderError:
        results = _search_nominatim(query.strip())

    cache.set(cache_key, results, CACHE_TTL_SECONDS)
    return results
