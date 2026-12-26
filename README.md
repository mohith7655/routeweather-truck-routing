# RouteWeather — Weather-Aware Truck Routing

A **React + TypeScript + MapLibre GL** and **Django + Django REST Framework** web application that helps truck drivers and dispatchers choose the safest route based on **ETA-matched weather forecasts, cargo load weight, and travel time**.

- **Hosted Application (Netlify + Railway):** https://routeweather-truck-routing.netlify.app
- **GitHub Repository:** https://github.com/mohith7655/routeweather-truck-routing
- **Django Backend Health Check:** https://weather-truck-routing-production-d6e8ebf7.up.railway.app/api/health/
- **Walkthrough Video (Loom):** *(add your 5–10 min Loom link here after recording)*

![RouteWeather comparing three Valhalla commercial truck routes from Denver to Chicago with ETA checkpoints, feathered weather corridor heatmap, and 48-hour forecast slider.](docs/screenshot.png)

---

## Key Capabilities

- **3 Distinct Truck Route Options**: Uses zero-key **Valhalla native commercial truck routing** (`costing="truck"`, 72 ft length, 13.5 ft height, 8.5 ft width, 35,000 lb tare + cargo weight, 5 axles, `use_ferry=0`, domestic US border penalty) up to 925 mi straight-line, with transparent OSRM 65 mph fallback on longer hauls (or pluggable **TomTom Commercial Truck** / **OpenRouteService HGV** via `.env`). Rejects disconnected/ocean-snapped routes, avoids Canada/Mexico shortcuts on contiguous US hauls (with a pene-exclave guard and explicit border warnings), and uses native `exclude_locations`, road-relative waypoints, and wide chord-perpendicular offsets to surface 3 distinct corridors.
- **ETA-Matched Checkpoint Weather (10 / 25 / 50 mi)**: Places checkpoints along exact highway geometry using Voronoi midpoint boundaries so summed risk miles equal exact route distance. Cumulative driving time is calculated in UTC and displayed in each checkpoint's local IANA timezone (DST-safe), sampling Open-Meteo at each checkpoint's specific arrival hour.
- **Exact Risk & Load-Weight Rules**: Implements every Wind, Rain, Snow, and Load-Weight escalation rule without premature rounding, with per-checkpoint factor attribution (`wind`, `rain`, `snow`, `load_30k_no_travel`, `load_40k_severe`).
- **Transparent Route Recommendation**: Ranks routes by **No Travel miles → Severe miles → High miles → Distance-weighted Average Risk → Travel Time**, generating plain-English rationale citing the exact deciding metric (including longer-route average-risk tradeoffs), plus a **Do Not Travel** advisory whenever all routes hit No Travel conditions.
- **Smooth 0–48 Hour Corridor Weather Heatmap**: Fetches the 49-hour corridor grid once in the background and renders C² quintic smootherstep spatial + linear temporal interpolation with a zero-allocation `Uint32Array` active-pixel pass and 512-entry packed RGBA color LUTs uploaded to a MapLibre GL `CanvasSource` (**4–9 ms/step**). Supports **Combined Risk**, **Wind**, **Rain**, and **Snow** overlays, Play/Pause (`1x`/`2x`/`4x`), keyboard scrubbing, and synchronized live truck markers showing where each truck sits at `departure + t`.

---

## Architecture

