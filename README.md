# RouteWeather — Weather-Aware Truck Routing

A **React + TypeScript + MapLibre GL** and **Django + Django REST Framework** web application that helps truck drivers and dispatchers choose the safest route based on **ETA-matched weather forecasts, cargo load weight, and travel time**.

- **Hosted Application (Netlify + Railway):** https://routeweather-truck-routing.netlify.app
- **GitHub Repository:** https://github.com/mohith7655/routeweather-truck-routing
- **Django Backend Health Check:** https://weather-truck-routing-production-d6e8ebf7.up.railway.app/api/health/

---

## Key Capabilities

- **3 Distinct Truck Route Options**: Uses zero-key **Valhalla native commercial truck routing** (`costing="truck"`, 72 ft length, 13.5 ft height, 5 axles, 35,000 lb tare + cargo weight, `use_ferry=0`, domestic US border penalty) up to 900 mi straight-line, with transparent OSRM 65 mph fallback on coast-to-coast hauls (or pluggable **TomTom Commercial Truck** / **OpenRouteService HGV** via `.env`). Rejects disconnected/ocean-snapped routes, avoids Canada/Mexico shortcuts on contiguous US hauls (warning explicitly when a border crossing is unavoidable), and uses native `exclude_locations` + dual-scale road-relative waypoints to surface 3 distinct corridors.
- **ETA-Matched Checkpoint Weather (10 / 25 / 50 mi)**: Places checkpoints along exact highway geometry using Voronoi midpoint boundaries so summed risk miles equal exact route distance. Cumulative driving time is calculated in UTC and displayed in each checkpoint's local IANA timezone (DST-safe), sampling Open-Meteo at each checkpoint's specific arrival hour.
- **Exact Risk & Load-Weight Rules**: Implements every Wind, Rain, Snow, and Load-Weight escalation rule without premature rounding, with per-checkpoint factor attribution (`wind`, `rain`, `snow`, `load_30k_no_travel`, `load_40k_severe`).
- **Transparent Route Recommendation**: Ranks routes by **No Travel miles → Severe miles → High miles → Distance-weighted Average Risk → Travel Time**, generating plain-English rationale citing the exact deciding metric, plus a **Do Not Travel** advisory whenever all routes hit No Travel conditions.
- **60 FPS 0–48 Hour Corridor Weather Heatmap**: Fetches the 49-hour corridor grid once in the background and renders smooth, Mercator-aligned bilinear spatial + linear temporal interpolation onto an offscreen `<canvas>` via direct `Uint32Array` pixel writes uploaded to a MapLibre GL `CanvasSource`. Supports **Combined Risk**, **Wind**, **Rain**, and **Snow** overlays, Play/Pause (`1x`/`2x`/`4x`), keyboard scrubbing, and synchronized live truck markers showing where each truck sits at `departure + t`.

---

## Architecture

```mermaid
flowchart LR
    UI["React + TypeScript + MapLibre GL"] -- "GET /api/geocode/" --> API["Django + DRF API"]
    UI -- "POST /api/trips/analyze/" --> API
    UI -- "POST /api/trips/heatmap/" --> API
    API -- "Cached autocomplete" --> GEO["Photon / Nominatim"]
    API -- "3 distinct corridors" --> ROUTE["OSRM (default)\nor ORS HGV / TomTom Truck"]
    API -- "Batched hourly forecasts" --> WX["Open-Meteo"]
    UI -- "Positron vector tiles" --> TILES["OpenFreeMap"]
    UI -- "0-48h Uint32Array canvas" --> GPU["WebGL CanvasSource Heatmap"]
```

### Project Structure

```text
weather-truck-routing/
├── backend/
│   ├── config/                     # Django settings, CORS, URLs, SPA fallback
│   ├── routing_engine/
│   │   ├── domain/
│   │   │   ├── models.py           # RiskLevel enum & domain dataclasses
│   │   │   ├── risk.py             # Wind, rain, snow & load-weight rules
│   │   │   ├── ranking.py          # Lexicographic route ranking & explanations
│   │   │   ├── geometry.py         # Haversine, speed-cap, RDP, overlap, corridor grid
│   │   │   └── checkpoints.py      # 10/25/50 mi Voronoi sampling & timezone ETAs
│   │   ├── providers/
│   │   │   ├── geocoding.py        # Photon + Nominatim fallback (24h cache)
│   │   │   ├── routing.py          # OSRM / ORS HGV / TomTom + 3-route synthesizer
│   │   │   ├── weather.py          # Open-Meteo batcher, unit check, sub-hour sampling
│   │   │   └── http.py / errors.py # Pooled HTTP client, retries & typed errors
│   │   ├── services/
│   │   │   ├── trip_service.py     # End-to-end trip orchestration
│   │   │   └── heatmap_service.py  # 49-hour corridor matrix builder
│   │   ├── api/                    # DRF serializers, views, exception handler, URLs
│   │   └── tests/                  # 63 automated pytest unit & API tests
│   ├── requirements.txt
│   └── .env.example
├── frontend/
│   ├── src/
│   │   ├── engine/
│   │   │   ├── riskRules.ts        # Exact thresholds + continuous heatmap scoring
│   │   │   ├── heatmapRenderer.ts  # Mercator-aligned 60 FPS Uint32Array canvas engine
│   │   │   ├── truckProgress.ts    # Time-synced truck position interpolation
│   │   │   └── engine.test.ts      # Vitest unit tests
│   │   ├── components/             # TripForm, PlaceSearchInput, RouteCards, CorridorMap,
│   │   │                           # ForecastTimeline, CheckpointDrawer
│   │   ├── services/api.ts         # Typed fetch client with AbortController
│   │   └── types/routing.ts        # Strict API & domain TypeScript contracts
│   └── package.json
├── Dockerfile                      # Multi-stage full-stack production container
├── render.yaml                     # 1-click Render Docker deploy blueprint
└── netlify.toml                    # Optional split Netlify frontend config
```

