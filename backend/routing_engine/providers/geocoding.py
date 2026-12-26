"""Resilient place geocoding: Photon -> Open-Meteo Geocoding -> Nominatim with 24h cache."""

from __future__ import annotations

from hashlib import sha256

from django.core.cache import cache

from ..domain.checkpoints import timezone_name_at
from .errors import ProviderError
from .http import request_json

PHOTON_URL = "https://photon.komoot.io/api"
OPEN_METEO_GEO_URL = "https://geocoding-api.open-meteo.com/v1/search"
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


def _with_timezone(item: dict) -> dict:
    item["timezone"] = timezone_name_at(item["lat"], item["lon"])
    return item


def _format_photon_feature(feature: dict) -> dict | None:
    try:
        props = feature.get("properties") or {}
        coords = (feature.get("geometry") or {}).get("coordinates")
        if not coords or len(coords) < 2:
            return None

        country_code = str(props.get("countrycode") or "").upper()
        name = str(props.get("name") or props.get("city") or "").strip()
        if not name:
            return None

        city = str(props.get("city") or "").strip()
        state = _short_state(props.get("state"))
        country = str(props.get("country") or "").strip()

        parts = [name]
        if city and city.lower() != name.lower():
            parts.append(city)
        if state and state.lower() != name.lower():
            parts.append(state)
        elif country and country_code != "US" and country.lower() != name.lower():
            parts.append(country)

        label = ", ".join(parts)
        subtitle_parts = [
            str(p) for p in (props.get("county"), props.get("state"), country) if p and str(p) != name
        ]
        return {
            "label": label,
            "subtitle": ", ".join(dict.fromkeys(subtitle_parts)),
            "lat": round(float(coords[1]), 5),
            "lon": round(float(coords[0]), 5),
            "country_code": country_code,
        }
    except (TypeError, ValueError, KeyError):
        return None


def _search_photon(query: str) -> list[dict]:
    data = request_json(
        "Place search (Photon)",
        PHOTON_URL,
        params={
            "q": query,
            "limit": 14,
            "lang": "en",
            "lat": 39.8283,
            "lon": -98.5795,
        },
        timeout=6.0,
        retries=1,
    )
    if not isinstance(data, dict):
        return []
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

    combined = us_matches + other_matches
    return [
        _with_timezone({k: v for k, v in item.items() if k != "country_code"})
        for item in combined[:MAX_RESULTS]
    ]


def _search_open_meteo_geocoding(query: str) -> list[dict]:
    """High-throughput zero-key fallback geocoder that stays rock-solid under bursts."""
    data = request_json(
        "Place search (Open-Meteo)",
        OPEN_METEO_GEO_URL,
        params={"name": query, "count": 12, "language": "en", "format": "json"},
        timeout=6.0,
        retries=1,
    )
    if not isinstance(data, dict):
        return []

    us_matches: list[dict] = []
    other_matches: list[dict] = []
    seen: set[str] = set()

    for item in data.get("results") or []:
        try:
            name = str(item.get("name") or "").strip()
            if not name:
                continue
            lat = round(float(item["latitude"]), 5)
            lon = round(float(item["longitude"]), 5)
            cc = str(item.get("country_code") or "").upper()
            admin1 = _short_state(item.get("admin1"))
            country = str(item.get("country") or "").strip()

            parts = [name]
            if admin1 and admin1.lower() != name.lower():
                parts.append(admin1)
            elif country and cc != "US":
                parts.append(country)
            label = ", ".join(parts)
            if label.lower() in seen:
                continue
            seen.add(label.lower())

            sub_parts = [str(p) for p in (item.get("admin2"), item.get("admin1"), country) if p and str(p) != name]
            entry = {
                "label": label,
                "subtitle": ", ".join(dict.fromkeys(sub_parts)),
                "lat": lat,
                "lon": lon,
                "timezone": str(item.get("timezone") or timezone_name_at(lat, lon)),
            }
            if cc == "US":
                us_matches.append(entry)
            else:
                other_matches.append(entry)
        except (TypeError, ValueError, KeyError):
            continue

    return (us_matches + other_matches)[:MAX_RESULTS]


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
        timeout=6.0,
        retries=0,
    )
    results: list[dict] = []
    seen: set[str] = set()
    for item in data if isinstance(data, list) else []:
        try:
            addr = item.get("address") or {}
            disp = str(item.get("display_name") or "")
            primary = str(
                addr.get("city")
                or addr.get("town")
                or addr.get("village")
                or item.get("name")
                or disp.split(",")[0]
            ).strip()
            state = _short_state(addr.get("state"))
            label = f"{primary}, {state}" if state and state.lower() != primary.lower() else primary
            if not label or label.lower() in seen:
                continue
            seen.add(label.lower())
            results.append(
                _with_timezone(
                    {
                        "label": label,
                        "subtitle": disp,
                        "lat": round(float(item["lat"]), 5),
                        "lon": round(float(item["lon"]), 5),
                    }
                )
            )
        except (TypeError, ValueError, KeyError):
            continue
    return results[:MAX_RESULTS]


def search_places(query: str) -> list[dict]:
    """Return up to 6 geocoded place suggestions with IANA timezones, cached for 24 hours."""
    normalized = " ".join(query.strip().lower().split())
    if len(normalized) < 2:
        return []

    digest = sha256(normalized.encode("utf-8")).hexdigest()[:24]
    cache_key = f"geocode:v2:{digest}"
    cached = cache.get(cache_key)
    if cached is not None:
        return cached

    cleaned = query.strip()
    last_error: ProviderError | None = None

    for fetcher in (_search_photon, _search_open_meteo_geocoding, _search_nominatim):
        try:
            results = fetcher(cleaned)
            cache.set(cache_key, results, CACHE_TTL_SECONDS)
            return results
        except ProviderError as exc:
            last_error = exc
            continue
        except Exception as exc:
            last_error = ProviderError(
                f"Place search encountered an unexpected error: {exc}",
                status_code=503,
            )
            continue

    raise last_error or ProviderError("Place search is temporarily unavailable.", status_code=503)