```mermaid
flowchart LR
    UI["React + TypeScript + MapLibre GL"] -- "GET /api/geocode/" --> API["Django + DRF API"]
    UI -- "POST /api/trips/analyze/" --> API
    UI -- "POST /api/trips/heatmap/" --> API
    API -- "Cached autocomplete" --> GEO["Photon / Open-Meteo /\nNominatim"]
    API -- "3 distinct corridors" --> ROUTE["Valhalla Truck (default ≤925 mi)\nOSRM / ORS HGV / TomTom"]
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
│   │   │   ├── geocoding.py        # Photon -> Open-Meteo -> Nominatim (24h cache)
│   │   │   ├── routing.py          # Valhalla Truck / OSRM / ORS HGV / TomTom + 3-route synthesizer
│   │   │   ├── weather.py          # Open-Meteo batcher, unit check, sub-hour sampling
│   │   │   └── http.py / errors.py # Pooled HTTP client, retries & typed errors
│   │   ├── services/
│   │   │   ├── trip_service.py     # End-to-end trip orchestration
│   │   │   └── heatmap_service.py  # 49-hour corridor matrix builder
│   │   ├── api/                    # DRF serializers, views, exception handler, URLs
│   │   └── tests/                  # 66 automated pytest unit & API tests
│   ├── requirements.txt
│   └── .env.example
├── frontend/
│   ├── src/
│   │   ├── engine/
│   │   │   ├── riskRules.ts        # Exact thresholds + continuous heatmap scoring
│   │   │   ├── heatmapRenderer.ts  # Zero-allocation quintic smootherstep + packed LUT canvas engine
│   │   │   ├── truckProgress.ts    # Time-synced truck position interpolation
│   │   │   └── engine.test.ts      # 7 Vitest unit tests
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

> **Zero-key default:** Works out of the box using **Valhalla native truck routing** (up to 925 mi straight-line, with OSRM 65 mph highway fallback on longer hauls) + **Open-Meteo** weather + **Photon / Open-Meteo Geocoding / Nominatim**. To enable native commercial truck restrictions coast-to-coast, optionally add `ORS_API_KEY` or `TOMTOM_API_KEY` in `backend/.env`.

### 2. Frontend (React + Vite)

```bash
cd frontend
npm install
npm run dev
```

Open **http://localhost:5173** — Vite proxies `/api/*` straight to Django on `127.0.0.1:8000`.

### 3. Run Tests & Production Build

```bash
# Backend (66 unit + integration tests, zero network calls)
cd backend
pytest -v

# Frontend (7 unit tests, TypeScript check, Vite production bundle)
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

## Documentation & Verification

See [docs/VERIFICATION.md](docs/VERIFICATION.md) for the full PDF compliance matrix, multi-stage 3-route generation design, Open-Meteo sampling notes, **4–9 ms/step** heatmap benchmark, live corridor QA results, and known caveats.

---

## Known Limitations & Design Notes

- **Long-haul truck restrictions (`>925 mi` straight-line):** Zero-key Valhalla caps single-request distance near 1,500 km, so longer hauls transparently fall back to OSRM with a 65 mph truck speed cap and display an advisory to verify bridge clearances and weight limits.
- **No Travel ranking safety guard:** Tier 0 (`No Travel miles`) is evaluated ahead of the spec's `Severe → High → Average Risk → Travel Time` criteria so a route crossing No Travel conditions never beats a drivable Severe route.
- **Open-Meteo rate limit:** Single trips and normal browsing stay well inside Open-Meteo's free tier (600 coordinates/min); rapid back-to-back uncached requests can return a polite `429` retry message.
- **Forecast horizon:** Checkpoints beyond Open-Meteo's 16-day window are marked *No forecast* and recommendation is withheld until complete coverage exists.

---

## 5–10 Minute Loom Walkthrough Guide

1. **Problem & Live Demo (2 min)**: Load *Denver → Chicago* or *Sacramento → Reno* at `42,000 lb` and `25 mi` interval. Show the 3 distinct truck routes, risk-colored highway segments, stacked risk bars, and recommendation rationale.
2. **Load Rules & Interval Switching (1.5 min)**: Toggle load weight below `30,000 lb` vs `45,000 lb` to show the live load-rule banner and risk escalation on windy segments; switch interval between `10 / 25 / 50 mi` and click checkpoints to inspect local ETAs and triggered rules.
3. **Smooth Corridor Heatmap & 0–48h Slider (2 min)**: Play and scrub the 0–48h slider, switch across **Risk / Wind / Rain / Snow**, and highlight the synchronized truck markers moving along each route relative to advancing storm fronts.
4. **Architecture & Code Quality (2 min)**: Walk through `backend/routing_engine/domain/` (pure risk/ranking/Voronoi checkpoints), `providers/routing.py` (Valhalla truck costing, border/ocean guards, `exclude_locations` + via-waypoint synthesis), `frontend/src/engine/heatmapRenderer.ts` (zero-allocation quintic smootherstep + packed RGBA LUT canvas renderer), and the **73 automated tests** (`66` pytest + `7` vitest).