---

## Risk, Load & Ranking Rules

| Condition | Low (0) | Moderate (1) | High (2) | Severe (3) | No Travel (4) |
|---|---|---|---|---|---|
| **Wind** | `< 25 mph` | `25–34 mph` (`[25, 35)`) | `35–44 mph` (`[35, 45)`) | `45–54 mph` (`[45, 55)`) | `≥ 55 mph` |
| **Rain** | `< 0.10 in/hr` | `0.10–0.25` (`[0.10, 0.25)`) | `0.25–0.50` (`[0.25, 0.50)`) | `0.50–1.00` (`[0.50, 1.00]`) | `> 1.00 in/hr` |
| **Snow** | `< 0.5 in/hr` | `0.5–1.0` (`[0.5, 1.0)`) | `1.0–2.0` (`[1.0, 2.0)`) | `2.0–3.0` (`[2.0, 3.0]`) | `> 3.0 in/hr` |

**Load Weight Escalation Rules** (can elevate risk, never lower it):
- `≥ 55 mph` → **No Travel** for any load
- `45–54 mph` + `> 30,000 lb` → **No Travel**
- `35–44 mph` + `> 40,000 lb` → **Severe**

**Route Recommendation Priority** (lexicographic, lowest wins):
1. Fewest **No Travel** miles *(hard safety invariant; if all routes have No Travel miles, a Do Not Travel advisory is raised and the top route is labeled Least Risky rather than Recommended)*
2. Fewest **Severe** miles
3. Fewest **High** miles
4. Lowest distance-weighted **Average Risk** (`0.00` to `4.00`)
5. Shortest **Travel Time**

---

## Local Development

### Prerequisites
- Python **3.12+**
- Node.js **20+**

### 1. Backend (Django)

```bash
cd backend
python -m venv .venv
# Windows PowerShell:
.venv\Scripts\Activate.ps1
# macOS / Linux:
# source .venv/bin/activate

pip install -r requirements.txt
cp .env.example .env
python manage.py runserver
```

> **Zero-key default:** Works out of the box using OSRM + Open-Meteo + Photon/Nominatim. To use commercial HGV truck routing, optionally add `ORS_API_KEY` or `TOMTOM_API_KEY` in `backend/.env`.

### 2. Frontend (React + Vite)

```bash
cd frontend
npm install
npm run dev
```

Open **http://localhost:5173** — Vite proxies `/api/*` straight to Django on `127.0.0.1:8000`.

### 3. Run Tests & Production Build

```bash
# Backend (63 unit + integration tests, zero network calls)
cd backend
pytest -v

# Frontend (unit tests, TypeScript check, Vite production bundle)
cd frontend
npm test
npm run typecheck
npm run build
```

---

## API Reference

| Endpoint | Method | Purpose |
|---|---|---|
| `/api/health/` | `GET` | Health status and active routing provider |
| `/api/geocode/?q=Denver` | `GET` | Up to 6 cached place suggestions (`lat`, `lon`, `label`) |
| `/api/trips/analyze/` | `POST` | Generates 3 distinct routes, ETA checkpoints, weather risk, recommendation & corridor grid |
| `/api/trips/heatmap/` | `POST` | Returns 49-hour (0–48h) wind/rain/snow matrices for the corridor grid |

---

## Deployment

### Single-Container Full-Stack Deploy (Render / Railway / Fly.io)
The root `Dockerfile` builds the React production bundle and serves both `/api/*` and the SPA through Django + WhiteNoise + Gunicorn:

```bash
docker build -t weather-truck-routing .
docker run -p 8000:8000 -e DJANGO_DEBUG=false -e DJANGO_ALLOWED_HOSTS=localhost weather-truck-routing
```

For Render, push to GitHub and connect the repo — `render.yaml` configures health checks, secret key generation, and production env vars automatically.

---

## 5–10 Minute Loom Walkthrough Guide

1. **Problem & Live Demo (2 min)**: Load *Denver → Chicago* or *Sacramento → Reno* at `42,000 lb` and `25 mi` interval. Show the 3 distinct routes, risk-colored highway segments, stacked risk bars, and recommendation rationale.
2. **Load Rules & Interval Switching (1.5 min)**: Toggle load weight below `30,000 lb` vs `45,000 lb` to show the live load-rule banner and risk escalation on windy segments; switch interval between `10 / 25 / 50 mi` and click checkpoints to inspect local ETAs and triggered rules.
3. **60 FPS Corridor Heatmap & 0–48h Slider (2 min)**: Play and scrub the 0–48h slider, switch across **Risk / Wind / Rain / Snow**, and highlight the synchronized truck markers moving along each route relative to advancing storm fronts.
4. **Architecture & Code Quality (2 min)**: Walk through `backend/routing_engine/domain/` (pure risk/ranking/Voronoi checkpoints), `providers/routing.py` (deduplication + perpendicular via-waypoint synthesis), `frontend/src/engine/heatmapRenderer.ts` (Mercator-aligned `Uint32Array` canvas texture), and the 70 automated tests (`pytest` + `vitest`).
